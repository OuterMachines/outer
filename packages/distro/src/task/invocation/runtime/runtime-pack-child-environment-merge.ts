import {
  decodeRuntimePackChildEnvironmentDeclaration,
  type RuntimePackChildEnvironmentDeclaration,
} from "@outer/process-environment/runtime-pack-child"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { Data, Effect } from "effect"

export class RuntimePackChildEnvironmentConflict extends Data.TaggedError(
  "RuntimePackChildEnvironmentConflict",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

function fixedValueOf(
  fixed: Readonly<Record<string, string>>,
  name: string,
): string | undefined {
  return Object.hasOwn(fixed, name) ? fixed[name] : undefined
}

function settingsBesidesNamesAndFixed(
  declaration: RuntimePackChildEnvironmentDeclaration,
): ReadonlyMap<string, string> {
  return new Map(
    Object.entries(declaration)
      .filter(([setting]) => setting !== "names" && setting !== "fixed")
      .map(([setting, value]) => [setting, canonicalJson({ value })]),
  )
}

function differingSetting(
  existing: RuntimePackChildEnvironmentDeclaration,
  requested: RuntimePackChildEnvironmentDeclaration,
): string | undefined {
  const left = settingsBesidesNamesAndFixed(existing)
  const right = settingsBesidesNamesAndFixed(requested)
  return [...new Set([...left.keys(), ...right.keys()])]
    .sort(compareCanonicalText)
    .find(
      (setting) =>
        (left.get(setting) ?? canonicalJson({})) !==
        (right.get(setting) ?? canonicalJson({})),
    )
}

export function mergeRuntimePackChildEnvironments(input: {
  readonly packId: string
  readonly existing: RuntimePackChildEnvironmentDeclaration | undefined
  readonly requested: RuntimePackChildEnvironmentDeclaration | undefined
}): Effect.Effect<
  RuntimePackChildEnvironmentDeclaration | undefined,
  RuntimePackChildEnvironmentConflict
> {
  return Effect.gen(function* () {
    const { packId, existing, requested } = input
    if (existing === undefined) return requested
    if (
      requested === undefined ||
      canonicalJson(existing) === canonicalJson(requested)
    )
      return existing
    const setting = differingSetting(existing, requested)
    if (setting !== undefined)
      return yield* new RuntimePackChildEnvironmentConflict({
        message: `Runtime pack ${packId} is requested with two different ${setting} settings for its child place.`,
      })
    const existingFixed = existing.fixed ?? {}
    const requestedFixed = requested.fixed ?? {}
    for (const [name, value] of Object.entries(requestedFixed).sort(
      ([left], [right]) => compareCanonicalText(left, right),
    )) {
      const held = fixedValueOf(existingFixed, name)
      if (held !== undefined && held !== value)
        return yield* new RuntimePackChildEnvironmentConflict({
          message: `Runtime pack ${packId} has its child place setting ${name} fixed to two different values, "${held}" and "${value}".`,
        })
    }
    const names = [
      ...new Set([...(existing.names ?? []), ...(requested.names ?? [])]),
    ].sort(compareCanonicalText)
    for (const name of names) {
      const fixedValue =
        fixedValueOf(existingFixed, name) ?? fixedValueOf(requestedFixed, name)
      if (fixedValue !== undefined)
        return yield* new RuntimePackChildEnvironmentConflict({
          message: `Runtime pack ${packId} has its child place setting ${name} fixed to "${fixedValue}" by one request and passed through by another.`,
        })
    }
    const fixed = Object.fromEntries(
      [
        ...Object.entries(existingFixed),
        ...Object.entries(requestedFixed),
      ].sort(([left], [right]) => compareCanonicalText(left, right)),
    )
    return yield* decodeRuntimePackChildEnvironmentDeclaration({
      ...existing,
      names: names.length === 0 ? undefined : names,
      fixed: Object.keys(fixed).length === 0 ? undefined : fixed,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new RuntimePackChildEnvironmentConflict({
            message: `Runtime pack ${packId} is requested with child places that cannot be combined: ${cause.message}`,
            cause,
          }),
      ),
    )
  })
}
