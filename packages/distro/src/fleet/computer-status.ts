import { ComputerAway } from "#outer/lead/computer-away"
import type { ComputerReport } from "#outer/fleet/computer-reports"
import type { SpacePlaceRunning } from "@outer/gate/contracts/computer-setup"
import type { VmSetupStatus } from "@outer/gate/contracts/vm-setup"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option } from "effect"
import {
  readComputerReport,
  taskReportPart,
  placeReportPart,
  wakeComputerReports,
} from "#outer/fleet/computer-reports"

type Refused = { readonly kind: "refused"; readonly message: string }
type VmRead =
  | Refused
  | { readonly kind: "away"; readonly message: string }
  | { readonly kind: "status"; readonly status: VmSetupStatus }
type RunningRead =
  | Refused
  | { readonly kind: "running"; readonly running: SpacePlaceRunning }

type ComputerStatusAsk = {
  readonly plugins?: boolean
  readonly places?: boolean
  readonly spaceSetups?: ReadonlyArray<string>
  readonly turns?: ReadonlyArray<{
    readonly taskId: string
    readonly turnIds: ReadonlyArray<string>
  }>
  readonly webhooks?: ReadonlyArray<string>
}

type ComputerStatusAnswer = Omit<
  Extract<ComputerReport, { kind: "setup" }>,
  "kind"
> &
  Omit<Extract<ComputerReport, { kind: "work" }>, "kind" | "taskId">
export type ComputerStatusRead =
  | { readonly kind: "status"; readonly status: ComputerStatusAnswer }
  | { readonly kind: "unknown"; readonly message: string }

type ComputerStatusChange = {
  readonly plugins?: boolean
  readonly places?: boolean
  readonly spaces?: ReadonlyArray<string>
}

export const cantReach = (name: string) =>
  `No access to ${name}, so how things stand on it now is not known.`

export function noticeComputerStatusChanged(_change: ComputerStatusChange) {
  return wakeComputerReports
}
type Remote = {
  readonly personId: string
  readonly computerId: string
  readonly name: string
}
function read(input: Remote, part: string) {
  return Effect.gen(function* () {
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    if (Option.isNone(database)) return undefined
    return yield* readComputerReport(
      input.personId,
      input.computerId,
      part,
    ).pipe(Effect.provideService(SqliteGatewayDatabase, database.value))
  })
}
export function askComputerStatus(
  input: Remote & { readonly ask: ComputerStatusAsk },
) {
  return Effect.gen(function* () {
    const ask = input.ask
    const setup =
      ask.plugins || ask.places || ask.spaceSetups !== undefined
        ? (yield* read(input, "setup"))?.report
        : undefined
    const tasks = new Set([
      ...(ask.webhooks ?? []),
      ...(ask.turns ?? []).map((t) => t.taskId),
    ])
    const work = (yield* Effect.forEach(tasks, (id) =>
      read(input, taskReportPart(id)),
    )).flatMap((row) => (row?.report.kind === "work" ? [row.report] : []))
    if (setup?.kind !== "setup" && work.length === 0)
      return {
        kind: "unknown",
        message: `No status from ${input.name} has reached this computer yet.`,
      } satisfies ComputerStatusRead
    return {
      kind: "status",
      status: {
        plugins: setup?.kind === "setup" ? setup.plugins : [],
        places: setup?.kind === "setup" ? setup.places : [],
        spaceSetups:
          setup?.kind === "setup"
            ? setup.spaceSetups.filter((row) =>
                ask.spaceSetups?.includes(row.spaceId),
              )
            : [],
        turns: work
          .flatMap((row) => row.turns)
          .filter((turn) =>
            ask.turns?.some(
              (t) =>
                t.taskId === turn.taskId && t.turnIds.includes(turn.turnId),
            ),
          ),
        webhooks: work
          .flatMap((row) => row.webhooks)
          .filter((h) => ask.webhooks?.includes(h.taskId)),
      },
    } satisfies ComputerStatusRead
  })
}
type RemotePlace = Remote & {
  readonly spaceId: string
  readonly placeId: string
}
const currentPlaceReport = (input: RemotePlace, kind: "vm" | "running") =>
  Effect.gen(function* () {
    const value = yield* read(
      input,
      placeReportPart(kind, input.spaceId, input.placeId),
    )
    const away = yield* Effect.serviceOption(ComputerAway)
    const seen = Option.isSome(away)
      ? yield* away.value.judged(input.computerId, input.personId)
      : undefined
    if (!seen?.heard || !seen.ready) {
      const last =
        value === undefined ? "" : ` Its last report was at ${value.at}.`
      return {
        kind: "away",
        message: `${input.name} is unavailable.${last}`,
      } as const
    }
    return { kind: "current", report: value?.report } as const
  })

export function askSpaceVmSetupStatus(input: RemotePlace) {
  return currentPlaceReport(input, "vm").pipe(
    Effect.map((value): VmRead => {
      if (value.kind === "away") return value
      return value.report?.kind === "vm" && value.report.status !== null
        ? { kind: "status", status: value.report.status }
        : {
            kind: "refused",
            message: `No VM setup report from ${input.name} has arrived yet.`,
          }
    }),
  )
}
export function askSpacePlaceRunning(input: RemotePlace) {
  return currentPlaceReport(input, "running").pipe(
    Effect.map((value): RunningRead => {
      if (value.kind === "away")
        return { kind: "refused", message: value.message }
      return value.report?.kind === "running" && value.report.running !== null
        ? { kind: "running", running: value.report.running }
        : {
            kind: "refused",
            message: `No report about this place from ${input.name} has arrived yet.`,
          }
    }),
  )
}
