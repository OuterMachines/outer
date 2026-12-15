import type { ConstellationHost, PartitionIdentity } from "@outer/constellation"
import {
  SurfaceRouteAdmissionSchema,
  type SurfaceRouteAdmission,
} from "@outer/constellation"
import {
  admitAndMountSurface,
  type ReactDomCommittedSurfaceBinding,
  type ReactDomSurfaceBinding,
} from "@outer/constellation/react-dom"
import { createHashHistory } from "@tanstack/react-router"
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
} from "effect"

import { OuterHostApplicationActivity, OuterHostFocus } from "#host"
import type { OuterClientRoutePresentation } from "#internal/route-presentation"
import { OuterComputersSurfaceId } from "#internal/computers-contract"
import { OuterAppSettingsSurfaceId } from "#internal/app-settings-contract"
import { OuterAppearanceSettingsSurfaceId } from "#internal/appearance-settings-contract"
import { OuterPluginsSurfaceId } from "#internal/plugins-contract"
import { OuterSpaceThreadSurfaceId } from "#internal/space-thread-contract"
import { OuterSpaceSettingsSurfaceId } from "#internal/space-settings-navigation"
import {
  RouteOccurrenceInvalid,
  makeRouteOccurrenceLedger,
} from "#internal/route-occurrence-ledger"
import {
  haveEquivalentOuterClientRouteIdentity,
  resolveOuterClientWebDesktopRoute,
} from "#internal/web-desktop-route-contract"
import {
  OuterClientRouteHostFailureSchema,
  type OuterClientRouteHostFailure,
  type OuterClientRouteDirective,
  OuterClientWebDesktopRouteDirectiveSource,
} from "#router-host"
import type {
  OuterRootViewNavigationEvent,
  OuterRootViewNavigationOwner,
} from "#internal/root-view-navigation"

type RouterEvent =
  | OuterRootViewNavigationEvent
  | Readonly<{
      _tag: "history"
      action: "push" | "replace" | "pop"
      pathname: string
      search: string
      href: string
    }>
  | Readonly<{
      _tag: "activity"
      active: boolean
    }>
  | Readonly<{
      _tag: "focus"
      focused: boolean
    }>
  | Readonly<{
      _tag: "directive"
      directive: OuterClientRouteDirective
    }>
  | Readonly<{
      _tag: "failure"
      failure: OuterClientRouteHostFailure | RouteOccurrenceInvalid
    }>
  | Readonly<{
      _tag: "host-generation-suspended"
      generation: number
      completion: Deferred.Deferred<HostGenerationTeardownReceipt>
    }>
  | Readonly<{
      _tag: "host-generation-terminalized"
      receipt: HostGenerationTeardownReceipt
      completion: Deferred.Deferred<Exit.Exit<void>>
    }>
  | Readonly<{ _tag: "outlet-changed" }>
  | Readonly<{
      _tag: "refresh"
      completion?: Deferred.Deferred<Exit.Exit<void>>
    }>

interface HostGenerationTeardownReceipt {
  readonly generation: number
  readonly binding: ReactDomCommittedSurfaceBinding | undefined
  readonly background: ReactDomCommittedSurfaceBinding | undefined
}

export type OuterClientRouteBindingObservation = Readonly<
  Pick<ReactDomSurfaceBinding, "semantics" | "census" | "awaitReleased">
>

interface OuterClientSurfaceRouterAdapter<PartitionError, _Requirements> {
  readonly install: Effect.Effect<
    never,
    PartitionError | OuterClientRouteHostFailure,
    | OuterClientWebDesktopRouteDirectiveSource
    | OuterHostApplicationActivity
    | OuterHostFocus
    | Scope.Scope
  >
  readonly refresh: Effect.Effect<void>
  readonly currentBindingObservation: Effect.Effect<
    Option.Option<OuterClientRouteBindingObservation>
  >
  readonly beginHostGenerationTeardown: Effect.Effect<HostGenerationTeardownReceipt>
  readonly finishHostGenerationTeardown: (
    receipt: HostGenerationTeardownReceipt,
  ) => Effect.Effect<void>
  readonly release: Effect.Effect<void>
}

class OuterClientSurfaceRouterDefect extends Error {
  readonly _tag = "OuterClientSurfaceRouterDefect"
}

const decodeRoute = Schema.decodeUnknownSync(SurfaceRouteAdmissionSchema, {
  onExcessProperty: "error",
})

const samePartition = (
  left: PartitionIdentity,
  right: PartitionIdentity,
): boolean =>
  left.version === right.version &&
  left.namespace === right.namespace &&
  left.encodedKey === right.encodedKey

const isOverlaySurface = (definitionId: string): boolean =>
  definitionId === OuterAppSettingsSurfaceId ||
  definitionId === OuterAppearanceSettingsSurfaceId ||
  definitionId === OuterComputersSurfaceId ||
  definitionId === OuterPluginsSurfaceId ||
  definitionId === OuterSpaceSettingsSurfaceId
const isOverlayPath = (pathname: string): boolean =>
  pathname === "/plugins" ||
  pathname === "/settings" ||
  /^\/spaces\/[^/]+\/settings$/u.test(pathname)

const routeFailure = (
  reason: OuterClientRouteHostFailure["reason"],
): OuterClientRouteHostFailure =>
  Object.freeze({
    version: 1,
    _tag: "route-host-failure",
    reason,
    redacted: true,
  })

const finiteSourceDefect = (source: string): Effect.Effect<never> =>
  Effect.die(
    new OuterClientSurfaceRouterDefect(
      `${source} completed while the Web/Desktop route adapter remained installed.`,
    ),
  )

const parseHashLocation = (location: Pick<Location, "hash">) => {
  const encoded = location.hash.startsWith("#")
    ? location.hash.slice(1)
    : location.hash
  const value = encoded === "" ? "/" : encoded
  const queryIndex = value.indexOf("?")
  return Object.freeze({
    pathname: queryIndex === -1 ? value : value.slice(0, queryIndex),
    search: queryIndex === -1 ? "" : value.slice(queryIndex),
    href: `#${value}`,
  })
}

const decodeRouteHostFailure = Schema.is(OuterClientRouteHostFailureSchema)

const decodeMutationLocation = (
  url: string | URL | null | undefined,
  fallback: Readonly<{ pathname: string; search: string; href: string }>,
) => {
  if (url === undefined || url === null) return fallback
  try {
    return parseHashLocation(new URL(String(url), window.location.href))
  } catch {
    return undefined
  }
}

export const makeOuterClientSurfaceRouterAdapter = <
  PartitionError,
  Requirements,
>(options: {
  readonly host: ConstellationHost<PartitionError, Requirements>
  readonly currentPartitionIdentity: Effect.Effect<
    PartitionIdentity | undefined
  >
  readonly presentation: OuterClientRoutePresentation
  readonly rootViewNavigation: OuterRootViewNavigationOwner
}): Effect.Effect<
  OuterClientSurfaceRouterAdapter<PartitionError, Requirements>
> =>
  Effect.gen(function* () {
    const lifecyclePermit = yield* Semaphore.make(1)
    const releaseRequested = yield* Deferred.make<void>()
    const installationCompletion =
      yield* Deferred.make<
        Exit.Exit<void, PartitionError | OuterClientRouteHostFailure>
      >()
    const cleanupCompletion = yield* Deferred.make<Exit.Exit<void>>()
    let lifecycle: "open" | "starting" | "running" | "closing" | "closed" =
      "open"
    let queue: Queue.Queue<RouterEvent> | undefined
    let acceptingEvents = false
    let currentBinding: ReactDomCommittedSurfaceBinding | undefined
    let currentObservation: OuterClientRouteBindingObservation | undefined
    let bindingPartition: PartitionIdentity | undefined
    let currentRoute: SurfaceRouteAdmission | undefined
    let background:
      | {
          readonly binding: ReactDomCommittedSurfaceBinding
          readonly route: SurfaceRouteAdmission
        }
      | undefined
    let hostGeneration = 0
    let admissionSuspended = false
    let interruptWorkers: Effect.Effect<void> = Effect.void
    let removeHistoryListener: Effect.Effect<void> = Effect.void
    let destroyPhysicalHistory: Effect.Effect<void> = Effect.void
    let shutdownEvents: Effect.Effect<void> = Effect.void
    let cleaned = false

    const awaitRouterEvent = (
      completion: Deferred.Deferred<Exit.Exit<void>>,
    ): Effect.Effect<void> =>
      Effect.raceFirst(
        Deferred.await(completion),
        Deferred.await(installationCompletion).pipe(
          Effect.andThen(Deferred.await(cleanupCompletion)),
        ),
      ).pipe(
        Effect.flatMap((completed) =>
          Exit.isFailure(completed)
            ? Effect.failCause(completed.cause)
            : Effect.void,
        ),
      )

    const refresh = Effect.gen(function* () {
      const events = queue
      if (!acceptingEvents || events === undefined || lifecycle !== "running") {
        return
      }
      const completion = yield* Deferred.make<Exit.Exit<void>>()
      yield* Queue.offer(events, { _tag: "refresh", completion })
      yield* awaitRouterEvent(completion)
    })

    const currentBindingObservation = Effect.sync(() => {
      if (
        lifecycle !== "running" ||
        admissionSuspended ||
        currentBinding === undefined
      ) {
        return Option.none<OuterClientRouteBindingObservation>()
      }
      return Option.fromUndefinedOr(currentObservation)
    })

    const beginHostGenerationTeardown = Effect.gen(function* () {
      admissionSuspended = true
      hostGeneration += 1
      const generation = hostGeneration
      const events = queue
      if (!acceptingEvents || events === undefined || lifecycle !== "running") {
        return Object.freeze({
          generation,
          binding: currentBinding,
          background: background?.binding,
        }) satisfies HostGenerationTeardownReceipt
      }
      const completion = yield* Deferred.make<HostGenerationTeardownReceipt>()
      yield* Queue.offer(events, {
        _tag: "host-generation-suspended",
        generation,
        completion,
      })
      return yield* Effect.raceFirst(
        Deferred.await(completion),
        Deferred.await(installationCompletion).pipe(
          Effect.as(
            Object.freeze({
              generation,
              binding: currentBinding,
              background: background?.binding,
            }) satisfies HostGenerationTeardownReceipt,
          ),
        ),
      )
    })

    const finishHostGenerationTeardown = (
      receipt: HostGenerationTeardownReceipt,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const events = queue
        if (
          !acceptingEvents ||
          events === undefined ||
          lifecycle !== "running"
        ) {
          let released = Exit.void
          if (receipt.binding !== undefined) {
            released = yield* Effect.exit(receipt.binding.awaitReleased)
            if (currentBinding === receipt.binding) {
              currentBinding = undefined
              currentObservation = undefined
              bindingPartition = undefined
            }
          }
          if (receipt.background !== undefined) {
            yield* receipt.background.awaitReleased
            if (background?.binding === receipt.background)
              background = undefined
          }
          currentRoute = undefined
          if (receipt.generation === hostGeneration) {
            admissionSuspended = false
          }
          if (Exit.isFailure(released)) {
            yield* Effect.failCause(released.cause)
          }
          return
        }
        const completion = yield* Deferred.make<Exit.Exit<void>>()
        yield* Queue.offer(events, {
          _tag: "host-generation-terminalized",
          receipt,
          completion,
        })
        yield* awaitRouterEvent(completion)
      })

    const claimInstallation = lifecyclePermit.withPermit(
      Effect.sync(() => {
        if (lifecycle !== "open") {
          throw new OuterClientSurfaceRouterDefect(
            "The Web/Desktop Surface router may be installed only once.",
          )
        }
        lifecycle = "starting"
      }),
    )

    const releaseBindingByProduct = Effect.suspend(() => {
      const binding = currentBinding
      currentBinding = undefined
      currentObservation = undefined
      bindingPartition = undefined
      const retained = background
      background = undefined
      currentRoute = undefined
      return Effect.all([
        binding === undefined ? Effect.void : binding.release,
        retained === undefined ? Effect.void : retained.binding.release,
      ]).pipe(Effect.asVoid)
    })

    const cleanup = Effect.uninterruptible(
      Effect.gen(function* () {
        if (cleaned) return
        cleaned = true
        acceptingEvents = false
        options.rootViewNavigation.invalidate()
        queue = undefined
        const workersExit = yield* Effect.exit(interruptWorkers)
        const listenerExit = yield* Effect.exit(removeHistoryListener)
        const historyExit = yield* Effect.exit(destroyPhysicalHistory)
        const eventsExit = yield* Effect.exit(shutdownEvents)
        const exits = [workersExit, listenerExit, historyExit, eventsExit]
        const causes = exits.filter(Exit.isFailure).map((exit) => exit.cause)
        const [first, ...rest] = causes
        if (first !== undefined) {
          yield* Effect.failCause(
            rest.reduce(
              (combined, cause) => Cause.combine(combined, cause),
              first,
            ),
          )
        }
      }),
    )

    const installBody = Effect.gen(function* () {
      const source = yield* OuterClientWebDesktopRouteDirectiveSource
      const activity = yield* OuterHostApplicationActivity
      const focus = yield* OuterHostFocus
      const events = yield* Queue.unbounded<RouterEvent>()
      queue = events
      acceptingEvents = true
      shutdownEvents = Queue.shutdown(events).pipe(Effect.asVoid)
      const storage = yield* Effect.try({
        try: () => window.sessionStorage,
        catch: () => routeFailure("storage-failed"),
      })
      const ledger = yield* makeRouteOccurrenceLedger({
        history: {
          get state() {
            return window.history.state
          },
          pushState: window.history.pushState.bind(window.history),
          replaceState: window.history.replaceState.bind(window.history),
        },
        storage,
        currentUrl: () => window.location.href,
      }).pipe(
        Effect.catchTag("RouteOccurrenceInvalid", () =>
          options.presentation
            .showShell("invalid-occurrence-state")
            .pipe(Effect.andThen(Effect.never)),
        ),
      )
      let currentPath: Readonly<{
        pathname: string
        search: string
        href: string
      }> = parseHashLocation(window.location)
      let currentOccurrenceSequence = yield* ledger.currentSequence.pipe(
        Effect.catchTag("RouteOccurrenceInvalid", () =>
          options.presentation
            .showShell("invalid-occurrence-state")
            .pipe(Effect.andThen(Effect.never)),
        ),
      )
      let pendingOverlayPath: string | undefined
      let trustedRefusal:
        | Readonly<{
            reason:
              | "malformed-location"
              | "unsupported-address"
              | "retired-address"
            awaitingPairedHistory: boolean
          }>
        | undefined
      const originalPushStateDescriptor = Object.getOwnPropertyDescriptor(
        window.history,
        "pushState",
      )
      const originalReplaceStateDescriptor = Object.getOwnPropertyDescriptor(
        window.history,
        "replaceState",
      )
      const originalPushState = window.history.pushState.bind(window.history)
      const originalReplaceState = window.history.replaceState.bind(
        window.history,
      )
      const restorePushState = (): void => {
        if (originalPushStateDescriptor === undefined) {
          Reflect.deleteProperty(window.history, "pushState")
        } else {
          Object.defineProperty(
            window.history,
            "pushState",
            originalPushStateDescriptor,
          )
        }
      }
      const restoreReplaceState = (): void => {
        if (originalReplaceStateDescriptor === undefined) {
          Reflect.deleteProperty(window.history, "replaceState")
        } else {
          Object.defineProperty(
            window.history,
            "replaceState",
            originalReplaceStateDescriptor,
          )
        }
      }
      let physicalHistoryDestroyed = false
      const guardedPushState: History["pushState"] = (state, unused, url) => {
        try {
          originalPushState(ledger.preparePushState(state), unused, url)
        } catch (error) {
          Queue.offerUnsafe(events, {
            _tag: "failure",
            failure:
              error instanceof RouteOccurrenceInvalid ||
              decodeRouteHostFailure(error)
                ? error
                : routeFailure("history-failed"),
          })
        }
      }
      const guardedReplaceState: History["replaceState"] = (
        state,
        unused,
        url,
      ) => {
        try {
          const livePath = parseHashLocation(window.location)
          const target = decodeMutationLocation(url, livePath)
          const preserve =
            target !== undefined &&
            haveEquivalentOuterClientRouteIdentity(
              resolveOuterClientWebDesktopRoute(livePath),
              resolveOuterClientWebDesktopRoute(target),
            )
          originalReplaceState(
            ledger.prepareReplaceState(
              state,
              url === undefined || url === null || preserve,
            ),
            unused,
            url,
          )
        } catch (error) {
          Queue.offerUnsafe(events, {
            _tag: "failure",
            failure:
              error instanceof RouteOccurrenceInvalid ||
              decodeRouteHostFailure(error)
                ? error
                : routeFailure("history-failed"),
          })
        }
      }
      const browserHistory = yield* Effect.try({
        try: () => {
          window.history.pushState = guardedPushState
          window.history.replaceState = guardedReplaceState
          return createHashHistory({ window })
        },
        catch: () => {
          restorePushState()
          restoreReplaceState()
          return routeFailure("listener-failed")
        },
      })
      destroyPhysicalHistory = Effect.uninterruptible(
        Effect.gen(function* () {
          if (physicalHistoryDestroyed) return
          physicalHistoryDestroyed = true
          const destroyed = yield* Effect.exit(
            Effect.sync(() => browserHistory.destroy()),
          )
          const pushRestored = yield* Effect.exit(Effect.sync(restorePushState))
          const replaceRestored = yield* Effect.exit(
            Effect.sync(restoreReplaceState),
          )
          const causes = [destroyed, pushRestored, replaceRestored]
            .filter(Exit.isFailure)
            .map((exit) => exit.cause)
          const [first, ...rest] = causes
          if (first !== undefined) {
            yield* Effect.failCause(
              rest.reduce(
                (combined, cause) => Cause.combine(combined, cause),
                first,
              ),
            )
          }
        }),
      )
      let active = false
      let focused = false
      let activitySeen = false
      let focusSeen = false
      let lastDirectiveSequence = -1
      const showShell = (
        reason:
          | "destination-not-installed"
          | "malformed-location"
          | "retired-address"
          | "unsupported-address"
          | "invalid-route-input"
          | "invalid-occurrence-state",
      ) =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            const released = yield* Effect.exit(releaseBindingByProduct)
            const presented = yield* Effect.exit(
              options.presentation.showShell(reason),
            )
            if (Exit.isFailure(released)) {
              yield* Effect.failCause(
                Exit.isFailure(presented)
                  ? Cause.combine(released.cause, presented.cause)
                  : released.cause,
              )
            }
            if (Exit.isFailure(presented)) {
              yield* Effect.failCause(presented.cause)
            }
          }),
        )

      const presentCurrentRoute = (occurrenceSequence: number) =>
        Effect.gen(function* () {
          if (!acceptingEvents || admissionSuspended) return
          if (!activitySeen || !focusSeen) return
          if (trustedRefusal !== undefined) {
            yield* showShell(trustedRefusal.reason)
            return
          }
          const resolution = resolveOuterClientWebDesktopRoute(currentPath)
          // The address is published as soon as it resolves, so composition
          // regions such as the sidebar follow it even while the Surface is
          // still being admitted.
          yield* options.presentation.route.publish({
            version: 1,
            pathname: currentPath.pathname,
            search: currentPath.search,
            space:
              resolution._tag === "surface" &&
              (resolution.definitionId === OuterSpaceThreadSurfaceId ||
                resolution.definitionId === OuterSpaceSettingsSurfaceId)
                ? resolution.input.space
                : undefined,
          })
          if (resolution._tag === "redirect") {
            yield* Effect.sync(() =>
              window.history.replaceState(
                window.history.state,
                "",
                `#${resolution.pathname}${resolution.search}`,
              ),
            )
            return
          }
          if (resolution._tag === "shell") {
            yield* showShell(resolution.reason)
            return
          }
          const partition = yield* options.currentPartitionIdentity
          if (partition === undefined) {
            yield* showShell("invalid-route-input")
            return
          }
          const backgroundContainerReceipt =
            options.presentation.currentOutlet()
          if (backgroundContainerReceipt === undefined) return
          const overlay = isOverlaySurface(resolution.definitionId)
          const backgroundSpace =
            resolution.definitionId === OuterSpaceSettingsSurfaceId
              ? resolution.input.space
              : backgroundContainerReceipt.backgroundSpace
          if (
            overlay &&
            background === undefined &&
            (currentRoute === undefined ||
              isOverlaySurface(currentRoute.definitionId)) &&
            backgroundSpace !== undefined
          ) {
            if (pendingOverlayPath === undefined) {
              pendingOverlayPath = `${currentPath.pathname}${currentPath.search}`
              yield* Effect.sync(() =>
                browserHistory.replace(
                  `/spaces/${encodeURIComponent(backgroundSpace)}`,
                ),
              )
            }
            return
          }
          const containerReceipt = overlay
            ? options.presentation.currentOverlayOutlet()
            : backgroundContainerReceipt
          if (containerReceipt === undefined) return
          if (
            background !== undefined &&
            !samePartition(background.route.partitionIdentity, partition)
          ) {
            yield* background.binding.awaitReleased
            background = undefined
          }
          if (
            overlay &&
            currentBinding !== undefined &&
            currentRoute !== undefined &&
            !isOverlaySurface(currentRoute.definitionId)
          ) {
            background = { binding: currentBinding, route: currentRoute }
            currentBinding = undefined
            currentObservation = undefined
            bindingPartition = undefined
          }
          if (!overlay && background !== undefined) {
            if (currentBinding !== undefined) yield* currentBinding.release
            currentBinding = background.binding
            currentRoute = background.route
            bindingPartition = background.route.partitionIdentity
            currentObservation = undefined
            background = undefined
          }
          if (overlay && background !== undefined) {
            const route = decodeRoute({
              ...background.route,
              activity: {
                attachment: "attached",
                visibility: "visible",
                focus: "unfocused",
                application: active ? "foreground" : "background",
              },
            })
            const binding = yield* admitAndMountSurface({
              host: options.host,
              route,
              previous: background.binding,
              container: backgroundContainerReceipt.container,
            }).pipe(Effect.orDie)
            background = { route, binding }
          }
          const attemptedHostGeneration = hostGeneration
          const predecessor =
            currentBinding !== undefined &&
            bindingPartition !== undefined &&
            samePartition(bindingPartition, partition)
              ? currentBinding
              : undefined
          const route = decodeRoute({
            partitionIdentity: partition,
            definitionId: resolution.definitionId,
            definitionVersion: resolution.definitionVersion,
            input: resolution.input,
            occurrenceKey: ledger.occurrenceKey(occurrenceSequence),
            rendererKey: {
              renderer: "react-dom",
              id: resolution.definitionId,
            },
            activity: {
              attachment: "attached",
              visibility: "visible",
              focus: active && focused ? "focused" : "unfocused",
              application: active ? "foreground" : "background",
            },
          })
          currentRoute = route
          const mounted = yield* admitAndMountSurface({
            host: options.host,
            route,
            previous: predecessor,
            container: containerReceipt.container,
          }).pipe(
            Effect.catch((rejection) => {
              if (
                rejection.reason !== "partition-not-current" &&
                rejection.reason !== "previous-not-current"
              ) {
                return Effect.die(rejection)
              }
              const stale = predecessor ?? currentBinding
              if (stale === undefined) return Effect.succeed(undefined)
              return stale.awaitReleased.pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    if (currentBinding === stale) {
                      currentBinding = undefined
                      currentObservation = undefined
                      bindingPartition = undefined
                    }
                  }),
                ),
                Effect.as(undefined),
              )
            }),
          )
          if (mounted === undefined) return
          if (
            !acceptingEvents ||
            admissionSuspended ||
            attemptedHostGeneration !== hostGeneration ||
            !options.presentation.isCurrentContainer(containerReceipt)
          ) {
            currentBinding = mounted
            currentObservation = Object.freeze({
              semantics: Object.freeze({ observe: mounted.semantics.observe }),
              census: mounted.census,
              awaitReleased: mounted.awaitReleased,
            })
            bindingPartition = partition
            return
          }
          const staleBinding =
            predecessor === undefined ? currentBinding : undefined
          if (currentBinding !== mounted || currentObservation === undefined) {
            currentObservation = Object.freeze({
              semantics: Object.freeze({ observe: mounted.semantics.observe }),
              census: mounted.census,
              awaitReleased: mounted.awaitReleased,
            })
          }
          currentBinding = mounted
          bindingPartition = partition
          if (staleBinding !== undefined && staleBinding !== mounted) {
            yield* staleBinding.awaitReleased
          }
          yield* options.presentation.showSurface
        })

      const processHistory = (
        event: Extract<RouterEvent, { _tag: "history" }>,
      ) =>
        Effect.gen(function* () {
          currentPath = Object.freeze({
            pathname: event.pathname,
            search: event.search,
            href: event.href,
          })
          if (
            trustedRefusal !== undefined &&
            trustedRefusal.awaitingPairedHistory &&
            event.action === "pop" &&
            event.pathname === "/address-not-found"
          ) {
            trustedRefusal = Object.freeze({
              reason: trustedRefusal.reason,
              awaitingPairedHistory: false,
            })
            yield* showShell(trustedRefusal.reason)
            return
          }
          trustedRefusal = undefined
          const sequence = yield* ledger.sequenceForNavigation(
            event.action,
            event.href,
          )
          currentOccurrenceSequence = sequence
          yield* presentCurrentRoute(sequence)
          if (
            pendingOverlayPath !== undefined &&
            !isOverlayPath(event.pathname)
          ) {
            const overlayPath = pendingOverlayPath
            pendingOverlayPath = undefined
            yield* Effect.sync(() => browserHistory.push(overlayPath))
          }
        }).pipe(
          Effect.catchTag("RouteOccurrenceInvalid", () =>
            showShell("invalid-occurrence-state"),
          ),
        )

      const refreshCurrentRoute = ledger.currentSequence.pipe(
        Effect.andThen(() => presentCurrentRoute(currentOccurrenceSequence)),
        Effect.catchTag("RouteOccurrenceInvalid", () =>
          showShell("invalid-occurrence-state"),
        ),
      )

      const processDirective = (directive: OuterClientRouteDirective) =>
        Effect.gen(function* () {
          if (directive.sequence <= lastDirectiveSequence) return
          lastDirectiveSequence = directive.sequence
          if (directive.disposition._tag === "refusal") {
            trustedRefusal = Object.freeze({
              reason: directive.disposition.reason,
              awaitingPairedHistory: true,
            })
            yield* showShell(trustedRefusal.reason)
            return
          }
          trustedRefusal = undefined
          const disposition = directive.disposition
          yield* Effect.sync(() =>
            window.history.replaceState(
              window.history.state,
              "",
              `#${disposition.pathname}${disposition.search}`,
            ),
          )
        })

      const worker = Effect.forever(
        Queue.take(events).pipe(
          Effect.flatMap((event) => {
            switch (event._tag) {
              case "overlay-dismiss":
                return Effect.try({
                  try: () => {
                    if (isOverlayPath(currentPath.pathname))
                      browserHistory.back()
                  },
                  catch: () => routeFailure("history-failed"),
                })
              case "root-view-back":
                return Effect.try({
                  try: () => browserHistory.back(),
                  catch: () => routeFailure("history-failed"),
                })
              case "space-open":
                return Effect.try({
                  try: () => {
                    const path = `/spaces/${encodeURIComponent(event.space)}`
                    if (
                      currentPath.pathname === path &&
                      currentPath.search === ""
                    )
                      return
                    if (event.replace) browserHistory.replace(path)
                    else browserHistory.push(path)
                  },
                  catch: () => routeFailure("history-failed"),
                })
              case "route-open":
                return Effect.try({
                  try: () => {
                    const path = `${event.pathname}${event.search}`
                    if (
                      event.replace === true ||
                      (isOverlayPath(currentPath.pathname) &&
                        isOverlayPath(event.pathname))
                    )
                      browserHistory.replace(path)
                    else browserHistory.push(path)
                  },
                  catch: () => routeFailure("history-failed"),
                })
              case "history":
                return processHistory(event)
              case "activity":
                active = event.active
                activitySeen = true
                return refreshCurrentRoute
              case "focus":
                focused = event.focused
                focusSeen = true
                return refreshCurrentRoute
              case "directive":
                return processDirective(event.directive)
              case "failure":
                return event.failure instanceof RouteOccurrenceInvalid
                  ? showShell("invalid-occurrence-state")
                  : Effect.fail(event.failure)
              case "host-generation-suspended":
                return Deferred.succeed(
                  event.completion,
                  Object.freeze({
                    generation: event.generation,
                    binding: currentBinding,
                    background: background?.binding,
                  }),
                ).pipe(Effect.asVoid)
              case "host-generation-terminalized":
                return Effect.exit(
                  Effect.gen(function* () {
                    const binding = currentBinding
                    const exits: Array<Exit.Exit<void>> = []
                    const retained = background
                    if (event.receipt.background !== undefined)
                      exits.push(
                        yield* Effect.exit(
                          event.receipt.background.awaitReleased,
                        ),
                      )
                    if (
                      retained !== undefined &&
                      retained.binding !== event.receipt.background
                    )
                      exits.push(
                        yield* Effect.exit(retained.binding.awaitReleased),
                      )
                    if (background === retained) background = undefined
                    currentRoute = undefined
                    if (event.receipt.binding !== undefined) {
                      exits.push(
                        yield* Effect.exit(event.receipt.binding.awaitReleased),
                      )
                    }
                    if (
                      binding !== undefined &&
                      binding !== event.receipt.binding
                    ) {
                      exits.push(yield* Effect.exit(binding.awaitReleased))
                    }
                    if (
                      currentBinding === event.receipt.binding ||
                      currentBinding === binding
                    ) {
                      currentBinding = undefined
                      currentObservation = undefined
                      bindingPartition = undefined
                    }
                    if (event.receipt.generation === hostGeneration) {
                      admissionSuspended = false
                    }
                    const failures = exits
                      .filter(Exit.isFailure)
                      .map((exit) => exit.cause)
                    const [first, ...rest] = failures
                    if (first !== undefined) {
                      yield* Effect.failCause(
                        rest.reduce(
                          (combined, cause) => Cause.combine(combined, cause),
                          first,
                        ),
                      )
                    }
                  }),
                ).pipe(
                  Effect.tap((exit) =>
                    Deferred.succeed(event.completion, exit),
                  ),
                  Effect.flatMap((exit) =>
                    Exit.isSuccess(exit)
                      ? Effect.void
                      : Effect.failCause(exit.cause),
                  ),
                )
              case "outlet-changed":
                return options.presentation.hasAttachedOutlet()
                  ? refreshCurrentRoute
                  : Effect.void
              case "refresh":
                return Effect.exit(refreshCurrentRoute.pipe(Effect.orDie)).pipe(
                  Effect.tap((exit) =>
                    event.completion === undefined
                      ? Effect.void
                      : Deferred.succeed(event.completion, exit),
                  ),
                  Effect.flatMap((exit) =>
                    Exit.isSuccess(exit)
                      ? Effect.void
                      : Effect.failCause(exit.cause),
                  ),
                )
              default:
                return Effect.die(
                  new OuterClientSurfaceRouterDefect(
                    "The route adapter received an unknown private event.",
                  ),
                )
            }
          }),
        ),
      )

      const unsubscribe = yield* Effect.try({
        try: () =>
          browserHistory.subscribe(({ location, action }) => {
            if (acceptingEvents) {
              Queue.offerUnsafe(events, {
                _tag: "history",
                action:
                  action.type === "PUSH"
                    ? "push"
                    : action.type === "REPLACE"
                      ? "replace"
                      : "pop",
                pathname: location.pathname,
                search: location.search,
                href: location.href,
              })
            }
          }),
        catch: () => routeFailure("listener-failed"),
      })
      let listenerRemoved = false
      removeHistoryListener = Effect.sync(() => {
        if (listenerRemoved) return
        listenerRemoved = true
        unsubscribe()
      })

      Queue.offerUnsafe(events, {
        _tag: "history",
        action: "pop",
        ...currentPath,
      })

      const activityWorker = activity.changes.pipe(
        Stream.runForEach((value) =>
          Effect.sync(() => {
            Queue.offerUnsafe(events, {
              _tag: "activity",
              active: value.active,
            })
          }),
        ),
        Effect.andThen(finiteSourceDefect("Application activity")),
      )
      const focusWorker = focus.changes.pipe(
        Stream.runForEach((value) =>
          Effect.sync(() => {
            Queue.offerUnsafe(events, { _tag: "focus", focused: value.focused })
          }),
        ),
        Effect.andThen(finiteSourceDefect("Host focus")),
      )
      const directiveWorker =
        source.kind === "web"
          ? Effect.never
          : Effect.gen(function* () {
              const buffered =
                yield* Queue.unbounded<OuterClientRouteDirective>()
              const live = yield* Effect.forkChild(
                source.directives.pipe(
                  Stream.runForEach((directive) =>
                    Queue.offer(buffered, directive),
                  ),
                  Effect.andThen(finiteSourceDefect("Desktop route directive")),
                ),
              )
              yield* source.directivesInstalled.pipe(
                Effect.mapError(() => routeFailure("directive-source-failed")),
              )
              const initial = yield* source.initialDirective.pipe(
                Effect.mapError(() => routeFailure("directive-source-failed")),
              )
              Queue.offerUnsafe(events, {
                _tag: "directive",
                directive: initial,
              })
              let floor = initial.sequence
              const forward = Effect.forever(
                Queue.take(buffered).pipe(
                  Effect.flatMap((directive) => {
                    if (directive.sequence <= floor) return Effect.void
                    floor = directive.sequence
                    return Effect.sync(() => {
                      if (acceptingEvents) {
                        Queue.offerUnsafe(events, {
                          _tag: "directive",
                          directive,
                        })
                      }
                    })
                  }),
                ),
              )
              yield* Effect.raceFirst(Fiber.join(live), forward)
            })
      let outletGeneration = options.presentation.outletGeneration()
      const presentationWorker = Effect.forever(
        Effect.suspend(() =>
          options.presentation.awaitOutletChange(outletGeneration),
        ).pipe(
          Effect.tap((generation) =>
            Effect.sync(() => {
              outletGeneration = generation
              if (acceptingEvents) {
                Queue.offerUnsafe(events, { _tag: "outlet-changed" })
              }
            }),
          ),
        ),
      )

      yield* lifecyclePermit.withPermit(
        Effect.sync(() => {
          if (lifecycle === "starting") lifecycle = "running"
        }),
      )
      const workers = yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const workerScope = yield* Scope.make("parallel")
          const workerFiber = yield* Effect.forkIn(
            Effect.all(
              [
                worker,
                activityWorker,
                focusWorker,
                directiveWorker,
                presentationWorker,
              ],
              { concurrency: "unbounded", discard: true },
            ),
            workerScope,
          )
          interruptWorkers = Scope.close(workerScope, Exit.interrupt())
          options.rootViewNavigation.install(events)
          return workerFiber
        }),
      )
      return yield* Fiber.join(workers)
    })

    const runInstallation = Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const body = yield* Effect.exit(
          restore(
            Effect.raceFirst(
              installBody,
              Deferred.await(releaseRequested).pipe(
                Effect.andThen(Effect.interrupt),
              ),
            ),
          ),
        )
        const cleanedUp = yield* Effect.exit(cleanup)
        Deferred.doneUnsafe(cleanupCompletion, Effect.succeed(cleanedUp))
        if (Exit.isFailure(body)) {
          return yield* Effect.failCause(
            Exit.isFailure(cleanedUp)
              ? Cause.combine(body.cause, cleanedUp.cause)
              : body.cause,
          )
        }
        if (Exit.isFailure(cleanedUp)) {
          return yield* Effect.failCause(cleanedUp.cause)
        }
        return yield* Effect.never
      }),
    )

    const install = Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        yield* claimInstallation
        const completion = yield* Effect.exit(restore(runInstallation))
        yield* lifecyclePermit.withPermit(
          Effect.sync(() => {
            lifecycle = "closed"
            Deferred.doneUnsafe(
              installationCompletion,
              Effect.succeed(completion),
            )
          }),
        )
        return yield* Exit.isSuccess(completion)
          ? Effect.never
          : Effect.failCause(completion.cause)
      }),
    )

    return Object.freeze({
      install,
      refresh,
      currentBindingObservation,
      beginHostGenerationTeardown,
      finishHostGenerationTeardown,
      release: Effect.uninterruptible(
        Effect.gen(function* () {
          const awaitInstallation = yield* lifecyclePermit.withPermit(
            Effect.sync(() => {
              if (lifecycle === "open") {
                lifecycle = "closed"
                options.rootViewNavigation.invalidate()
                return false
              }
              if (lifecycle === "starting" || lifecycle === "running") {
                lifecycle = "closing"
                Deferred.doneUnsafe(releaseRequested, Effect.void)
                return true
              }
              return lifecycle === "closing"
            }),
          )
          if (awaitInstallation) {
            yield* Deferred.await(installationCompletion)
            const cleanedUp = yield* Deferred.await(cleanupCompletion)
            if (Exit.isFailure(cleanedUp)) {
              yield* Effect.failCause(cleanedUp.cause)
            }
          }
        }),
      ),
    })
  })
