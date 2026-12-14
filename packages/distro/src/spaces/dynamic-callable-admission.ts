import { personRef } from "@outer/gate/contracts/context-identity"
import { reconcileIndependentSpaceCallableGenerations } from "#outer/spaces/callable-space-reconciliation"
import type { CallableSourceMetadata } from "@outer/gate/contracts/callable-admission"
import {
  EMPTY_SPACE_CALLABLE_ADMISSION_POLICY,
  SpaceRulesSchema,
} from "@outer/gate"
import { executionSelectionContentDigest } from "@outer/services/effort/execution-selection"
import type { PublishedCallable } from "@outer/services/tool"
import { Clock, Context, Effect, Layer, Ref, Schema, Semaphore } from "effect"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { SpaceRulesService } from "#outer/spaces/services/space-rules-service"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import {
  advertisePublishedCallable,
  canonicalCallableAdmissionAddress,
} from "#outer/spaces/published-callable-admission"
import {
  reconcileCallableAdmission,
  settleComputerSourceAdmission,
} from "#outer/spaces/callable-admission"
import { SpaceRuntimeContextMap } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"

export class DynamicCallableAdmissionCoordinator extends Context.Service<
  DynamicCallableAdmissionCoordinator,
  {
    readonly lock: Semaphore.Semaphore
    readonly offeredHere: Ref.Ref<ReadonlyMap<string, ReadonlySet<string>>>
  }
>()("outer/DynamicCallableAdmissionCoordinator") {}

export const dynamicCallableAdmissionCoordinatorLayer = Layer.effect(
  DynamicCallableAdmissionCoordinator,
  Effect.all({
    lock: Semaphore.make(1),
    offeredHere: Ref.make<ReadonlyMap<string, ReadonlySet<string>>>(new Map()),
  }),
)

type DynamicCallableSnapshot = {
  readonly personId: string
  readonly sourceId: string
  readonly sourceRevision: string
  readonly metadata: CallableSourceMetadata
  readonly group: "mcp" | "app"
  readonly eligible: (
    spaceSlug: string,
    spaceId: string,
  ) => Effect.Effect<boolean, Error>
  readonly callables: (spaceSlug: string) => ReadonlyArray<PublishedCallable>
}

export function reconcileDynamicCallableSnapshot(
  input: DynamicCallableSnapshot,
) {
  return reconcileDynamicCallableSnapshots(input.personId, [input]).pipe(
    Effect.flatMap((results) =>
      Effect.fromNullishOr(results[0]).pipe(Effect.orDie),
    ),
  )
}

type AdmittedHere = {
  readonly status: "admitted"
  readonly admissionRevision: string
}

export function reconcileDynamicCallableSnapshots(
  personId: string,
  inputs: ReadonlyArray<DynamicCallableSnapshot>,
) {
  return Effect.gen(function* () {
    const coordinator = yield* DynamicCallableAdmissionCoordinator
    const contexts = yield* SpaceRuntimeContextMap
    const committed = yield* Ref.make(false)
    return yield* Semaphore.withPermit(
      coordinator.lock,
      Effect.gen(function* () {
        const repository = yield* OuterSpacesRepository
        const rulesService = yield* SpaceRulesService
        const rulesStore = yield* SpaceRulesStore
        const userSpaces = yield* repository.listUserSpaces(personRef(personId))
        const eligibleSpaces = yield* Effect.forEach(inputs, (input) =>
          Effect.filter(userSpaces, (space) =>
            input.eligible(space.slug, space.id),
          ),
        )
        const reconcileSpace = (space: (typeof userSpaces)[number]) =>
          Effect.gen(function* () {
            const view = yield* rulesStore.current(space.id)
            const sources = inputs.filter((_, index) =>
              (eligibleSpaces[index] ?? []).some(
                (eligible) => eligible.id === space.id,
              ),
            )
            const before =
              view.rules.policies.callableAdmission ??
              EMPTY_SPACE_CALLABLE_ADMISSION_POLICY
            const beforeDigest = yield* executionSelectionContentDigest(before)
            let policy = before
            const offeredNow = new Map<string, ReadonlySet<string>>()
            const now = new Date(yield* Clock.currentTimeMillis).toISOString()
            for (const input of sources) {
              const advertised = yield* Effect.forEach(
                input.callables(space.slug),
                (callable) =>
                  advertisePublishedCallable({
                    callable,
                    personId,
                    spaceSlug: space.slug,
                    packageRevisions: new Map(),
                  }).pipe(
                    Effect.map((entry) => ({
                      ...entry,
                      address: canonicalCallableAdmissionAddress({
                        address: entry.address,
                        personId,
                        spaceSlug: space.slug,
                      }),
                    })),
                  ),
              )
              const source = {
                group: input.group,
                sourceId: input.sourceId,
                revision: input.sourceRevision,
              }
              const { policy: reconciled } = yield* reconcileCallableAdmission({
                policy,
                source,
                advertised,
                sourceMetadata: input.metadata,
                now,
                nextRevision: policy.revision,
              })
              const offeredKey = `${personId}\u0000${view.spaceId}\u0000${input.group}:${input.sourceId}`
              const offeredHere = new Set(
                advertised.map((callable) => callable.address),
              )
              const next = settleComputerSourceAdmission({
                policy,
                reconciled,
                source,
                offeredHere,
                offeredBefore:
                  offeredNow.get(offeredKey) ??
                  (yield* Ref.get(coordinator.offeredHere)).get(offeredKey),
              })
              offeredNow.set(offeredKey, offeredHere)
              if (next !== undefined) policy = next
            }
            const remember = Ref.update(
              coordinator.offeredHere,
              (offered) => new Map([...offered, ...offeredNow]),
            )
            const admissionRevision =
              yield* executionSelectionContentDigest(policy)
            if (admissionRevision === beforeDigest) {
              yield* remember
              return {
                status: "admitted",
                admissionRevision: before.revision,
              } satisfies AdmittedHere
            }
            const proposedDeclaration = yield* Schema.decodeUnknownEffect(
              SpaceRulesSchema,
              { onExcessProperty: "preserve" },
            )({
              ...view.file,
              policies: {
                ...view.file.policies,
                callableAdmission: {
                  ...policy,
                  revision: admissionRevision,
                },
              },
            })
            yield* Ref.set(committed, true)
            const result = yield* rulesService.commit({
              personId,
              spaceId: view.spaceId,
              rules: proposedDeclaration,
              base: { digest: view.revision.digest },
              author: {
                kind: "system",
                reason: `Dynamic callable source reconciliation: ${sources
                  .map((input) => input.sourceId)
                  .join(", ")}`,
              },
              refreshRuntime: false,
            })
            if (!result.applied)
              return yield* Effect.fail(
                new Error(
                  `Dynamic callable admission was not applied for Space ${space.slug}.`,
                ),
              )
            yield* remember
            return {
              status: "admitted",
              admissionRevision,
            } satisfies AdmittedHere
          })
        const spaces = userSpaces.filter((space) =>
          eligibleSpaces.some((eligible) =>
            eligible.some((candidate) => candidate.id === space.id),
          ),
        )
        const outcomes = new Map(
          yield* Effect.forEach(spaces, (space) =>
            reconcileSpace(space).pipe(
              Effect.result,
              Effect.map((outcome) => [space.slug, outcome] as const),
            ),
          ),
        )
        return yield* Effect.forEach(inputs, (_, index) =>
          reconcileIndependentSpaceCallableGenerations({
            spaceSlugs: (eligibleSpaces[index] ?? []).map(
              (space) => space.slug,
            ),
            reconcile: (spaceSlug) =>
              Effect.fromNullishOr(outcomes.get(spaceSlug)).pipe(
                Effect.orDie,
                Effect.flatMap(Effect.fromResult),
              ),
          }),
        )
      }).pipe(
        Effect.ensuring(
          Ref.get(committed).pipe(
            Effect.flatMap((changed) =>
              changed
                ? contexts
                    .invalidate({
                      personId,
                      reason: "dynamic-callable-admission-reconciled",
                    })
                    .pipe(Effect.orDie)
                : Effect.void,
            ),
          ),
        ),
      ),
    )
  })
}
