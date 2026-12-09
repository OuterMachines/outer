import {
  LEAD_WRITE_SCHEMA,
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
import { Clock, Context, Effect, Layer } from "effect"
import { outerSpaceCurrentMemberships } from "#outer/database/space-schema"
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
    const members = yield* database.db
      .select({
        principalKind: outerSpaceCurrentMemberships.principalKind,
        principalId: outerSpaceCurrentMemberships.principalId,
      })
      .from(outerSpaceCurrentMemberships)
      .where(eq(outerSpaceCurrentMemberships.spaceId, input.spaceId))
      .orderBy(
        outerSpaceCurrentMemberships.principalKind,
        outerSpaceCurrentMemberships.principalId,
      )
    return {
      versionId: input.versionId,
      access: { owner, members: members.flatMap(memberOf) },
    }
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
          return yield* rulesValue(input).pipe(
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
            Effect.asVoid,
            Effect.catch((failed) =>
              Effect.logWarning(
                failed.code === "base_changed"
                  ? "A Space's rules object at the lead moved after the version this rules change was based on, so it was not moved to the change; it stays at the newer rules."
                  : "A Space's rules object could not be written at the lead after its rules change committed, so it stays behind the Space's rules until the next change.",
                {
                  spaceId: input.spaceId,
                  code: failed.code,
                  cause: failed.message,
                },
              ),
            ),
          ),
        })
      })
    return SpaceRulesObjects.of({ base, write, writeAfterCommit })
  }),
)
