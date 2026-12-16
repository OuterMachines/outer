import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping"
import {
  ProgramEffectHistory,
  ProgramEffectItem,
  type ToolProgramPublicDiagnostic,
} from "@outer/services/execution-surface"
import {
  isUnplacedJob,
  RunnerJobResultSchema,
} from "@outer/services/sandbox/runner"
import { Effect, Option, Predicate, Schema } from "effect"
import ts from "typescript"

const sourceName = Schema.NonEmptyString.check(
  Schema.isMaxLength(4096),
  Schema.isPattern(
    /^(?:inline\.ts|(?!.*\/\.{1,2}\/)[a-z0-9][a-z0-9_-]{0,63}\/[^\x00-\x1f\\]+\.ts)$/u,
  ),
)
const sourceLocation = Schema.Struct({
  source: sourceName,
  line: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  column: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
})
const captureInfo = Schema.Struct({
  entry: sourceName,
  sdk: Schema.optionalKey(Schema.String),
  files: Schema.Record(Schema.String, Schema.Struct({ source: Schema.String })),
})
export const ProgramFailureReport = Schema.Struct({
  ...ProgramEffectHistory.fields,
  location: Schema.optionalKey(sourceLocation),
  next: Schema.Literals(["reconcile", "fresh_run"]),
})
export type ProgramFailureReport = typeof ProgramFailureReport.Type

export function failureLocation(
  captured: typeof captureInfo.Type,
  message: string,
) {
  const direct = message.match(
    /^Invalid Tool Program TypeScript:\nouter-tool-program\.ts:(\d+):(\d+) - /u,
  )
  if (direct) {
    const line = Number(direct[1])
    const column = Number(direct[2])
    if (
      Number.isSafeInteger(line) &&
      line > 0 &&
      Number.isSafeInteger(column) &&
      column > 0
    )
      return { source: captured.entry, line, column }
  }
  for (const frame of message.split("\n", 32)) {
    const match = frame.match(
      /(?:\(|\s|^)(outer-tool-program-runtime\.js|inline\.ts|[a-z0-9][a-z0-9_-]{0,63}\/[^\n\r()]+?\.ts):(\d+)(?::(\d+))?\)?\s*$/u,
    )
    if (!match) continue
    const statements = match[1] === "outer-tool-program-runtime.js"
    const file = statements ? captured.entry : match[1]!
    if (!Schema.is(sourceName)(file) || !Object.hasOwn(captured.files, file))
      continue
    const line = Number(match[2]) - (statements ? 1 : 0)
    const column = Number(match[3] ?? 1) - 1
    if (
      !Number.isSafeInteger(line) ||
      line < 1 ||
      !Number.isSafeInteger(column) ||
      column < 0
    )
      continue
    const mapped = Effect.runSync(
      Effect.try(() => {
        const compiled = ts.transpileModule(captured.files[file]!.source, {
          fileName: file,
          compilerOptions: {
            sourceMap: true,
            isolatedModules: true,
            module: statements ? ts.ModuleKind.Preserve : ts.ModuleKind.ESNext,
            target: statements
              ? ts.ScriptTarget.ES2023
              : ts.ScriptTarget.ES2022,
            verbatimModuleSyntax: true,
          },
        })
        if (!compiled.sourceMapText) return undefined
        const original = originalPositionFor(
          new TraceMap(compiled.sourceMapText),
          { line, column },
        )
        if (original.line === null || original.column === null) return undefined
        return {
          source: file,
          line: original.line,
          column: original.column + 1,
        }
      }).pipe(Effect.orElseSucceed(() => undefined)),
    )
    if (mapped) return mapped
  }
  return { source: captured.entry }
}

export function capturedLocation(capture: unknown, raw: string) {
  return Schema.is(captureInfo)(capture)
    ? failureLocation(capture, raw)
    : undefined
}

const validLabel = Schema.is(ProgramEffectItem.fields.name)
const validReceipt = Schema.is(
  Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u)),
)
const absentEffect = new Set([
  "invalid_tool_input",
  "permission_denied",
  "unknown_tool",
])

function publicOperation(item: ProgramEffectItem): ProgramEffectItem {
  if (item.name === "write") return { ...item, name: "tools.files.writeText" }
  return item
}

type Pending = { item: ProgramEffectItem; completed: boolean }

export class ProgramEffects {
  private readonly operations = new Map<string, Pending>()
  private omittedCompleted = 0
  private omittedUnconfirmed = 0

  begin(operationId: string, name: string) {
    if (!Schema.is(ProgramEffectItem.fields.operationId)(operationId)) return
    if (this.operations.has(operationId)) return
    this.operations.set(operationId, {
      item: { operationId, name: validLabel(name) ? name : "tool" },
      completed: false,
    })
  }

  bridge(
    operationId: string,
    path: string,
    action?: string,
    receiptId?: string,
  ) {
    if (path === "write" || path === "run") this.begin(operationId, path)
    if (path === "__outerCommand") this.begin(operationId, "run")
    if (path === "__outerToolInPlace") this.begin(operationId, "tools.inPlace")
    if (path !== "__outerJob") return
    if (action === "run") this.begin(operationId, "run")
    if (action === "cancel_child") this.begin(operationId, "cancel")
    if (
      action === "folder_stage" ||
      action === "folder_merge" ||
      action === "folder_publish"
    )
      this.begin(operationId, "tools.files." + action.slice("folder_".length))
    if (action === "cancel" || action === "wait")
      this.begin(operationId, action)
    const effect = this.operations.get(operationId)
    if (effect && validReceipt(receiptId))
      effect.item = { ...effect.item, receiptId }
  }

  refused(operationId: string) {
    if (!this.operations.get(operationId)?.completed)
      this.operations.delete(operationId)
  }

  failed(operationId: string, error: ToolProgramPublicDiagnostic) {
    if (absentEffect.has(error.kind)) this.refused(operationId)
  }

  isCompleted(operationId: string) {
    return this.operations.get(operationId)?.completed === true
  }

  completed(operationId: string) {
    const effect = this.operations.get(operationId)
    if (effect) effect.completed = true
  }

  returned(operationId: string, path: string, value: unknown) {
    if (path !== "__outerJob") {
      if (Predicate.hasProperty(value, "refused") && value.refused)
        return this.refused(operationId)
      if (Predicate.hasProperty(value, "ok") && value.ok === false) return
      this.completed(operationId)
      return
    }
    if (
      this.operations.get(operationId)?.item.name === "run" &&
      isUnplacedJob(value)
    )
      return this.refused(operationId)
    if (!Schema.is(RunnerJobResultSchema)(value) || !value.ok) return
    if ("file" in value) {
      const effect = this.operations.get(operationId)
      if (effect && validReceipt(value.file.stageId)) {
        effect.item = { ...effect.item, receiptId: value.file.stageId }
        effect.completed = true
      }
      return
    }
    if ("taskId" in value) return this.completed(operationId)
    if (!("receiptId" in value)) return
    const { receiptId, state } = value
    if (!validReceipt(receiptId)) return
    const effect = this.operations.get(operationId)
    if (effect) effect.item = { ...effect.item, receiptId }
    for (const [id, prior] of this.operations) {
      if (prior.completed || prior.item.receiptId !== receiptId) continue
      if (prior.item.name === "cancel") {
        if (state === "canceled") prior.completed = true
      } else if (prior.item.name === "wait" && value.timedOut === true) {
        this.refused(id)
      } else if (state === "failed" && value.exitCode !== undefined) {
        if (prior.item.name === "run") prior.completed = true
        else this.refused(id)
      } else if (state === "completed") {
        if (
          prior.item.name === "wait" &&
          !Object.values(value.outputs).some((x) => x.status === "committed")
        )
          this.refused(id)
        else prior.completed = true
      } else if (
        !value.independent &&
        (state === "failed" || state === "canceled")
      )
        this.refused(id)
    }
  }

  restore(history: ProgramEffectHistory) {
    for (const item of history.completed)
      this.operations.set(item.operationId, { item, completed: true })
    for (const item of history.unconfirmed)
      this.operations.set(item.operationId, { item, completed: false })
    this.omittedCompleted = history.omittedCompleted
    this.omittedUnconfirmed = history.omittedUnconfirmed
  }

  history(): ProgramEffectHistory {
    const completed: ProgramEffectItem[] = []
    const unconfirmed: ProgramEffectItem[] = []
    let omittedCompleted = this.omittedCompleted
    let omittedUnconfirmed = this.omittedUnconfirmed
    for (const effect of this.operations.values()) {
      const items = effect.completed ? completed : unconfirmed
      if (items.length === 32) {
        if (effect.completed) omittedCompleted++
        else omittedUnconfirmed++
      } else items.push(effect.item)
    }
    return { completed, unconfirmed, omittedCompleted, omittedUnconfirmed }
  }

  review() {
    const history = this.history()
    const references = (items: readonly ProgramEffectItem[]) =>
      items
        .slice(0, 4)
        .map((item) =>
          item.receiptId
            ? item.operationId + " " + item.receiptId
            : item.operationId,
        )
        .join(", ")
    const summary = [
      "Review the original Task and receipts before starting again.",
    ]
    if (history.completed.length)
      summary.push(
        "Completed effects include " + references(history.completed) + ".",
      )
    if (history.unconfirmed.length)
      summary.push(
        "Unconfirmed effects include " + references(history.unconfirmed) + ".",
      )
    return summary.join(" ")
  }

  failure(
    capture: unknown,
    raw: string | undefined,
    declared?: ProgramFailureReport["location"],
  ): ProgramFailureReport {
    const parsed = Option.getOrUndefined(
      Schema.decodeUnknownOption(captureInfo)(capture),
    )
    const history = this.history()
    const location = Schema.is(sourceLocation)(declared)
      ? declared
      : parsed
        ? failureLocation(parsed, raw ?? "")
        : undefined
    const uncertain =
      history.unconfirmed.length > 0 ||
      history.omittedUnconfirmed > 0 ||
      raw?.startsWith("interrupted:")
    const report: ProgramFailureReport = {
      ...history,
      next: uncertain ? "reconcile" : "fresh_run",
    }
    const positioned = location ? { ...report, location } : report
    if (parsed?.sdk !== "outer.places.v1") return positioned
    return {
      ...positioned,
      completed: report.completed.map(publicOperation),
      unconfirmed: report.unconfirmed.map(publicOperation),
    }
  }
}

export function renderProgramFailure(report: ProgramFailureReport) {
  const lines: string[] = []
  const { location } = report
  if (location) {
    const { source, line, column } = location
    lines.push(
      line === undefined
        ? "Source " + source
        : "Source " + source + ":" + line + ":" + column,
    )
  }
  function list(
    title: string,
    items: readonly ProgramEffectItem[],
    omitted: number,
  ) {
    lines.push(title)
    if (!items.length && !omitted) lines.push("None recorded.")
    for (const item of items.slice(0, 6)) {
      lines.push(
        "- " +
          item.operationId +
          " " +
          item.name +
          (item.receiptId ? " " + item.receiptId : ""),
      )
    }
    const remaining = omitted + Math.max(0, items.length - 6)
    if (remaining)
      lines.push(
        String(remaining) + " more. Review the original Task before retrying.",
      )
  }
  list("Completed effects", report.completed, report.omittedCompleted)
  list("Unconfirmed effects", report.unconfirmed, report.omittedUnconfirmed)
  if (report.next === "reconcile")
    lines.push(
      "Reconcile the original operations and receipts before retrying. They may have completed.",
    )
  lines.push(
    "Keep completed effects. Correct the remaining work and use program_run for a new execution. program_resume cannot restart this execution.",
  )
  return lines
}
