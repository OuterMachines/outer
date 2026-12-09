import { Clock, Effect, Layer, Option, Predicate } from "effect"
import { OuterAppsRepository } from "#outer/apps/repository"
import {
  type LoadedPlugin,
  loadedPluginCopies,
} from "#outer/plugins/loaded-plugins-service"
import {
  type AuthenticatedAppIngressBinding,
  AuthenticatedAppIngressBindingResolver,
} from "#outer/runtime/services/app-ingress-live-admission"
import {
  type StaticTriggerSourceCatalogEntry,
  compileStaticTriggerSourceCatalog,
} from "#outer/spaces/services/trigger-source-catalog"

function managedAppIds(plugin: LoadedPlugin) {
  return (plugin.artifact.contributions.contributes.providers ?? []).flatMap(
    (provider) =>
      (Array.isArray(provider.capabilities) ? provider.capabilities : [])
        .filter(
          (capability) =>
            Predicate.isObject(capability) &&
            Predicate.hasProperty(capability, "type") &&
            capability.type === "managed_app_server",
        )
        .flatMap((capability) =>
          Predicate.hasProperty(capability, "appId") &&
          Predicate.isString(capability.appId)
            ? [capability.appId]
            : [],
        ),
  )
}

export function appPluginSources(appId: string) {
  return Effect.gen(function* () {
    const plugin = (yield* loadedPluginCopies).find((candidate) =>
      managedAppIds(candidate).includes(appId),
    )
    if (plugin === undefined)
      return Option.none<{
        readonly pluginId: string
        readonly sources: ReadonlyArray<StaticTriggerSourceCatalogEntry>
      }>()
    const catalog = yield* compileStaticTriggerSourceCatalog({
      installed: [plugin.artifact],
      installable: [],
      host: [],
    })
    return Option.some({
      pluginId: plugin.pluginId,
      sources: catalog.sources.filter(
        (entry) =>
          entry.publisher.kind === "plugin" &&
          entry.publisher.id === plugin.artifact.manifest.id,
      ),
    })
  })
}

function appSourceBinding(input: {
  readonly connectionRef: string
  readonly appId: string | null
  readonly eventType: string
}) {
  return Effect.gen(function* () {
    if (input.appId === null) return null
    const connection =
      yield* (yield* OuterAppsRepository).getConnectionForGateway(
        input.connectionRef,
      )
    if (
      connection === null ||
      connection.status !== "active" ||
      connection.appId !== input.appId
    )
      return null
    const offered = yield* appPluginSources(input.appId)
    if (Option.isNone(offered)) return null
    const entry = offered.value.sources.find(
      (candidate) => candidate.source.event === input.eventType,
    )
    const published = entry?.publisher.artifactFingerprint
    if (entry === undefined || published === undefined) return null
    const artifactFingerprint = /^[a-f0-9]{64}$/u.test(published)
      ? `sha256:${published}`
      : published
    return {
      expectedAppId: input.appId,
      source: entry.source,
      arrivalContext: {
        authenticated: true,
        ownerPrincipalRef: `principal:person:${connection.personId}`,
        sourceInstanceRef: `app:${input.appId}`,
        connectionRef: input.connectionRef,
        sourceAuthenticationRef: `app-connection:${input.connectionRef}`,
        artifact: {
          publisher: offered.value.pluginId,
          publisherGeneration: 1,
          artifactFingerprint,
        },
        source: {
          bundle: entry.source.bundle,
          event: entry.source.event,
          surfaceFingerprint: entry.surfaceFingerprint,
          payloadSchemaFingerprint: entry.payloadSchemaFingerprint,
        },
        receivedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
        configuration: {
          artifactGeneration: 1,
          runtimeGeneration: 1,
          subscription: { kind: "host" },
        },
        causation: { kind: "external_root", depth: 0 },
      },
      upstream: { mode: "request", guarantee: "ack_after_arrival_commit" },
    } satisfies AuthenticatedAppIngressBinding
  })
}

export const appSourceBindingResolverLayer = Layer.effect(
  AuthenticatedAppIngressBindingResolver,
  Effect.gen(function* () {
    const context =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof appSourceBinding>>
      >()
    return AuthenticatedAppIngressBindingResolver.of({
      resolveBinding: (input) =>
        appSourceBinding(input).pipe(
          Effect.provide(context),
          Effect.mapError((cause) =>
            cause instanceof Error ? cause : new Error(String(cause)),
          ),
        ),
    })
  }),
)
