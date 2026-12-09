import type { GatewayJsonObject } from "@outer/gate/contracts/common"
import { Option, type Types } from "effect"
import type {
  WaitingChange,
  WaitingChanges,
} from "#outer/folders/waiting-changes"

type Options = GatewayJsonObject | undefined

const ONLY_EXISTING = "onlyExisting"

export function onlyExistingAsked(options: GatewayJsonObject | null) {
  return options?.[ONLY_EXISTING] === "true"
}

export function withExisting(
  options: Options,
  merging: ReadonlyArray<Pick<WaitingChange, "onlyExisting">>,
): Options {
  return merging.some((change) => change.onlyExisting === true)
    ? { ...options, [ONLY_EXISTING]: "true" }
    : options
}

function keptOptions(options: Options, dropped: ReadonlyArray<string>) {
  const kept = Object.entries(options ?? {}).filter(
    ([key]) => !dropped.includes(key),
  )
  return Object.fromEntries(kept)
}

export function withoutExisting(options: GatewayJsonObject): GatewayJsonObject
export function withoutExisting(options: Options): Options
export function withoutExisting(options: Options): Options {
  return options === undefined
    ? undefined
    : keptOptions(options, [ONLY_EXISTING])
}

export function ontoKnown(
  change: Pick<WaitingChange, "landedBefore" | "onlyExisting">,
) {
  const known: Types.Mutable<
    Pick<WaitingChange, "landedBefore" | "onlyExisting">
  > = {}
  if (change.landedBefore !== undefined)
    known.landedBefore = change.landedBefore
  if (change.onlyExisting === true) known.onlyExisting = true
  return known
}

export function withoutLine(options: Options): Options {
  const kept = keptOptions(options, [ONLY_EXISTING, "branch", "bookmark"])
  return Object.keys(kept).length === 0 ? undefined : kept
}

export function withArrived(
  taskId: string,
  waits: Option.Option<WaitingChanges>,
  arrived: ReadonlyArray<WaitingChange>,
): Option.Option<WaitingChanges> {
  if (arrived.length === 0) return waits
  const held = Option.getOrUndefined(waits)
  const versions = [...(held?.versions ?? []), ...arrived]
  return Option.some({
    taskId,
    key: `${held?.key ?? "sealed:"},${arrived
      .map((change) => change.version.ref.versionId)
      .join(",")}`,
    versions,
    merged: false,
  })
}
