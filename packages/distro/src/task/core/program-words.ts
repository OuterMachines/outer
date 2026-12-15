import {
  PROGRAM_ERROR_DIAGNOSTIC,
  PROGRAM_FAILED_DIAGNOSTIC,
  PROGRAM_REFUSED_DIAGNOSTIC,
  PROGRAM_SAID_DIAGNOSTIC,
  programOutcomeForPerson,
  type SettlementDiagnostic,
  type TaskView,
} from "@outer/gate/contracts/task"
import type { RaiseRecord } from "@outer/gate/contracts/raise"
import type { AttemptProviderResult } from "@outer/invocation-kernel/scheduler/ports/admission"
import {
  normalizeToolProgramFailure,
  TOOL_PROGRAM_REFUSAL_PREFIX,
} from "@outer/services/execution-surface"
import { Option, Schema } from "effect"
import { settlementDiagnostic } from "#outer/task/invocation/scheduler-internal/settlement-diagnostic"

const PROGRAM_SAID_CHARACTERS = 2_000

const REFUSED_CALL = normalizeToolProgramFailure({ source: "tool_refusal" })
const DECIDED_CALL = normalizeToolProgramFailure({
  source: "permission_denied",
})

const decodeRanProgram = Schema.decodeUnknownOption(
  Schema.Struct({
    materializedToolProgram: Schema.Struct({
      status: Schema.String,
      body: Schema.optional(Schema.String),
      errorDiagnostic: Schema.optional(
        Schema.Struct({
          kind: Schema.String,
          code: Schema.String,
          message: Schema.String,
        }),
      ),
      trace: Schema.optional(
        Schema.Struct({ logs: Schema.optional(Schema.Array(Schema.String)) }),
      ),
    }),
  }),
)

const INTERRUPTED_CALL_CODE = "TOOL_CALL_INTERRUPTED"
const INTERRUPTED_CALL_PREFIX = /^interrupted: /u

function outerSentence(message: string) {
  const sentence = message
    .replace(TOOL_PROGRAM_REFUSAL_PREFIX, "")
    .replace(INTERRUPTED_CALL_PREFIX, "")
  return `${sentence.slice(0, 1).toUpperCase()}${sentence.slice(1)}`
}

function clipped(text: string) {
  return text.length <= PROGRAM_SAID_CHARACTERS
    ? text
    : `${text.slice(0, PROGRAM_SAID_CHARACTERS - 1)}…`
}

const PROGRAMS_OWN_ERRORS: ReadonlySet<string> = new Set([
  "script_error",
  "parse_error",
  "unsupported_syntax",
  "invalid_data_value",
  "unknown_tool",
])

export function failedProgramDiagnostics(
  metadata: AttemptProviderResult["metadata"],
): ReadonlyArray<SettlementDiagnostic> {
  const ran = Option.getOrUndefined(
    decodeRanProgram(metadata),
  )?.materializedToolProgram
  if (ran === undefined) return []
  const failure = ran.errorDiagnostic
  const decided =
    failure?.code === INTERRUPTED_CALL_CODE ||
    (failure?.kind === DECIDED_CALL.kind && failure.code === REFUSED_CALL.code)
  const error =
    failure !== undefined && PROGRAMS_OWN_ERRORS.has(failure.kind)
      ? failure.message
      : undefined
  const said = (
    failure === undefined
      ? (ran.body ?? "")
      : (ran.trace?.logs ?? []).join("\n\n")
  ).trim()
  return [
    failure !== undefined && decided
      ? settlementDiagnostic(
          PROGRAM_REFUSED_DIAGNOSTIC,
          outerSentence(failure.message),
        )
      : settlementDiagnostic(
          PROGRAM_FAILED_DIAGNOSTIC,
          failure?.code ?? "TOOL_PROGRAM_DISPATCH_FAILED",
        ),
    ...(error === undefined
      ? []
      : [settlementDiagnostic(PROGRAM_ERROR_DIAGNOSTIC, clipped(error))]),
    ...(said === ""
      ? []
      : [settlementDiagnostic(PROGRAM_SAID_DIAGNOSTIC, clipped(said))]),
  ]
}

export function raiseForPerson(
  raise: RaiseRecord,
  raiser: Pick<TaskView, "attempts"> | undefined,
): RaiseRecord | undefined {
  const detail = programOutcomeForPerson(
    raiser?.attempts.find(
      (attempt) => attempt.attemptId === raise.failedAttemptId,
    )?.settlement,
  )
  return detail === undefined ? undefined : { ...raise, detail }
}
