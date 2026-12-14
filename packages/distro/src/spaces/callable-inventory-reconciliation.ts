import { personRef } from "@outer/gate/contracts/context-identity"
import {
  administrativePreparedPluginSourceInventory,
  pluginScopeForSpace,
} from "#outer/plugins/plugin-sources"
import { resolveProjectionRuntime } from "#outer/spaces/services/space-projection-data"
import { spaceOperationContextForPerson } from "#outer/spaces/operation-context"
import { listProcessorsInSources } from "#outer/task/invocation/runtime/processor-discovery"
import { explicitlyActivatedPreparedCallableInventory } from "#outer/spaces/prepared-callable-activation"
import { reconcileIndependentSpaceCallableGenerations } from "#outer/spaces/callable-space-reconciliation"
import { EMPTY_SPACE_CALLABLE_ADMISSION_POLICY } from "@outer/gate/contracts/callable-admission"
import { SpaceRulesSchema } from "@outer/gate"
import { executionSelectionContentDigest } from "@outer/services/effort/execution-selection"
import { Clock, Effect, Ref, Schema } from "effect"
import {
  captureSpaceCallableInventory,
  reconcileSpaceCallableInventory,
} from "#outer/spaces/callable-inventory"
import { canonicalCallableAdmissionAddress } from "#outer/spaces/published-callable-admission"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { SpaceRulesService } from "#outer/spaces/services/space-rules-service"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { DynamicCallableAdmissionCoordinator } from "#outer/spaces/dynamic-callable-admission"
import { SpaceRuntimeContextMap } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"

export function reconcileUserSpaceCallableInventories(input: {
  readonly personId: string
  readonly reason: string
  readonly spaceSlug?: string
}) {
  return Effect.gen(function* () {
    const repository = yield* OuterSpacesRepository
    const rulesService = yield* SpaceRulesService
    const rulesStore = yield* SpaceRulesStore
    const contexts = yield* SpaceRuntimeContextMap
    const coordinator = yield* DynamicCallableAdmissionCoordinator
    const principal = personRef(input.personId)
    const committed = yield* Ref.make(false)
    const spaces = yield* repository.listUserSpaces(principal)
    yield* contexts.invalidate({
      personId: input.personId,
      reason: input.reason,
    })
    return yield* reconcileIndependentSpaceCallableGenerations({
      spaceSlugs: spaces
        .filter(
          (space) =>
            input.spaceSlug === undefined || space.slug === input.spaceSlug,
        )
        .map((space) => space.slug),
      reconcile: (spaceSlug) =>
        Effect.gen(function* () {
          const space = spaces.find((candidate) => candidate.slug === spaceSlug)
          const view =
            space === undefined
              ? null
              : yield* rulesStore.current(space.id).pipe(
                  Effect.catchIf(
                    (cause) => cause.code === "rules_missing",
                    () => Effect.succeed(null),
                  ),
                )
          if (view === null)
            return { status: "inactive" as const, admissionRevision: null }
          const declaration = view.rules
          const runtime = yield* resolveProjectionRuntime(
            spaceOperationContextForPerson(input.personId),
            spaceSlug,
          )
          const sourceInventory =
            yield* administrativePreparedPluginSourceInventory({
              personId: input.personId,
              scope: yield* pluginScopeForSpace({
                personId: input.personId,
                spaceId: view.spaceId,
              }),
            })
          const activePackages = new Set(
            runtime.activePluginRuntimeSources.map((source) => source.pluginId),
          )
          const pluginRuntimeSources = sourceInventory.sources.filter(
            (source) => activePackages.has(source.pluginId),
          )
          const processors = yield* listProcessorsInSources({
            sources: pluginRuntimeSources,
          })
          const policy =
            declaration.policies.callableAdmission ??
            EMPTY_SPACE_CALLABLE_ADMISSION_POLICY
          const inventory = yield* captureSpaceCallableInventory({
            runtimeContext: {
              key: { personId: input.personId },
              space: { space: { slug: spaceSlug } },
              processors,
              pluginRuntimeSources,
            },
            publishedCallables: [],
            policy,
          })
          const activated = explicitlyActivatedPreparedCallableInventory({
            declaration,
            policy,
            inventory,
          })
          const advertised = activated.advertised.map((callable) => ({
            ...callable,
            address: canonicalCallableAdmissionAddress({
              address: callable.address,
              personId: input.personId,
              spaceSlug: spaceSlug,
            }),
          }))
          const pluginsOn = new Set(
            declaration.plugins.map((plugin) => plugin.id),
          )
          const offeredKey = (source: string) =>
            `${input.personId}\u0000${view.spaceId}\u0000${source}`
          const offeredBefore = yield* Ref.get(coordinator.offeredHere)
          const settled = yield* reconcileSpaceCallableInventory({
            sources: activated.sources,
            unread: (source) =>
              pluginsOn.has(source.sourceId) &&
              !activated.sources.some(
                (read) =>
                  read.group === source.group &&
                  read.sourceId === source.sourceId,
              ),
            sourceMetadata: inventory.sourceMetadata,
            offeredBefore: (source) =>
              offeredBefore.get(
                offeredKey(`${source.group}:${source.sourceId}`),
              ),
            policy,
            advertised,
            sourceGroups: ["package", "processor_authored", "processor_native"],
            now: new Date(yield* Clock.currentTimeMillis).toISOString(),
            nextRevision: policy.revision,
          })
          const next = settled.policy
          const remember = Ref.update(
            coordinator.offeredHere,
            (offered) =>
              new Map([
                ...offered,
                ...[...settled.offeredHere].map(
                  ([source, addresses]) =>
                    [offeredKey(source), addresses] as const,
                ),
              ]),
          )
          if (
            (yield* executionSelectionContentDigest(next)) ===
            (yield* executionSelectionContentDigest(policy))
          )
            return yield* remember.pipe(
              Effect.as({
                status: "admitted" as const,
                admissionRevision: policy.revision,
              }),
            )
          const admissionRevision = yield* executionSelectionContentDigest(next)
          const proposedDeclaration = yield* Schema.decodeUnknownEffect(
            SpaceRulesSchema,
            { onExcessProperty: "preserve" },
          )({
            ...view.file,
            policies: {
              ...view.file.policies,
              callableAdmission: {
                ...next,
                revision: admissionRevision,
              },
            },
          })
          yield* Ref.set(committed, true)
          const result = yield* rulesService.commit({
            personId: input.personId,
            spaceId: view.spaceId,
            rules: proposedDeclaration,
            base: { digest: view.revision.digest },
            author: {
              kind: "system",
              reason: `Prepared callable source reconciliation: ${input.reason}`,
            },
            refreshRuntime: false,
            declarationsInBackground: true,
          })
          if (!result.applied)
            return yield* Effect.fail(
              new Error(
                `Prepared callable admission reconciliation was not applied for Space ${spaceSlug}.`,
              ),
            )
          yield* remember
          return { status: "admitted" as const, admissionRevision }
        }),
    }).pipe(
      Effect.ensuring(
        Ref.get(committed).pipe(
          Effect.flatMap((changed) =>
            changed
              ? contexts
                  .invalidate({
                    personId: input.personId,
                    reason: "callable-admission-reconciled",
                  })
                  .pipe(Effect.orDie)
              : Effect.void,
          ),
        ),
      ),
    )
  })
}
