import type { AttemptProviderResult } from "@outer/invocation-kernel/scheduler/ports/admission"
import type { TaskResultValue } from "@outer/gate/contracts/task"
import type { JournalContentObject } from "@outer/gate/contracts/journal"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { Effect, Option, Schema } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"
import {
  exportJournalContent,
  storeJournalContent,
} from "#outer/journal/content"
import { journalSpaceScope } from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal-service"
import type { StoredValuesApi } from "#outer/execution-core/stored-values"

const STORED_VALUE_UNKNOWN_CODE = "stored_value_unknown"

const WELL_FORMED_REFERENCE = /^\{\{value:([^{}\s]+)\}\}/
const REFERENCE_OPENING = /\{\{value:/g

function storedValueReferences(texts: ReadonlyArray<string>) {
  const names = new Set<string>()
  const malformed = new Set<string>()
  for (const text of texts)
    for (const opening of text.matchAll(REFERENCE_OPENING)) {
      const rest = text.slice(opening.index)
      const name = WELL_FORMED_REFERENCE.exec(rest)?.[1]
      if (name !== undefined) names.add(name)
      else {
        const closing = rest.indexOf("}}")
        malformed.add(rest.slice(0, closing === -1 ? 40 : closing + 2))
      }
    }
  return { names: [...names], malformed: [...malformed] }
}

function finalTexts(result: AttemptProviderResult) {
  return [result.summary, ...(result.body === undefined ? [] : [result.body])]
}

function promote(input: {
  readonly taskId: string
  readonly spaceId: string
  readonly names: ReadonlyArray<string>
  readonly values: Option.Option<StoredValuesApi>
}) {
  return Effect.gen(function* () {
    const store = input.values
    if (Option.isNone(store))
      return { kind: "unknown" as const, names: input.names }
    const kept: Array<{ readonly name: string; readonly text: string }> = []
    const unknown: Array<string> = []
    for (const name of input.names) {
      const loaded = yield* store.value.load({
        taskId: input.taskId,
        key: name,
      })
      if (loaded.found) kept.push({ name, text: JSON.stringify(loaded.value) })
      else unknown.push(name)
    }
    if (unknown.length > 0) return { kind: "unknown" as const, names: unknown }
    const journal = yield* Journal
    const values: Array<TaskResultValue> = []
    const objects = []
    for (const { name, text } of kept) {
      const object = yield* journal.content(text)
      const stored = yield* Schema.decodeUnknownEffect(Schema.String)(
        object.value,
      )
      objects.push(object)
      values.push({
        name,
        ref: object.digest,
        contentAddress: `sha256:${yield* durableIdentityDigest("task-result-value.v1", [stored])}`,
        bytes: new TextEncoder().encode(stored).byteLength,
      })
    }
    yield* storeJournalContent({
      database: yield* SqliteGatewayDatabase,
      scope: journalSpaceScope(input.spaceId),
      subject: input.taskId,
      objects,
    })
    return { kind: "promoted" as const, values }
  })
}

function refused(
  result: AttemptProviderResult,
  input: {
    readonly unknown: ReadonlyArray<string>
    readonly malformed: ReadonlyArray<string>
  },
) {
  const parts = [
    ...(input.unknown.length === 0
      ? []
      : [
          `The final text references stored values this Task does not have: ${input.unknown.join(", ")}.`,
        ]),
    ...(input.malformed.length === 0
      ? []
      : [
          `The final text has value references not of the form {{value:key}} with a key without spaces or braces: ${input.malformed.join(", ")}.`,
        ]),
  ]
  const message = `${STORED_VALUE_UNKNOWN_CODE}: ${parts.join(" ")} Store each with store(key, value) in a program before referencing it as {{value:key}}.`
  return {
    summary: message,
    evidenceRefs: result.evidenceRefs,
    metrics: result.metrics,
    executorClass: result.executorClass,
    metadata: {
      refusal: {
        code: STORED_VALUE_UNKNOWN_CODE,
        message,
        names: input.unknown,
        malformed: input.malformed,
      },
    },
    lifecycle: "terminal" as const,
    terminalOutcome: "failed" as const,
    failureClass: "gate_failed" as const,
    continuation: null,
  } satisfies AttemptProviderResult
}

export function withPromotedStoredValues(input: {
  readonly taskId: string
  readonly spaceId: string
  readonly result: AttemptProviderResult
  readonly values: Option.Option<StoredValuesApi>
}) {
  return Effect.gen(function* () {
    const result = input.result
    if (
      result.lifecycle !== "terminal" ||
      result.terminalOutcome !== "succeeded"
    )
      return result
    const references = storedValueReferences(finalTexts(result))
    if (references.malformed.length > 0)
      return refused(result, { unknown: [], malformed: references.malformed })
    if (references.names.length === 0) return result
    const promoted = yield* promote({
      taskId: input.taskId,
      spaceId: input.spaceId,
      names: references.names,
      values: input.values,
    })
    if (promoted.kind === "promoted")
      return { ...result, values: promoted.values }
    return refused(result, { unknown: promoted.names, malformed: [] })
  })
}

export function resultValueContent(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly values: ReadonlyArray<TaskResultValue>
}) {
  return Effect.gen(function* () {
    const exported = new Map(
      (yield* exportJournalContent({
        database: input.database,
        digests: input.values.map((value) => value.ref),
      })).map((object) => [object.digest, object] as const),
    )
    const objects: Array<JournalContentObject> = []
    for (const value of input.values) {
      const object = exported.get(value.ref)
      if (object === undefined)
        return yield* Effect.fail(
          new Error(
            `The stored value ${value.name} is not held on this computer.`,
          ),
        )
      objects.push(object)
    }
    return objects
  })
}
