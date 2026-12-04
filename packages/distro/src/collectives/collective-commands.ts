import { personRef } from "@outer/gate/contracts/context-identity"
import { SpaceConverge } from "#outer/spaces/space-converge-service"
import {
  COLLECTIVE_MANAGEMENT_SCHEMA_VERSION,
  type CollectiveCommandResult,
  type CollectiveContextRef,
  type CollectiveManagementSnapshot,
  type CollectiveMembership,
  type CollectiveRole,
} from "@outer/gate/contracts/collective-context"
import type {
  ContextIdentityDisplayMetadata,
  ContextIdentityRef,
} from "@outer/gate/contracts/context-identity"
import type { JournalAuthorInput } from "#outer/journal/journal-service"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { FleetFactJsonValueSchema } from "@outer/gate/contracts/fleet-fact"
import {
  decodeManagedPolicyDocument,
  organizationPolicyProblems,
} from "@outer/gate/contracts/managed-policy"
import { and, eq } from "drizzle-orm"
import {
  Cause,
  Clock,
  Context,
  Data,
  Effect,
  Exit,
  Layer,
  Option,
  type Schema,
} from "effect"
import {
  CollectiveIdentityLifecycle,
  CollectiveIdentityLifecycleError,
} from "#outer/collectives/collective-identity-lifecycle"
import {
  CollectiveMembershipAuthority,
  CollectiveMembershipAuthorityError,
} from "#outer/collectives/collective-membership-authority"
import {
  COLLECTIVE_STREAM_SUBJECT,
  checkCollectiveRecord,
  collectiveCreatedKind,
  collectiveGatewayEnrolledKind,
  collectiveInviteAnsweredKind,
  collectiveInviteIssuedKind,
  collectivePersonSetKind,
  collectivePolicySetKind,
} from "#outer/collectives/collective-stream"
import { CollectiveContextPersistenceRepository } from "#outer/database/collective-context-repository"
import {
  outerCollectiveGateways,
  outerCollectivePolicies,
} from "#outer/database/collective-context-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import type { JournalEntry } from "#outer/journal/entry"
import { JournalRefusal } from "#outer/journal/entry"
import { Journal, JournalCommandConflict } from "#outer/journal/journal"
import type { TypedJournalKind } from "#outer/journal/registry"
import { SpaceMountRepository } from "#outer/spaces/space-mount-repository"

export class CollectiveCommandError extends Data.TaggedError(
  "CollectiveCommandError",
)<{
  readonly code:
    | "refused"
    | "not_found"
    | "conflict"
    | "unavailable"
    | "invalid"
  readonly message: string
  readonly cause?: unknown
}> {}

const notFound = (message: string) =>
  Effect.fail(new CollectiveCommandError({ code: "not_found", message }))

export type CollectiveCommandsApi = {
  readonly create: (input: {
    readonly personId: string
    readonly commandId: string
    readonly display: ContextIdentityDisplayMetadata
  }) => Effect.Effect<CollectiveCommandResult, CollectiveCommandError>
  readonly invite: (input: {
    readonly personId: string
    readonly collective: CollectiveContextRef
    readonly commandId: string
    readonly invitee: ContextIdentityRef
  }) => Effect.Effect<CollectiveCommandResult, CollectiveCommandError>
  readonly answerInvite: (input: {
    readonly personId: string
    readonly collective: CollectiveContextRef
    readonly inviteId: string
    readonly commandId: string
    readonly answer: "accepted" | "declined"
  }) => Effect.Effect<CollectiveCommandResult, CollectiveCommandError>
  readonly leave: (input: {
    readonly personId: string
    readonly collective: CollectiveContextRef
    readonly commandId: string
  }) => Effect.Effect<CollectiveCommandResult, CollectiveCommandError>
  readonly removeMember: (input: {
    readonly personId: string
    readonly collective: CollectiveContextRef
    readonly member: ContextIdentityRef
    readonly commandId: string
  }) => Effect.Effect<CollectiveCommandResult, CollectiveCommandError>
  readonly setAdmin: (input: {
    readonly personId: string
    readonly collective: CollectiveContextRef
    readonly member: ContextIdentityRef
    readonly admin: boolean
    readonly commandId: string
  }) => Effect.Effect<CollectiveCommandResult, CollectiveCommandError>
  readonly setGateway: (input: {
    readonly personId: string
    readonly collective: CollectiveContextRef
    readonly computerId: string
    readonly enrolled: boolean
    readonly mayActForThisComputer: boolean
    readonly commandId: string
  }) => Effect.Effect<CollectiveCommandResult, CollectiveCommandError>
  readonly setPolicy: (input: {
    readonly personId: string
    readonly collective: CollectiveContextRef
    readonly policy: Schema.Schema.Type<typeof FleetFactJsonValueSchema>
    readonly commandId: string
  }) => Effect.Effect<CollectiveCommandResult, CollectiveCommandError>
  readonly snapshot: (input: {
    readonly personId: string
  }) => Effect.Effect<CollectiveManagementSnapshot, CollectiveCommandError>
}

export class CollectiveCommands extends Context.Service<
  CollectiveCommands,
  CollectiveCommandsApi
>()("@outer/distro/CollectiveCommands") {}

export const collectiveCommandsLayer = Layer.effect(
  CollectiveCommands,
  Effect.gen(function* () {
    const journal = yield* Journal
    const database = yield* SqliteGatewayDatabase
    const lifecycle = yield* CollectiveIdentityLifecycle
    const collectives = yield* CollectiveContextPersistenceRepository
    const memberships = yield* CollectiveMembershipAuthority
    const mounts = yield* SpaceMountRepository
    const localComputer = yield* LocalComputerIdentity

    const boundary = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.mapError((cause) =>
          cause instanceof CollectiveCommandError
            ? cause
            : new CollectiveCommandError({
                code:
                  (cause instanceof CollectiveMembershipAuthorityError ||
                    cause instanceof CollectiveIdentityLifecycleError) &&
                  cause.code === "refused"
                    ? "refused"
                    : cause instanceof JournalRefusal &&
                        cause.code === "domain_refused"
                      ? "refused"
                      : cause instanceof JournalCommandConflict
                        ? "conflict"
                        : "unavailable",
                message:
                  cause instanceof Error
                    ? cause.message
                    : "The collective command could not complete.",
                cause,
              }),
        ),
      )

    const author = (actor: ContextIdentityRef) =>
      ({ kind: "person", person: actor }) satisfies JournalAuthorInput

    const commit = <V, O = never>(input: {
      readonly collective: CollectiveContextRef
      readonly actor: ContextIdentityRef
      readonly commandId: string
      readonly kind: TypedJournalKind<V>
      readonly value: V
      readonly causes?: ReadonlyArray<string>
      readonly outbox?: (
        entries: ReadonlyArray<JournalEntry>,
      ) => Effect.Effect<void, O>
    }) =>
      Effect.gen(function* () {
        const value = yield* input.kind.encode(input.value)
        const result = yield* journal.commit<O, never>({
          owner: input.collective,
          kind: input.kind.kind,
          subject: COLLECTIVE_STREAM_SUBJECT,
          idempotencyKey: `${input.actor.contextIdentityId}:${input.commandId}`,
          input: value,
          author: author(input.actor),
          decide: Effect.succeed([
            {
              kind: input.kind,
              value,
              changes: [],
              causes: (input.causes ?? []).map((factId) => ({
                factId,
                payloadDigest: factId,
              })),
              content: [],
            },
          ]),
          ...(input.outbox === undefined ? {} : { outbox: input.outbox }),
        })
        const [first, ...rest] = result.entries.map((entry) => entry.entryId)
        if (first === undefined)
          return yield* new CollectiveCommandError({
            code: "unavailable",
            message: "The collective command recorded no entry.",
          })
        return {
          schemaVersion: COLLECTIVE_MANAGEMENT_SCHEMA_VERSION,
          collective: input.collective,
          entryIds: [first, ...rest],
        } satisfies CollectiveCommandResult
      })

    const now = Clock.currentTimeMillis.pipe(
      Effect.map((millis) => new Date(millis).toISOString()),
    )

    const collectiveSpaceIds = (collective: CollectiveContextRef) =>
      database.db
        .select({ id: outerUserSpaces.id })
        .from(outerUserSpaces)
        .where(
          and(
            eq(outerUserSpaces.ownerPrincipalKind, "collective"),
            eq(
              outerUserSpaces.ownerPrincipalId,
              collective.collectiveContextId,
            ),
          ),
        )
        .all()
        .pipe(Effect.map((rows) => rows.map((row) => row.id)))

    const convergeCollectiveSpaces = (collective: CollectiveContextRef) =>
      Effect.gen(function* () {
        const declarations = yield* Effect.serviceOption(SpaceConverge)
        if (Option.isNone(declarations)) return
        for (const spaceId of yield* collectiveSpaceIds(collective))
          yield* declarations.value
            .converge(spaceId)
            .pipe(
              Effect.catch((cause) =>
                Effect.logError(
                  "A collective Space's declarations did not converge after its people changed",
                  { spaceId, cause },
                ),
              ),
            )
      })

    const memberOf = (
      collective: CollectiveContextRef,
      member: ContextIdentityRef,
    ) =>
      collectives
        .listMembershipsForContext({
          collective,
          memberContextIdentityId: member.contextIdentityId,
        })
        .pipe(
          Effect.map(
            (rows) => rows.find((row) => row.status === "joined") ?? null,
          ),
        )

    const leftCascade = (input: {
      readonly collective: CollectiveContextRef
      readonly membership: CollectiveMembership
    }) =>
      Effect.gen(function* () {
        for (const spaceId of yield* collectiveSpaceIds(input.collective))
          yield* mounts.unmountFromViewer({
            viewer: input.membership.memberContext,
            spaceId,
          })
      })

    const create: CollectiveCommandsApi["create"] = (input) =>
      boundary(
        withSqliteTransaction(
          Effect.gen(function* () {
            const actor = personRef(input.personId)
            const founded = yield* lifecycle.found({
              personId: input.personId,
              display: input.display,
            })
            yield* collectives.followCollective(founded.collective)
            return yield* commit({
              collective: {
                kind: "collective",
                collectiveContextId:
                  founded.collective.identity.collectiveContextId,
              },
              actor,
              commandId: input.commandId,
              kind: collectiveCreatedKind,
              value: founded,
            })
          }),
          database,
        ),
      )

    const invite: CollectiveCommandsApi["invite"] = (input) =>
      boundary(
        Effect.gen(function* () {
          const actor = personRef(input.personId)
          const signed = yield* lifecycle.signRecord({
            owner: input.collective,
            signer: actor,
            person: input.invitee,
            role: "member",
          })
          yield* checkCollectiveRecord({
            database,
            collective: input.collective,
            record: signed.record,
          })
          return yield* commit({
            collective: input.collective,
            actor,
            commandId: input.commandId,
            kind: collectiveInviteIssuedKind,
            value: signed,
          })
        }),
      )

    const answerInvite: CollectiveCommandsApi["answerInvite"] = (input) =>
      boundary(
        Effect.gen(function* () {
          const actor = personRef(input.personId)
          const pending = yield* collectives.getInvite(input.inviteId)
          const record = yield* collectives.getInviteRecord(input.inviteId)
          if (
            pending === null ||
            record === null ||
            pending.collective.collectiveContextId !==
              input.collective.collectiveContextId
          )
            return yield* notFound("The invite is not pending.")
          const at = yield* now
          const answered = yield* commit({
            collective: input.collective,
            actor,
            commandId: input.commandId,
            kind: collectiveInviteAnsweredKind,
            value: {
              inviteId: input.inviteId,
              answer: input.answer,
              record: input.answer === "accepted" ? record : null,
              invitee: yield* lifecycle.identityOf(actor),
            },
            causes: [pending.issuedEntryId],
            outbox: () =>
              input.answer === "accepted"
                ? Effect.gen(function* () {
                    for (const spaceId of yield* collectiveSpaceIds(
                      input.collective,
                    ))
                      yield* mounts.mountUnderMain({
                        viewer: actor,
                        spaceId,
                        createdAt: at,
                      })
                  })
                : Effect.void,
          })
          if (input.answer === "accepted")
            yield* convergeCollectiveSpaces(input.collective)
          return answered
        }),
      )

    const setPerson = (input: {
      readonly personId: string
      readonly collective: CollectiveContextRef
      readonly commandId: string
      readonly member: ContextIdentityRef
      readonly role: CollectiveRole | null
    }) =>
      boundary(
        Effect.gen(function* () {
          const actor = personRef(input.personId)
          const target = yield* memberOf(input.collective, input.member)
          if (target === null)
            return yield* notFound("That person is not a current member.")
          const signed = yield* lifecycle.signRecord({
            owner: input.collective,
            signer: actor,
            person: input.member,
            role: input.role,
          })
          yield* checkCollectiveRecord({
            database,
            collective: input.collective,
            record: signed.record,
          })
          const changed = yield* commit({
            collective: input.collective,
            actor,
            commandId: input.commandId,
            kind: collectivePersonSetKind,
            value: signed,
            outbox: () =>
              input.role === null
                ? leftCascade({
                    collective: input.collective,
                    membership: target,
                  })
                : Effect.void,
          })
          if (input.role === null)
            yield* convergeCollectiveSpaces(input.collective)
          return changed
        }),
      )

    const setGateway: CollectiveCommandsApi["setGateway"] = (input) =>
      boundary(
        Effect.gen(function* () {
          const actor = personRef(input.personId)
          const standing = yield* memberOf(input.collective, actor)
          const here =
            (yield* localComputer.current()).computerId === input.computerId
          if (standing === null)
            return yield* new CollectiveCommandError({
              code: "refused",
              message:
                "Only the collective's people enroll or take out its Gateways.",
            })
          if (!standing.admin && !(here && input.mayActForThisComputer))
            return yield* new CollectiveCommandError({
              code: "refused",
              message: here
                ? "Only an admin of the collective or this computer's owner enrolls it, or takes it out."
                : "Only an admin of the collective enrolls another computer, or takes it out.",
            })
          const signed = yield* lifecycle.signGatewayRecord({
            owner: input.collective,
            signer: actor,
            computerId: input.computerId,
            enrolled: input.enrolled,
          })
          const changed = yield* commit({
            collective: input.collective,
            actor,
            commandId: input.commandId,
            kind: collectiveGatewayEnrolledKind,
            value: signed,
          })
          yield* convergeCollectiveSpaces(input.collective)
          return changed
        }),
      )

    const setPolicy: CollectiveCommandsApi["setPolicy"] = (input) =>
      boundary(
        Effect.gen(function* () {
          const actor = personRef(input.personId)
          const decoded = decodeManagedPolicyDocument(input.policy)
          if (Exit.isFailure(decoded))
            return yield* new CollectiveCommandError({
              code: "invalid",
              message: `The policy does not match the policy format: ${String(Cause.squash(decoded.cause))}`,
            })
          const problems = organizationPolicyProblems(decoded.value)
          if (problems.length > 0)
            return yield* new CollectiveCommandError({
              code: "invalid",
              message: problems.join(" "),
            })
          const standing = yield* memberOf(input.collective, actor)
          if (standing?.admin !== true)
            return yield* new CollectiveCommandError({
              code: "refused",
              message: `${actor.contextIdentityId} is not an admin of the collective, so it cannot set the collective's policy.`,
            })
          return yield* commit({
            collective: input.collective,
            actor,
            commandId: input.commandId,
            kind: collectivePolicySetKind,
            value: yield* lifecycle.signPolicyRecord({
              owner: input.collective,
              signer: actor,
              policy: input.policy,
            }),
          })
        }),
      )

    const policyTextOf = (collective: CollectiveContextRef) =>
      database.db
        .select({ policyJson: outerCollectivePolicies.policyJson })
        .from(outerCollectivePolicies)
        .where(
          eq(
            outerCollectivePolicies.collectiveContextId,
            collective.collectiveContextId,
          ),
        )
        .get()
        .pipe(
          Effect.map((row) => row?.policyJson ?? null),
          Effect.orDie,
        )

    const gatewaysOf = (collective: CollectiveContextRef) =>
      database.db
        .select()
        .from(outerCollectiveGateways)
        .where(
          eq(
            outerCollectiveGateways.collectiveContextId,
            collective.collectiveContextId,
          ),
        )
        .all()
        .pipe(
          Effect.map((rows) =>
            rows.flatMap((row) => {
              const owned = row.ownedSince !== null
              const awaiting = owned
                ? null
                : row.adminEnrolled === true
                  ? ("gateway" as const)
                  : row.gatewayEnrolled === true
                    ? ("admin" as const)
                    : null
              return owned || awaiting !== null
                ? [{ computerId: row.computerId, owned, awaiting }]
                : []
            }),
          ),
        )

    const snapshot: CollectiveCommandsApi["snapshot"] = (input) =>
      boundary(
        Effect.gen(function* () {
          const actor = personRef(input.personId)
          const joined = (yield* collectives.listMembershipsForMemberContext(
            actor.contextIdentityId,
          )).filter((membership) => membership.status === "joined")
          const views = yield* Effect.forEach(joined, (membership) =>
            Effect.gen(function* () {
              const authority = yield* memberships.current({
                owner: membership.collective,
                actor,
              })
              const collective = authority.member.collective
              return {
                collective,
                display: authority.state.collective.display,
                members: yield* collectives.listMembers(collective),
                invites: yield* collectives.listInvites(collective),
                gateways: yield* gatewaysOf(collective),
                policyText: authority.member.admin
                  ? yield* policyTextOf(collective)
                  : undefined,
              }
            }),
          )
          const invitations = yield* Effect.forEach(
            yield* collectives.listInvitesForInvitee(actor.contextIdentityId),
            (pending) =>
              collectives.getCollective(pending.collective).pipe(
                Effect.flatMap((held) =>
                  held === null
                    ? notFound("The invite's collective is not held here.")
                    : Effect.succeed({
                        invite: pending,
                        display: held.display,
                      }),
                ),
              ),
          )
          return {
            schemaVersion: COLLECTIVE_MANAGEMENT_SCHEMA_VERSION,
            currentContextIdentityId: actor.contextIdentityId,
            collectives: views,
            invitations,
          } satisfies CollectiveManagementSnapshot
        }),
      )

    return CollectiveCommands.of({
      create,
      invite,
      answerInvite,
      leave: (input) =>
        setPerson({
          ...input,
          member: personRef(input.personId),
          role: null,
        }),
      removeMember: (input) => setPerson({ ...input, role: null }),
      setAdmin: (input) =>
        setPerson({ ...input, role: input.admin ? "admin" : "member" }),
      setGateway,
      setPolicy,
      snapshot,
    })
  }),
)
