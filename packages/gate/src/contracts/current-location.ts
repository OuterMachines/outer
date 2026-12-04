import { Option, Schema } from "effect"
import type { AuthoredSubmissionPart } from "@outer/gate/contracts/task"

export const CurrentLocationSchema = Schema.Struct({
  latitude: Schema.Number.check(
    Schema.isFinite(),
    Schema.isBetween({ minimum: -90, maximum: 90 }),
  ),
  longitude: Schema.Number.check(
    Schema.isFinite(),
    Schema.isBetween({ minimum: -180, maximum: 180 }),
  ),
  accuracyMeters: Schema.Number.check(
    Schema.isFinite(),
    Schema.isGreaterThanOrEqualTo(0),
  ),
  capturedAt: Schema.String.check(
    Schema.makeFilter((value) =>
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString() === value
        ? undefined
        : "Expected a canonical capture timestamp.",
    ),
  ),
}).annotate({ identifier: "CurrentLocation" })

export type CurrentLocation = typeof CurrentLocationSchema.Type

export const currentLocationCoordinates = (location: CurrentLocation) =>
  `${location.latitude.toFixed(6)}, ${location.longitude.toFixed(6)}`

export const currentLocationMapsUrl = (location: CurrentLocation) =>
  `https://maps.apple.com/?ll=${location.latitude},${location.longitude}&q=Shared%20location`

export const currentLocationText = (location: CurrentLocation) =>
  `Shared current location: ${currentLocationCoordinates(location)} (accuracy ±${Math.ceil(location.accuracyMeters)} m), captured at ${location.capturedAt}. This is a one-time snapshot, not a live location.`

export const currentLocationPart = (
  location: CurrentLocation,
): AuthoredSubmissionPart => ({
  kind: "text",
  text: currentLocationText(location),
  metadata: { currentLocation: location },
})

export const currentLocationFromPart = (part: AuthoredSubmissionPart) =>
  Option.getOrUndefined(
    Schema.decodeUnknownOption(CurrentLocationSchema)(
      part.metadata?.currentLocation,
    ),
  )

export const currentLocationAttachment = (location: CurrentLocation) => ({
  id: `location:${location.capturedAt}:${location.latitude}:${location.longitude}`,
  name: "Current location",
  description: `${currentLocationCoordinates(location)} · ±${Math.ceil(location.accuracyMeters)} m`,
  location,
})
