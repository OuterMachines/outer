import { storedTaskOfRow } from "#outer/execution-core/task-rows"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import {
  TASK_TENANCY_OWNER_SCHEMA_VERSION,
  TaskTenancyOwnerQueryService,
  type TaskTenancyOwnerBinding,
} from "@outer/gate/contracts/task-tenancy-owner"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Context, Data, Effect, Layer, Option, Schema } from "effect"
import { and, eq } from "drizzle-orm"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  SqliteTransactionContext,
  type SqliteTransactionState,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { resolveSpaceLawAuthority } from "#outer/spaces/space-law-authority"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { spaceStanding } from "#outer/spaces/space-standing"
import { rootRowWhere } from "#outer/roots/root-space"
import {
  CONTEXT_TASK_PROVISION_SCHEMA_VERSION,
  ContextTaskProvisionDeclarationSchema,
  ContextTaskProvisionSchema,
  type ContextTaskProvision,
} from "#outer/roots/context-task-provision-contract"
import * as Crypto from "@outer/utils/crypto"

export class ContextTaskProvisionError extends Data.TaggedError(
  "ContextTaskProvisionError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

type ContextTaskProvisionPurpose = {
  readonly consequenceClass: "reversible" | "consequential" | "irreversible"
}

type ContextTaskProvisionInput = ContextTaskProvisionPurpose & {
  readonly owner: ContextIdentityRef
  readonly actor: ContextIdentityRef
  readonly taskId: string
  readonly admissionFingerprint: string
}

type ContextTaskProvisionDigestInput =
  | TaskTenancyOwnerBinding
  | Omit<ContextTaskProvision, "witnessDigest">

const refuse = (message: string) =>
  Effect.fail(new ContextTaskProvisionError({ message }))

const makeContextTaskProvision = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const tenancy = yield* TaskTenancyOwnerQueryService
  const spaceRepository = yield* SpaceRepository
  const identities = yield* ContextIdentityPersistenceRepository
  const computers = yield* LocalComputerIdentity
  const verifier = yield* FleetEd25519Verifier
  const crypto = yield* Crypto.Crypto
  const digest = (value: ContextTaskProvisionDigestInput) =>
    verifier.sha256(new TextEncoder().encode(canonicalJson(value)))
  const current = (
    input: ContextTaskProvisionPurpose & {
      readonly owner: ContextIdentityRef
      readonly actor: ContextIdentityRef
      readonly taskId: string
    },
  ) =>
    Effect.gen(function* () {
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      const law = yield* resolveSpaceLawAuthority({
        taskId: input.taskId,
      }).pipe(
        Effect.provideService(SpaceRepository, spaceRepository),
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.provideService(Crypto.Crypto, crypto),
      )
      const rootRef = {
        kind: "task" as const,
        taskId: law.rootId,
      }
      const rootOwner = yield* tenancy.assertOwner({
        schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
        rootRef,
        ownerPrincipal: input.owner,
      })
      const [task] = yield* database.db
        .select()
        .from(taskRows)
        .where(
          and(
            eq(taskRows.taskId, input.taskId),
            eq(taskRows.rootId, law.rootId),
          ),
        )
      if (!task)
        return yield* refuse(
          "Context Task requires its actual committed root Task and Task.",
        )
      const standing =
        input.owner.contextIdentityId === input.actor.contextIdentityId
          ? null
          : yield* spaceStanding(database, {
              spaceId: law.spaceId,
              contextIdentityId: input.actor.contextIdentityId,
            })
      const membership =
        standing?.kind === "member"
          ? yield* spaceRepository.loadCurrentMembership(standing.membershipId)
          : null
      const admittedTask = yield* storedTaskOfRow(database, task)
      if (
        (admittedTask.admissionDisposition?.consequenceClass ??
          admittedTask.consequenceClass) !== input.consequenceClass
      )
        return yield* refuse(
          "The provision consequence class must match the actual admitted Task.",
        )
      const identity = yield* identities.getIdentity(input.owner)
      const computer = yield* computers.current()
      if (
        (membership === null
          ? input.owner.contextIdentityId !== input.actor.contextIdentityId
          : membership.status !== "active" ||
            membership.space.spaceId !== law.spaceId ||
            canonicalJson(membership.principal) !==
              canonicalJson(input.actor) ||
            input.owner.contextIdentityId === input.actor.contextIdentityId) ||
        !identity ||
        identity.createdAt > at
      )
        return yield* refuse(
          "Task provision requires the original owner's identity and the acting person's exact current admitted Space membership and law.",
        )
      const expiresAt = new Date(Date.parse(at) + 300_000).toISOString()
      const purpose = yield* Effect.gen(function* () {
        const [dedicatedRoot] = yield* database.db
          .select({ taskId: taskRows.taskId })
          .from(taskRows)
          .where(rootRowWhere(law.rootId))
        if (dedicatedRoot === undefined)
          return yield* refuse(
            "Non-conversational Task requires its exact dedicated root Task.",
          )
        return { kind: "dedicated_root", expiresAt } as const
      })
      return {
        at,
        rootOwner,
        membership,
        law,
        identity,
        computer,
        purpose,
      }
    })
  const readInWrite = new WeakMap<
    SqliteTransactionState,
    Map<string, Effect.Success<ReturnType<typeof current>>>
  >()
  const currentInWrite = (input: Parameters<typeof current>[0]) =>
    Effect.gen(function* () {
      const active = yield* SqliteTransactionContext
      const writing =
        Option.isSome(active) &&
        active.value.database === database.db &&
        active.value.readOnly !== true
          ? active.value
          : undefined
      if (writing === undefined) return yield* current(input)
      const key = canonicalJson([
        input.owner,
        input.actor,
        input.taskId,
        input.consequenceClass,
      ])
      const held =
        readInWrite.get(writing) ??
        new Map<string, Effect.Success<ReturnType<typeof current>>>()
      readInWrite.set(writing, held)
      const known = held.get(key)
      if (known !== undefined) return known
      const read = yield* current(input)
      held.set(key, read)
      return read
    })
  const boundary = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    withSqliteTransaction(effect, database).pipe(
      Effect.provideService(Crypto.Crypto, crypto),
      Effect.provideService(FleetEd25519Verifier, verifier),
      Effect.mapError((cause) =>
        cause instanceof ContextTaskProvisionError
          ? cause
          : new ContextTaskProvisionError({
              message:
                "The original Context owner could not authorize this exact Task under current root Task and space authority.",
              cause,
            }),
      ),
    )
  const verify = (input: {
    readonly witness: ContextTaskProvision
    readonly owner: ContextIdentityRef
    readonly actor: ContextIdentityRef
    readonly taskId: string
    readonly admissionFingerprint: string
  }) =>
    boundary(
      Effect.gen(function* () {
        const witness = yield* Schema.decodeUnknownEffect(
          ContextTaskProvisionSchema,
          { onExcessProperty: "error" },
        )(input.witness)
        const declaration = witness.declaration
        const authority = yield* currentInWrite({
          ...input,
          consequenceClass: declaration.consequenceClass,
        })
        const purposeMatches = authority.purpose.kind === "dedicated_root"
        const { witnessDigest, ...body } = witness
        if (
          canonicalJson(declaration.owner) !== canonicalJson(input.owner) ||
          canonicalJson(declaration.actor) !== canonicalJson(input.actor) ||
          declaration.taskId !== input.taskId ||
          declaration.rootId !== authority.law.rootId ||
          declaration.spaceId !== authority.law.spaceId ||
          declaration.admissionFingerprint !== input.admissionFingerprint ||
          declaration.taskTenancyDigest !==
            (yield* digest(authority.rootOwner)) ||
          !purposeMatches ||
          canonicalJson(declaration.membership) !==
            canonicalJson(authority.membership) ||
          canonicalJson(declaration.lawFrontier) !==
            canonicalJson(authority.law.lawFrontier) ||
          canonicalJson(declaration.recoveryAuthority) !==
            canonicalJson(authority.law.recoveryAuthority) ||
          declaration.issuedAt > authority.at ||
          declaration.expiresAt <= authority.at ||
          declaration.expiresAt > authority.purpose.expiresAt ||
          witnessDigest !== (yield* digest(body))
        )
          return yield* refuse(
            "The signed Context Task provision no longer matches its original root Task, owner, current law, membership or physical holder.",
          )
        if (
          declaration.expiresAt <=
          new Date(yield* Clock.currentTimeMillis).toISOString()
        )
          return yield* refuse(
            "Context Task authority expired during verification.",
          )
        return undefined
      }),
    )
  const issue = (input: ContextTaskProvisionInput) =>
    boundary(
      Effect.gen(function* () {
        const authority = yield* currentInWrite(input)
        const expiresAt = authority.purpose.expiresAt
        const declaration = yield* Schema.decodeUnknownEffect(
          ContextTaskProvisionDeclarationSchema,
          { onExcessProperty: "error" },
        )({
          schemaVersion: CONTEXT_TASK_PROVISION_SCHEMA_VERSION,
          owner: input.owner,
          actor: input.actor,
          rootId: authority.law.rootId,
          taskId: input.taskId,
          spaceId: authority.law.spaceId,
          admissionFingerprint: input.admissionFingerprint,
          taskTenancyDigest: yield* digest(authority.rootOwner),
          membership: authority.membership,
          lawFrontier: authority.law.lawFrontier,
          recoveryAuthority: authority.law.recoveryAuthority,
          consequenceClass: input.consequenceClass,
          issuedAt: authority.at,
          expiresAt,
        })
        const body: Omit<ContextTaskProvision, "witnessDigest"> = {
          declaration,
        }
        return yield* Schema.decodeUnknownEffect(ContextTaskProvisionSchema, {
          onExcessProperty: "error",
        })({ ...body, witnessDigest: yield* digest(body) })
      }),
    )
  return { issue, verify }
})

export class ContextTaskProvisionService extends Context.Service<
  ContextTaskProvisionService,
  Effect.Success<typeof makeContextTaskProvision>
>()("@outer/distro/ContextTaskProvisionService") {}

export const contextTaskProvisionLayer = Layer.effect(
  ContextTaskProvisionService,
  makeContextTaskProvision,
)
