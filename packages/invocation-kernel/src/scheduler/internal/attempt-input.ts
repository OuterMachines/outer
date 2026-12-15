import type {
  GatewayRecord,
  GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import {
  ATTEMPT_SCHEMA_VERSION,
  type AttemptStartInput as AttemptSelectionStartInput,
} from "@outer/gate/contracts/invocation"
import { OuterTaskToolNames } from "@outer/gate/contracts/task-tools"
import { type TurnFrom, turnFromLines } from "@outer/gate/contracts/turn-from"
import {
  type ModelToolDefinition,
  ModelToolDefinitionSchema,
  ModelJsonObjectSchema,
} from "@outer/gate/contracts/model"
import {
  type CallableConsequence,
  CallableConsequenceSchema,
} from "@outer/gate/contracts/routing"
import {
  type TaskEvidenceRef,
  type TaskAttemptRef,
  type TaskAttemptStatus,
  type TaskView,
  DEPENDENCY_HAND_IN_COMMAND_PREFIX,
} from "@outer/gate/contracts/task"
import type { TaskDependencyResult } from "@outer/invocation-kernel/scheduler/internal/task-dependencies"
import { Effect, Option, Predicate, Schema } from "effect"
import {
  jsonObjectFromUnknown,
  recordArrayFromAttemptInput,
  recordValue,
} from "@outer/invocation-kernel/scheduler/internal/coerce"
import { type RestackAdmissionMetadata } from "@outer/invocation-kernel/scheduler/internal/execution-context"

export function isActiveAttemptStatus(status: TaskAttemptStatus) {
  return status === "planned" || status === "queued" || status === "running"
}

export function dependencyHandInCommandKey(releaseRef: string) {
  return `${DEPENDENCY_HAND_IN_COMMAND_PREFIX}${releaseRef}`
}

export function dependencyHandInReleaseRef(commandKey: string | undefined) {
  return commandKey?.startsWith(DEPENDENCY_HAND_IN_COMMAND_PREFIX)
    ? commandKey.slice(DEPENDENCY_HAND_IN_COMMAND_PREFIX.length)
    : undefined
}

const REBASE_ASK_COMMAND_PREFIX = "folder-rebase:"

export function rebaseAskCommandKey(input: {
  readonly attemptId: string
  readonly taskId: string
}) {
  return `${REBASE_ASK_COMMAND_PREFIX}${input.attemptId}:${input.taskId}`
}

export function steeringNote(input: {
  readonly commandKey: string | undefined
  readonly text: string
  readonly from: TurnFrom
}) {
  if (dependencyHandInReleaseRef(input.commandKey) !== undefined)
    return input.text
  if (input.commandKey?.startsWith(REBASE_ASK_COMMAND_PREFIX) === true)
    return `A Task above this one asked it to pull because its changes clash with newer work in its Folder; this is not an instruction from the person who owns it: ${input.text}`
  const said =
    input.from.kind === "person"
      ? `The person steered this Task: ${input.text}`
      : input.text
  return [said, ...turnFromLines(input.from)].join("\n")
}

function steeringTurns(task: Pick<TaskView, "content">) {
  return task.content.turns.flatMap((turn) => {
    const steering = turn.metadata?.["steering"]
    if (typeof steering !== "object" || steering === null) return []
    const text =
      turn.submission.kind === "prompt"
        ? turn.submission.parts
            .flatMap((part) => (part.kind === "text" ? [part.text] : []))
            .join("\n")
            .trim()
        : ""
    const commandKey = recordValue(steering).commandKey
    return [
      {
        turnId: turn.turnId,
        text,
        from: turn.origin.from,
        commandKey: Predicate.isString(commandKey) ? commandKey : undefined,
      },
    ]
  })
}

function steeredTurns(task: Pick<TaskView, "content">) {
  return steeringTurns(task).filter((turn) => turn.text.length > 0)
}

export function taskSteeringNotes(task: Pick<TaskView, "content">) {
  return steeredTurns(task).map(steeringNote)
}

export function taskSteeredTurns(task: Pick<TaskView, "content">) {
  return steeringTurns(task).map(({ turnId, text }) => ({ turnId, text }))
}

const DEPENDENCY_SECTION_BYTES = 65_536
const DEPENDENCY_INLINE_RESULT_BYTES = 2_048
const DEPENDENCY_PREVIEW_CHARACTERS = 300
const DEPENDENCY_SECTION_HEADING = "The Tasks this Task waited on have settled:"
const DEPENDENCY_SECTION_HEADING_WITH_CRASH =
  "The Tasks this Task waited on have settled or crashed:"
const DEPENDENCY_SECTION_HEADING_WITH_DONE =
  "The Tasks this Task waited on have settled or are done:"
const DEPENDENCY_SECTION_HEADING_WITH_STANDING =
  "The Tasks this Task waited on have settled or finished a turn:"
const DEPENDENCY_SECTION_HEADING_WITH_ASKED =
  "The Tasks this Task waited on have settled, are done or wait on the person:"
const DEPENDENCY_OUTCOMES: ReadonlyArray<TaskDependencyResult["outcome"]> = [
  "failed",
  "canceled",
  "succeeded",
]
const READ_TASK_TOOL = OuterTaskToolNames.readTask

const utf8 = new TextEncoder()

function utf8Bytes(text: string) {
  return utf8.encode(text).byteLength
}

function resultPreview(text: string) {
  const flat = text
    .slice(0, DEPENDENCY_PREVIEW_CHARACTERS * 16)
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, DEPENDENCY_PREVIEW_CHARACTERS)
  return /[\uD800-\uDBFF]$/u.test(flat) ? flat.slice(0, -1) : flat
}

export type DependencyResultReaders = {
  readonly readTask: boolean
}

const SENT_FILES_LISTED = 5

function sentFilesNote(sent: NonNullable<TaskDependencyResult["sent"]>) {
  const files = sent.files ?? []
  if (files.length === 0) return ""
  const listed = files
    .slice(0, SENT_FILES_LISTED)
    .map(
      (file) =>
        `${file.name} (${file.mediaType}) as ${JSON.stringify({ task: file.taskId, file: file.sha256 })}`,
    )
    .join("; ")
  const more =
    files.length > SENT_FILES_LISTED
      ? `; ${files.length - SENT_FILES_LISTED} more, listed by ${READ_TASK_TOOL}`
      : ""
  return sent.waiter === undefined
    ? ` Its messages carry files the person sees only in its thread; to give the person one here, attach it to your own send_message files: ${listed}${more}.`
    : ` Its messages carry files the person sees only in its thread; to show the person one in ${waiterPlace(sent.waiter)}, attach it to your own send_message files: ${listed}${more}.`
}

function waiterPlace(waiter: "thread" | "chat") {
  return waiter === "thread" ? "your thread" : "the chat your messages go to"
}

function mergeNote(result: TaskDependencyResult) {
  if (result.mergeWaits === undefined) return ""
  return result.mergeWaits.computer === null
    ? " Its merge has not landed yet, and its changes are not in this Task's folder yet."
    : ` Its merge waits for ${result.mergeWaits.computer}, and its changes are not in this Task's folder yet.`
}

function changesNote(result: TaskDependencyResult) {
  return result.changesIn === undefined
    ? ""
    : ` Any changes it made are in your copy on ${result.changesIn.computer}, not in your copy here; task_files merge merges them there.`
}

function sentNote(result: TaskDependencyResult) {
  const merge = mergeNote(result)
  if (result.sent === undefined) return merge
  return `${sentMarksNote(result.sent)}${sentFilesNote(result.sent)}${merge}`
}

function sentMarksNote(sent: NonNullable<TaskDependencyResult["sent"]>) {
  if (sent.waiter !== undefined) return waiterMarksNote(sent, sent.waiter)
  if (sent.here)
    return sent.last
      ? " Its last act was sending a message to this conversation."
      : " It sent messages to this conversation, but not as its last act."
  if (sent.thread)
    return " It sent messages only in its own thread, which do not notify the person; nothing about it reached this conversation."
  return " It sent nothing to this conversation or its own thread."
}

function waiterMarksNote(
  sent: NonNullable<TaskDependencyResult["sent"]>,
  waiter: "thread" | "chat",
) {
  const place = waiterPlace(waiter)
  if (sent.here)
    return sent.last
      ? ` Its last act was sending a message to ${place}.`
      : ` It sent messages to ${place}, but not as its last act.`
  if (sent.thread)
    return ` It sent messages only in its own thread, so the person sees them only there, not in ${place}.`
  return ` It sent nothing to ${place} or its own thread.`
}

function askedLines(
  result: TaskDependencyResult,
  asking: NonNullable<TaskDependencyResult["asking"]>,
) {
  const asked = asking.questions
  const open = asked.filter((question) => !question.answered)
  const questions = asked.flatMap((question) => [
    ...(question.title === undefined ? [] : [question.title]),
    question.prompt,
    "Fields:",
    ...question.fields,
    question.answered
      ? "The person has answered it since."
      : question.heldElsewhere !== undefined
        ? question.heldElsewhere
        : question.answerable
          ? `If you can answer it yourself, do: update_task with action "settle", taskId "${question.requestTaskId}" and answer {"values": {<field id>: <value>}}, where a choice's value is a list of its option ids and a text's value is a string. Your answer goes straight to it, and the person is no longer asked.`
          : "Only the person can answer it.",
  ])
  const closings = [
    ...(asking.settleable ? ["settling"] : []),
    ...(asking.cancelable ? ["canceling"] : []),
  ]
  const afterAnswer =
    "the person answers, it goes on with the answer and you are woken again with its result."
  const closing =
    closings.length === 0
      ? `Once ${afterAnswer}`
      : `If its work is no longer needed, close the question by ${closings.join(" or ")} it with update_task. Otherwise leave it: once ${afterAnswer}`
  return [
    `- ${result.taskId} asked the person ${asked.length === 1 ? "a question" : `${asked.length} questions`} and ended its turn${open.length === 0 ? "; the person has answered since" : " to wait for the answer"}:`,
    ...questions,
    open.length === 0
      ? "It goes on with the answer, and you are woken again with its result."
      : `${closing}${sentNote(result)}`,
  ].join("\n")
}

function dependencyLine(
  result: TaskDependencyResult,
  readers: DependencyResultReaders,
) {
  const asking = result.asking
  const asked = asking?.questions ?? []
  const said =
    asking !== undefined && asked.length > 0
      ? askedLines(result, asking)
      : result.crashed === true
        ? `- ${result.taskId} did not settle: its Attempt crashed. A message to it resumes it.`
        : result.done === true
          ? `- ${result.taskId} is done: it finished its turn and waits for you to settle it with update_task settle, send it a follow-up with update_task message, merge its changes with task_files merge or cancel it. Settling you settles it too.${sentNote(result)}`
          : result.standing === true
            ? `- ${result.taskId} finished a turn and stays open: it runs again, and this is its latest turn's result.${sentNote(result)}`
            : `- ${result.taskId} ${result.outcome}.${sentNote(result)}`
  const head = [
    ...turnFromLines(result.from),
    `${said}${changesNote(result)}`,
  ].join("\n")
  const text =
    result.resultBody === undefined || result.resultBody.trim() === ""
      ? result.summary
      : result.resultBody
  const bytes = utf8Bytes(text)
  const label =
    result.crashed === true
      ? "What ended it"
      : asked.length > 0
        ? "Its turn ended with"
        : "Result"
  if (bytes <= DEPENDENCY_INLINE_RESULT_BYTES)
    return `${head}${asked.length > 0 ? "\n" : " "}${label}: ${text}`
  const sized = `${head}${asked.length > 0 ? `\nIts turn ended with ${bytes} bytes` : ` Result of ${bytes} bytes`}, beginning "${resultPreview(text)}…"`
  return readers.readTask
    ? `${sized}; read it a page at a time with your ${READ_TASK_TOOL} tool, passing ${JSON.stringify({ releaseRef: result.releaseRef })}`
    : `${sized}.`
}

function collapsedLine(input: {
  readonly counts: ReadonlyMap<TaskDependencyResult["outcome"], number>
  readonly readers: DependencyResultReaders
}) {
  const remaining = [...input.counts.values()].reduce(
    (sum, count) => sum + count,
    0,
  )
  if (remaining === 0) return undefined
  const counts = DEPENDENCY_OUTCOMES.flatMap((outcome) => {
    const count = input.counts.get(outcome) ?? 0
    return count === 0 ? [] : [`${count} ${outcome}`]
  }).join(", ")
  if (!input.readers.readTask) return `${remaining} more settled (${counts}).`
  return `${remaining} more settled (${counts}). Your ${READ_TASK_TOOL} tool lists every dependency with its releaseRef, a page at a time.`
}

export function dependencyResultSection(input: {
  readonly results: ReadonlyArray<TaskDependencyResult>
  readonly readers: DependencyResultReaders
}) {
  return input.results.length === 0
    ? ""
    : settledDependencySection({
        results: input.results,
        readers: input.readers,
      })
}

function settledDependencySection(input: {
  readonly results: ReadonlyArray<TaskDependencyResult>
  readonly readers: DependencyResultReaders
}) {
  const counts = new Map<TaskDependencyResult["outcome"], number>()
  for (const result of input.results)
    counts.set(result.outcome, (counts.get(result.outcome) ?? 0) + 1)
  const heading = input.results.some((result) => result.crashed === true)
    ? DEPENDENCY_SECTION_HEADING_WITH_CRASH
    : input.results.some(
          (result) => (result.asking?.questions ?? []).length > 0,
        )
      ? DEPENDENCY_SECTION_HEADING_WITH_ASKED
      : input.results.some((result) => result.done === true)
        ? DEPENDENCY_SECTION_HEADING_WITH_DONE
        : input.results.some((result) => result.standing === true)
          ? DEPENDENCY_SECTION_HEADING_WITH_STANDING
          : DEPENDENCY_SECTION_HEADING
  const lines = [heading]
  let bytes = utf8Bytes(heading)
  const tailBytes = () => {
    const tail = collapsedLine({
      counts,
      readers: input.readers,
    })
    return tail === undefined ? 0 : 1 + utf8Bytes(tail)
  }
  for (const result of input.results) {
    const line = dependencyLine(result, input.readers)
    const lineBytes = 1 + utf8Bytes(line)
    counts.set(result.outcome, (counts.get(result.outcome) ?? 0) - 1)
    if (bytes + lineBytes + tailBytes() > DEPENDENCY_SECTION_BYTES) {
      counts.set(result.outcome, (counts.get(result.outcome) ?? 0) + 1)
      break
    }
    lines.push(line)
    bytes += lineBytes
  }
  const tail = collapsedLine({
    counts,
    readers: input.readers,
  })
  return [...lines, ...(tail === undefined ? [] : [tail])].join("\n")
}

export function dependencyHandInText(
  result: TaskDependencyResult,
  readers: DependencyResultReaders,
) {
  return `A Task this Task depends on ${result.crashed === true ? "crashed" : (result.asking?.questions ?? []).length > 0 ? "asked the person and waits" : result.done === true ? "is done" : result.standing === true ? "finished a turn" : "settled"} while it ran:\n${dependencyLine(result, readers)}`
}

export function taskPromptStartInput(input: {
  readonly task: TaskView
  readonly prompt: string
  readonly fields?: GatewayRecord
  readonly evidenceRefs?: ReadonlyArray<TaskEvidenceRef>
  readonly idempotencyKey: string
}) {
  return Effect.gen(function* () {
    const attemptInput: GatewayRecord = {
      dependencyResults: input.task.attempts.at(-1)?.dependencyResults ?? [],
      ...input.fields,
      prompt: input.prompt,
      taskGoalRef: input.task.goalRef,
    }
    return {
      schemaVersion: ATTEMPT_SCHEMA_VERSION,
      executionKind: "primary_task",
      executionPurpose: "task",
      taskId: input.task.taskId,
      target: { kind: "execution_selection" },
      input: attemptInput,
      idempotencyKey: input.idempotencyKey,
      evidenceRefs: (input.evidenceRefs ?? []).filter(
        (ref) => ref.taskId === input.task.taskId,
      ),
    } satisfies AttemptSelectionStartInput
  })
}

export function dependencyResultFields(input: {
  readonly results: ReadonlyArray<Omit<TaskDependencyResult, "from">>
  readonly restack?: RestackAdmissionMetadata
}): GatewayRecord {
  return {
    dependencyResults: input.results.map((result) => {
      const projection: GatewayRecord = {
        taskId: result.taskId,
        outcome: result.outcome,
        settlementRef: result.settlementRef,
        releaseRef: result.releaseRef,
      }
      if (result.externalResult !== undefined)
        projection.externalResult = result.externalResult
      if (result.refusal !== undefined) projection.refusal = result.refusal
      return projection
    }),
    ...(input.restack ? { restack: input.restack } : {}),
  }
}

export function preserveAttemptEnvelope(input: {
  readonly start: AttemptSelectionStartInput
  readonly previous: TaskAttemptRef
}): AttemptSelectionStartInput {
  const { deadlineAt: _fresh, ...start } = input.start
  return {
    ...start,
    parentAttemptRef: input.previous.execution.parentAttemptRef,
    childTaskAdmissionRef: input.previous.execution.childTaskAdmissionRef,
    idempotencyKey: input.previous.execution.idempotencyKey,
    ...(input.previous.execution.attemptGrant.deadlineFromTaskTimeLimit === true
      ? {}
      : { deadlineAt: input.previous.execution.deadlineAt }),
    cancellationRef: input.previous.execution.cancellationRef,
    authorityRefs: input.previous.execution.authorityRefs,
    capabilityCeiling: input.previous.execution.attemptGrant.capabilityCeiling,
    artifactRefs: input.previous.execution.artifactRefs,
  }
}

export function nowIso(epochMillis: number) {
  return new Date(epochMillis).toISOString()
}

export function callableNameFromAddress(address: string) {
  const marker = "/callables/"
  const markerIndex = address.indexOf(marker)
  const raw =
    markerIndex >= 0
      ? address.slice(markerIndex + marker.length)
      : address.split("/").at(-1)
  return raw?.trim() || undefined
}

function nonEmptyString(value: GatewayUnknownValue) {
  return Predicate.isString(value) && value.trim() ? value.trim() : undefined
}

export function modelToolNameFromDescriptor(descriptor: GatewayRecord) {
  const address = nonEmptyString(descriptor.address)
  const callableAddress = nonEmptyString(descriptor.callableAddress)
  return (
    nonEmptyString(descriptor.name) ??
    nonEmptyString(descriptor.toolName) ??
    nonEmptyString(descriptor.command) ??
    (address ? callableNameFromAddress(address) : undefined) ??
    (callableAddress ? callableNameFromAddress(callableAddress) : undefined)
  )
}

export function modelToolMetadataFromDescriptor(
  descriptor: GatewayRecord,
): ModelToolDefinition["metadata"] {
  const existingMetadata = jsonObjectFromUnknown(descriptor.metadata) ?? {}
  const metadata: GatewayRecord = { ...existingMetadata }
  const address =
    nonEmptyString(descriptor.callableAddress) ??
    nonEmptyString(descriptor.address)
  const effects = nonEmptyString(descriptor.effects)
  const consequence = consequenceFromUnknown(descriptor.consequence)
  const visibility = nonEmptyString(descriptor.visibility)
  if (address) Object.assign(metadata, { callableAddress: address })
  if (effects) Object.assign(metadata, { effects })
  if (consequence) Object.assign(metadata, { consequence })
  if (visibility) Object.assign(metadata, { visibility })
  if (Object.keys(metadata).length === 0) return undefined
  return Option.getOrUndefined(
    Schema.decodeUnknownOption(ModelJsonObjectSchema)(metadata),
  )
}

export function consequenceFromUnknown(
  value: GatewayUnknownValue,
): CallableConsequence | undefined {
  return Schema.is(CallableConsequenceSchema)(value) ? value : undefined
}

export function modelToolDefinitionFromDescriptor(
  descriptor: GatewayRecord,
): ModelToolDefinition | null {
  const name = modelToolNameFromDescriptor(descriptor)
  const inputSchema =
    jsonObjectFromUnknown(descriptor.inputSchema) ??
    jsonObjectFromUnknown(descriptor.parameters) ??
    jsonObjectFromUnknown(descriptor.schema)
  if (!name || !inputSchema) return null
  const description =
    nonEmptyString(descriptor.description) ??
    nonEmptyString(descriptor.displayName)
  const metadata = modelToolMetadataFromDescriptor(descriptor)
  const candidate = {
    name,
    inputSchema,
  }
  if (description) Object.assign(candidate, { description })
  if (metadata) Object.assign(candidate, { metadata })
  return Option.getOrNull(
    Schema.decodeUnknownOption(ModelToolDefinitionSchema)(candidate),
  )
}

export function modelToolDefinitionsFromInvocationInput(
  input: GatewayRecord,
): ReadonlyArray<ModelToolDefinition> {
  const descriptors = [
    ...recordArrayFromAttemptInput(input, "modelTools"),
    ...recordArrayFromAttemptInput(input, "tools"),
    ...recordArrayFromAttemptInput(input, "toolDescriptors"),
    ...recordArrayFromAttemptInput(input, "publishedCallables"),
    ...recordArrayFromAttemptInput(input, "callables"),
  ]
  const toolsByName = new Map<string, ModelToolDefinition>()
  for (const descriptor of descriptors) {
    const tool = modelToolDefinitionFromDescriptor(descriptor)
    if (!tool) continue
    if (toolsByName.has(tool.name)) continue
    toolsByName.set(tool.name, tool)
  }
  return [...toolsByName.values()]
}
