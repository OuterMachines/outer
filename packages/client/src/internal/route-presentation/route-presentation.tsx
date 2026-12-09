import {
  type Projection,
  type ProjectionSnapshot,
  useProjection,
} from "@outer/constellation"
import { Deferred, Effect, Schema } from "effect"
import { createContext, type ReactNode, useContext } from "react"

import {
  makeOuterClientRouteProjection,
  type OuterClientRouteProjection,
} from "#internal/route-projection"
import { OuterClientInvalidRouteStateSchema } from "#internal/web-desktop-route-contract"

export type OuterClientRouteShellReason =
  typeof OuterClientInvalidRouteStateSchema.Type.reason

export const OuterClientRouteShellStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  reason: Schema.UndefinedOr(OuterClientInvalidRouteStateSchema.fields.reason),
})

export interface OuterClientRoutePresentation {
  readonly awaitContainer: Effect.Effect<{
    readonly container: HTMLElement
    readonly generation: number
  }>
  readonly isCurrentContainer: (receipt: {
    readonly container: HTMLElement
    readonly generation: number
  }) => boolean
  readonly awaitOutletChange: (afterGeneration: number) => Effect.Effect<number>
  readonly outletGeneration: () => number
  readonly currentOutlet: () =>
    | {
        readonly backgroundSpace?: string
        readonly container: HTMLElement
        readonly generation: number
      }
    | undefined
  readonly currentOverlayOutlet: () =>
    | { readonly container: HTMLElement; readonly generation: number }
    | undefined
  readonly attachOverlay: (container: HTMLElement | null) => void
  readonly hasAttachedOutlet: () => boolean
  readonly showSurface: Effect.Effect<void>
  readonly showShell: (
    reason: OuterClientRouteShellReason,
  ) => Effect.Effect<void>
  readonly release: Effect.Effect<void>
  readonly shell: Projection<typeof OuterClientRouteShellStateSchema>
  /**
   * The current route as a read-only Projection. The router publishes each
   * resolved address into it; composition regions read it.
   */
  readonly route: OuterClientRouteProjection
  readonly attach: (
    container: HTMLElement | null,
    backgroundSpace?: string,
  ) => void
}

const shellSnapshot = (
  version: number,
  reason: OuterClientRouteShellReason | undefined,
): ProjectionSnapshot<typeof OuterClientRouteShellStateSchema> =>
  Object.freeze({ version, value: Object.freeze({ version: 1, reason }) })

const absentShell: Projection<typeof OuterClientRouteShellStateSchema> =
  Object.freeze({
    id: "outer.client.route-shell.absent",
    schema: OuterClientRouteShellStateSchema,
    getSnapshot: () => shellSnapshot(0, undefined),
    subscribe: () => () => {},
  })

const selectShellReason = (
  snapshot: ProjectionSnapshot<typeof OuterClientRouteShellStateSchema>,
): OuterClientRouteShellReason | undefined => snapshot.value.reason

const decodeInvalidRoute = Schema.decodeUnknownSync(
  OuterClientInvalidRouteStateSchema,
  { onExcessProperty: "error" },
)

class OuterClientRoutePresentationDefect extends Error {
  readonly _tag = "OuterClientRoutePresentationDefect"
}

export const makeOuterClientRoutePresentation =
  (): Effect.Effect<OuterClientRoutePresentation> =>
    makeOuterClientRouteProjection().pipe(
      Effect.map((route) => {
        let attached = Deferred.makeUnsafe<{
          readonly container: HTMLElement
          readonly generation: number
        }>()
        let outletChanged = Deferred.makeUnsafe<number>()
        const mountBed = document.createElement("div")
        mountBed.dataset.outerRouteMountBed = ""
        mountBed.hidden = true
        const overlayMountBed = document.createElement("div")
        overlayMountBed.dataset.outerRouteOverlayMountBed = ""
        let overlayOutlet: HTMLElement | undefined
        let outlet: HTMLElement | undefined
        let backgroundSpace: string | undefined
        let mode: "initial" | "surface" | OuterClientRouteShellReason =
          "initial"
        let generation = 0
        let released = false
        let shellState = shellSnapshot(0, undefined)
        const shellListeners = new Set<() => void>()
        const shell: Projection<typeof OuterClientRouteShellStateSchema> =
          Object.freeze({
            id: "outer.client.route-shell",
            schema: OuterClientRouteShellStateSchema,
            getSnapshot: () => shellState,
            subscribe: (listener: () => void) => {
              shellListeners.add(listener)
              return () => {
                shellListeners.delete(listener)
              }
            },
          })

        const advanceGeneration = (): void => {
          generation += 1
          const changed = outletChanged
          outletChanged = Deferred.makeUnsafe()
          Deferred.doneUnsafe(changed, Effect.succeed(generation))
        }

        const current = (): Effect.Effect<{
          readonly container: HTMLElement
          readonly generation: number
        }> =>
          Effect.suspend(() => {
            if (released) {
              return Effect.die(
                new OuterClientRoutePresentationDefect(
                  "The route presentation has already been released.",
                ),
              )
            }
            return outlet === undefined
              ? Deferred.await(attached)
              : Effect.succeed({ container: mountBed, generation })
          })

        const applyMode = (element: HTMLElement): void => {
          mountBed.hidden = mode !== "surface"
          if (mode === "initial" || mode === "surface") {
            Reflect.deleteProperty(element.dataset, "routeState")
          } else {
            element.dataset.routeState = mode
          }
        }

        const enterMode = (next: typeof mode): void => {
          mode = next
          const reason =
            next === "initial" || next === "surface" ? undefined : next
          if (shellState.value.reason !== reason) {
            shellState = shellSnapshot(shellState.version + 1, reason)
            for (const listener of Array.from(shellListeners)) listener()
          }
          if (outlet !== undefined) applyMode(outlet)
        }

        return Object.freeze({
          route,
          shell,
          awaitContainer: current(),
          showSurface: Effect.sync(() => {
            if (released) return
            enterMode("surface")
          }),
          showShell: (reason: OuterClientRouteShellReason) =>
            Effect.sync(() =>
              decodeInvalidRoute({
                version: 1,
                _tag: "invalid-route",
                reason,
                redacted: true,
              }),
            ).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  if (released) return
                  enterMode(reason)
                }),
              ),
            ),
          release: Effect.sync(() => {
            if (released) return
            released = true
            overlayMountBed.remove()
            overlayOutlet = undefined
            mountBed.remove()
            outlet = undefined
            advanceGeneration()
            Deferred.doneUnsafe(
              attached,
              Effect.die(
                new OuterClientRoutePresentationDefect(
                  "The route presentation was released before an outlet attached.",
                ),
              ),
            )
          }),
          attach: (next: HTMLElement | null, space?: string) => {
            backgroundSpace = space
            if (released) return
            if (next === null) {
              if (outlet !== undefined) {
                mountBed.remove()
                outlet = undefined
                advanceGeneration()
                attached = Deferred.makeUnsafe()
              }
              return
            }
            if (outlet === next) return
            outlet = next
            next.append(mountBed)
            advanceGeneration()
            applyMode(next)
            Deferred.doneUnsafe(
              attached,
              Effect.succeed({ container: mountBed, generation }),
            )
          },
          attachOverlay: (next: HTMLElement | null) => {
            if (released || overlayOutlet === (next ?? undefined)) return
            overlayOutlet = next ?? undefined
            if (next === null) overlayMountBed.remove()
            else next.append(overlayMountBed)
            advanceGeneration()
          },
          currentOverlayOutlet: () =>
            released || overlayOutlet === undefined
              ? undefined
              : { container: overlayMountBed, generation },
          isCurrentContainer: (receipt: {
            readonly container: HTMLElement
            readonly generation: number
          }) =>
            !released &&
            ((outlet !== undefined && mountBed === receipt.container) ||
              (overlayOutlet !== undefined &&
                overlayMountBed === receipt.container)) &&
            generation === receipt.generation,
          awaitOutletChange: (afterGeneration: number) =>
            Effect.suspend(() =>
              generation > afterGeneration
                ? Effect.succeed(generation)
                : Deferred.await(outletChanged),
            ),
          outletGeneration: () => generation,
          currentOutlet: () =>
            released || outlet === undefined
              ? undefined
              : { container: mountBed, generation, backgroundSpace },
          hasAttachedOutlet: () => !released && outlet !== undefined,
        })
      }),
    )

const RoutePresentationContext = createContext<
  OuterClientRoutePresentation | undefined
>(undefined)

export function OuterClientRoutePresentationProvider(props: {
  readonly presentation: OuterClientRoutePresentation
  readonly children: ReactNode
}) {
  return (
    <RoutePresentationContext value={props.presentation}>
      {props.children}
    </RoutePresentationContext>
  )
}

export function useOuterClientRouteAddressUnserved(): boolean {
  const presentation = useContext(RoutePresentationContext)
  const reason = useProjection(
    presentation?.shell ?? absentShell,
    selectShellReason,
  )
  return reason === "retired-address" || reason === "unsupported-address"
}

export function OuterClientRoutePresentationOutlet(props: {
  readonly shell: ReactNode
  readonly backgroundSpace?: string
  readonly hidden?: boolean
}) {
  const presentation = useContext(RoutePresentationContext)
  const reason = useProjection(
    presentation?.shell ?? absentShell,
    selectShellReason,
  )
  return (
    <section
      aria-label="Route catalog"
      data-testid="client-route-catalog-shell"
      hidden={props.hidden}
      ref={(element) => presentation?.attach(element, props.backgroundSpace)}
    >
      {reason === undefined ? null : props.shell}
    </section>
  )
}

export function OuterClientRoutePresentationOverlayOutlet({
  label,
}: {
  readonly label: string
}) {
  const presentation = useContext(RoutePresentationContext)
  return <section aria-label={label} ref={presentation?.attachOverlay} />
}
