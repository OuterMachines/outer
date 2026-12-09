import { resolveSpaceOwner } from "#outer/spaces/task-space-access"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { OuterUsersRepository } from "#outer/users/repository"
import { OuterMcpRuntime } from "#outer/apps/mcp-runtime"
import { reconcileMcpCallableSnapshots } from "#outer/apps/services/mcp-runtime-preparation"
import { OuterAppToolProviderRegistry } from "#outer/apps/tool-provider-registry"
import {
  SpaceCallableActivationService,
  type SpaceCallableActivationInput,
  type SpaceCallableActivationReport,
  type SpaceCallableActivationServiceApi,
} from "#outer/spaces/callable-activation-service"
import { reconcileUserSpaceCallableInventories } from "#outer/spaces/callable-inventory-reconciliation"
import { reconcileDynamicCallableSnapshots } from "#outer/spaces/dynamic-callable-admission"
import { Context, Effect, Layer, Schema } from "effect"

function recoverPreparedSpaceCallableSources() {
  return Effect.gen(function* () {
    return yield* Effect.forEach(
      yield* (yield* OuterUsersRepository).listActivePersons(),
      (personId) =>
        reconcileUserSpaceCallableInventories({
          personId,
          reason: "callable-source-startup-recovery",
        }).pipe(Effect.map((result) => ({ personId, result }))),
    )
  })
}

function activateSpaceCallableSources(
  activation: SpaceCallableActivationInput,
) {
  return Effect.gen(function* () {
    const input = {
      personId: activation.personId,
      reason: activation.reason,
      spaceSlug: (yield* resolveSpaceOwner(activation.spaceId)).spaceSlug,
    }
    const prepared = yield* reconcileUserSpaceCallableInventories(input)
    const mcp = yield* OuterMcpRuntime
    const snapshots = new Map(
      (yield* mcp.listUserStatuses(input)).map((snapshot) => [
        snapshot.serverId,
        snapshot,
      ]),
    )
    for (const snapshot of yield* mcp.listStatuses({
      personId: input.personId,
      spaceId: activation.spaceId,
    }))
      snapshots.set(snapshot.serverId, snapshot)
    const ready = [...snapshots.values()].flatMap((snapshot) =>
      snapshot.state !== "ready" || snapshot.sourceRevision === undefined
        ? []
        : [
            {
              serverId: snapshot.serverId,
              serverName: snapshot.serverName,
              sourceRevision: snapshot.sourceRevision,
              sourceVersion: snapshot.sourceVersion,
              tools: snapshot.capabilities.tools,
            },
          ],
    )
    const mcpResults = yield* reconcileMcpCallableSnapshots(
      input.personId,
      ready,
      input.spaceSlug,
    )
    const registry = yield* OuterAppToolProviderRegistry
    const apps = (
      registry.listAdministrativeCallables
        ? yield* registry.listAdministrativeCallables(input)
        : []
    ).flatMap((app) =>
      !app.available || app.sourceRevision === undefined
        ? []
        : [{ app, sourceRevision: app.sourceRevision }],
    )
    const appResults = yield* reconcileDynamicCallableSnapshots(
      input.personId,
      apps.map(({ app, sourceRevision }) => ({
        personId: input.personId,
        sourceId: app.sourceId,
        sourceRevision,
        group: "app" as const,
        metadata: {
          displayName: app.sourceName,
          version: app.sourceVersion ?? null,
          packageId: null,
          processorId: null,
          nativeManifestDigest: null,
        },
        eligible: (spaceSlug: string) =>
          Effect.succeed(spaceSlug === input.spaceSlug),
        callables: () =>
          app.tools.flatMap((tool) => (tool.callable ? [tool.callable] : [])),
      })),
    )
    const dynamic: Array<SpaceCallableActivationReport["dynamic"][number]> = [
      ...ready.flatMap((snapshot, index) => {
        const result = mcpResults[index]
        return result === undefined
          ? []
          : [
              {
                source: {
                  group: "mcp" as const,
                  sourceId: snapshot.serverId,
                  revision: snapshot.sourceRevision,
                },
                result,
              },
            ]
      }),
      ...apps.flatMap(({ app, sourceRevision }, index) => {
        const result = appResults[index]
        return result === undefined
          ? []
          : [
              {
                source: {
                  group: "app" as const,
                  sourceId: app.sourceId,
                  revision: sourceRevision,
                },
                result,
              },
            ]
      }),
    ]
    return { prepared, dynamic } satisfies SpaceCallableActivationReport
  })
}

export const spaceCallableActivationServiceLayer = Layer.effect(
  SpaceCallableActivationService,
  Effect.gen(function* () {
    const context = yield* Effect.context<
      | Exclude<
          | Effect.Services<ReturnType<typeof activateSpaceCallableSources>>
          | Effect.Services<
              ReturnType<typeof recoverPreparedSpaceCallableSources>
            >,
          SpaceCallableActivationService
        >
      | ContextIdentityPersistenceRepository
    >()
    const service: SpaceCallableActivationServiceApi = {
      recoverPrepared: () =>
        recoverPreparedSpaceCallableSources().pipe(
          Effect.provideContext(
            Context.add(context, SpaceCallableActivationService, service),
          ),
          Effect.mapError((cause) =>
            Schema.is(Schema.instanceOf(Error))(cause)
              ? cause
              : new Error(String(cause)),
          ),
        ),
      activate: (input) =>
        activateSpaceCallableSources(input).pipe(
          Effect.provideContext(
            Context.add(context, SpaceCallableActivationService, service),
          ),
          Effect.mapError((cause) =>
            Schema.is(Schema.instanceOf(Error))(cause)
              ? cause
              : new Error(String(cause)),
          ),
        ),
    }
    return service
  }),
)
