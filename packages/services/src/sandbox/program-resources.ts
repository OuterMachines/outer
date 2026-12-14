import { compareCanonicalText } from "@outer/utils/canonical-json"
import type { RunnerPlaceListResult } from "#services/sandbox/runner-rpc"

type Rows = NonNullable<RunnerPlaceListResult["resources"]>

export function programResourceOptions(
  resources?: RunnerPlaceListResult["resources"],
) {
  const rows = [...(resources ?? [])].sort((a, b) =>
    compareCanonicalText(a.alias, b.alias),
  )
  const aliases = (action: Rows[number]["actions"][number]) =>
    rows.filter((row) => row.actions.includes(action)).map((row) => row.alias)
  return {
    rows,
    inputs: aliases("read"),
    volumes: rows
      .filter(
        (row) =>
          row.mode === "volume" &&
          row.actions.includes("list") &&
          row.actions.includes("read"),
      )
      .map((row) => row.alias),
    stage: aliases("stage"),
    merge: aliases("merge"),
    publish: aliases("publish"),
  }
}
