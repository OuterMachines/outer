import { Effect, Schema } from "effect"
import {
  TaskInspectionArtifactSchema,
  TaskInspectionEntrySchema,
  TaskInspectionSchema,
} from "@outer/gate/contracts/task-inspection"
import {
  type EffectCheckSchema,
  type InspectionInputSchema,
} from "#environment-driver/contracts"
import { observationTime } from "#environment-driver/observations"

const equal = Schema.toEquivalence(Schema.Json)

function isObject(value: Schema.Json): value is Schema.JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function selected(
  value: Schema.Json,
  pointer: string,
): Schema.Json | undefined {
  if (pointer === "") return value
  let current: Schema.Json = value
  for (const part of pointer.slice(1).split("/")) {
    const key = part.replaceAll("~1", "/").replaceAll("~0", "~")
    if (
      current === null ||
      typeof current !== "object" ||
      !Object.hasOwn(current, key)
    )
      return undefined
    const next: Schema.Json | undefined = isObject(current)
      ? current[key]
      : current[Number(key)]
    if (next === undefined) return undefined
    current = next
  }
  return current
}

export function verifyRetainedEffect<E, R>(
  input: Exclude<typeof EffectCheckSchema.Type, { readonly kind: "file" }>,
  inspect: (
    selection: typeof InspectionInputSchema.Type,
  ) => Effect.Effect<Schema.Json, E, R>,
) {
  return Effect.gen(function* () {
    const observedAt = yield* observationTime
    const assertion: Schema.Json = input
    const unavailable = (reason: string) => ({
      status: "unavailable",
      assertion,
      observedAt,
      reason,
    })
    return yield* Effect.gen(function* () {
      if (input.kind === "artifact") {
        const artifact = yield* inspect({
          taskId: input.taskId,
          view: "artifact",
          contentAddress: input.contentAddress,
        }).pipe(
          Effect.flatMap(
            Schema.decodeUnknownEffect(TaskInspectionArtifactSchema),
          ),
        )
        if (artifact.content.status !== "available")
          return unavailable(artifact.content.reason)
        return {
          status:
            artifact.content.sha256 === input.sha256 ? "passed" : "failed",
          assertion,
          observedAt,
          scope: "retained_artifact_bytes",
          evidence: artifact,
        }
      }
      if (input.kind === "journal") {
        const entry = yield* inspect({
          taskId: input.taskId,
          view: "entry",
          entryId: input.entryId,
        }).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(TaskInspectionEntrySchema)),
        )
        if (!entry.valueAvailable || entry.truncated)
          return unavailable("entry_unavailable_or_partial")
        const observed = selected(entry.value, input.pointer)
        if (
          observed === undefined ||
          JSON.stringify(observed).includes("[redacted]")
        )
          return unavailable("selected_value_unavailable")
        return {
          status: equal(observed, input.equals) ? "passed" : "failed",
          assertion,
          observedAt,
          scope: "retained_journal_value",
          evidence: { entry: entry.entry, observed },
        }
      }
      const snapshot = yield* inspect({ taskId: input.taskId }).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(TaskInspectionSchema)),
      )
      if (snapshot.task.outcome === null)
        return unavailable("task_outcome_not_retained")
      return {
        kind: "task",
        taskId: input.taskId,
        expected: input.outcome,
        observed: snapshot.task.outcome,
        status: snapshot.task.outcome === input.outcome ? "passed" : "failed",
        observedAt,
        assertion,
        scope: "retained_task_outcome",
      }
    }).pipe(
      Effect.catch(() =>
        Effect.succeed(unavailable("inspection_refused_or_unavailable")),
      ),
      Effect.map(JSON.stringify),
      Effect.flatMap(
        Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json)),
      ),
    )
  })
}
