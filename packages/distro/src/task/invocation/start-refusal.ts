import { Cause, Option, Schema } from "effect"
import { SchedulerLifecycleError } from "#outer/task/errors"

export const NO_HARNESS_AND_MODEL_CONNECTED = "no_harness_and_model_connected"

export class TaskStartRefused extends SchedulerLifecycleError {
  readonly code = NO_HARNESS_AND_MODEL_CONNECTED
}

const NEEDS_SETUP = `${NO_HARNESS_AND_MODEL_CONNECTED}: No harness and model this Space allows is connected here, so the Space needs setup before this Task can run.`

export function noHarnessAndModelConnected() {
  return new TaskStartRefused({
    message: NEEDS_SETUP,
    module: "task.scheduler.execution-selection",
  })
}

const MODEL_DISCOVERY_UNAVAILABLE = "model_discovery_unavailable"

export class ModelDiscoveryUnavailable extends SchedulerLifecycleError {
  readonly code = MODEL_DISCOVERY_UNAVAILABLE
}

export function modelDiscoveryUnavailable(processorIds: ReadonlyArray<string>) {
  return new ModelDiscoveryUnavailable({
    message: `${MODEL_DISCOVERY_UNAVAILABLE}: ${processorIds.length === 0 ? "The Space's harnesses and models" : `The models of ${processorIds.join(", ")}`} could not be read just now, so no harness and model was chosen. Try again shortly.`,
    module: "task.scheduler.execution-selection",
  })
}

export class SelectionNotWarm extends ModelDiscoveryUnavailable {}

export function selectionNotWarm() {
  return new SelectionNotWarm({
    message: `${MODEL_DISCOVERY_UNAVAILABLE}: The Space's harnesses and models kept changing while this Task was being created, so no harness and model was chosen. Try again shortly.`,
    module: "task.scheduler.execution-selection",
  })
}

const HARNESS_INSTALL_FAILED = "harness_install_failed"

export class HarnessInstallFailed extends SchedulerLifecycleError {
  readonly code = HARNESS_INSTALL_FAILED
}

export function harnessInstallFailed(input: {
  readonly processorId: string
  readonly displayName: string | null
  readonly reason: string
}) {
  const name = input.displayName ?? input.processorId
  return new HarnessInstallFailed({
    message: `${HARNESS_INSTALL_FAILED}: ${name} could not be downloaded to this computer, so it was not added. ${input.reason} Select ${name} again to retry the download.`,
    module: "task.scheduler.execution-selection",
  })
}

const MODEL_ROUTE_NOT_CONNECTED = "model_route_not_connected"

export class ModelRouteNotConnected extends SchedulerLifecycleError {
  readonly code = MODEL_ROUTE_NOT_CONNECTED
}

export function modelRouteRefusal(route: {
  readonly processorId: string
  readonly routeId: string
  readonly credentialProviderId: string
  readonly reason: "not_connected" | "discovery_unavailable"
}) {
  return route.reason === "discovery_unavailable"
    ? modelDiscoveryUnavailable([
        `${route.processorId}'s ${route.routeId} route`,
      ])
    : new ModelRouteNotConnected({
        message: `${MODEL_ROUTE_NOT_CONNECTED}: The ${route.credentialProviderId} account ${route.processorId} uses for this model refused to list its models, so it is not connected. Connect it again to choose this model.`,
        module: "task.scheduler.execution-selection",
      })
}

const WrappedFailureSchema = Schema.Struct({
  cause: Schema.optional(Schema.Unknown),
})

const DetailedFailureSchema = Schema.Struct({
  details: Schema.Struct({ cause: Schema.Unknown }),
})

function innerFailure(current: unknown) {
  const wrapped = Schema.decodeUnknownOption(WrappedFailureSchema)(current)
  if (Option.isSome(wrapped) && wrapped.value.cause !== undefined)
    return Option.some(wrapped.value.cause)
  return Option.map(
    Schema.decodeUnknownOption(DetailedFailureSchema)(current),
    (detailed) => detailed.details.cause,
  )
}

function wrappedFailure<Failure, Found>(
  failure: Failure | Cause.Cause<Failure>,
  found: abstract new (...args: never) => Found,
): Option.Option<Found> {
  let current: unknown = failure
  for (let depth = 0; depth < 16; depth += 1) {
    if (current instanceof found) return Option.some(current)
    if (Cause.isCause(current)) {
      const first = Cause.findFail(current)
      if (first._tag !== "Success") return Option.none()
      current = first.success.error
      continue
    }
    const inner = innerFailure(current)
    if (Option.isNone(inner)) return Option.none()
    current = inner.value
  }
  return Option.none()
}

export function taskStartRefused<Failure>(
  failure: Failure | Cause.Cause<Failure>,
): Option.Option<TaskStartRefused> {
  return wrappedFailure(failure, TaskStartRefused)
}

export function modelRefusalIn<Failure>(
  failure: Failure | Cause.Cause<Failure>,
): Option.Option<ModelDiscoveryUnavailable | ModelRouteNotConnected> {
  return Option.orElse(wrappedFailure(failure, ModelDiscoveryUnavailable), () =>
    wrappedFailure(failure, ModelRouteNotConnected),
  )
}

export function selectionNotWarmIn<Failure>(
  failure: Failure | Cause.Cause<Failure>,
): Option.Option<SelectionNotWarm> {
  return wrappedFailure(failure, SelectionNotWarm)
}

const PLUGIN_COPY_UNAVAILABLE = "plugin_copy_unavailable"

export class TaskPluginCopyUnavailable extends SchedulerLifecycleError {
  readonly code = PLUGIN_COPY_UNAVAILABLE
  readonly pluginIds: ReadonlyArray<string>

  constructor(
    refused: ReadonlyArray<{
      readonly pluginId: string
      readonly message: string
    }>,
  ) {
    const pluginIds = refused.map((entry) => entry.pluginId)
    super({
      message: `${PLUGIN_COPY_UNAVAILABLE}: This computer could not place ${pluginIds.join(", ")}, which this Task's Space turns on, so the Task does not start without it. ${refused.map((entry) => entry.message).join(" ")}`,
      module: "task.scheduler",
    })
    this.pluginIds = pluginIds
  }
}

const HELD_UNDER_STOP = "held_under_stop"

export class TaskHeldUnderStop extends SchedulerLifecycleError {
  readonly code = HELD_UNDER_STOP
}

export class TaskHeldUnderClosed extends TaskHeldUnderStop {
  readonly closed = true
}

export function heldUnderStop(input: {
  readonly taskId: string
  readonly by: string
  readonly closed: boolean
  readonly budget?: boolean
}) {
  if (input.budget === true)
    return new TaskHeldUnderStop({
      message: `${HELD_UNDER_STOP}: Task ${input.taskId} waits because Task ${input.by}'s budget is used up by it and the Tasks below it; it starts when the person adds budget.`,
      module: "task.scheduler",
    })
  return input.closed
    ? new TaskHeldUnderClosed({
        message: `${HELD_UNDER_STOP}: Task ${input.taskId} is open under Task ${input.by}, which is closed; nothing resumes it, so it cannot start.`,
        module: "task.scheduler",
      })
    : new TaskHeldUnderStop({
        message: `${HELD_UNDER_STOP}: Task ${input.taskId} waits because Task ${input.by}, which it is under, is stopped; it starts when that Task resumes.`,
        module: "task.scheduler",
      })
}

const WAITS_FOR_FOLDER = "waits_for_folder"

export class TaskWaitsForFolder extends SchedulerLifecycleError {
  readonly code = WAITS_FOR_FOLDER
  readonly statement: string

  constructor(statement: string) {
    super({
      message: `${WAITS_FOR_FOLDER}: ${statement}`,
      module: "task.scheduler",
    })
    this.statement = statement
  }
}

export function folderVersionNotHere(input: {
  readonly folder: string
  readonly computer: string
  readonly update: string | undefined
  readonly away: boolean
}) {
  return new TaskWaitsForFolder(
    input.update !== undefined
      ? `Waiting for the newest version of ${input.folder} from ${input.computer}: ${input.update} This runs once the version has reached this computer.`
      : input.away
        ? `Waiting for the newest version of ${input.folder}: it is on ${input.computer}, which is away, and this runs once ${input.computer} is back and the version has reached this computer.`
        : `Waiting for the newest version of ${input.folder} to reach this computer from ${input.computer}; this runs once it has arrived.`,
  )
}

export function dependencyMergeWaits(input: {
  readonly taskId: string
  readonly reason: string | null
}) {
  return new TaskWaitsForFolder(
    `Waiting for Task ${input.taskId}'s merge: ${input.reason ?? "it has not landed yet."} This runs once that merge has landed or been given up.`,
  )
}

export function dependencyMergeArriving(input: {
  readonly taskId: string
  readonly folder: string
  readonly computer: string
  readonly update: string | undefined
}) {
  return new TaskWaitsForFolder(
    input.update !== undefined
      ? `Waiting for Task ${input.taskId}'s merge into ${input.folder} from ${input.computer}: ${input.update} This runs once it has reached this computer.`
      : `Waiting for Task ${input.taskId}'s merge into ${input.folder} to reach this computer from ${input.computer}; this runs once it has arrived.`,
  )
}
