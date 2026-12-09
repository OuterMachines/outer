import { Context, Effect } from "effect"
import type { PluginPinPlace } from "#outer/plugins/runtime-source-schema"

export type PluginScope = {
  readonly spaceId: string | null
  readonly persons: ReadonlyArray<string>
}

export const CurrentPluginScope = Context.Reference<PluginScope | null>(
  "@outer/distro/CurrentPluginScope",
  { defaultValue: () => null },
)

export function withPluginScope(scope: PluginScope | null) {
  return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    scope === null
      ? effect
      : Effect.provideService(effect, CurrentPluginScope, scope)
}

export function applicablePlace(
  places: ReadonlyArray<PluginPinPlace>,
  input: { readonly scope: PluginScope | null; readonly person: string | null },
): PluginPinPlace | null {
  const scope = input.scope
  return (
    (scope === null
      ? undefined
      : places.find((place) => place.spaceId === scope.spaceId)) ??
    places.find((place) => place.account && place.person === input.person) ??
    places.find(
      (place) =>
        place.account &&
        place.person !== null &&
        (scope?.persons.includes(place.person) ?? false),
    ) ??
    null
  )
}

type PinScopeMatch = "space" | "account" | null

function pinScopeMatch(
  places: ReadonlyArray<PluginPinPlace>,
  scope: PluginScope,
): PinScopeMatch {
  if (scope.spaceId !== null)
    return places.some((place) => place.spaceId === scope.spaceId)
      ? "space"
      : null
  return places.some(
    (place) =>
      place.account &&
      place.person !== null &&
      scope.persons.includes(place.person),
  )
    ? "account"
    : null
}

export function selectForScope<A>(
  entries: ReadonlyArray<A>,
  input: {
    readonly scope: PluginScope
    readonly pluginId: (entry: A) => string
    readonly places: (entry: A) => ReadonlyArray<PluginPinPlace>
  },
): ReadonlyArray<A> {
  const chosen = new Map<string, { entry: A; match: PinScopeMatch }>()
  for (const entry of entries) {
    const match = pinScopeMatch(input.places(entry), input.scope)
    if (match === null) continue
    const id = input.pluginId(entry)
    const held = chosen.get(id)
    if (held === undefined || (held.match === "account" && match === "space"))
      chosen.set(id, { entry, match })
  }
  return entries.filter((entry) =>
    [...chosen.values()].some((held) => held.entry === entry),
  )
}

type PinnedSource = {
  readonly pinnedIn?: ReadonlyArray<PluginPinPlace> | undefined
}

export function sourcePinnedInSpace(source: PinnedSource, spaceId: string) {
  return (source.pinnedIn ?? []).some((place) => place.spaceId === spaceId)
}

export function sourceAppliesInSpace(
  source: PinnedSource,
  input: { readonly spaceId: string | null; readonly person: string | null },
) {
  if (source.pinnedIn === undefined) return true
  return source.pinnedIn.some((place) =>
    input.spaceId === null
      ? place.account && place.person === input.person
      : place.spaceId === input.spaceId,
  )
}
