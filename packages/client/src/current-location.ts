import {
  CurrentLocationSchema,
  type CurrentLocation,
} from "@outer/gate/contracts/current-location"
import { Data, Effect, Fiber, Schema } from "effect"
import {
  installedDesktopShellBridge,
  type DesktopCurrentLocation,
} from "#internal/desktop-shell-bridge"
import { useEffect, useRef, useState } from "react"

export type CurrentLocationCapture = Effect.Effect<CurrentLocation, Error>

export class LocationAccessOff extends Data.TaggedError("LocationAccessOff")<{
  readonly message: string
}> {}

const browserGeolocation: CurrentLocationCapture = Effect.suspend(() => {
  if (!globalThis.isSecureContext)
    return Effect.fail(
      new Error(
        "Location requires a secure connection. Open Outer over HTTPS and try again.",
      ),
    )
  if (!globalThis.navigator?.geolocation)
    return Effect.fail(
      new Error("Current location is unavailable on this device."),
    )
  return Effect.callback<CurrentLocation, Error>((resume) => {
    navigator.geolocation.getCurrentPosition(
      (position) => resume(decodeBrowserPosition(position)),
      (failure) =>
        resume(
          Effect.fail(
            failure.code === 1
              ? new LocationAccessOff({
                  message:
                    "Location access is off. Allow it in your browser or system settings, then try again.",
                })
              : new Error(
                  failure.code === 3
                    ? "Finding your location timed out. Try again."
                    : "Your location could not be found. Check Location Services and try again.",
                ),
          ),
        ),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 },
    )
  })
})

const desktopLocationFailure = (
  status: Exclude<DesktopCurrentLocation["status"], "located" | "unsupported">,
) =>
  status === "denied" || status === "restricted"
    ? new LocationAccessOff({
        message:
          "Location access is off for Outer. Turn it on in Location Services, then try again.",
      })
    : new Error(
        status === "undetermined"
          ? "Allow Outer to use your location when macOS asks, then try again."
          : "Your location could not be found. Check Location Services and try again.",
      )

const desktopCurrentLocation = (
  capture: () => Promise<DesktopCurrentLocation>,
): CurrentLocationCapture =>
  Effect.tryPromise({
    try: capture,
    catch: () =>
      new Error(
        "Your location could not be found. Check Location Services and try again.",
      ),
  }).pipe(
    Effect.flatMap((result) =>
      result.status === "unsupported"
        ? browserGeolocation
        : result.status === "located"
          ? Schema.decodeUnknownEffect(CurrentLocationSchema)({
              latitude: result.latitude,
              longitude: result.longitude,
              accuracyMeters: result.accuracyMeters,
              capturedAt: result.capturedAt,
            }).pipe(
              Effect.mapError(
                () =>
                  new Error(
                    "The device returned an invalid location. Try again.",
                  ),
              ),
            )
          : Effect.fail(desktopLocationFailure(result.status)),
    ),
  )

export const browserCurrentLocation: CurrentLocationCapture = Effect.suspend(
  () => {
    const capture = installedDesktopShellBridge()?.currentLocation
    return capture === undefined
      ? browserGeolocation
      : desktopCurrentLocation(capture)
  },
)

const decodeBrowserPosition = (position: GeolocationPosition) =>
  Effect.gen(function* () {
    const capturedAt = yield* Effect.try({
      try: () => new Date(position.timestamp).toISOString(),
      catch: () =>
        new Error("The device returned an invalid location. Try again."),
    })
    return yield* Schema.decodeUnknownEffect(CurrentLocationSchema)({
      latitude: position.coords.latitude,
      longitude: position.coords.longitude,
      accuracyMeters: position.coords.accuracy,
      capturedAt,
    }).pipe(
      Effect.mapError(
        () => new Error("The device returned an invalid location. Try again."),
      ),
    )
  })

type LocationOperation = { fiber?: Fiber.Fiber<void> }

export function useCurrentLocation(
  capture: CurrentLocationCapture,
  scope: string,
  onCaptured?: (location: CurrentLocation) => void,
) {
  const [state, setState] = useState<{
    readonly scope: string
    readonly location?: CurrentLocation
    readonly pending: boolean
    readonly error?: string
    readonly accessOff?: boolean
  }>({ scope, pending: false })
  const operation = useRef<LocationOperation | undefined>(undefined)
  const cancel = () => {
    const current = operation.current
    if (current === undefined) return
    operation.current = undefined
    if (current.fiber) Effect.runFork(Fiber.interrupt(current.fiber))
    setState({ scope, pending: false })
  }
  const reset = () => {
    cancel()
    setState({ scope, pending: false })
  }
  useEffect(() => cancel, [scope])
  const request = () => {
    if (operation.current) return
    const current: LocationOperation = {}
    operation.current = current
    setState({ scope, pending: true })
    current.fiber = Effect.runFork(
      capture.pipe(
        Effect.timeout("2 minutes"),
        Effect.catchTag("TimeoutError", () =>
          Effect.fail(new Error("Finding your location timed out. Try again.")),
        ),
        Effect.tap((location) =>
          Effect.sync(() => {
            if (operation.current === current) {
              setState({ scope, location, pending: false })
              onCaptured?.(location)
            }
          }),
        ),
        Effect.catch((failure) =>
          Effect.sync(() => {
            if (operation.current === current)
              setState({
                scope,
                error: failure.message,
                accessOff: failure instanceof LocationAccessOff,
                pending: false,
              })
          }),
        ),
        Effect.asVoid,
        Effect.ensuring(
          Effect.sync(() => {
            if (operation.current === current) operation.current = undefined
          }),
        ),
      ),
    )
  }
  return {
    ...(state.scope === scope
      ? state
      : {
          scope,
          pending: false,
          location: undefined,
          error: undefined,
          accessOff: undefined,
        }),
    request,
    reset,
  }
}
