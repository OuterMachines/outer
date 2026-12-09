import {
  type ExecutionConfinementClass,
  ExecutionConfinementClassSchema,
} from "@outer/gate/contracts/execution-host"
import type { ExecutorClass } from "@outer/settlement"
import { Data, Schema } from "effect"

const ProcessorModelRouteSourcesSchema = Schema.Array(Schema.Unknown)

export class ExecutorClassMismatchError extends Data.TaggedError(
  "ExecutorClassMismatchError",
)<{
  readonly code: "executor_class_mismatch"
  readonly admitted: ExecutorClass
  readonly confinementClass: ExecutionConfinementClass
  readonly message: string
}> {}

export function executorClassMismatch(input: {
  readonly admitted: ExecutorClass | undefined
  readonly confinementClass: ExecutionConfinementClass
}): ExecutorClassMismatchError | undefined {
  return input.admitted === "boundary_verified" &&
    input.confinementClass === "unconfined"
    ? new ExecutorClassMismatchError({
        code: "executor_class_mismatch",
        admitted: input.admitted,
        confinementClass: input.confinementClass,
        message:
          "The Attempt was admitted as boundary-verified but its physical execution receipt is unconfined.",
      })
    : undefined
}

export function harnessConfinementForAdmittedClass(
  executorClass: ExecutorClass | undefined,
): ExecutionConfinementClass {
  return executorClass === "boundary_verified" ? "vm_confined" : "unconfined"
}

type ProcessorConfinementSource = {
  readonly requiredConfinementClass?: unknown
  readonly modelRouteSources?: unknown
  readonly harnessId?: unknown
}

function processorConfinementRequirement(
  value: unknown,
): ExecutionConfinementClass | null {
  return Schema.is(ExecutionConfinementClassSchema)(value) ? value : null
}

function processorLaunchesExternalHarness(
  capability: ProcessorConfinementSource,
): boolean {
  const sources = capability.modelRouteSources
  return (
    Schema.is(ProcessorModelRouteSourcesSchema)(sources) &&
    sources.includes("processor_native")
  )
}

function processorRunsInCellHarness(
  capability: ProcessorConfinementSource,
): boolean {
  return (
    !processorLaunchesExternalHarness(capability) &&
    Schema.is(Schema.NonEmptyString)(capability.harnessId)
  )
}

function harnessExecutorClass(
  confinement: ExecutionConfinementClass,
): ExecutorClass {
  return confinement === "unconfined" ? "unconfined" : "boundary_verified"
}

function inCellHarnessExecutorClass(
  confinement: ExecutionConfinementClass,
): ExecutorClass {
  return confinement === "unconfined" ? "unconfined" : "boundary_verified"
}

export function harnessConfinementConflict(
  capability: ProcessorConfinementSource,
  confinement: ExecutionConfinementClass,
): Exclude<ExecutionConfinementClass, "unconfined"> | null {
  if (
    !processorLaunchesExternalHarness(capability) ||
    confinement === "vm_confined"
  )
    return null
  const requirement = processorConfinementRequirement(
    capability.requiredConfinementClass,
  )
  return requirement === null || requirement === "unconfined"
    ? null
    : requirement
}

export function processorExecutorClassFromCapability(
  capability: ProcessorConfinementSource,
  confinement: ExecutionConfinementClass,
): ExecutorClass {
  if (processorLaunchesExternalHarness(capability)) {
    return harnessExecutorClass(confinement)
  }
  if (processorRunsInCellHarness(capability)) {
    return inCellHarnessExecutorClass(confinement)
  }
  return declaredProcessorExecutorClass(capability)
}

/**
 * The class a processor has before any placement is reserved. A harness
 * processor has none yet: its class is decided by the placement it runs in.
 */
export function processorExecutorClassBeforePlacement(
  capability: ProcessorConfinementSource,
): ExecutorClass | undefined {
  return processorLaunchesExternalHarness(capability) ||
    processorRunsInCellHarness(capability)
    ? undefined
    : declaredProcessorExecutorClass(capability)
}

function declaredProcessorExecutorClass(
  capability: ProcessorConfinementSource,
): ExecutorClass {
  const requirement = processorConfinementRequirement(
    capability.requiredConfinementClass,
  )
  if (requirement === "unconfined") return "unconfined"
  if (requirement) return "boundary_verified"
  return "witnessed"
}
