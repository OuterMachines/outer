import type {
  ProcessorHarnessToolDefinition,
  ProcessorRunResult,
} from "@outer/processor"
import { Option, Schema } from "effect"

const PROGRAM_RUN_TOOL_NAME = "program_run"
const PROGRAM_RESUME_TOOL_NAME = "program_resume"
const PROGRAM_RUNNING_REFUSAL_CODE = "program_running"

export function isProgramTool(name: string) {
  return name === PROGRAM_RUN_TOOL_NAME || name === PROGRAM_RESUME_TOOL_NAME
}

const ProgramStatusSchema = Schema.Literals([
  "pending",
  "running",
  "paused",
  "completed",
  "failed",
  "terminated",
  "lost",
  "expired",
])
type ProgramStatus = Schema.Schema.Type<typeof ProgramStatusSchema>

export type ProgramStatusPort = (executionId: string) => ProgramStatus | null

const ProgramLifecycleSchema = Schema.Struct({
  details: Schema.Struct({
    status: ProgramStatusSchema,
    execution_id: Schema.NonEmptyString,
  }),
})
const decodeProgramLifecycle = Schema.decodeUnknownOption(
  ProgramLifecycleSchema,
)
const decodeProgramResumeInput = Schema.decodeUnknownOption(
  Schema.Struct({ execution_id: Schema.NonEmptyString }),
)

const activeStatuses = new Set<ProgramStatus>(["pending", "running", "paused"])

export function makeProgramSettleRule(programStatus?: ProgramStatusPort) {
  const seen = new Map<string, ProgramStatus>()
  const running = () =>
    [...seen]
      .filter(([executionId, lastSeen]) => {
        const status =
          programStatus === undefined ? lastSeen : programStatus(executionId)
        return status !== null && activeStatuses.has(status)
      })
      .map(([executionId]) => executionId)
      .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
  return {
    track: (
      tool: ProcessorHarnessToolDefinition,
    ): ProcessorHarnessToolDefinition => {
      const execute = tool.execute
      if (execute === undefined || !isProgramTool(tool.name)) return tool
      return {
        ...tool,
        execute: async (...input) => {
          const resumed = decodeProgramResumeInput(input[1])
          if (
            programStatus !== undefined &&
            Option.isSome(resumed) &&
            !seen.has(resumed.value.execution_id)
          )
            seen.set(resumed.value.execution_id, "running")
          const result = await execute(...input)
          const lifecycle = decodeProgramLifecycle(result)
          if (Option.isSome(lifecycle))
            seen.set(
              lifecycle.value.details.execution_id,
              lifecycle.value.details.status,
            )
          return result
        },
      }
    },
    settle: (result: ProcessorRunResult): ProcessorRunResult => {
      const executionIds = running()
      if (
        result.settlement.terminalOutcome !== "succeeded" ||
        executionIds.length === 0
      )
        return result
      const message = `${PROGRAM_RUNNING_REFUSAL_CODE}: The Attempt cannot settle while a program it started is still running: ${executionIds.join(", ")}. Resume each with program_resume until it completes, fails or is terminated before finishing.`
      return {
        schemaVersion: result.schemaVersion,
        summary: message,
        settlement: {
          lifecycle: "terminal",
          terminalOutcome: "failed",
          continuation: null,
        },
        evidenceRefs: result.evidenceRefs,
        metadata: {
          ...result.metadata,
          refusal: { code: PROGRAM_RUNNING_REFUSAL_CODE, message },
          runningProgramExecutionIds: executionIds,
        },
      }
    },
  }
}
