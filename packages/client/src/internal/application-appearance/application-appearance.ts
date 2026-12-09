import {
  AppSidebarWidthPxSchema,
  DEFAULT_SPACE_SETTINGS_PANEL_WIDTH_PX,
  SpaceSettingsPanelWidthPxSchema,
  BUNDLED_THEME_CATALOG_V2,
  compileThemeProfileV3,
  type ThemeProfile,
  validateThemeSelection,
} from "@outer/design-contract"
import {
  useProjection,
  type Projection,
  type ProjectionSnapshot,
} from "@outer/constellation"
import {
  OuterPresentationPreferencesProvider,
  OuterThemePresentationProvider,
  OuterThemeProvider,
  prepareOuterReactPresentationPreferences,
  prepareOuterReactTheme,
  type PreparedOuterReactPresentationPreferences,
  type PreparedOuterReactTheme,
} from "@outer/ui-react"
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Queue,
  Schema,
  Scope,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect"
import {
  createContext,
  createElement,
  type ReactNode,
  useContext,
  useState,
} from "react"

import {
  OuterHostAppearanceEnvironment,
  OuterHostAppearanceEnvironmentV1Schema,
  type OuterHostAppearanceEnvironmentV1,
} from "#host"
import {
  OuterClientAppearanceReadResultSchema,
  OuterClientLocalStateHost,
  type OuterClientAppearanceCompareAndSet,
  type OuterClientAppearanceDocumentV1,
  type OuterClientLocalStateFailure,
  type OuterClientAppearanceReadResult,
  OuterClientAppearanceDocumentV1Schema,
} from "#local-state-host"
import {
  OuterClientAppearancePreviewLease,
  OuterClientAppearanceSettingsUnavailable,
  type OuterClientAppearanceSettingsOwnerService,
} from "#internal/appearance-settings-owner"
import type { OuterAppearanceSettingsDraftFollowEnvelope } from "#internal/appearance-settings-contract"

const PositiveSafeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)

export const OuterClientApplicationAppearanceStateV1Schema = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("pending"),
    generation: PositiveSafeIntegerSchema,
    predecessor: Schema.Literals(["absent", "retained"]),
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("ready"),
    generation: PositiveSafeIntegerSchema,
    documentRevision: PositiveSafeIntegerSchema,
    effectiveAppearance: Schema.Literals(["light", "dark"]),
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("non-ready"),
    generation: PositiveSafeIntegerSchema,
    reason: Schema.Literals([
      "appearance-absent",
      "appearance-corrupt",
      "system-appearance-unavailable",
      "theme-preparation-failed",
      "presentation-preparation-failed",
    ]),
    predecessor: Schema.Literals(["absent", "retained"]),
    redacted: Schema.Literal(true),
  }),
])
type OuterClientApplicationAppearanceStateV1 = Schema.Schema.Type<
  typeof OuterClientApplicationAppearanceStateV1Schema
>

interface PreparedAppearancePair {
  readonly theme: PreparedOuterReactTheme
  readonly preferences: PreparedOuterReactPresentationPreferences
  readonly appearance: "light" | "dark"
  readonly appSidebarWidthPx: number
  readonly spaceSettingsPanelWidthPx: number
  readonly appSidebarOpen: boolean
  readonly hideSidebar: boolean
  readonly spaceSettingsPanelOpen: boolean
}

type LayoutPreference =
  | "appSidebarOpen"
  | "hideSidebar"
  | "spaceSettingsPanelOpen"

const LayoutOverridesSchema = Schema.Struct({
  appSidebarOpen: Schema.optionalKey(Schema.Boolean),
  hideSidebar: Schema.optionalKey(Schema.Boolean),
  spaceSettingsPanelOpen: Schema.optionalKey(Schema.Boolean),
})

type LayoutOverrides = Readonly<Partial<Record<LayoutPreference, boolean>>>

type LayoutOverridesSnapshot = ProjectionSnapshot<typeof LayoutOverridesSchema>

interface PreparedAppearanceContextValue extends PreparedAppearancePair {
  readonly setAppSidebarWidth: (width: number) => void
  readonly setSpaceSettingsPanelWidth: (width: number) => void
  readonly setAppSidebarOpen: (open: boolean) => void
  readonly setSpaceSettingsPanelOpen: (open: boolean) => void
  readonly toggleAppSidebar: () => void
}

const OuterClientPreparedAppearanceContext =
  createContext<PreparedAppearanceContextValue | null>(null)

export const useOuterClientPreparedAppearance =
  (): PreparedAppearanceContextValue => {
    const prepared = useContext(OuterClientPreparedAppearanceContext)
    if (prepared === null) {
      throw new ApplicationAppearanceInvariantDefect(
        "The Client Surface requires the current prepared appearance owner.",
      )
    }
    return prepared
  }

type AppearanceSnapshot = ProjectionSnapshot<
  typeof OuterClientApplicationAppearanceStateV1Schema
>

export interface OuterClientApplicationAppearanceBinding {
  readonly projection: Projection<
    typeof OuterClientApplicationAppearanceStateV1Schema
  >
  readonly resolvePrepared: (
    snapshot: AppearanceSnapshot,
  ) => PreparedAppearancePair | undefined
  readonly settingsOwner: OuterClientAppearanceSettingsOwnerService
  readonly setAppSidebarWidth: (width: number) => void
  readonly setSpaceSettingsPanelWidth: (width: number) => void
  readonly setAppSidebarOpen: (open: boolean) => void
  readonly setSpaceSettingsPanelOpen: (open: boolean) => void
  /** Flips the persisted open state from the current prepared value. */
  readonly toggleAppSidebar: () => void
  readonly toggleHideSidebar: () => void
  /**
   * The open states a press asked for that the store has not committed yet.
   * The view shows them at once, so a sidebar moves on the press instead of
   * after the write has gone through the local-state host and back.
   */
  readonly layoutOverrides: Projection<typeof LayoutOverridesSchema>
  readonly retire: Effect.Effect<void>
}

const samePreparedAppearance = (
  previous: PreparedAppearanceContextValue,
  next: PreparedAppearanceContextValue,
): boolean => {
  const previousEntries = new Map(Object.entries(previous))
  return Object.entries(next).every(([key, value]) =>
    Object.is(previousEntries.get(key), value),
  )
}

export function OuterClientApplicationAppearanceView(props: {
  readonly appearance: OuterClientApplicationAppearanceBinding
  readonly children: ReactNode
}) {
  const snapshot = useProjection(
    props.appearance.projection,
    (current) => current,
  )
  const layoutOverrides = useProjection(
    props.appearance.layoutOverrides,
    (current) => current.value,
  )
  const prepared = props.appearance.resolvePrepared(snapshot)
  if (prepared === undefined) {
    throw new ApplicationAppearanceInvariantDefect(
      "The Client Surface appearance view requires an authenticated current appearance generation.",
    )
  }
  const shown: PreparedAppearanceContextValue = {
    ...prepared,
    ...layoutOverrides,
    setAppSidebarWidth: props.appearance.setAppSidebarWidth,
    setSpaceSettingsPanelWidth: props.appearance.setSpaceSettingsPanelWidth,
    setAppSidebarOpen: props.appearance.setAppSidebarOpen,
    setSpaceSettingsPanelOpen: props.appearance.setSpaceSettingsPanelOpen,
    toggleAppSidebar: props.appearance.toggleAppSidebar,
  }
  const [held, setHeld] = useState(shown)
  const value = samePreparedAppearance(held, shown) ? held : shown
  if (value !== held) setHeld(value)
  return createElement(
    OuterClientPreparedAppearanceContext,
    { value },
    createElement(OuterThemePresentationProvider, {
      theme: prepared.theme,
      appearance: prepared.appearance,
      children: props.children,
    }),
  )
}

type SourceValueEvent =
  | {
      readonly _tag: "appearance"
      readonly value: OuterClientAppearanceReadResult
    }
  | {
      readonly _tag: "environment"
      readonly value: OuterHostAppearanceEnvironmentV1
    }

type SourceEvent =
  | SourceValueEvent
  | {
      readonly _tag: "terminal"
      readonly source: "appearance" | "environment"
      readonly cause: Cause.Cause<never>
    }

type CommittedPreference =
  | "appSidebarWidthPx"
  | "spaceSettingsPanelWidthPx"
  | "appSidebarOpen"
  | "hideSidebar"
  | "spaceSettingsPanelOpen"

type AppSidebarWidthCommand =
  | {
      readonly _tag: "commit"
      readonly preference: CommittedPreference
      readonly value: number | boolean
      readonly layoutSequence?: undefined
    }
  | {
      /** An open state the view already shows as an override. */
      readonly _tag: "commit"
      readonly preference: LayoutPreference
      readonly value: boolean
      readonly layoutSequence: number
    }
  | {
      readonly _tag: "close"
    }

class ApplicationAppearanceInvariantDefect extends Error {
  readonly _tag = "ApplicationAppearanceInvariantDefect"
}

class ApplicationAppearanceProjectionVersionExhausted extends Error {
  readonly _tag = "ApplicationAppearanceProjectionVersionExhausted"
}

const strictDecodeOptions = { onExcessProperty: "error" as const }
const decodeState = Schema.decodeUnknownSync(
  OuterClientApplicationAppearanceStateV1Schema,
  strictDecodeOptions,
)
const decodeAppearance = Schema.decodeUnknownSync(
  OuterClientAppearanceReadResultSchema,
  strictDecodeOptions,
)
const encodeAppearanceDocument = Schema.encodeSync(
  OuterClientAppearanceDocumentV1Schema,
)
const decodeEnvironment = Schema.decodeUnknownSync(
  OuterHostAppearanceEnvironmentV1Schema,
  strictDecodeOptions,
)

const sameAppearanceDocument = (
  left: OuterClientAppearanceDocumentV1,
  right: OuterClientAppearanceDocumentV1,
) =>
  JSON.stringify(encodeAppearanceDocument(left)) ===
  JSON.stringify(encodeAppearanceDocument(right))

const frozenSnapshot = (
  version: number,
  value: OuterClientApplicationAppearanceStateV1,
): AppearanceSnapshot => Object.freeze({ version, value: Object.freeze(value) })

const combineCauses = (
  causes: ReadonlyArray<Cause.Cause<never>>,
): Cause.Cause<never> | undefined =>
  causes.length === 0
    ? undefined
    : causes
        .slice(1)
        .reduce((combined, cause) => Cause.combine(combined, cause), causes[0]!)

const withoutOrdinaryStopReasons = <E>(
  cause: Cause.Cause<E>,
): Cause.Cause<E> | undefined => {
  const reasons = cause.reasons.filter(
    (reason) =>
      !Cause.isInterruptReason(reason) &&
      !(Cause.isFailReason(reason) && Cause.isDone(reason.error)),
  )
  return reasons.length === 0 ? undefined : Cause.fromReasons(reasons)
}

const nonInterruptCauses = (
  exits: ReadonlyArray<Exit.Exit<void>>,
): Array<Cause.Cause<never>> =>
  exits.flatMap((exit) => {
    if (Exit.isSuccess(exit)) return []
    const cause = withoutOrdinaryStopReasons(exit.cause)
    return cause === undefined ? [] : [cause]
  })

const isOrdinarySourceStopCause = (cause: Cause.Cause<never>): boolean =>
  cause.reasons.length > 0 &&
  cause.reasons.every(
    (reason) =>
      Cause.isInterruptReason(reason) ||
      (Cause.isFailReason(reason) && Cause.isDone(reason.error)),
  )

function resolveProfile(
  document: OuterClientAppearanceDocumentV1,
  profileId: string,
): ThemeProfile | undefined {
  const bundled = BUNDLED_THEME_CATALOG_V2.profiles.find(
    (entry) => entry.id === profileId,
  )
  return (
    bundled?.profile ??
    document.themeLibrary.profiles.find((entry) => entry.id === profileId)
      ?.profile
  )
}

type AppearancePreparationFailure = Extract<
  OuterClientApplicationAppearanceStateV1,
  { _tag: "non-ready" }
>["reason"]

const themePreparationFailed = (): AppearancePreparationFailure =>
  "theme-preparation-failed"
const presentationPreparationFailed = (): AppearancePreparationFailure =>
  "presentation-preparation-failed"
const systemAppearanceUnavailable = (): AppearancePreparationFailure =>
  "system-appearance-unavailable"

const prepareAppearancePair = (
  document: OuterClientAppearanceDocumentV1,
  environment: OuterHostAppearanceEnvironmentV1,
): Effect.Effect<PreparedAppearancePair, AppearancePreparationFailure> =>
  Effect.gen(function* () {
    const selection = yield* validateThemeSelection({
      library: document.themeLibrary,
      selection: document.themeSelection,
    }).pipe(Effect.mapError(themePreparationFailed))
    if (
      selection.appearance === "system" &&
      environment.systemAppearance === "unavailable"
    ) {
      return yield* Effect.fail(systemAppearanceUnavailable())
    }
    const effectiveAppearance =
      selection.appearance === "system"
        ? environment.systemAppearance
        : selection.appearance
    if (effectiveAppearance === "unavailable") {
      return yield* Effect.fail(systemAppearanceUnavailable())
    }
    const light = resolveProfile(document, selection.lightProfileId)
    const dark = resolveProfile(document, selection.darkProfileId)
    if (light === undefined || dark === undefined) {
      return yield* Effect.fail(themePreparationFailed())
    }
    const reduceTransparency = resolveTransparency(
      document.presentationPreferences.reduceTransparency,
      environment,
    )
    const compiled = yield* Effect.all({
      light: compileThemeProfileV3(light, {
        version: 1,
        reduceTransparency,
      }),
      dark: compileThemeProfileV3(dark, {
        version: 1,
        reduceTransparency,
      }),
    }).pipe(Effect.mapError(themePreparationFailed))
    const theme = yield* prepareOuterReactTheme(compiled).pipe(
      Effect.mapError(themePreparationFailed),
    )
    const preferences = yield* prepareOuterReactPresentationPreferences({
      preferences: document.presentationPreferences,
      environment: {
        finePointer: environment.finePointer === "fine",
        reducedMotionSystem: environment.reducedMotionSystem,
        reducedMotionHostEnforced: environment.reducedMotionHostEnforced,
        reducedTransparencySystem: environment.reducedTransparencySystem,
        reducedTransparencyHostEnforced:
          environment.reducedTransparencyHostEnforced,
        fontSmoothing: environment.fontSmoothing,
      },
    }).pipe(Effect.mapError(presentationPreparationFailed))
    return Object.freeze({
      theme,
      preferences,
      appearance: effectiveAppearance,
      ...preparedLayout(document),
    })
  })

const preparedLayout = (document: OuterClientAppearanceDocumentV1) => ({
  appSidebarWidthPx: document.presentationPreferences.appSidebarWidthPx,
  spaceSettingsPanelWidthPx:
    document.presentationPreferences.spaceSettingsPanelWidthPx ??
    DEFAULT_SPACE_SETTINGS_PANEL_WIDTH_PX,
  appSidebarOpen: document.presentationPreferences.appSidebarOpen ?? false,
  hideSidebar: document.presentationPreferences.hideSidebar ?? false,
  spaceSettingsPanelOpen:
    document.presentationPreferences.spaceSettingsPanelOpen ?? false,
})

const LAYOUT_PRESENTATION_PREFERENCES: ReadonlySet<string> = new Set([
  "appSidebarWidthPx",
  "spaceSettingsPanelWidthPx",
  "appSidebarOpen",
  "hideSidebar",
  "spaceSettingsPanelOpen",
])

/**
 * Everything a prepared pair's theme and presentation preferences are made
 * from: the document without its revision or its layout preferences, and the
 * environment. Two documents with the same key differ only in how the panels
 * are laid out, so the compiled theme can be kept and the root left alone.
 */
const appearanceVisualKey = (
  document: OuterClientAppearanceDocumentV1,
  environment: OuterHostAppearanceEnvironmentV1,
): string =>
  JSON.stringify([
    Object.entries(document).filter(
      ([key]) => key !== "revision" && key !== "presentationPreferences",
    ),
    Object.entries(document.presentationPreferences).filter(
      ([key]) => !LAYOUT_PRESENTATION_PREFERENCES.has(key),
    ),
    environment,
  ])

function resolveTransparency(
  policy: "system" | "on" | "off",
  environment: OuterHostAppearanceEnvironmentV1,
): boolean {
  if (policy === "on") return true
  if (policy === "off") return environment.reducedTransparencyHostEnforced
  return (
    environment.reducedTransparencyHostEnforced ||
    environment.reducedTransparencySystem !== "not-reduced"
  )
}

const sourceCompletedCause = (
  source: "appearance" | "environment",
): Cause.Cause<never> =>
  Cause.die(
    new ApplicationAppearanceInvariantDefect(
      `The ${source} source completed while its owner was open.`,
    ),
  )

const retainSourceCause = <E>(cause: Cause.Cause<E>): Cause.Cause<never> =>
  // SAFETY: The application owner closes the source's typed channel while retaining its exact Cause tree for terminal cleanup replay.
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- The source error remains in the exact Cause tree while the private owner exposes no typed error channel.
  cause as Cause.Cause<never>

export const makeOuterClientApplicationAppearance = (): Effect.Effect<
  OuterClientApplicationAppearanceBinding,
  never,
  OuterClientLocalStateHost | OuterHostAppearanceEnvironment | Scope.Scope
> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const localState = yield* OuterClientLocalStateHost
      const hostAppearance = yield* OuterHostAppearanceEnvironment
      const parentScope = yield* Effect.scope
      const events = yield* Queue.unbounded<SourceEvent>()
      const appSidebarWidthCommands =
        yield* Queue.unbounded<AppSidebarWidthCommand>()
      const workerScope = yield* Scope.make("sequential")
      const appearanceScope = yield* Scope.make("sequential")
      const environmentScope = yield* Scope.make("sequential")
      const appearanceTerminal = yield* Deferred.make<Cause.Cause<never>>()
      const environmentTerminal = yield* Deferred.make<Cause.Cause<never>>()
      let accepting = true
      let acceptingAppSidebarWidthCommits = true
      let layoutOverrides: LayoutOverrides = Object.freeze({})
      let layoutOverridesSnapshot: LayoutOverridesSnapshot = Object.freeze({
        version: 0,
        value: layoutOverrides,
      })
      let layoutSequence = 0
      const layoutOverrideSequences = new Map<LayoutPreference, number>()
      const layoutListeners = new Set<() => void>()
      const setLayoutOverrides = (next: LayoutOverrides) => {
        layoutOverrides = Object.freeze(next)
        layoutOverridesSnapshot = Object.freeze({
          version: layoutOverridesSnapshot.version + 1,
          value: layoutOverrides,
        })
        for (const listener of Array.from(layoutListeners)) listener()
      }
      // The override stays until the store has published the value it asked
      // for, or a later press for the same preference replaces it.
      const settleLayoutOverride = (
        preference: LayoutPreference,
        sequence: number,
      ) => {
        if (layoutOverrideSequences.get(preference) !== sequence) return
        layoutOverrideSequences.delete(preference)
        setLayoutOverrides(
          Object.fromEntries(
            Object.entries(layoutOverrides).filter(
              ([key]) => key !== preference,
            ),
          ),
        )
      }
      let currentVisualKey: string | undefined
      let retired = false
      let terminalSource: "appearance" | "environment" | undefined

      const forwardSource = <A, E>(options: {
        readonly source: "appearance" | "environment"
        readonly stream: Stream.Stream<A, E>
        readonly event: (value: A) => SourceValueEvent
        readonly scope: Scope.Scope
        readonly terminal: Deferred.Deferred<Cause.Cause<never>>
      }) =>
        Effect.uninterruptibleMask((restoreSource) =>
          restoreSource(
            options.stream.pipe(
              Stream.mapEffect((value) =>
                Queue.offer(events, options.event(value)),
              ),
              Stream.runDrain,
            ),
          ).pipe(
            Effect.exit,
            Effect.flatMap((exit) => {
              const cause = Exit.isFailure(exit)
                ? retainSourceCause(exit.cause)
                : sourceCompletedCause(options.source)
              return Deferred.succeed(options.terminal, cause).pipe(
                Effect.andThen(
                  Queue.offer(events, {
                    _tag: "terminal",
                    source: options.source,
                    cause,
                  }),
                ),
                Effect.asVoid,
              )
            }),
          ),
        ).pipe(Effect.forkIn(options.scope))

      const appearanceFiber = yield* forwardSource({
        source: "appearance",
        stream: localState.appearanceChanges,
        event: (value) => ({ _tag: "appearance", value }),
        scope: appearanceScope,
        terminal: appearanceTerminal,
      })
      const environmentFiber = yield* forwardSource({
        source: "environment",
        stream: hostAppearance.generations,
        event: (value) => ({ _tag: "environment", value }),
        scope: environmentScope,
        terminal: environmentTerminal,
      })

      const stopSources = Effect.gen(function* () {
        yield* Fiber.interrupt(appearanceFiber)
        yield* Fiber.interrupt(environmentFiber)
        const appearanceFiberExit = yield* Fiber.await(appearanceFiber)
        const environmentFiberExit = yield* Fiber.await(environmentFiber)
        const appearanceCause = yield* Deferred.await(appearanceTerminal)
        const environmentCause = yield* Deferred.await(environmentTerminal)
        const retainedAppearanceCause =
          withoutOrdinaryStopReasons(appearanceCause)
        const retainedEnvironmentCause =
          withoutOrdinaryStopReasons(environmentCause)
        return {
          fiberCauses: nonInterruptCauses([
            appearanceFiberExit,
            environmentFiberExit,
          ]),
          terminalCauses: [
            ...(terminalSource === "appearance" ||
            isOrdinarySourceStopCause(appearanceCause) ||
            retainedAppearanceCause === undefined
              ? []
              : [retainedAppearanceCause]),
            ...(terminalSource === "environment" ||
            isOrdinarySourceStopCause(environmentCause) ||
            retainedEnvironmentCause === undefined
              ? []
              : [retainedEnvironmentCause]),
          ],
        }
      })

      const closeConstruction = (bodyCause: Cause.Cause<never>) =>
        Effect.gen(function* () {
          accepting = false
          retired = true
          const worker = yield* Effect.exit(Scope.close(workerScope, Exit.void))
          const sources = yield* stopSources
          const appearance = yield* Effect.exit(
            Scope.close(appearanceScope, Exit.void),
          )
          const environment = yield* Effect.exit(
            Scope.close(environmentScope, Exit.void),
          )
          const cleanupCause = combineCauses([
            ...sources.terminalCauses,
            ...sources.fiberCauses,
            ...nonInterruptCauses([worker, appearance, environment]),
          ])
          return yield* Effect.failCause(
            cleanupCause === undefined
              ? bodyCause
              : Cause.combine(bodyCause, cleanupCause),
          )
        })

      const initialEvents: Array<SourceValueEvent> = []
      let firstAppearanceIndex: number | undefined
      let firstEnvironmentIndex: number | undefined
      const initial = yield* Effect.exit(
        restore(
          Effect.gen(function* () {
            while (
              firstAppearanceIndex === undefined ||
              firstEnvironmentIndex === undefined
            ) {
              const event = yield* Queue.take(events)
              if (event._tag === "terminal") {
                terminalSource = event.source
                return yield* Effect.failCause(event.cause)
              }
              const index = initialEvents.push(event) - 1
              if (
                event._tag === "appearance" &&
                firstAppearanceIndex === undefined
              ) {
                firstAppearanceIndex = index
              }
              if (
                event._tag === "environment" &&
                firstEnvironmentIndex === undefined
              ) {
                firstEnvironmentIndex = index
              }
            }
            return initialEvents
          }),
        ),
      )
      if (Exit.isFailure(initial)) {
        return yield* closeConstruction(initial.cause)
      }

      const firstAppearance = initial.value[firstAppearanceIndex!]
      const firstEnvironment = initial.value[firstEnvironmentIndex!]
      if (
        firstAppearance?._tag !== "appearance" ||
        firstEnvironment?._tag !== "environment"
      ) {
        return yield* closeConstruction(
          Cause.die(
            new ApplicationAppearanceInvariantDefect(
              "The initial appearance generations lost their source identity.",
            ),
          ),
        )
      }

      let generation = 1
      let documentGeneration = 1
      let version = 0
      let currentPair: PreparedAppearancePair | undefined
      const initialSnapshot = frozenSnapshot(
        version,
        decodeState({
          version: 1,
          _tag: "pending",
          generation,
          predecessor: "absent",
        }),
      )
      const snapshots = yield* SubscriptionRef.make(initialSnapshot)
      const custody = new WeakMap<AppearanceSnapshot, PreparedAppearancePair>()
      const genuineSnapshots = new WeakSet<AppearanceSnapshot>()
      genuineSnapshots.add(initialSnapshot)
      const permit = yield* Semaphore.make(1)
      const publicationPermit = yield* Semaphore.make(1)
      interface PreviewLeaseRecord {
        readonly appearanceGeneration: number
        readonly documentGeneration: number
        state: "preparing" | "ready"
        pair: PreparedAppearancePair | undefined
      }
      const previewLeases = new WeakMap<
        OuterClientAppearancePreviewLease,
        PreviewLeaseRecord
      >()
      const activePreviewLeases = new Set<OuterClientAppearancePreviewLease>()
      const previewReleaseSignals = yield* Queue.unbounded<void>()
      const releasePreviewLease = (lease: OuterClientAppearancePreviewLease) =>
        permit.withPermit(
          Effect.sync(() => {
            if (!activePreviewLeases.delete(lease)) return
            previewLeases.delete(lease)
            Queue.offerUnsafe(previewReleaseSignals, undefined)
          }),
        )
      const awaitPreviewLeaseDrain = Effect.gen(function* () {
        while (true) {
          const remaining = yield* permit.withPermit(
            Effect.sync(() => activePreviewLeases.size),
          )
          if (remaining === 0) return
          yield* Queue.take(previewReleaseSignals)
        }
      })
      const listeners = new Map<symbol, () => void>()
      let listenerDepth = 0
      const projection: Projection<
        typeof OuterClientApplicationAppearanceStateV1Schema
      > = Object.freeze({
        id: "outer.client.application-appearance",
        schema: OuterClientApplicationAppearanceStateV1Schema,
        getSnapshot: () => SubscriptionRef.getUnsafe(snapshots),
        subscribe: (listener: () => void) => {
          if (retired) return () => {}
          const registration = Symbol("ApplicationAppearanceSubscription")
          let active = true
          listeners.set(registration, listener)
          return () => {
            if (!active) return
            active = false
            listeners.delete(registration)
          }
        },
      })

      const publish = (
        state: OuterClientApplicationAppearanceStateV1,
        pair: PreparedAppearancePair | undefined,
      ): Effect.Effect<AppearanceSnapshot> =>
        Effect.suspend(() => {
          if (listenerDepth > 0) {
            return Effect.die(
              new ApplicationAppearanceInvariantDefect(
                "The application appearance Projection cannot publish from a listener.",
              ),
            )
          }
          return permit.withPermit(
            Effect.gen(function* () {
              if (retired || !accepting) {
                return yield* Effect.die(
                  new ApplicationAppearanceInvariantDefect(
                    "The application appearance Projection is retired.",
                  ),
                )
              }
              const value = decodeState(state)
              if (version === Number.MAX_SAFE_INTEGER) {
                return yield* Effect.die(
                  new ApplicationAppearanceProjectionVersionExhausted(),
                )
              }
              const nextVersion = version + 1
              const next = frozenSnapshot(nextVersion, value)
              return yield* Effect.uninterruptible(
                Effect.gen(function* () {
                  genuineSnapshots.add(next)
                  if (pair !== undefined) custody.set(next, pair)
                  yield* SubscriptionRef.set(snapshots, next)
                  version = nextVersion
                  let listenerCause: Cause.Cause<never> | undefined
                  for (const [registration, listener] of Array.from(
                    listeners.entries(),
                  )) {
                    if (!listeners.has(registration)) continue
                    const exit = yield* Effect.exit(
                      Effect.sync(() => {
                        listenerDepth += 1
                        try {
                          listener()
                        } finally {
                          listenerDepth -= 1
                        }
                      }),
                    )
                    if (Exit.isFailure(exit)) {
                      listenerCause =
                        listenerCause === undefined
                          ? exit.cause
                          : Cause.combine(listenerCause, exit.cause)
                    }
                  }
                  if (listenerCause !== undefined) {
                    return yield* Effect.failCause(listenerCause)
                  }
                  return next
                }),
              )
            }),
          )
        })

      const predecessor = () =>
        currentPair === undefined ? "absent" : "retained"
      const publishNonReady = (
        reason: Extract<
          OuterClientApplicationAppearanceStateV1,
          { _tag: "non-ready" }
        >["reason"],
      ) =>
        Effect.suspend(() => {
          currentVisualKey = undefined
          return publish(
            {
              version: 1,
              _tag: "non-ready",
              generation,
              reason,
              predecessor: predecessor(),
              redacted: true,
            },
            currentPair,
          )
        })

      // A document that changed only its layout preferences (a sidebar
      // opened, a panel resized) keeps the compiled theme and presentation
      // preferences, so the root is not restyled and nothing waits on a
      // pending generation.
      const layoutOnlyChange = (
        nextAppearanceInput: OuterClientAppearanceReadResult,
        nextEnvironmentInput: OuterHostAppearanceEnvironmentV1,
      ) =>
        Effect.gen(function* () {
          const pair = currentPair
          if (pair === undefined || currentVisualKey === undefined)
            return undefined
          const decoded = yield* Effect.option(
            Effect.try(() => ({
              appearance: decodeAppearance(nextAppearanceInput),
              environment: decodeEnvironment(nextEnvironmentInput),
            })),
          )
          if (
            Option.isNone(decoded) ||
            decoded.value.appearance._tag !== "present"
          )
            return undefined
          const document = decoded.value.appearance.document
          if (
            appearanceVisualKey(document, decoded.value.environment) !==
            currentVisualKey
          )
            return undefined
          return {
            document,
            pair: Object.freeze({ ...pair, ...preparedLayout(document) }),
          }
        })

      const prepare = (
        nextAppearanceInput: OuterClientAppearanceReadResult,
        nextEnvironmentInput: OuterHostAppearanceEnvironmentV1,
      ) =>
        Effect.gen(function* () {
          const layoutOnly = yield* layoutOnlyChange(
            nextAppearanceInput,
            nextEnvironmentInput,
          )
          if (layoutOnly !== undefined) {
            currentPair = layoutOnly.pair
            return yield* publish(
              {
                version: 1,
                _tag: "ready",
                generation,
                documentRevision: layoutOnly.document.revision,
                effectiveAppearance: layoutOnly.pair.appearance,
              },
              layoutOnly.pair,
            )
          }
          yield* publish(
            {
              version: 1,
              _tag: "pending",
              generation,
              predecessor: predecessor(),
            },
            currentPair,
          )
          const nextAppearance = decodeAppearance(nextAppearanceInput)
          const nextEnvironment = decodeEnvironment(nextEnvironmentInput)
          if (nextAppearance._tag === "absent")
            return yield* publishNonReady("appearance-absent")
          if (nextAppearance._tag === "corrupt")
            return yield* publishNonReady("appearance-corrupt")
          const document = nextAppearance.document
          const nextPair = yield* prepareAppearancePair(
            document,
            nextEnvironment,
          ).pipe(
            Effect.catch((reason) =>
              publishNonReady(reason).pipe(Effect.as(undefined)),
            ),
          )
          if (nextPair === undefined) return undefined
          currentPair = nextPair
          currentVisualKey = appearanceVisualKey(document, nextEnvironment)
          return yield* publish(
            {
              version: 1,
              _tag: "ready",
              generation,
              documentRevision: document.revision,
              effectiveAppearance: nextPair.appearance,
            },
            nextPair,
          )
        })

      let appearance = firstAppearance.value
      let environment = firstEnvironment.value
      const preparedInitial = yield* Effect.exit(
        restore(prepare(appearance, environment)),
      )
      if (Exit.isFailure(preparedInitial)) {
        return yield* closeConstruction(preparedInitial.cause)
      }
      for (const [index, event] of initial.value.entries()) {
        if (index === firstAppearanceIndex || index === firstEnvironmentIndex)
          continue
        if (generation === Number.MAX_SAFE_INTEGER) {
          return yield* closeConstruction(
            Cause.die(
              new ApplicationAppearanceInvariantDefect(
                "The application appearance generation is exhausted.",
              ),
            ),
          )
        }
        generation += 1
        if (event._tag === "appearance") appearance = event.value
        if (event._tag === "appearance") documentGeneration += 1
        else environment = event.value
        const replayed = yield* Effect.exit(
          restore(prepare(appearance, environment)),
        )
        if (Exit.isFailure(replayed)) {
          return yield* closeConstruction(replayed.cause)
        }
      }

      const worker = yield* Effect.forever(
        Queue.take(events).pipe(
          Effect.flatMap((event) =>
            Effect.gen(function* () {
              if (event._tag === "terminal") {
                accepting = false
                terminalSource = event.source
                return yield* Effect.failCause(event.cause)
              }
              if (generation === Number.MAX_SAFE_INTEGER) {
                accepting = false
                return yield* Effect.die(
                  new ApplicationAppearanceInvariantDefect(
                    "The application appearance generation is exhausted.",
                  ),
                )
              }
              generation += 1
              if (event._tag === "appearance") {
                appearance = event.value
                documentGeneration += 1
              } else environment = event.value
              yield* prepare(appearance, environment)
              return undefined
            }),
          ),
        ),
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.failCause(retainSourceCause(cause)),
        ),
        Effect.onError(() => Effect.sync(() => (accepting = false))),
        Effect.forkIn(workerScope),
      )

      const compareAndSetAppearance = (
        input: OuterClientAppearanceCompareAndSet,
      ) =>
        publicationPermit.withPermit(
          Effect.uninterruptible(
            Effect.gen(function* () {
              const startingDocumentGeneration = yield* permit.withPermit(
                Effect.sync(() => documentGeneration),
              )
              const publication = yield* Deferred.make<Exit.Exit<void>>()
              let committedDocument: OuterClientAppearanceDocumentV1 | undefined
              const settlePublication = () => {
                if (committedDocument === undefined) return
                const targetDocumentGeneration = startingDocumentGeneration + 1
                if (documentGeneration < targetDocumentGeneration) return
                const snapshot = projection.getSnapshot().value
                if (
                  documentGeneration !== targetDocumentGeneration ||
                  appearance._tag !== "present" ||
                  !sameAppearanceDocument(
                    appearance.document,
                    committedDocument,
                  )
                ) {
                  Deferred.doneUnsafe(
                    publication,
                    Effect.succeed(
                      Exit.failCause(
                        Cause.die(
                          new ApplicationAppearanceInvariantDefect(
                            "The committed appearance source generation lost currentness before publication.",
                          ),
                        ),
                      ),
                    ),
                  )
                  return
                }
                if (snapshot._tag === "pending") return
                const completed =
                  snapshot._tag === "ready" &&
                  snapshot.documentRevision === committedDocument.revision &&
                  currentPair !== undefined
                    ? Exit.void
                    : Exit.failCause(
                        Cause.die(
                          new ApplicationAppearanceInvariantDefect(
                            "The committed appearance source generation did not publish a ready Projection.",
                          ),
                        ),
                      )
                Deferred.doneUnsafe(publication, Effect.succeed(completed))
              }
              return yield* Effect.acquireUseRelease(
                Effect.sync(() => projection.subscribe(settlePublication)),
                () =>
                  Effect.gen(function* () {
                    const committed =
                      yield* localState.compareAndSetAppearance(input)
                    if (committed._tag === "conflict") return committed
                    committedDocument = committed.document
                    settlePublication()
                    const completed = yield* Effect.raceFirst(
                      Deferred.await(publication),
                      Fiber.await(worker).pipe(
                        Effect.map((exit) =>
                          Exit.isFailure(exit)
                            ? Exit.failCause(exit.cause)
                            : Exit.failCause(
                                Cause.die(
                                  new ApplicationAppearanceInvariantDefect(
                                    "The application appearance worker completed during committed publication.",
                                  ),
                                ),
                              ),
                        ),
                      ),
                    )
                    if (Exit.isFailure(completed)) {
                      return yield* Effect.failCause(completed.cause)
                    }
                    return committed
                  }),
                (unsubscribe) => Effect.sync(unsubscribe),
              )
            }),
          ),
        )

      // A conflict means the store moved under us; the next attempt reads the
      // document the projection now holds. Attempts are bounded so a store
      // that keeps conflicting (a seed written in another shape, say) cannot
      // spin the worker and starve every other fiber.
      const MAX_WIDTH_PERSIST_ATTEMPTS = 4
      const persistPreference = (
        preference: CommittedPreference,
        value: number | boolean,
        attempt = 1,
      ): Effect.Effect<void, OuterClientLocalStateFailure> =>
        Effect.gen(function* () {
          const currentDocument = yield* permit.withPermit(
            Effect.suspend(() => {
              const snapshot = projection.getSnapshot().value
              if (
                retired ||
                !accepting ||
                snapshot._tag !== "ready" ||
                appearance._tag !== "present" ||
                currentPair === undefined ||
                snapshot.documentRevision !== appearance.document.revision
              ) {
                return Effect.die(
                  new ApplicationAppearanceInvariantDefect(
                    "A panel width cannot persist without a current appearance document.",
                  ),
                )
              }
              return Effect.succeed(appearance.document)
            }),
          )
          if (currentDocument.presentationPreferences[preference] === value) {
            return
          }
          const result = yield* compareAndSetAppearance({
            version: 1,
            expected: {
              version: 1,
              _tag: "present",
              document: currentDocument,
            },
            next: {
              ...currentDocument,
              revision: currentDocument.revision + 1,
              presentationPreferences: {
                ...currentDocument.presentationPreferences,
                [preference]: value,
              },
            },
          })
          if (result._tag === "conflict") {
            if (attempt >= MAX_WIDTH_PERSIST_ATTEMPTS) {
              yield* Effect.logWarning(
                `The ${preference} preference could not persist after ${attempt} attempts.`,
              )
              return
            }
            yield* Effect.yieldNow
            yield* persistPreference(preference, value, attempt + 1)
          }
        })

      const appSidebarWidthWorker = yield* Effect.gen(function* () {
        while (true) {
          const command = yield* Queue.take(appSidebarWidthCommands)
          if (command._tag === "close") return
          yield* persistPreference(command.preference, command.value)
          if (command.layoutSequence !== undefined) {
            const { preference, layoutSequence: sequence } = command
            yield* Effect.sync(() => settleLayoutOverride(preference, sequence))
          }
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.failCause(retainSourceCause(cause)),
        ),
        Effect.onError(() => Effect.sync(() => (accepting = false))),
        Effect.forkIn(workerScope),
      )

      const retirement = yield* Deferred.make<Exit.Exit<void>>()
      const retirementPermit = yield* Semaphore.make(1)
      let retirementStarted = false
      const retire = Effect.uninterruptible(
        retirementPermit.withPermit(
          Effect.gen(function* () {
            if (retirementStarted) {
              const completed = yield* Deferred.await(retirement)
              return yield* Exit.isSuccess(completed)
                ? Effect.void
                : Effect.failCause(completed.cause)
            }
            retirementStarted = true
            acceptingAppSidebarWidthCommits = false
            Queue.offerUnsafe(appSidebarWidthCommands, { _tag: "close" })
            const appSidebarWidthWorkerExit = yield* Fiber.await(
              appSidebarWidthWorker,
            )
            accepting = false
            retired = true
            yield* Fiber.interrupt(worker)
            const workerExit = yield* Fiber.await(worker)
            yield* awaitPreviewLeaseDrain
            const workerScopeExit = yield* Effect.exit(
              Scope.close(workerScope, Exit.void),
            )
            listeners.clear()
            currentPair = undefined
            const sources = yield* stopSources
            const appearanceExit = yield* Effect.exit(
              Scope.close(appearanceScope, Exit.void),
            )
            const environmentExit = yield* Effect.exit(
              Scope.close(environmentScope, Exit.void),
            )
            const cause = combineCauses([
              ...sources.fiberCauses,
              ...nonInterruptCauses([
                workerExit,
                appSidebarWidthWorkerExit,
                workerScopeExit,
                appearanceExit,
                environmentExit,
              ]),
            ])
            const completeCause = combineCauses([
              ...(cause === undefined ? [] : [cause]),
              ...sources.terminalCauses,
            ])
            const completed =
              completeCause === undefined
                ? Exit.void
                : Exit.failCause(completeCause)
            yield* Deferred.succeed(retirement, completed)
            if (Exit.isFailure(completed)) {
              return yield* Effect.failCause(completed.cause)
            }
            return undefined
          }),
        ),
      )
      yield* Scope.addFinalizer(parentScope, retire)
      const settingsOwner: OuterClientAppearanceSettingsOwnerService =
        Object.freeze({
          current: permit.withPermit(
            Effect.suspend(() => {
              const snapshot = projection.getSnapshot().value
              if (
                retired ||
                !accepting ||
                snapshot._tag !== "ready" ||
                appearance._tag !== "present" ||
                currentPair === undefined ||
                snapshot.documentRevision !== appearance.document.revision
              ) {
                return Effect.fail(
                  new OuterClientAppearanceSettingsUnavailable(),
                )
              }
              return Effect.succeed(
                Object.freeze({
                  version: 1 as const,
                  generation: documentGeneration,
                  document: appearance.document,
                }),
              )
            }),
          ),
          followDraft: Effect.succeed(
            Stream.callback<OuterAppearanceSettingsDraftFollowEnvelope>(
              (queue) =>
                Effect.acquireRelease(
                  publicationPermit.withPermit(
                    Effect.sync(() => {
                      let emittedGeneration = 0
                      let emittedInitial = false
                      const publishCurrent = () => {
                        const snapshot = projection.getSnapshot().value
                        if (
                          retired ||
                          !accepting ||
                          snapshot._tag !== "ready" ||
                          appearance._tag !== "present" ||
                          currentPair === undefined
                        ) {
                          if (!emittedInitial) {
                            Queue.failCauseUnsafe(
                              queue,
                              Cause.die(
                                new OuterClientAppearanceSettingsUnavailable(),
                              ),
                            )
                          }
                          return
                        }
                        if (documentGeneration <= emittedGeneration) return
                        const envelope: OuterAppearanceSettingsDraftFollowEnvelope =
                          emittedInitial
                            ? {
                                version: 1,
                                _tag: "event",
                                event: {
                                  _tag: "source-follow",
                                  baseGeneration: documentGeneration,
                                  document: appearance.document,
                                },
                              }
                            : {
                                version: 1,
                                _tag: "initial",
                                state: {
                                  version: 1,
                                  baseGeneration: documentGeneration,
                                  draftGeneration: 1,
                                  baseDocument: appearance.document,
                                  candidateDocument: appearance.document,
                                  conflicted: false,
                                  selectedProfileId: null,
                                  edits: [],
                                },
                              }
                        emittedGeneration = documentGeneration
                        emittedInitial = true
                        Queue.offerUnsafe(queue, envelope)
                      }
                      const unsubscribe = projection.subscribe(publishCurrent)
                      publishCurrent()
                      return unsubscribe
                    }),
                  ),
                  (unsubscribe) => Effect.sync(unsubscribe),
                ),
            ),
          ),
          acquirePreviewLease: (document: OuterClientAppearanceDocumentV1) =>
            Effect.uninterruptibleMask((restorePreview) =>
              Effect.gen(function* () {
                const leaseScope = yield* Effect.scope
                const lease = new OuterClientAppearancePreviewLease()
                const record = yield* permit.withPermit(
                  Effect.suspend(() => {
                    const snapshot = projection.getSnapshot().value
                    if (
                      retired ||
                      !accepting ||
                      snapshot._tag !== "ready" ||
                      appearance._tag !== "present" ||
                      currentPair === undefined ||
                      snapshot.documentRevision !== appearance.document.revision
                    ) {
                      return Effect.fail(
                        new OuterClientAppearanceSettingsUnavailable(),
                      )
                    }
                    const next: PreviewLeaseRecord = {
                      appearanceGeneration: generation,
                      documentGeneration,
                      state: "preparing",
                      pair: undefined,
                    }
                    previewLeases.set(lease, next)
                    activePreviewLeases.add(lease)
                    return Effect.succeed(next)
                  }),
                )
                yield* Scope.addFinalizer(
                  leaseScope,
                  releasePreviewLease(lease),
                )
                const prepared = yield* restorePreview(
                  prepareAppearancePair(document, environment).pipe(
                    Effect.mapError(
                      () => new OuterClientAppearanceSettingsUnavailable(),
                    ),
                  ),
                ).pipe(Effect.onError(() => releasePreviewLease(lease)))
                const installed = yield* permit.withPermit(
                  Effect.sync(() => {
                    const current = previewLeases.get(lease)
                    const snapshot = projection.getSnapshot().value
                    if (
                      current !== record ||
                      retired ||
                      !accepting ||
                      snapshot._tag !== "ready" ||
                      generation !== record.appearanceGeneration ||
                      documentGeneration !== record.documentGeneration
                    ) {
                      return false
                    }
                    record.pair = prepared
                    record.state = "ready"
                    return true
                  }),
                )
                if (!installed) {
                  yield* releasePreviewLease(lease)
                  return yield* Effect.fail(
                    new OuterClientAppearanceSettingsUnavailable(),
                  )
                }
                return lease
              }),
            ),
          resolvePreviewLease: (lease: OuterClientAppearancePreviewLease) =>
            permit.withPermit(
              Effect.suspend(() => {
                const record = previewLeases.get(lease)
                const snapshot = projection.getSnapshot().value
                if (
                  record === undefined ||
                  record.state !== "ready" ||
                  record.pair === undefined ||
                  retired ||
                  !accepting ||
                  snapshot._tag !== "ready" ||
                  generation !== record.appearanceGeneration ||
                  documentGeneration !== record.documentGeneration
                ) {
                  return Effect.fail(
                    new OuterClientAppearanceSettingsUnavailable(),
                  )
                }
                return Effect.succeed(
                  Object.freeze({
                    theme: record.pair.theme,
                    appearance: record.pair.appearance,
                  }),
                )
              }),
            ),
          allocateThemeProfileId: localState.allocateThemeProfileId,
          compareAndSetAppearance: (
            input: OuterClientAppearanceCompareAndSet,
          ) => compareAndSetAppearance(input),
        })
      const commitPreference =
        <Value extends number | boolean>(
          preference: CommittedPreference,
          schema: Schema.Codec<Value, Value>,
        ) =>
        (value: Value) => {
          const decoded = Schema.decodeUnknownOption(schema)(value)
          if (
            !accepting ||
            !acceptingAppSidebarWidthCommits ||
            Option.isNone(decoded)
          )
            return
          Queue.offerUnsafe(appSidebarWidthCommands, {
            _tag: "commit",
            preference,
            value: decoded.value,
          })
        }
      const commitLayout = (preference: LayoutPreference, value: boolean) => {
        if (!accepting || !acceptingAppSidebarWidthCommits) return
        layoutSequence += 1
        layoutOverrideSequences.set(preference, layoutSequence)
        setLayoutOverrides({ ...layoutOverrides, [preference]: value })
        Queue.offerUnsafe(appSidebarWidthCommands, {
          _tag: "commit",
          preference,
          value,
          layoutSequence,
        })
      }
      // Two quick presses toggle twice: the shown value, override first,
      // stands in for the prepared one until the commit publishes it.
      const toggleLayout = (preference: "appSidebarOpen" | "hideSidebar") => {
        const current = layoutOverrides[preference] ?? currentPair?.[preference]
        if (current === undefined) return
        commitLayout(preference, !current)
      }
      return Object.freeze({
        projection,
        resolvePrepared: (snapshot: AppearanceSnapshot) =>
          !retired && genuineSnapshots.has(snapshot)
            ? custody.get(snapshot)
            : undefined,
        settingsOwner,
        setAppSidebarWidth: commitPreference(
          "appSidebarWidthPx",
          AppSidebarWidthPxSchema,
        ),
        setSpaceSettingsPanelWidth: commitPreference(
          "spaceSettingsPanelWidthPx",
          SpaceSettingsPanelWidthPxSchema,
        ),
        setAppSidebarOpen: (open: boolean) =>
          commitLayout("appSidebarOpen", open),
        toggleAppSidebar: () => toggleLayout("appSidebarOpen"),
        toggleHideSidebar: () => toggleLayout("hideSidebar"),
        setSpaceSettingsPanelOpen: (open: boolean) =>
          commitLayout("spaceSettingsPanelOpen", open),
        layoutOverrides: Object.freeze({
          id: "outer.client.application-appearance.layout-overrides",
          schema: LayoutOverridesSchema,
          getSnapshot: () => layoutOverridesSnapshot,
          subscribe: (listener: () => void) => {
            layoutListeners.add(listener)
            return () => {
              layoutListeners.delete(listener)
            }
          },
        }),
        retire,
      })
    }),
  )

export function OuterClientApplicationAppearanceProviders(props: {
  readonly prepared: PreparedAppearancePair
  readonly children: ReactNode
}) {
  return createElement(OuterThemeProvider, {
    theme: props.prepared.theme,
    appearance: props.prepared.appearance,
    children: createElement(OuterPresentationPreferencesProvider, {
      preferences: props.prepared.preferences,
      children: props.children,
    }),
  })
}

export function OuterClientStartupAppearanceProviders(props: {
  readonly appearance: OuterClientApplicationAppearanceBinding
  readonly fallbackTheme: PreparedOuterReactTheme
  readonly children: ReactNode
}) {
  const snapshot = useProjection(
    props.appearance.projection,
    (current) => current,
  )
  const prepared = props.appearance.resolvePrepared(snapshot)
  return prepared === undefined
    ? createElement(OuterThemeProvider, {
        theme: props.fallbackTheme,
        appearance: "system",
        children: props.children,
      })
    : createElement(OuterClientApplicationAppearanceProviders, {
        prepared,
        children: props.children,
      })
}
