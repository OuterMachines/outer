import { outerCollectiveMemberships } from "#outer/database/collective-context-schema"
import { managedDestinationDenial } from "@outer/gate/contracts/managed-policy"
import { executionAttempts } from "#outer/execution-core/schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  combineManagedPolicies,
  organizationPolicyBlock,
  summarizeManagedPolicy,
  type EffectiveManagedPolicy,
  type ManagedPolicyDocument,
  type ManagedPolicySource,
  type ManagedPolicyState,
} from "@outer/gate/contracts/managed-policy"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, isNotNull } from "drizzle-orm"
import { Context, Effect, Layer, Schema } from "effect"
import {
  outerCollectiveGateways,
  outerCollectivePolicies,
} from "#outer/database/collective-context-schema"
import { MachineManagedPolicy } from "#outer/managed-policy/machine-policy-module"
import { managedPolicyRevision } from "#outer/managed-policy/policy-revision"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { currentRuntimeExecutableIdentity } from "#outer/runtime-executable/identity"
import { spaceOwnerOf } from "#outer/spaces/space-standing"

export type ResolvedManagedPolicy = {
  readonly policy: EffectiveManagedPolicy | null
  readonly blocked: string | null
}

type HeldCollectivePolicy = {
  readonly document: ManagedPolicyDocument | null
  readonly blocked: string | null
}

type Held = {
  readonly revision: number
  readonly collectives: ReadonlyMap<string, HeldCollectivePolicy>
  readonly owning: ReadonlyArray<string>
  readonly resolved: Map<string, ResolvedManagedPolicy>
}

const parsePolicy = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
)

export class ManagedPolicy extends Context.Service<
  ManagedPolicy,
  {
    readonly forSpaceOwner: (
      owner: OwnerPrincipalRef,
    ) => Effect.Effect<ResolvedManagedPolicy>
    readonly forSpaceId: (
      spaceId: string,
    ) => Effect.Effect<ResolvedManagedPolicy>
    readonly forGateway: Effect.Effect<ResolvedManagedPolicy>
    readonly isOrganizationMember: (personId: string) => Effect.Effect<boolean>
    readonly egressDenial: (input: {
      readonly attemptId: string
      readonly host: string
    }) => Effect.Effect<string | undefined>
    readonly state: Effect.Effect<ManagedPolicyState>
  }
>()("@outer/distro/ManagedPolicy") {}

const NOT_MANAGED: ResolvedManagedPolicy = { policy: null, blocked: null }

export const managedPolicyLayer = Layer.effect(
  ManagedPolicy,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const local = yield* LocalComputerIdentity
    const machine = yield* MachineManagedPolicy
    const machineSources: ReadonlyArray<ManagedPolicySource> =
      machine.policy === null
        ? []
        : [{ layer: "machine", document: machine.policy.document }]
    const outerVersion = currentRuntimeExecutableIdentity().releaseVersion
    let held: Held | undefined

    const spaceOwners = new Map<string, OwnerPrincipalRef>()
    const attemptSpaces = new Map<string, string | null>()
    const MAX_MANAGED_POLICY_CACHE_ENTRIES = 4_096

    const setBounded = <V>(map: Map<string, V>, key: string, value: V) => {
      if (map.has(key)) {
        map.delete(key)
      } else if (map.size >= MAX_MANAGED_POLICY_CACHE_ENTRIES) {
        const oldest = map.keys().next().value
        if (oldest !== undefined) map.delete(oldest)
      }
      map.set(key, value)
    }

    const load = Effect.gen(function* () {
      const revision = managedPolicyRevision(database)
      if (held?.revision === revision) return held
      spaceOwners.clear()
      const rows = yield* database.db
        .select({
          collectiveContextId: outerCollectivePolicies.collectiveContextId,
          policyJson: outerCollectivePolicies.policyJson,
        })
        .from(outerCollectivePolicies)
        .all()
      const computer = (yield* local.current()).computerId
      const owned = yield* database.db
        .select({
          collectiveContextId: outerCollectiveGateways.collectiveContextId,
        })
        .from(outerCollectiveGateways)
        .where(
          and(
            eq(outerCollectiveGateways.computerId, computer),
            isNotNull(outerCollectiveGateways.ownedSince),
          ),
        )
        .all()
      const named = machine.policy?.document.organization.collective
      const fresh: Held = {
        revision,
        collectives: new Map(
          rows.map((row) => [
            row.collectiveContextId,
            organizationPolicyBlock({
              policy: parsePolicy(row.policyJson),
              outerVersion,
            }),
          ]),
        ),
        owning: [
          ...new Set([
            ...owned.map((row) => row.collectiveContextId),
            ...(named === undefined ? [] : [named]),
          ]),
        ],
        resolved: new Map(),
      }
      held = fresh
      return fresh
    }).pipe(Effect.orDie)

    const documentsOf = (
      current: Held,
      collectiveIds: ReadonlyArray<string>,
    ): ReadonlyArray<ManagedPolicySource> =>
      collectiveIds.flatMap((id) => {
        const document = current.collectives.get(id)?.document
        return document === undefined || document === null
          ? []
          : [{ layer: "organization" as const, document }]
      })

    const combined = (sources: ReadonlyArray<ManagedPolicySource>) =>
      sources.length === 0 ? null : combineManagedPolicies(sources)

    const forSpaceOwner = (owner: OwnerPrincipalRef) =>
      Effect.gen(function* () {
        const current = yield* load
        const collective =
          owner.kind === "collective" ? owner.collectiveContextId : null
        const key = collective ?? ""
        const known = current.resolved.get(key)
        if (known !== undefined) return known
        const resolved: ResolvedManagedPolicy = {
          policy: combined([
            ...machineSources,
            ...documentsOf(current, [
              ...new Set([
                ...current.owning,
                ...(collective === null ? [] : [collective]),
              ]),
            ]),
          ]),
          blocked:
            collective === null
              ? null
              : (current.collectives.get(collective)?.blocked ?? null),
        }
        current.resolved.set(key, resolved)
        return resolved
      })

    const forSpaceId = (spaceId: string) =>
      Effect.gen(function* () {
        const current = yield* load
        if (
          machineSources.length === 0 &&
          current.collectives.size === 0 &&
          current.owning.length === 0
        )
          return NOT_MANAGED
        const known = spaceOwners.get(spaceId)
        if (known !== undefined) return yield* forSpaceOwner(known)
        const owner = yield* spaceOwnerOf(database, spaceId).pipe(Effect.orDie)
        if (owner === undefined) return yield* forPersonal
        const ref: OwnerPrincipalRef =
          owner.kind === "collective"
            ? { kind: "collective", collectiveContextId: owner.id }
            : { kind: "context_identity", contextIdentityId: owner.id }
        setBounded(spaceOwners, spaceId, ref)
        return yield* forSpaceOwner(ref)
      })

    const forPersonal = Effect.gen(function* () {
      const current = yield* load
      return {
        policy: combined([
          ...machineSources,
          ...documentsOf(current, current.owning),
        ]),
        blocked: null,
      } satisfies ResolvedManagedPolicy
    })

    const egressSources = (current: Held) =>
      machineSources.some(
        (source) => source.document.limits?.egress !== undefined,
      ) ||
      [...current.collectives.values()].some(
        (entry) => entry.document?.limits?.egress !== undefined,
      )

    const egressDenial = (input: {
      readonly attemptId: string
      readonly host: string
    }) =>
      Effect.gen(function* () {
        if (!egressSources(yield* load)) return undefined
        const known = attemptSpaces.get(input.attemptId)
        const spaceId =
          known !== undefined
            ? known
            : yield* database.db
                .select({ spaceId: taskRows.spaceId })
                .from(executionAttempts)
                .innerJoin(
                  taskRows,
                  eq(taskRows.taskId, executionAttempts.taskId),
                )
                .where(eq(executionAttempts.attemptId, input.attemptId))
                .get()
                .pipe(
                  Effect.map((row) => row?.spaceId ?? null),
                  Effect.orDie,
                )
        setBounded(attemptSpaces, input.attemptId, spaceId)
        const { policy } =
          spaceId === null
            ? {
                policy: yield* forPersonal.pipe(
                  Effect.map((held) => held.policy),
                ),
              }
            : yield* forSpaceId(spaceId)
        return policy === null
          ? undefined
          : managedDestinationDenial(policy, input.host)
      })

    const isOrganizationMember = (personId: string) =>
      Effect.gen(function* () {
        const { owning } = yield* load
        if (owning.length === 0) return false
        const rows = yield* database.db
          .select({
            collectiveContextId: outerCollectiveMemberships.collectiveContextId,
          })
          .from(outerCollectiveMemberships)
          .where(
            and(
              eq(outerCollectiveMemberships.memberContextIdentityId, personId),
              eq(outerCollectiveMemberships.status, "joined"),
            ),
          )
          .all()
          .pipe(Effect.orDie)
        return rows.some((row) => owning.includes(row.collectiveContextId))
      })

    return ManagedPolicy.of({
      forSpaceOwner,
      forSpaceId,
      forGateway: forPersonal,
      isOrganizationMember,
      egressDenial,
      state: Effect.gen(function* () {
        const current = yield* load
        const policy = combined([
          ...machineSources,
          ...documentsOf(current, current.owning),
        ])
        return {
          machine:
            machine.policy === null
              ? null
              : {
                  source: machine.policy.source,
                  fingerprint: machine.policy.fingerprint,
                  organization: machine.policy.document.organization.name,
                },
          summary: policy === null ? null : summarizeManagedPolicy(policy),
          collectives: [...current.collectives].map(([collective, entry]) => ({
            collective,
            organization: entry.document?.organization.name ?? null,
            blocked: entry.blocked,
          })),
        }
      }),
    })
  }),
)
