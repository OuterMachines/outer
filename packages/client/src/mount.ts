import type { OuterClientSessionCatalogStore } from "#internal/session-catalog"
import type { OnboardingContinuation } from "#onboarding-continuation"
import type { OnboardingAccountHistory } from "#onboarding-host"
import {
  type Projection,
  ProductReadFamilyCatalog,
  SurfaceCatalog,
  SurfaceRouteAdmissionSchema,
  makeConstellationHost,
} from "@outer/constellation"
import {
  admitAndMountSurface,
  SurfaceRenderer,
} from "@outer/constellation/react-dom"
import { prepareOuterReactDefaultTheme } from "@outer/ui-react"
import { Layer, Option } from "effect"
import { OuterOnboarding, OuterOnboardingSurface } from "#onboarding-surface"
import { OuterClientOnboardingHost } from "#onboarding-host"
import type { OuterClientAppSettings } from "#internal/app-settings"
import type { ConstellationPartitionProducer } from "@outer/constellation"
import type { ReactDomCommandKeymapV1 } from "@outer/constellation/react-dom"
import { Cause, Effect, Exit, Schema, Scope } from "effect"
import { createElement, StrictMode } from "react"
import { createRoot } from "react-dom/client"

import { OuterClientBootstrapRoot } from "#application-root"
import { makeOuterClientApplicationComposition } from "#internal/client-application"
import {
  makeOuterClientApplicationAppearance,
  type OuterClientApplicationAppearanceBinding,
  OuterClientStartupAppearanceProviders,
} from "#internal/application-appearance"
import {
  OuterClientServerReadinessInputSchema,
  OuterClientShellModeSchema,
  decodeOuterClientServerReadinessInput,
  type OuterClientGateState,
  OuterClientGateStateSchema,
  type OuterClientStartFailure,
} from "#internal/client-gate"
import type { OuterClientMountHandle } from "#internal/client-runtime"
import {
  type OuterHostAppearanceEnvironment,
  OuterHostConnectivity,
} from "#host"
import { makeOuterClientConnectionNotice } from "#internal/host-connectivity"
import type { OuterClientLocalStateHost } from "#local-state-host"
import { makeOuterClientRoutePresentation } from "#internal/route-presentation"
import { makeOuterClientRootSurfaceResidence } from "#internal/root-surface-residence"
import {
  type OuterClientSpaceCatalog,
  OuterClientSpaceCatalogSchema,
} from "#internal/client-root-contract"
import * as Crypto from "@outer/utils/crypto"
import * as Base64Url from "effect/encoding/Base64Url"

export type { OuterClientMountHandle } from "#internal/client-runtime"

class OuterClientMountInvariantDefect extends Error {
  readonly _tag = "OuterClientMountInvariantDefect"
}

const decodeShellMode = Schema.decodeUnknownSync(OuterClientShellModeSchema, {
  onExcessProperty: "error",
})

const decodeSpaceCatalog = Schema.decodeUnknownSync(
  OuterClientSpaceCatalogSchema,
  { onExcessProperty: "error" },
)

const preserveFinalizerCause = <A, E>(
  effect: Effect.Effect<A, E>,
): Effect.Effect<A> =>
  effect.pipe(
    Effect.catchCause((cause) =>
      // The enclosing Scope already owns this failure channel. Narrowing the
      // Cause preserves its exact structure instead of nesting it in Die.
      // SAFETY: Scope finalization erases this typed channel, and the original Cause object and tree cross this private owner unchanged.
      // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- Scope finalizers erase the typed channel; the original Cause object and tree must cross unchanged.
      Effect.failCause(cause as Cause.Cause<never>),
    ),
  )

const combineMountFailure = <CleanupError>(
  mountCause: Cause.Cause<never>,
  cleanup: Exit.Exit<void, CleanupError>,
): Effect.Effect<never> =>
  preserveFinalizerCause(
    Effect.failCause(
      Exit.isFailure(cleanup)
        ? Cause.combine(
            mountCause,
            // SAFETY: Mount construction terminalizes cleanup errors as defects while preserving their exact Cause identity and tree.
            // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- Mount construction owns this finalizer boundary and must retain the cleanup Cause object without converting typed errors into defects.
            cleanup.cause as Cause.Cause<never>,
          )
        : mountCause,
    ),
  )

/**
 * The client's sole React DOM host adapter: it owns the root container and
 * mounts one scoped application runtime into a host-provided DOM element. No
 * other client module may touch `react-dom`.
 *
 * Strict Mode must stay the root element of the React DOM root: React only
 * replays the development setup-release-setup lifecycle for root-level
 * Strict Mode trees, so moving it deeper would silently disable that
 * coverage.
 */
const startFailureOf = (
  gate: OuterClientGateState,
  appearance: OuterClientApplicationAppearanceBinding,
): OuterClientStartFailure | undefined => {
  if (gate.phase === "failed")
    return { kind: "gate", stage: gate.failure.stage }
  const snapshot = appearance.projection.getSnapshot()
  return gate.phase === "ready" &&
    snapshot.value._tag === "non-ready" &&
    appearance.resolvePrepared(snapshot) === undefined
    ? { kind: "appearance" }
    : undefined
}

const reportStartFailure = (input: {
  readonly gate: Projection<typeof OuterClientGateStateSchema>
  readonly appearance: OuterClientApplicationAppearanceBinding
  readonly report: (failure: OuterClientStartFailure) => void
}): Effect.Effect<void, never, Scope.Scope> =>
  Effect.gen(function* () {
    let reported = false
    const inspect = () => {
      if (reported) return
      const failure = startFailureOf(
        input.gate.getSnapshot().value,
        input.appearance,
      )
      if (failure === undefined) return
      reported = true
      input.report(failure)
    }
    const unsubscribeGate = input.gate.subscribe(inspect)
    const unsubscribeAppearance = input.appearance.projection.subscribe(inspect)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        unsubscribeGate()
        unsubscribeAppearance()
      }),
    )
    inspect()
  })

export const mountOuterClientApplication = <
  Services,
  PartitionError,
  Requirements,
>(options: {
  readonly container: Element
  readonly onReady?: () => void
  readonly onStartFailure?: (failure: OuterClientStartFailure) => void
  readonly shellMode: Schema.Codec.Encoded<typeof OuterClientShellModeSchema>
  readonly initialServer: Schema.Codec.Encoded<
    typeof OuterClientServerReadinessInputSchema
  >
  readonly partitionProducer: ConstellationPartitionProducer<
    Services,
    PartitionError,
    Requirements
  >
  readonly commandKeymap?: ReactDomCommandKeymapV1
  readonly spaceCatalog?: OuterClientSpaceCatalog
  readonly sessionCatalog?: OuterClientSessionCatalogStore
  readonly onboardingContinuation?: OnboardingContinuation
  readonly onboardingAccountHistory?: OnboardingAccountHistory
  readonly onboardingConversationPreview?: boolean
  readonly gatewayOrigin?: string
}): Effect.Effect<
  OuterClientMountHandle<PartitionError, Requirements>,
  never,
  | Scope.Scope
  | OuterClientLocalStateHost
  | OuterHostAppearanceEnvironment
  | Crypto.Crypto
> =>
  Effect.gen(function* () {
    if (!(options.container instanceof Element)) {
      return yield* Effect.die(
        new OuterClientMountInvariantDefect(
          "The client mount requires a genuine DOM Element container.",
        ),
      )
    }
    const shellMode = decodeShellMode(options.shellMode)
    const initialServer = decodeOuterClientServerReadinessInput(
      options.initialServer,
    )
    const spaceCatalog = decodeSpaceCatalog(options.spaceCatalog ?? [])
    const rootSurfaceResidence = yield* makeOuterClientRootSurfaceResidence
    const connectivity = yield* Effect.serviceOption(OuterHostConnectivity)
    const connectionNotice = Option.isSome(connectivity)
      ? yield* makeOuterClientConnectionNotice(connectivity.value)
      : undefined
    const root = yield* Effect.sync(() => createRoot(options.container))
    const routePresentation = yield* makeOuterClientRoutePresentation()
    const composition = yield* makeOuterClientApplicationComposition({
      shellMode,
      initialServer,
      partitionProducer: options.partitionProducer,
      commandKeymap: options.commandKeymap,
      spaceCatalog,
      sessionCatalog: options.sessionCatalog,
      onboardingContinuation: options.onboardingContinuation,
      onboardingAccountHistory: options.onboardingAccountHistory,
      onboardingConversationPreview: options.onboardingConversationPreview,
      gatewayOrigin: options.gatewayOrigin,
      rootSurfaceResidence,
      routePresentation,
      onReady: options.onReady,
      releasePresentation: Effect.sync(() => root.unmount()).pipe(
        Effect.andThen(routePresentation.release),
      ),
    })
    const rendered = yield* Effect.exit(
      Effect.sync(() =>
        root.render(
          createElement(
            StrictMode,
            null,
            createElement(OuterClientBootstrapRoot, {
              gate: composition.handle.gate,
              appearance: composition.appearance,
              rootSurfaceResidence: rootSurfaceResidence.residence,
              connectionNotice,
            }),
          ),
        ),
      ),
    )
    if (Exit.isFailure(rendered)) {
      const cleanup = yield* Effect.exit(composition.handle.release)
      return yield* combineMountFailure(rendered.cause, cleanup)
    }
    if (options.onStartFailure !== undefined)
      yield* reportStartFailure({
        gate: composition.handle.gate,
        appearance: composition.appearance,
        report: options.onStartFailure,
      })
    return composition.handle
  })

export const mountOuterClientOnboarding = (input: {
  readonly continuation?: OnboardingContinuation
  readonly container: Element
  readonly appSettings: Layer.Layer<OuterClientAppSettings>
}) =>
  Effect.gen(function* () {
    const onboarding = yield* OuterClientOnboardingHost
    const crypto = yield* Crypto.Crypto
    const identity = {
      version: 1 as const,
      namespace: "outer.onboarding",
      encodedKey: Base64Url.encode(yield* crypto.randomBytes(32)),
    }
    const theme = yield* prepareOuterReactDefaultTheme
    const appearance = yield* makeOuterClientApplicationAppearance()
    const initial = { kind: "starting", message: "Starting Outer…" }
    const registration = SurfaceRenderer.register({
      definition: OuterOnboardingSurface,
      key: { renderer: "react-dom", id: "outer.onboarding" },
      detachedResidence: "release-required",
      executable: (props) =>
        createElement(OuterClientStartupAppearanceProviders, {
          fallbackTheme: theme,
          appearance,
          children: createElement(OuterOnboarding, {
            input: props.input,
            continuation: input.continuation,
          }),
        }),
    })
    const host = yield* makeConstellationHost({
      readFamilies: ProductReadFamilyCatalog.make({ definitions: [] }),
      catalog: SurfaceCatalog.make({
        definitions: [OuterOnboardingSurface],
        registrations: [registration],
      }),
      partitionProducer: () =>
        Effect.succeed({
          layer: Layer.merge(
            Layer.succeed(OuterClientOnboardingHost, onboarding),
            input.appSettings,
          ),
          retire: Effect.void,
        }),
    })
    yield* host.replacePartition(identity)
    const binding = yield* admitAndMountSurface({
      host,
      container: input.container,
      route: Schema.decodeUnknownSync(SurfaceRouteAdmissionSchema)({
        partitionIdentity: identity,
        definitionId: OuterOnboardingSurface.id,
        definitionVersion: 1,
        input: { initial },
        occurrenceKey: "AQ",
        rendererKey: { renderer: "react-dom", id: "outer.onboarding" },
        activity: {
          attachment: "attached",
          visibility: "visible",
          focus: "focused",
          application: "foreground",
        },
      }),
    }).pipe(Effect.orDie)
    yield* Effect.addFinalizer(() => binding.release)
  })
