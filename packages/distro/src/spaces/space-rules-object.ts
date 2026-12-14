import { canonicalJson } from "@outer/utils/canonical-json"
import {
  LEAD_WRITE_SCHEMA,
  LeadSpaceRulesValueSchema,
  leadOwnerId,
  leadSpaceRulesKey,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Clock, Context, Effect, Layer, Option, Schema } from "effect"
import { outerLocalAuthContextBindings } from "#outer/database/context-identity-schema"
import {
  outerSpaceFolderHeads,
  outerSpaceFolders,
} from "#outer/database/space-folder-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { dispatchOutbox } from "#outer/journal/command-outbox"
import { LeadClients, LeadSigner } from "#outer/lead/lead-client"
import {
  LeadRecordSender,
  queueObjectWrite,
} from "#outer/lead/lead-record-sender"
import { outerLeadObjects } from "#outer/lead/lead-schema"
import { leadWriteWithCommit } from "#outer/lead/write-with-commit"
import {
  type SpaceRulesError,
  spaceRulesFailure,
} from "#outer/spaces/space-rules-read"
import { activeSpaceMembers } from "#outer/spaces/space-standing"
import { resourceRulesMarker } from "#outer/spaces/resource-rules-marker"

export const SPACE_RULES_SYNC_COMMAND = "space.rules.sync"

const encodeRulesValue = Schema.encodeUnknownEffect(LeadSpaceRulesValueSchema)

export const leadOwnerOf = (principal: OwnerPrincipalRef): LeadOwner =>
  principal.kind === "context_identity"
    ? {
        kind: "context_identity",
        contextIdentityId: principal.contextIdentityId,
      }
    : { kind: "collective", collectiveContextId: principal.collectiveContextId }

const memberOf = (member: {
  readonly principalKind: string
  readonly principalId: string
}): ReadonlyArray<LeadOwner> => {
  switch (member.principalKind) {
    case "context_identity":
      return [
        { kind: "context_identity", contextIdentityId: member.principalId },
      ]
    case "collective":
      return [{ kind: "collective", collectiveContextId: member.principalId }]
    default:
      return []
  }
}

type RulesObjectInput = {
  readonly spaceId: string
  readonly owner: OwnerPrincipalRef
}

export const spaceRulesObjectValue = (
  database: SqliteGatewayDatabaseService,
  input: RulesObjectInput & { readonly versionId: string },
) =>
  Effect.gen(function* () {
    const owner = leadOwnerOf(input.owner)
    const members = yield* activeSpaceMembers(database, input.spaceId)
    return yield* encodeRulesValue({
      ...(yield* resourceRulesMarker(database, input.versionId)),
      versionId: input.versionId,
      access: { owner, members: members.flatMap(memberOf) },
    })
  })

type SpaceRulesObjectsApi = {
  readonly base: (
    input: RulesObjectInput,
  ) => Effect.Effect<string | null, SpaceRulesError>
  readonly write: (
    input: RulesObjectInput & {
      readonly versionId: string
      readonly base: string | null
    },
  ) => Effect.Effect<string, SpaceRulesError>
  readonly writeAfterCommit: (
    input: RulesObjectInput & {
      readonly versionId: string
      readonly base: string | null
    },
  ) => Effect.Effect<void>
  readonly syncCurrent: (
    input: RulesObjectInput,
  ) => Effect.Effect<void, SpaceRulesError>
}

export class SpaceRulesObjects extends Context.Service<
  SpaceRulesObjects,
  SpaceRulesObjectsApi
>()("@outer/distro/SpaceRulesObjects") {}

export const spaceRulesObjectsLayer = Layer.effect(
  SpaceRulesObjects,
  Effect.gen(function* () {
    const clients = yield* LeadClients
    const signer = yield* LeadSigner
    const sender = yield* LeadRecordSender
    const database = yield* SqliteGatewayDatabase
    const unavailable = (cause: unknown) =>
      spaceRulesFailure(
        "storage_failed",
        "This computer could not write the Space's rules at its lead.",
        cause,
      )
    const base: SpaceRulesObjectsApi["base"] = (input) =>
      database.db
        .select({ version: outerLeadObjects.version })
        .from(outerLeadObjects)
        .where(
          and(
            eq(outerLeadObjects.owner, leadOwnerId(leadOwnerOf(input.owner))),
            eq(outerLeadObjects.key, leadSpaceRulesKey(input.spaceId)),
          ),
        )
        .get()
        .pipe(
          Effect.map((row) => row?.version ?? null),
          Effect.mapError(unavailable),
        )
    const rulesValue = (
      input: RulesObjectInput & { readonly versionId: string },
    ) =>
      spaceRulesObjectValue(database, input).pipe(Effect.mapError(unavailable))
    const queueRulesWrite = (
      input: RulesObjectInput & {
        readonly versionId: string
        readonly base: string | null
      },
    ) => {
      const owner = leadOwnerOf(input.owner)
      return rulesValue(input).pipe(
        Effect.flatMap((value) =>
          queueObjectWrite(
            { sender, signer, author: clients.computer },
            {
              owner,
              key: leadSpaceRulesKey(input.spaceId),
              base: input.base,
              value,
            },
          ),
        ),
      )
    }
    const write: SpaceRulesObjectsApi["write"] = (input) =>
      Effect.gen(function* () {
        const owner = leadOwnerOf(input.owner)
        const signed = yield* signer
          .write({
            schema: LEAD_WRITE_SCHEMA,
            author: yield* clients.computer.pipe(Effect.mapError(unavailable)),
            owner,
            key: leadSpaceRulesKey(input.spaceId),
            expected: input.base,
            value: yield* rulesValue(input),
            content: [],
            writtenAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
          })
          .pipe(Effect.mapError(unavailable))
        const answer = yield* clients
          .of(owner)
          .write({ write: signed })
          .pipe(Effect.mapError(unavailable))
        if (answer.outcome === "written") return answer.version
        return yield* Effect.fail(
          answer.reason === "version_moved"
            ? spaceRulesFailure(
                "base_changed",
                "The Space's rules object moved at its lead after the version this change was based on.",
              )
            : unavailable(answer.message),
        )
      })
    const writeAfterCommit: SpaceRulesObjectsApi["writeAfterCommit"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const owner = leadOwnerOf(input.owner)
        if (!(yield* clients.of(owner).inProcess))
          return yield* queueRulesWrite(input).pipe(
            Effect.catch((failed) =>
              Effect.logWarning(
                "A Space's rules object could not be queued for its lead, so it stays behind the Space's rules until the next change.",
                { spaceId: input.spaceId, cause: failed.message },
              ),
            ),
          )
        return yield* leadWriteWithCommit({
          database,
          owner,
          hook: `space-rules-object:${input.spaceId}`,
          write: write(input).pipe(
            Effect.catchIf(
              (failed) => failed.code === "base_changed",
              () =>
                base(input).pipe(
                  Effect.flatMap((freshBase) =>
                    write({ ...input, base: freshBase }),
                  ),
                ),
            ),
            Effect.asVoid,
            Effect.catch((failed) =>
              base(input).pipe(
                Effect.orElseSucceed(() => input.base),
                Effect.flatMap((freshBase) =>
                  queueRulesWrite({ ...input, base: freshBase }),
                ),
                Effect.tap(() =>
                  Effect.logWarning(
                    "A Space's rules object could not be written at the lead right after commit and was queued to reconcile.",
                    {
                      spaceId: input.spaceId,
                      code: failed.code,
                      cause: failed.message,
                    },
                  ),
                ),
                Effect.catch((queued) =>
                  Effect.logWarning(
                    "A Space's rules object could not be written or queued for its lead, so it stays behind the Space's rules until the next change.",
                    {
                      spaceId: input.spaceId,
                      code: failed.code,
                      cause: failed.message,
                      queueCause: queued.message,
                    },
                  ),
                ),
              ),
            ),
          ),
        })
      })
    const refreshMembership = (input: RulesObjectInput) =>
      Effect.gen(function* () {
        const owner = leadOwnerOf(input.owner)
        const client = clients.of(owner)
        const key = leadSpaceRulesKey(input.spaceId)
        const reply = yield* client
          .read({ keys: [key] })
          .pipe(Effect.mapError(unavailable))
        if (reply.outcome !== "read")
          return yield* Effect.fail(unavailable(reply.message))
        const held = reply.objects.find((object) => object.key === key)
        const prior = held?.version
          ? yield* Schema.decodeUnknownEffect(LeadSpaceRulesValueSchema)(
              held.value,
            ).pipe(Effect.mapError(unavailable))
          : null
        let versionId = prior?.versionId
        if (!versionId) {
          const headRow = yield* database.db
            .select({ versionId: outerSpaceFolderHeads.versionId })
            .from(outerSpaceFolders)
            .innerJoin(
              outerSpaceFolderHeads,
              eq(outerSpaceFolderHeads.folderId, outerSpaceFolders.folderId),
            )
            .where(
              and(
                eq(outerSpaceFolders.spaceId, input.spaceId),
                eq(outerSpaceFolders.role, "space_folder"),
                eq(outerSpaceFolders.status, "active"),
              ),
            )
            .get()
            .pipe(Effect.mapError(unavailable))

          if (!headRow) return yield* Effect.void
          versionId = headRow.versionId
        }
        const change = { ...input, versionId, base: held?.version ?? null }
        const next = yield* rulesValue(change)
        if (prior && canonicalJson(prior.access) === canonicalJson(next.access))
          return yield* Effect.void
        if (!(yield* client.inProcess))
          return yield* queueRulesWrite(change).pipe(
            Effect.mapError(unavailable),
          )
        return yield* write(change).pipe(Effect.asVoid)
      })
    const syncCurrent: SpaceRulesObjectsApi["syncCurrent"] = (input) =>
      refreshMembership(input).pipe(
        Effect.catchIf(
          (failed) => failed.code === "base_changed",
          () => refreshMembership(input),
        ),
      )
    return SpaceRulesObjects.of({ base, write, writeAfterCommit, syncCurrent })
  }),
)

export function deliverSpaceRulesSyncs() {
  return Effect.gen(function* () {
    const rulesObjects = yield* Effect.serviceOption(SpaceRulesObjects)
    if (Option.isNone(rulesObjects)) return 0
    const database = yield* SqliteGatewayDatabase
    return yield* dispatchOutbox({
      kind: SPACE_RULES_SYNC_COMMAND,
      deliver: (command) =>
        Effect.gen(function* () {
          const spaceId = command.target
          const space = yield* database.db
            .select({
              ownerKind: outerUserSpaces.ownerPrincipalKind,
              ownerId: outerUserSpaces.ownerPrincipalId,
            })
            .from(outerUserSpaces)
            .where(eq(outerUserSpaces.id, spaceId))
            .get()
          if (space === undefined || space.ownerKind !== "context_identity")
            return
          const localOwner = yield* database.db
            .select({ id: outerLocalAuthContextBindings.contextIdentityId })
            .from(outerLocalAuthContextBindings)
            .where(
              and(
                eq(
                  outerLocalAuthContextBindings.contextIdentityId,
                  space.ownerId,
                ),
                eq(outerLocalAuthContextBindings.status, "active"),
              ),
            )
            .get()
          if (localOwner === undefined) return
          yield* rulesObjects.value.syncCurrent({
            spaceId,
            owner: {
              kind: "context_identity",
              contextIdentityId: space.ownerId,
            },
          })
        }),
      recordOutcome: () => Effect.void,
    })
  })
}
