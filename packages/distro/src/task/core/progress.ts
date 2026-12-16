import { waitReasonsOf } from "#outer/task/triggers/task-wait"
import { answerApproves } from "#outer/task/authority/request-approval"
import { restoredConversationOf } from "#outer/conversation/conversation-reader"
import { citedResultEvidenceRefs } from "#outer/task/projections/evidence-refs"
import type {
  TaskEvidenceRef,
  TaskAttemptRef,
  TaskOutput,
  TaskRecord,
  TaskStatus,
  TaskTurn,
  TaskView,
} from "@outer/gate/contracts/task"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { eq } from "drizzle-orm"
import { Clock, Effect } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { hasUnreadInputs } from "#outer/execution-core/rows"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { openHoldingChildren } from "#outer/task/persistence/open-owned-children"
import { callEndedIn, isCallTurn } from "#outer/task/core/call-end"
import { parentTaskIdOf } from "#outer/task/core/task-parent"
import { startsAgain } from "#outer/task/core/starts-again"
import { dependentsOf } from "#outer/execution-core/dependencies"
import { mergingTaskIds } from "#outer/folders/waiting-merges"
import {
  directGateReads,
  gatesWaiting,
  type GateState,
  pendingResults,
  releasedGates,
  resultValuesOf,
  startGatesOf,
  type UpstreamTask,
} from "#outer/task/core/dependency-gates"
import * as NodeCrypto from "@outer/utils/node-crypto"

type DerivedTaskStatus = {
  readonly status: TaskStatus
  readonly waitingOn: ReadonlyArray<string>
  readonly waitingReasons?: ReadonlyArray<string>
}

export function liveCallTakesResult(input: {
  readonly call: TaskRecord
  readonly turns: ReadonlyArray<
    Pick<TaskTurn, "turnId" | "metadata" | "origin">
  >
  readonly resultOfTaskId: string
}) {
  if (
    !input.turns.some(isCallTurn) ||
    !input.call.dependsOn.some((edge) => edge.taskId === input.resultOfTaskId)
  )
    return false
  const heard = input.call.attempts.some(
    (attempt) =>
      attempt.dependencyResults?.some(
        (result) => result.taskId === input.resultOfTaskId,
      ) === true,
  )
  const latest = latestOwnAttempt(input.call)
  return (
    heard ||
    (input.call.settlement === null &&
      (latest === undefined ||
        callEndedIn({
          turns: input.turns,
          attemptId: latest.execution.attemptRef.attemptId,
        }) === undefined))
  )
}

function contentAddressesOf(refs: ReadonlyArray<TaskEvidenceRef>) {
  return refs
    .flatMap((ref) =>
      ref.contentAddress === undefined ? [] : [ref.contentAddress],
    )
    .toSorted(compareCanonicalText)
}

export function taskContentKey(input: {
  readonly task: Pick<TaskRecord, "settlement" | "currentRevision" | "attempts">
  readonly output:
    | Pick<TaskOutput, "kind" | "title" | "summary" | "body" | "evidenceRefs">
    | undefined
}) {
  const settlement =
    input.task.settlement ?? input.task.currentRevision?.settlement
  const values = resultValuesOf(input.task)
  return durableIdentityDigest("task-dependency-content.v1", [
    canonicalJson({
      ...(values.length === 0
        ? {}
        : {
            values: values.map(({ name, contentAddress }) => ({
              name,
              contentAddress,
            })),
          }),
      outcome: settlement?.terminalOutcome?.kind ?? null,
      result:
        input.output === undefined
          ? { summary: settlement?.terminalOutcome?.summary ?? null }
          : {
              kind: input.output.kind,
              title: input.output.title ?? null,
              summary: input.output.summary,
              body: input.output.body ?? null,
            },
      contentAddresses: [
        ...new Set(contentAddressesOf(citedResultEvidenceRefs(input))),
      ],
    }),
  ])
}

export function attemptResultText(input: {
  readonly task: Pick<TaskView, "content">
  readonly attempt: TaskAttemptRef
}) {
  const output = input.task.content.outputs
    .filter(
      (candidate) =>
        candidate.attemptId === input.attempt.execution.attemptRef.attemptId,
    )
    .at(-1)
  return (
    output?.body ??
    output?.summary ??
    input.attempt.settlement?.terminalOutcome?.summary ??
    "no result"
  )
}

function holdsTaskOpen(attempt: TaskAttemptRef) {
  if (
    attempt.status === "planned" ||
    attempt.status === "queued" ||
    attempt.status === "running"
  )
    return true
  return (
    !(
      attempt.settlement?.lifecycle === "waiting" &&
      attempt.settlement.continuation === null
    ) &&
    attempt.condition !== "interrupted" &&
    attempt.condition !== "crashed" &&
    (attempt.status === "waiting" || attempt.status === "blocked")
  )
}

function latestAttempt(
  attempts: ReadonlyArray<TaskAttemptRef>,
): TaskAttemptRef | undefined {
  return attempts.reduce<TaskAttemptRef | undefined>((latest, attempt) => {
    if (latest === undefined) return attempt
    const order = compareCanonicalText(
      latest.metrics.time.startedAt ?? latest.attemptId,
      attempt.metrics.time.startedAt ?? attempt.attemptId,
    )
    return order <= 0 ? attempt : latest
  }, undefined)
}

export function latestOwnAttempt(
  task: Pick<TaskRecord, "attempts">,
): TaskAttemptRef | undefined {
  return latestAttempt(task.attempts)
}

function waitsForHost(input: {
  readonly task: Pick<TaskRecord, "dependsOn">
  readonly upstream: ReadonlyMap<string, UpstreamTask>
}) {
  return input.task.dependsOn.some((dependency) => {
    const upstream = input.upstream.get(dependency.taskId)
    return upstream?.hostWait === true && upstream.settlement === null
  })
}

function withWithheldAttempts(input: {
  readonly task: TaskRecord
  readonly derived: DerivedTaskStatus
  readonly unattempted: () => DerivedTaskStatus
}): DerivedTaskStatus {
  const withheld = input.task.withheldAttempts ?? []
  if (
    withheld.length === 0 ||
    (input.derived.status !== "waiting" && input.derived.status !== "stopped")
  )
    return input.derived
  if (
    withheld.some(
      (attempt) =>
        attempt.status === "planned" ||
        attempt.status === "queued" ||
        attempt.status === "running",
    )
  )
    return { status: "running", waitingOn: [] }
  const latest = withheld.at(-1)
  const unattempted = input.unattempted()
  return latest?.condition === "interrupted"
    ? {
        status: "stopped",
        waitingOn: unattempted.waitingOn,
      }
    : unattempted
}

function isActiveAttempt(attempt: TaskAttemptRef) {
  return (
    attempt.status === "planned" ||
    attempt.status === "queued" ||
    attempt.status === "running"
  )
}

function statusFromGates(input: {
  readonly task: Pick<TaskRecord, "settlement">
  readonly attempts: ReadonlyArray<TaskAttemptRef>
  readonly gates: ReadonlyArray<GateState>
}): DerivedTaskStatus {
  const outcome =
    input.task.settlement?.lifecycle === "terminal"
      ? input.task.settlement.terminalOutcome?.kind
      : undefined
  if (outcome === "succeeded") return { status: "settled", waitingOn: [] }
  if (outcome === "failed") return { status: "failed", waitingOn: [] }
  if (outcome === "canceled") return { status: "canceled", waitingOn: [] }
  if (input.attempts.some(isActiveAttempt))
    return { status: "running", waitingOn: [] }
  const waitingOn = releasedGates(input.gates)
    .flatMap((gate) =>
      gate.result === null && !gate.recurring && !gate.commandChild
        ? [gate.dependency.taskId]
        : [],
    )
    .toSorted(compareCanonicalText)
  const latest = latestAttempt(input.attempts)
  if (startsAgain(latest)) return { status: "running", waitingOn: [] }
  if (
    latest !== undefined &&
    (latest.condition === "interrupted" || latest.condition === "crashed")
  )
    return { status: "stopped", waitingOn }
  return { status: "waiting", waitingOn }
}

export function holdsLatestResult(
  task: Pick<TaskRecord, "settlement" | "currentRevision" | "attempts">,
) {
  return (
    task.settlement?.lifecycle !== "terminal" &&
    task.currentRevision !== undefined &&
    latestOwnAttempt(task)?.attemptId === task.currentRevision.attemptId &&
    !task.attempts.some(isActiveAttempt)
  )
}

export function isDoneTask(
  task: Pick<
    TaskRecord,
    "standing" | "settlement" | "currentRevision" | "attempts"
  >,
) {
  return task.standing !== true && holdsLatestResult(task)
}

function isFinishing(input: {
  readonly task: TaskRecord
  readonly gates: ReadonlyArray<GateState>
  readonly derived: DerivedTaskStatus
}) {
  const latest = latestOwnAttempt(input.task)
  const outcome = latest?.settlement?.terminalOutcome?.kind
  return (
    input.derived.status === "waiting" &&
    input.derived.waitingOn.length === 0 &&
    input.task.standing !== true &&
    input.task.settlement === null &&
    latest !== undefined &&
    !isStopped(latest) &&
    latest.goalRef.revisionId === input.task.goalRef.revisionId &&
    (outcome === "succeeded" || outcome === "failed") &&
    pendingResults(input.gates).length === 0
  )
}

type TaskStatusFacts = {
  readonly task: TaskRecord
  readonly gates: ReadonlyArray<GateState>
}

export function mayBeFinishing(input: TaskStatusFacts) {
  return isFinishing({ ...input, derived: baseDerivedStatus(input) })
}

type OpenChild = {
  readonly taskId: string
  readonly recurring: boolean
}

export function derivedStatusForTask(
  input: TaskStatusFacts & {
    readonly openChildren?: ReadonlyArray<OpenChild>
    readonly heldUnder?: string
    readonly merging?: boolean
  },
): DerivedTaskStatus {
  const status = statusWithoutHold(input)
  return input.heldUnder !== undefined &&
    (status.status === "waiting" || status.status === "up_to_date")
    ? {
        status: "waiting",
        waitingOn: [
          ...new Set([...status.waitingOn, input.heldUnder]),
        ].toSorted(compareCanonicalText),
      }
    : status
}

function statusWithoutHold(
  input: TaskStatusFacts & {
    readonly openChildren?: ReadonlyArray<OpenChild>
    readonly merging?: boolean
  },
): DerivedTaskStatus {
  const derived = baseDerivedStatus(input)
  if (
    derived.status === "waiting" &&
    derived.waitingOn.length === 0 &&
    isDoneTask(input.task) &&
    pendingResults(input.gates).length === 0
  )
    return input.merging === true
      ? { status: "finishing", waitingOn: [] }
      : { status: "done", waitingOn: [] }
  const open = input.openChildren ?? []
  if (open.length > 0 && isFinishing({ ...input, derived }))
    return open.every((child) => child.recurring)
      ? {
          status: "watching",
          waitingOn: open
            .map((child) => child.taskId)
            .toSorted(compareCanonicalText),
        }
      : { status: "finishing", waitingOn: [] }
  if (
    derived.status === "waiting" &&
    derived.waitingOn.length === 0 &&
    input.task.standing === true &&
    input.task.currentRevision?.attemptId ===
      latestOwnAttempt(input.task)?.attemptId &&
    input.task.currentRevision?.goalRef.revisionId ===
      input.task.goalRef.revisionId &&
    pendingResults(input.gates).length === 0
  )
    return input.merging === true
      ? { status: "finishing", waitingOn: [] }
      : { status: "up_to_date", waitingOn: [] }
  if (derived.status === "waiting" && derived.waitingOn.length === 0) {
    const commandWaitingOn = releasedGates(input.gates)
      .flatMap((gate) =>
        gate.result === null && gate.commandChild
          ? [gate.dependency.taskId]
          : [],
      )
      .toSorted(compareCanonicalText)
    if (commandWaitingOn.length > 0)
      return { status: "waiting", waitingOn: commandWaitingOn }
  }
  return derived
}

export function openChildrenAmong(
  task: TaskRecord,
  tasks: ReadonlyArray<TaskRecord>,
): ReadonlyArray<OpenChild> {
  return tasks.flatMap((candidate) =>
    candidate.settlement === null &&
    candidate.external === undefined &&
    candidate.detached !== true &&
    candidate.place?.parentWorkspace !== task.taskId &&
    !heldByCrash(candidate) &&
    !isDoneTask(candidate) &&
    parentTaskIdOf(candidate) === task.taskId
      ? [
          {
            taskId: candidate.taskId,
            recurring:
              candidate.standing === true && candidate.triggers !== undefined,
          },
        ]
      : [],
  )
}

function baseDerivedStatus(input: TaskStatusFacts): DerivedTaskStatus {
  return withWithheldAttempts({
    task: input.task,
    derived: statusFromGates({
      task: input.task,
      attempts: input.task.attempts,
      gates: input.gates,
    }),
    unattempted: () =>
      statusFromGates({ task: input.task, attempts: [], gates: input.gates }),
  })
}

export type TaskProgressDecision =
  | { readonly kind: "open" }
  | { readonly kind: "start" }
  | {
      readonly kind: "finishing"
      readonly outcome: "succeeded" | "failed" | "canceled"
      readonly cancel: ReadonlyArray<string>
    }
  | {
      readonly kind: "settle"
      readonly outcome: "succeeded" | "failed" | "canceled"
      readonly summary: string
      readonly refusalCode?: string
      readonly evidenceRefs: ReadonlyArray<TaskEvidenceRef>
      readonly attempt?: TaskAttemptRef
      readonly asksStillOpen?: true
      readonly continues?: true
    }

export type UnreadInputs = "none" | "keep-open" | "follow-revision"

export function wakesOnEach(task: Pick<TaskRecord, "wake" | "declaration">) {
  return (
    (task.wake ?? (task.declaration?.withoutGoal === true ? "each" : "all")) ===
    "each"
  )
}

export function stopBeforeFirstRunIdempotencyKey(taskId: string) {
  return `task-stop-before-start:${taskId}`
}

function isStopped(latest: TaskAttemptRef | undefined) {
  return latest?.condition === "interrupted" || latest?.condition === "crashed"
}

export function heldByCrash(task: Pick<TaskRecord, "attempts">) {
  const latest = latestOwnAttempt(task)
  return latest?.condition === "crashed" && !startsAgain(latest)
}

export function isStoppedTask(task: Pick<TaskRecord, "attempts">) {
  return isStopped(latestOwnAttempt(task))
}

export function hostGateRefusal(input: {
  readonly task: Pick<TaskRecord, "dependsOn">
  readonly upstream: ReadonlyMap<string, UpstreamTask>
}) {
  for (const dependency of input.task.dependsOn) {
    const gate = input.upstream.get(dependency.taskId)
    if (
      gate?.hostRaised !== true ||
      gate.settlement === null ||
      gate.requestId?.startsWith("plugin-version:")
    )
      continue
    const result = gate.externalResult
    if (
      result?.outcome === "answered" &&
      result.applied?.refusal == null &&
      answerApproves(result.response)
    )
      continue
    return result?.applied?.refusal != null
      ? `The request Task ${dependency.taskId} asked before this Task could run was answered but not applied: ${result.applied.refusal.message}`
      : result?.outcome === "answered"
        ? `The request Task ${dependency.taskId} asked before this Task could run was answered no.`
        : `The request Task ${dependency.taskId} asked before this Task could run ended ${result?.outcome ?? "unanswered"}.`
  }
  return undefined
}

export function decideTaskProgress(input: {
  readonly task: TaskRecord
  readonly upstream: ReadonlyMap<string, UpstreamTask>
  readonly gates: ReadonlyArray<GateState>
  readonly turns: ReadonlyArray<TaskTurn>
  readonly unread: UnreadInputs
  readonly closedGates?: number
}): TaskProgressDecision {
  const task = input.task
  if (task.external?.kind === "request" && task.external.reviewer !== undefined)
    return task.settlement === null &&
      task.attempts.length === 0 &&
      task.dependsOn.length === 0
      ? { kind: "start" }
      : { kind: "open" }
  if (task.external !== undefined) return { kind: "open" }
  if (task.settlement?.lifecycle === "terminal") return { kind: "open" }
  const refusedGate = hostGateRefusal(input)
  const latestAttempt = latestOwnAttempt(task)
  if (
    refusedGate !== undefined &&
    latestAttempt !== undefined &&
    task.currentRevision?.attemptId === latestAttempt.attemptId
  )
    return { kind: "open" }
  if (refusedGate !== undefined)
    return {
      kind: "settle",
      outcome: "failed",
      summary: refusedGate,
      evidenceRefs: [],
    }
  if (
    task.attempts.length === 0 &&
    task.dependsOn.some((dependency) => {
      const upstream = input.upstream.get(dependency.taskId)
      return upstream?.hostRaised === true && upstream.settlement === null
    })
  )
    return { kind: "open" }
  if (waitsForHost(input)) return { kind: "open" }
  const { turns } = input
  if (task.attempts.some(holdsTaskOpen)) return { kind: "open" }
  const latest = latestOwnAttempt(task)
  if (
    isStopped(latest) &&
    (latest?.goalRef === undefined ||
      latest.goalRef.revisionId === task.goalRef.revisionId)
  )
    return { kind: "open" }
  const callEnded =
    latest !== undefined &&
    callEndedIn({
      turns,
      attemptId: latest.execution.attemptRef.attemptId,
    }) !== undefined
  const asksStillOpen = gatesWaiting(input.gates)
  if (!callEnded && asksStillOpen && !onlyOwnAsksOpen(input))
    return { kind: "open" }
  if (
    releasedGates(input.gates).length === 0 &&
    (input.closedGates ?? 0) === 0 &&
    task.attempts.length === 0
  ) {
    if (input.unread !== "none") return { kind: "open" }
    return task.triggers !== undefined ||
      task.declaration?.withoutGoal === true ||
      restoredConversationOf(task.metadata) !== undefined
      ? { kind: "open" }
      : { kind: "start" }
  }
  if (latest === undefined) return { kind: "open" }
  if (
    !callEnded &&
    pendingResults(input.gates).length > 0 &&
    (input.unread !== "follow-revision" ||
      latest.goalRef.revisionId !== task.goalRef.revisionId)
  )
    return { kind: "open" }
  if (latest.goalRef.revisionId !== task.goalRef.revisionId)
    return { kind: "start" }
  if (
    task.currentRevision?.attemptId === latest.attemptId &&
    task.currentRevision !== undefined
  )
    return { kind: "open" }
  const outcome = latest.settlement?.terminalOutcome
  if (
    (outcome === undefined || outcome === null) &&
    latest.settlement?.lifecycle === "waiting" &&
    latest.settlement.continuation === null &&
    asksStillOpen &&
    !callEnded &&
    onlyOwnAsksOpen(input)
  )
    return {
      kind: "settle",
      outcome: "succeeded",
      summary: "",
      evidenceRefs: latest.settlement.evidenceRefs,
      attempt: latest,
      asksStillOpen: true,
    }
  if (outcome === undefined || outcome === null) return { kind: "open" }
  if (asksStillOpen && !callEnded && outcome.kind !== "succeeded")
    return { kind: "open" }
  if (outcome.kind === "canceled")
    return {
      kind: "settle",
      outcome: "canceled",
      summary: outcome.summary,
      evidenceRefs: outcome.evidenceRefs,
      attempt: latest,
    }
  if (!callEnded && input.unread === "keep-open") return { kind: "open" }
  const continues =
    !callEnded && input.unread === "follow-revision"
      ? { continues: true as const }
      : {}
  if (outcome.kind === "failed")
    return {
      kind: "settle",
      outcome: "failed",
      summary: outcome.summary,
      evidenceRefs: outcome.evidenceRefs,
      attempt: latest,
      ...continues,
    }
  return {
    kind: "settle",
    outcome: "succeeded",
    summary: outcome.summary,
    evidenceRefs: outcome.evidenceRefs,
    attempt: latest,
    ...(asksStillOpen && !callEnded ? { asksStillOpen: true as const } : {}),
    ...continues,
  }
}

function onlyOwnAsksOpen(input: {
  readonly task: TaskRecord
  readonly upstream: ReadonlyMap<string, UpstreamTask>
  readonly gates: ReadonlyArray<GateState>
}) {
  return releasedGates(input.gates).every(
    (gate) =>
      gate.result !== null ||
      gate.commandChild ||
      input.upstream.get(gate.dependency.taskId)?.askedBy === input.task.taskId,
  )
}

const canonicalUsageKeys = new WeakMap<TaskEvidenceRef, string>()

function canonicalUsageKey(value: TaskEvidenceRef) {
  const known = canonicalUsageKeys.get(value)
  if (known !== undefined) return known
  const key = canonicalJson(value)
  canonicalUsageKeys.set(value, key)
  return key
}

export function aggregateResourceUsage(task: Pick<TaskRecord, "attempts">) {
  const usages = task.attempts.flatMap((attempt) =>
    attempt.settlement ? [attempt.settlement.resourceUsage] : [],
  )
  const measurements = new Map<
    string,
    {
      readonly resource: string
      readonly unit: string
      consumed: number
      readonly evidenceRefs: Map<string, TaskEvidenceRef>
    }
  >()
  const debitRefs = new Set<string>()
  const evidenceRefs = new Map<string, TaskEvidenceRef>()
  for (const usage of usages) {
    for (const measurement of usage.measurements) {
      const key = canonicalJson({
        resource: measurement.resource,
        unit: measurement.unit,
      })
      const existing = measurements.get(key)
      if (existing === undefined) {
        const measurementRefs = new Map<string, TaskEvidenceRef>()
        for (const ref of measurement.evidenceRefs)
          measurementRefs.set(canonicalUsageKey(ref), ref)
        measurements.set(key, {
          resource: measurement.resource,
          unit: measurement.unit,
          consumed: measurement.consumed,
          evidenceRefs: measurementRefs,
        })
      } else {
        existing.consumed += measurement.consumed
        for (const ref of measurement.evidenceRefs)
          existing.evidenceRefs.set(canonicalUsageKey(ref), ref)
      }
    }
    for (const debitRef of usage.debitRefs) debitRefs.add(debitRef)
    for (const ref of usage.evidenceRefs)
      evidenceRefs.set(canonicalUsageKey(ref), ref)
  }
  return {
    measurements: [...measurements.entries()]
      .sort(([left], [right]) => compareCanonicalText(left, right))
      .map(([, measurement]) => ({
        resource: measurement.resource,
        unit: measurement.unit,
        consumed: measurement.consumed,
        evidenceRefs: [...measurement.evidenceRefs.entries()]
          .sort(([left], [right]) => compareCanonicalText(left, right))
          .map(([, ref]) => ref),
      })),
    debitRefs: [...debitRefs].sort(compareCanonicalText),
    evidenceRefs: [...evidenceRefs.values()],
  }
}

export function revisionResourceUsage(
  task: Pick<TaskRecord, "attempts" | "currentRevision">,
  attemptId: string,
) {
  const revised = task.attempts.findIndex(
    (attempt) => attempt.attemptId === attemptId,
  )
  const previousAttemptId = task.currentRevision?.attemptId
  const previous =
    previousAttemptId === undefined
      ? -1
      : task.attempts.findIndex(
          (attempt) => attempt.attemptId === previousAttemptId,
        )
  const through = revised === -1 ? task.attempts.length : revised + 1
  return aggregateResourceUsage({
    attempts:
      previous < through - 1
        ? task.attempts.slice(previous + 1, through)
        : task.attempts.slice(through - 1, through),
  })
}

export function directProgressReads(database: SqliteGatewayDatabaseService) {
  return {
    ...directGateReads(database),
    unread: (taskId: string) =>
      hasUnreadInputs(taskId).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
      ),
    parent: (taskId: string) =>
      database.db
        .select({ parentId: taskRows.parentId, status: taskRows.status })
        .from(taskRows)
        .where(eq(taskRows.taskId, taskId))
        .get(),
    openChildren: (taskId: string) =>
      openHoldingChildren({ database, parentTaskId: taskId }).pipe(
        Effect.map((children): ReadonlyArray<OpenChild> => children),
      ),
    merging: (taskIds: ReadonlyArray<string>) =>
      mergingTaskIds(taskIds).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.map((merging): ReadonlySet<string> => merging),
      ),
    dependents: (taskId: string) =>
      dependentsOf([taskId]).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
      ),
  }
}

export type TaskProgressReads = ReturnType<typeof directProgressReads>

export function turnEndedForMerge(
  task: Pick<
    TaskRecord,
    "standing" | "settlement" | "currentRevision" | "attempts"
  >,
) {
  return (
    isDoneTask(task) ||
    (task.standing === true &&
      task.settlement?.lifecycle !== "terminal" &&
      task.currentRevision !== undefined &&
      latestOwnAttempt(task)?.attemptId === task.currentRevision.attemptId &&
      !task.attempts.some(isActiveAttempt))
  )
}

function mergeWaitsOnItsTask(task: Pick<TaskRecord, "landing">) {
  return (
    task.landing?.some(
      (note) => note.kind === "merge_waiting" && note.inHead !== true,
    ) === true
  )
}

export function mergingAtTurnEnd(
  task: TaskRecord,
  reads: Pick<TaskProgressReads, "merging">,
) {
  if (!turnEndedForMerge(task)) return Effect.succeed(false)
  if (mergeWaitsOnItsTask(task)) return Effect.succeed(true)
  return reads
    .merging([task.taskId])
    .pipe(Effect.map((merging) => merging.has(task.taskId)))
}

export function stoppedAncestorHolding(input: {
  readonly task: TaskRecord
  readonly database: SqliteGatewayDatabaseService
  readonly reads?: TaskProgressReads | undefined
}) {
  return Effect.gen(function* () {
    const reads = input.reads ?? directProgressReads(input.database)
    if (
      parentTaskIdOf(input.task) === undefined ||
      input.task.settlement !== null ||
      input.task.attempts.some(isActiveAttempt) ||
      !(yield* reads.unread(input.task.taskId))
    )
      return undefined
    const seen = new Set<string>([input.task.taskId])
    let parentTaskId = parentTaskIdOf(input.task)
    while (parentTaskId !== undefined && !seen.has(parentTaskId)) {
      seen.add(parentTaskId)
      const parent = yield* reads.parent(parentTaskId)
      if (parent === undefined) return undefined
      if (parent.status === "stopped") return parentTaskId
      parentTaskId = parent.parentId ?? undefined
    }
    return undefined
  })
}

export function deriveStoredTaskStatus(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly task: TaskRecord
  readonly heldUnder?: string
  readonly reads?: TaskProgressReads | undefined
}) {
  return Effect.gen(function* () {
    const reads = input.reads ?? directProgressReads(input.database)
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    const released = yield* startGatesOf({
      database: input.database,
      task: input.task,
      at,
      reads,
      open: true,
    })
    const projectedInputs = new Set(
      input.task.attempts.flatMap((attempt) =>
        (attempt.dependencyResults ?? []).map((result) => result.releaseRef),
      ),
    )
    const gates = released.gates.map((gate) => ({
      ...gate,
      consumed:
        gate.consumed ||
        (gate.result !== null && projectedInputs.has(gate.result.releaseRef)),
    }))
    const facts = { task: input.task, gates }
    const open = mayBeFinishing(facts)
      ? yield* reads.openChildren(input.task.taskId)
      : []
    const derived = derivedStatusForTask({
      ...facts,
      openChildren: open,
      merging: yield* mergingAtTurnEnd(input.task, reads),
      ...(input.heldUnder === undefined ? {} : { heldUnder: input.heldUnder }),
    })
    if (derived.status === "running") {
      const placing = attemptsWaitingToRun(input.task)
      return placing.length === 0
        ? derived
        : { ...derived, waitingReasons: placing }
    }
    if (derived.status !== "waiting" && derived.status !== "done")
      return derived
    const waitingReasons = [
      ...waitReasonsOf(input.task),
      ...(yield* waitingReasonsOf({
        reads,
        task: input.task,
        gates,
        done: derived.status === "done",
      })),
    ]
    return waitingReasons.length === 0
      ? derived
      : { ...derived, waitingReasons }
  }).pipe(Effect.provide(NodeCrypto.layer))
}

function nextRunOf(task: Pick<TaskRecord, "triggers">) {
  return (task.triggers ?? [])
    .flatMap((trigger) =>
      trigger.source.kind === "schedule" &&
      trigger.nextAt !== undefined &&
      trigger.nextAt !== null
        ? [trigger.nextAt]
        : [],
    )
    .toSorted(compareCanonicalText)
    .at(0)
}

function attemptsWaitingToRun(task: TaskRecord) {
  return task.attempts.flatMap((attempt) =>
    isActiveAttempt(attempt) && attempt.waiting !== undefined
      ? [attempt.waiting.statement]
      : [],
  )
}

function deciderOf(task: TaskRecord) {
  const parentTaskId = parentTaskIdOf(task)
  return parentTaskId === undefined ? "the person" : `Task ${parentTaskId}`
}

function waitingReasonsOf(input: {
  readonly reads: TaskProgressReads
  readonly task: TaskRecord
  readonly gates: ReadonlyArray<GateState>
  readonly done: boolean
}) {
  return Effect.gen(function* () {
    const open = releasedGates(input.gates).filter(
      (gate) => gate.result === null,
    )
    if (open.length === 0 && !input.done) return []
    const loaded = new Map(
      (yield* input.reads.records(
        open.map((gate) => gate.dependency.taskId),
      )).map(({ task }) => [task.taskId, task]),
    )
    const merging = yield* input.reads.merging(
      open.map((gate) => gate.dependency.taskId),
    )
    const reasons = open.flatMap((gate): ReadonlyArray<string> => {
      const taskId = gate.dependency.taskId
      const upstream = loaded.get(taskId)
      if (upstream === undefined)
        return [
          `Waits for Task ${taskId}, which has not reached this computer yet.`,
        ]
      if (gate.recurring) {
        const next = nextRunOf(upstream)
        return [
          next === undefined
            ? `Waits for recurring Task ${taskId}'s next run, which has no time set.`
            : `Waits for recurring Task ${taskId}'s next run, at ${next}.`,
        ]
      }
      const waitingMerge = (upstream.landing ?? []).find(
        (note) => note.kind === "merge_waiting",
      )
      if (merging.has(taskId))
        return [
          `Waits for Task ${taskId}'s changes to merge into its Space folder${waitingMerge === undefined ? "." : `: ${waitingMerge.reason}`}`,
        ]
      if (isDoneTask(upstream))
        return [
          `Waits for Task ${taskId} to be settled: it is done, and ${deciderOf(upstream)} decides it.`,
        ]
      return []
    })
    if (!input.done) return reasons
    const parentTaskId = parentTaskIdOf(input.task)
    const awaiting = (yield* input.reads.dependents(input.task.taskId))
      .map((row) => row.dependentTaskId)
      .filter((taskId) => taskId !== parentTaskId)
      .toSorted(compareCanonicalText)
    return [
      ...reasons,
      ...awaiting.map(
        (taskId) =>
          `Task ${taskId} waits for this Task to be settled; ${deciderOf(input.task)} decides it.`,
      ),
    ]
  })
}
