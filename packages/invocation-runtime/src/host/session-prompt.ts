import {
  type RunnerPromptPart,
  RunnerPromptPartSchema,
} from "@outer/invocation-runtime-protocol"
import { canonicalJson, canonicalJsonBytes } from "@outer/utils/canonical-json"
import * as Crypto from "@outer/utils/crypto"
import type { ExecutorToolSpec } from "@outer/processor/executor"
import { Effect, Option, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import * as Hex from "effect/encoding/Hex"

const PROMPT_KEPT_FOLDER = "system-prompt"
const REMOVED_PART_CHARACTERS = 200

const CHANGED_OPENING =
  "Outer: your instructions changed since you were last told. Each part below replaces what you were told before about the same thing; everything else you were told still holds."
const GONE_OPENING = "This no longer holds:"

const KeptPromptSchema = Schema.Struct({
  sent: Schema.NullOr(Schema.Array(RunnerPromptPartSchema)),
  told: Schema.Array(RunnerPromptPartSchema),
  tools: Schema.String,
})
type KeptPrompt = Schema.Schema.Type<typeof KeptPromptSchema>

const KeptPromptRecordSchema = Schema.fromJsonString(KeptPromptSchema)

export type PromptParts = ReadonlyArray<RunnerPromptPart>

export type PromptSession = {
  readonly processorDir: string
  readonly harness: string
  readonly sessionId: string
}

function keptPromptFile(session: PromptSession) {
  return Effect.map(Path, (path) =>
    path.join(
      session.processorDir,
      PROMPT_KEPT_FOLDER,
      encodeURIComponent(session.harness),
      encodeURIComponent(session.sessionId),
    ),
  )
}

export function keptPrompt(session: PromptSession) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    return yield* Schema.decodeUnknownEffect(KeptPromptRecordSchema)(
      yield* fileSystem.readFileString(yield* keptPromptFile(session)),
    )
  }).pipe(
    Effect.map(Option.some),
    Effect.orElseSucceed(() => Option.none<KeptPrompt>()),
  )
}

export function keepPrompt(session: PromptSession, kept: KeptPrompt) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const file = yield* keptPromptFile(session)
    yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true })
    yield* fileSystem.writeFileString(
      file,
      yield* Schema.encodeEffect(KeptPromptRecordSchema)(kept),
    )
  })
}

const INPUTS_GIVEN_FOLDER = "inputs-given"

const InputsGivenSchema = Schema.Struct({
  attemptId: Schema.String,
  replyBefore: Schema.NullOr(Schema.String),
  inputRefs: Schema.Array(Schema.String),
})
type InputsGiven = Schema.Schema.Type<typeof InputsGivenSchema>

const InputsGivenRecordSchema = Schema.fromJsonString(InputsGivenSchema)

function inputsGivenFile(session: PromptSession) {
  return Effect.map(Path, (path) =>
    path.join(
      session.processorDir,
      INPUTS_GIVEN_FOLDER,
      encodeURIComponent(session.harness),
      encodeURIComponent(session.sessionId),
    ),
  )
}

export function inputsGiven(session: PromptSession, attemptId: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const record = yield* Schema.decodeUnknownEffect(InputsGivenRecordSchema)(
      yield* fileSystem.readFileString(yield* inputsGivenFile(session)),
    )
    return record.attemptId === attemptId
      ? Option.some(record)
      : Option.none<InputsGiven>()
  }).pipe(Effect.orElseSucceed(() => Option.none<InputsGiven>()))
}

export function keepInputsGiven(input: {
  readonly session: PromptSession
  readonly attemptId: string
  readonly inputRefs: ReadonlyArray<string>
  readonly replyBefore: string | null | undefined
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const file = yield* inputsGivenFile(input.session)
    const before = yield* inputsGiven(input.session, input.attemptId)
    const replyBefore =
      input.replyBefore !== undefined
        ? input.replyBefore
        : Option.match(before, {
            onNone: () => undefined,
            onSome: (kept) => kept.replyBefore,
          })
    if (replyBefore === undefined) return
    const record: InputsGiven = {
      attemptId: input.attemptId,
      replyBefore,
      inputRefs: [
        ...new Set([
          ...Option.match(before, {
            onNone: () => [],
            onSome: (kept) => kept.inputRefs,
          }),
          ...input.inputRefs,
        ]),
      ],
    }
    const staged = `${file}.writing`
    yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true })
    yield* fileSystem.writeFileString(
      staged,
      yield* Schema.encodeEffect(InputsGivenRecordSchema)(record),
    )
    yield* fileSystem.rename(staged, file)
  })
}

export function forgetInputsGiven(session: PromptSession) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    yield* fileSystem.remove(yield* inputsGivenFile(session), { force: true })
  })
}

export function promptLines(
  id: string,
  lines: ReadonlyArray<string>,
): PromptParts {
  return lines.flatMap((line) => promptSlot(`${id}:${line.trim()}`, line))
}

export function promptSlot(
  id: string,
  text: string | undefined,
  options: Pick<RunnerPromptPart, "gone"> & {
    readonly change?: RunnerPromptPart["change"]
  } = {},
): PromptParts {
  const trimmed = text?.trim() ?? ""
  return trimmed.length === 0
    ? []
    : [{ change: "told", ...options, id, text: trimmed }]
}

export function distinctParts(parts: PromptParts): PromptParts {
  const seen = new Map<string, number>()
  return parts.map((part) => {
    const count = (seen.get(part.id) ?? 0) + 1
    seen.set(part.id, count)
    return count === 1 ? part : { ...part, id: `${part.id}#${count}` }
  })
}

export function withGoneParts(
  told: PromptParts | undefined,
  current: PromptParts,
): PromptParts {
  const present = new Set(current.map((part) => part.id))
  return [
    ...current,
    ...(told ?? []).flatMap(
      (part): PromptParts =>
        part.gone === undefined || present.has(part.id)
          ? []
          : [{ id: part.id, text: part.gone, change: "told", gone: part.gone }],
    ),
  ]
}

export function promptToolsKey(
  tools: ReadonlyArray<ExecutorToolSpec>,
  nativeTools: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const digest = yield* (yield* Crypto.Crypto).digest(
      "SHA-256",
      canonicalJsonBytes([
        tools
          .filter((tool) => (tool.exposure ?? "direct") === "direct")
          .map((tool) => [
            tool.name,
            tool.description ?? null,
            tool.parameters ?? null,
          ]),
        [...nativeTools].sort(),
      ]),
    )
    return `sha256:${Hex.encode(digest)}`
  })
}

function rebuildsKey(parts: PromptParts) {
  return canonicalJson(
    parts.flatMap((part) =>
      part.change === "rebuilds" ? [[part.id, part.text]] : [],
    ),
  )
}

export function sentAgain(
  kept: KeptPrompt | undefined,
  current: PromptParts,
  tools: string,
): PromptParts | undefined {
  return kept === undefined ||
    kept.sent === null ||
    kept.tools !== tools ||
    rebuildsKey(kept.sent) !== rebuildsKey(current)
    ? undefined
    : kept.sent
}

function listed(entries: ReadonlyArray<{ readonly text: string }>) {
  return entries.some((entry) => entry.text.includes("\n"))
    ? entries.map((entry) => `- ${entry.text}`).join("\n")
    : entries.map((entry) => entry.text).join(", ")
}

function changedList(
  list: NonNullable<RunnerPromptPart["list"]>,
  before: RunnerPromptPart["list"],
) {
  const told = new Map(
    (before?.entries ?? []).map((entry) => [entry.id, entry.text]),
  )
  const now = new Set(list.entries.map((entry) => entry.id))
  const added = list.entries.filter(
    (entry) => told.get(entry.id) !== entry.text,
  )
  const removed = (before?.entries ?? []).filter((entry) => !now.has(entry.id))
  return [
    ...(added.length === 0 ? [] : [`${list.added}\n${listed(added)}`]),
    ...(removed.length === 0
      ? []
      : [`${list.removed}\n${removed.map((entry) => entry.id).join(", ")}`]),
  ]
}

function removedPartLine(part: RunnerPromptPart) {
  const line = part.text.split("\n", 1)[0] ?? ""
  return line.length <= REMOVED_PART_CHARACTERS
    ? line
    : `${line.slice(0, REMOVED_PART_CHARACTERS).trimEnd()}…`
}

export function promptChanges(
  toldBefore: PromptParts,
  currentParts: PromptParts,
  rebuilds: boolean,
): string | undefined {
  const toldOf = (parts: PromptParts) =>
    parts.filter(
      (part) =>
        part.change === "told" || (part.change === "rebuilds" && !rebuilds),
    )
  const told = toldOf(toldBefore)
  const current = toldOf(currentParts)
  const before = new Map(told.map((part) => [part.id, part]))
  const now = new Set(current.map((part) => part.id))
  const changed = current.flatMap((part) => {
    const was = before.get(part.id)
    if (
      was?.text === part.text &&
      canonicalJson(was.list?.entries ?? []) ===
        canonicalJson(part.list?.entries ?? [])
    )
      return []
    return part.list === undefined
      ? [part.text]
      : changedList(part.list, was?.list)
  })
  const removed = told.filter(
    (part) => !now.has(part.id) && part.gone === undefined,
  )
  const gone = removed.flatMap((part) =>
    part.list === undefined
      ? [`- ${removedPartLine(part)}`]
      : part.list.entries.length === 0
        ? []
        : [
            `- ${part.list.removed} ${part.list.entries.map((entry) => entry.id).join(", ")}`,
          ],
  )
  return changed.length === 0 && gone.length === 0
    ? undefined
    : [
        CHANGED_OPENING,
        ...changed,
        ...(gone.length === 0 ? [] : [[GONE_OPENING, ...gone].join("\n")]),
      ].join("\n\n")
}
