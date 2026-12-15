import {
  Clock,
  Effect,
  FileSystem,
  Option,
  Path,
  Schema,
  Stdio,
  Stream,
} from "effect"
import type { TaskBudgetUse } from "@outer/gate/contracts/task-execution"
import { createHash } from "node:crypto"
import type { TurnAddress } from "@outer/gate/contracts/turn-intake"
import {
  APP_UPLOAD_SCHEMA_VERSION,
  type AppUploadReference,
  AppUploadReferenceSchema,
  AppUploadStatusSchema,
} from "@outer/gate/contracts/apps"
import {
  OUTER_UPLOAD_SENT_WHOLE_MAX_BYTES,
  sendUploadInChunks,
} from "@outer/sdk/gate/client"
import { followTask, readTaskStatus, readTranscript } from "#cli/follow"
import {
  bold,
  cliError,
  colorEnabled,
  dim,
  interactive,
  writeErr,
  writeJson,
  writeOut,
} from "#cli/output"
import {
  decodeData,
  loadSession,
  type Session,
  type SessionOptions,
} from "#cli/session"
import * as Crypto from "@outer/utils/crypto"
import * as Base64 from "effect/encoding/Base64"

type CliEnvironment = Readonly<Record<string, string | undefined>>

type Common = {
  readonly session: SessionOptions
  readonly json: boolean
  readonly environment: CliEnvironment
}

const MeSchema = Schema.Struct({
  user: Schema.Struct({
    id: Schema.String,
    role: Schema.optional(Schema.String),
    defaultSpaceSlug: Schema.optional(Schema.NullOr(Schema.String)),
  }),
})

const SpacesSchema = Schema.Struct({
  spaces: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      slug: Schema.String,
      displayName: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
})

const TaskRowSchema = Schema.Struct({
  taskId: Schema.String,
  title: Schema.optional(Schema.String),
  statusLine: Schema.optional(Schema.String),
  status: Schema.optional(Schema.String),
  updatedAt: Schema.optional(Schema.String),
  shortId: Schema.optional(Schema.String),
})

const TasksSchema = Schema.Struct({ task: Schema.Array(TaskRowSchema) })

const TurnAnswerSchema = Schema.Struct({
  outcome: Schema.Struct({
    kind: Schema.String,
    spaceId: Schema.String,
    taskId: Schema.String,
  }),
})

const PairingSchema = Schema.Struct({
  pairingId: Schema.String,
  code: Schema.String,
  expiresAt: Schema.String,
})

function session(common: Common) {
  return loadSession({
    options: common.session,
    environment: common.environment,
  })
}

export function whoami(common: Common) {
  return Effect.gen(function* () {
    const active = yield* session(common)
    const me = yield* decodeData(MeSchema, yield* active.call("users.me.get"))
    if (common.json) {
      yield* writeJson({
        user: me.user.id,
        role: me.user.role ?? null,
        defaultSpace: me.user.defaultSpaceSlug ?? null,
        gateway: active.connection.gatewayUrl,
        profile: active.profile ?? null,
      })
      return
    }
    yield* writeOut(
      `${me.user.id} at ${active.connection.gatewayUrl}${active.profile === undefined ? "" : ` (profile ${active.profile})`}`,
    )
  })
}

export function spaces(common: Common) {
  return Effect.gen(function* () {
    const active = yield* session(common)
    const me = yield* decodeData(MeSchema, yield* active.call("users.me.get"))
    const listed = yield* decodeData(
      SpacesSchema,
      yield* active.call("spaces.list"),
    )
    const rows = listed.spaces.map((space) => ({
      slug: space.slug,
      name: space.displayName ?? space.slug,
      id: space.id,
      default: space.slug === me.user.defaultSpaceSlug,
    }))
    if (common.json) {
      yield* writeJson({ spaces: rows })
      return
    }
    if (rows.length === 0) {
      yield* writeOut("No Spaces yet.")
      return
    }
    const width = Math.max(...rows.map((row) => row.slug.length))
    for (const row of rows)
      yield* writeOut(
        `${row.default ? "*" : " "} ${row.slug.padEnd(width)}  ${row.name}`,
      )
  })
}

export function tasks(
  common: Common & {
    readonly space: string | undefined
    readonly status: string | undefined
    readonly limit: number
  },
) {
  return Effect.gen(function* () {
    const active = yield* session(common)
    const query = Object.fromEntries(
      [
        ["spaceSlug", common.space],
        ["status", common.status],
      ].flatMap(([name, value]) =>
        value === undefined ? [] : [[name, value]],
      ),
    )
    const listed = yield* decodeData(
      TasksSchema,
      yield* active.call(
        "task.list",
        Object.keys(query).length === 0 ? {} : { query },
      ),
    )
    const rows = [...listed.task]
      .sort((left, right) =>
        (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""),
      )
      .slice(0, common.limit)
    if (common.json) {
      yield* writeJson({
        tasks: rows.map((row) => ({
          taskId: row.taskId,
          shortId: row.shortId ?? null,
          title: row.title ?? row.statusLine ?? null,
          status: row.status ?? null,
          updatedAt: row.updatedAt ?? null,
        })),
      })
      return
    }
    if (rows.length === 0) {
      yield* writeOut("No Tasks.")
      return
    }
    const color = yield* colorEnabled(common.environment)
    for (const row of rows)
      yield* writeOut(
        `${row.taskId}  ${(row.status ?? "").padEnd(10)}  ${row.title ?? row.statusLine ?? ""}${row.updatedAt === undefined ? "" : `  ${dim(row.updatedAt, color)}`}`,
      )
  })
}

function budgetAmount(meter: TaskBudgetUse["meter"], amount: number) {
  if (meter === "usd") return `$${(amount / 1_000_000).toFixed(2)}`
  if (meter === "time") return `${amount}s`
  return `${amount}`
}

function budgetLine(use: TaskBudgetUse) {
  const period =
    use.period === "month"
      ? ` this month${use.month === undefined ? "" : ` (${use.month})`}`
      : ""
  return `Budget ${use.meter}${period}: ${budgetAmount(use.meter, use.spent)} of ${budgetAmount(use.meter, use.limit)} spent by it and the Tasks below it, ${budgetAmount(use.meter, use.left)} left`
}

export function taskShow(
  common: Common & { readonly taskId: string; readonly last: number },
) {
  return Effect.gen(function* () {
    const active = yield* session(common)
    const view = yield* readTaskStatus(active, common.taskId)
    const transcript = yield* readTranscript(active, common.taskId, undefined)
    const recent = transcript.items
      .filter(
        (item) =>
          (item.kind === "turn" && item.person !== undefined) ||
          (item.kind === "message" && item.text !== null),
      )
      .slice(-common.last)
    if (common.json) {
      yield* writeJson({
        taskId: common.taskId,
        title: view.task.title ?? null,
        status: view.task.status ?? null,
        result: view.task.settlement?.terminalOutcome?.summary ?? null,
        budgets: view.task.budgetUse ?? [],
        messages: recent.map((item) => ({
          kind: item.kind,
          at: item.authoredAt,
          text:
            item.kind === "message"
              ? item.text
              : item.kind === "turn"
                ? item.summary
                : null,
        })),
        threads: transcript.threads.map((thread) => thread.taskId),
      })
      return
    }
    const color = yield* colorEnabled(common.environment)
    yield* writeOut(
      `${bold(view.task.title ?? common.taskId, color)}  ${view.task.status ?? ""}`,
    )
    const result = view.task.settlement?.terminalOutcome?.summary
    if (result !== undefined) yield* writeOut(`Result: ${result}`)
    for (const use of view.task.budgetUse ?? [])
      yield* writeOut(budgetLine(use))
    for (const item of recent)
      yield* writeOut(
        item.kind === "turn"
          ? dim(`> ${item.summary}`, color)
          : item.kind === "message"
            ? (item.text ?? "")
            : "",
      )
    for (const thread of transcript.threads)
      yield* writeOut(dim(`↳ child task ${thread.taskId}`, color))
  })
}

export function taskStop(
  common: Common & {
    readonly taskId: string
    readonly reason: string | undefined
  },
) {
  return Effect.gen(function* () {
    const active = yield* session(common)
    yield* active.call("task.stop", {
      path: { taskId: common.taskId },
      body: common.reason === undefined ? {} : { reason: common.reason },
    })
    if (common.json) {
      yield* writeJson({ taskId: common.taskId, stopped: true })
      return
    }
    yield* writeOut(`Stopped ${common.taskId}.`)
  })
}

const SentTurnSchema = Schema.Struct({
  submission: Schema.Struct({
    metadata: Schema.optional(
      Schema.Struct({ clientMessageId: Schema.optional(Schema.String) }),
    ),
  }),
})

function sentTurn(active: Session, taskId: string, requestId: string) {
  return readTranscript(active, taskId, undefined).pipe(
    Effect.map((transcript) =>
      transcript.items
        .flatMap((item) => (item.kind === "turn" ? [item] : []))
        .findLast((item) =>
          Option.match(Schema.decodeUnknownOption(SentTurnSchema)(item.turn), {
            onNone: () => false,
            onSome: (turn) =>
              turn.submission.metadata?.clientMessageId === requestId,
          }),
        ),
    ),
    Effect.orElseSucceed(() => undefined),
  )
}

function sinceTime(text: string | undefined) {
  if (text === undefined) return Effect.succeed(undefined)
  const time = Date.parse(text)
  return Number.isNaN(time)
    ? Effect.fail(
        cliError(
          "invalid_arguments",
          "--since takes a time such as 2026-10-25T01:30:00Z.",
        ),
      )
    : Effect.succeed(time)
}

export function taskFollow(
  common: Common & {
    readonly taskId: string
    readonly since: string | undefined
  },
) {
  return Effect.gen(function* () {
    const since = yield* sinceTime(common.since)
    const active = yield* session(common)
    yield* followTask({
      session: active,
      taskId: common.taskId,
      since,
      output: {
        json: common.json,
        color: yield* colorEnabled(common.environment),
      },
    })
  })
}

const MAX_STDIN_MESSAGE_BYTES = 2 * 1024 * 1024

type StdinTextState = {
  readonly chunks: Array<Uint8Array>
  size: number
}

const readStdinText = Effect.gen(function* () {
  if (yield* interactive) return ""
  const stdio = yield* Stdio.Stdio
  const collected = yield* stdio.stdin.pipe(
    Stream.runFoldEffect(
      (): StdinTextState => ({ chunks: [], size: 0 }),
      (state, chunk) => {
        const nextSize = state.size + chunk.byteLength
        if (nextSize > MAX_STDIN_MESSAGE_BYTES)
          return Effect.fail(
            cliError(
              "invalid_arguments",
              "Standard input exceeds the 2 MiB message limit.",
            ),
          )
        state.chunks.push(chunk)
        state.size = nextSize
        return Effect.succeed(state)
      },
    ),
  )
  const merged = new Uint8Array(collected.size)
  let offset = 0
  for (const chunk of collected.chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(merged)
})

function messageText(words: ReadonlyArray<string>, withFiles: boolean) {
  return Effect.gen(function* () {
    const readsStdin = words.includes("-") || (words.length === 0 && !withFiles)
    const typed = words
      .filter((word) => word !== "-")
      .join(" ")
      .trim()
    const piped = readsStdin ? (yield* readStdinText).trim() : ""
    const text = [typed, piped].filter((part) => part !== "").join("\n\n")
    if (text === "" && !withFiles)
      return yield* cliError(
        "invalid_arguments",
        "Give a message, or pipe one in on stdin.",
      )
    return text
  })
}

const SpaceTreeSchema = Schema.Struct({
  rootRef: Schema.Struct({
    rootSpaceRef: Schema.Struct({ spaceId: Schema.String }),
  }),
})

const TaskSpaceSchema = Schema.Struct({
  task: Schema.Struct({
    spaceRef: Schema.Struct({ spaceId: Schema.String }),
  }),
})

const SENT_FILE_REFUSED_CHARACTERS = /[\u0000-\u001f\u007f/\\:*?"<>|]/gu

function sentFileName(name: string) {
  return (
    name.replaceAll(SENT_FILE_REFUSED_CHARACTERS, "_").trim().slice(0, 160) ||
    "file"
  )
}

function sentFile(input: {
  readonly active: Session
  readonly spaceId: string
  readonly uploadId: string
  readonly file: string
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const info = yield* fs
      .stat(input.file)
      .pipe(
        Effect.mapError(() =>
          cliError("invalid_arguments", `${input.file} could not be read.`),
        ),
      )
    const sizeBytes = Number(info.size)
    if (info.type !== "File" || sizeBytes === 0)
      return yield* cliError(
        "invalid_arguments",
        `${input.file} is not a file with something in it.`,
      )
    const fileName = sentFileName(path.basename(input.file))
    const mediaType = "application/octet-stream"
    const unreadable = () =>
      cliError("failed", `${input.file} could not be read.`)
    if (sizeBytes <= OUTER_UPLOAD_SENT_WHOLE_MAX_BYTES)
      return yield* decodeData(
        AppUploadReferenceSchema,
        yield* input.active.call("uploads.hold", {
          body: {
            schemaVersion: APP_UPLOAD_SCHEMA_VERSION,
            uploadId: input.uploadId,
            spaceId: input.spaceId,
            fileName,
            mediaType,
            dataBase64: Base64.encode(
              yield* fs.readFile(input.file).pipe(Effect.mapError(unreadable)),
            ),
          },
        }),
      )
    const named = { path: { uploadId: input.uploadId } }
    const status = (data: Schema.Json) =>
      decodeData(AppUploadStatusSchema, data)
    const whole = createHash("sha256")
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* fs
          .open(input.file, { flag: "r" })
          .pipe(Effect.mapError(unreadable))
        return yield* sendUploadInChunks({
          transport: {
            start: input.active
              .call("uploads.start", {
                ...named,
                body: {
                  schemaVersion: APP_UPLOAD_SCHEMA_VERSION,
                  spaceId: input.spaceId,
                  fileName,
                  mediaType,
                  sizeBytes,
                },
              })
              .pipe(Effect.flatMap(status)),
            status: input.active
              .call("uploads.status", named)
              .pipe(Effect.flatMap(status)),
            append: (chunk) =>
              input.active
                .call("uploads.append", { ...named, body: chunk })
                .pipe(Effect.flatMap(status)),
            complete: (completion) =>
              input.active
                .call("uploads.complete", { ...named, body: completion })
                .pipe(Effect.flatMap(status)),
            retryable: (failure) =>
              failure.code === "no_gateway" || failure.code === "failed",
          },
          source: {
            sizeBytes,
            read: (offset, length) =>
              Effect.gen(function* () {
                yield* handle.seek(BigInt(offset), "start")
                const read = yield* handle
                  .readAlloc(length)
                  .pipe(Effect.mapError(unreadable))
                return Option.getOrElse(read, () => new Uint8Array(0))
              }),
          },
          encodeChunk: (bytes) =>
            Effect.sync(() =>
              Buffer.from(
                bytes.buffer,
                bytes.byteOffset,
                bytes.byteLength,
              ).toString("base64"),
            ),
          chunkDigest: (bytes) =>
            Effect.sync(
              () =>
                `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
            ),
          wholeDigest: {
            update: (bytes) =>
              Effect.sync(() => {
                whole.update(bytes)
              }),
            finalize: Effect.sync(() => `sha256:${whole.digest("hex")}`),
          },
        }).pipe(
          Effect.mapError((failure) =>
            failure._tag === "OuterUploadIncomplete"
              ? cliError("failed", `${input.file}: ${failure.message}`)
              : failure,
          ),
        )
      }),
    )
  })
}

function attachmentPart(upload: AppUploadReference) {
  return {
    kind: "attachment",
    mediaType: upload.mediaType,
    metadata: {
      pairedUpload: {
        schemaVersion: upload.schemaVersion,
        reference: upload.reference,
        uploadId: upload.uploadId,
        spaceSlug: upload.spaceSlug,
        fileName: upload.fileName,
        mediaType: upload.mediaType,
        sizeBytes: upload.sizeBytes,
        contentSha256: upload.contentSha256,
      },
    },
  }
}

export function send(
  common: Common & {
    readonly words: ReadonlyArray<string>
    readonly to:
      | { readonly kind: "main" }
      | { readonly kind: "space"; readonly slug: string }
      | { readonly kind: "task"; readonly taskId: string }
    readonly detach: boolean
    readonly files: ReadonlyArray<string>
  },
) {
  return Effect.gen(function* () {
    const active = yield* session(common)
    const text = yield* messageText(common.words, common.files.length > 0)
    const crypto = yield* Crypto.Crypto
    const requestId = `cli_${yield* crypto.randomUUIDv4}`
    const spaceIdOf = (slug: string) =>
      Effect.gen(function* () {
        const listed = yield* decodeData(
          SpacesSchema,
          yield* active.call("spaces.list"),
        )
        const space = listed.spaces.find(
          (candidate) => candidate.slug === slug || candidate.id === slug,
        )
        if (space === undefined)
          return yield* cliError("invalid_arguments", `No Space named ${slug}.`)
        return space.id
      })
    const to: TurnAddress =
      common.to.kind === "task"
        ? { kind: "task", taskId: common.to.taskId }
        : common.to.kind === "space"
          ? { kind: "space", spaceId: yield* spaceIdOf(common.to.slug) }
          : { kind: "main" }
    const filesSpaceId =
      common.files.length === 0
        ? ""
        : to.kind === "space"
          ? to.spaceId
          : to.kind === "task"
            ? (yield* decodeData(
                TaskSpaceSchema,
                yield* active.call("task.get", {
                  path: { taskId: to.taskId },
                }),
              )).task.spaceRef.spaceId
            : (yield* decodeData(
                SpaceTreeSchema,
                yield* active.call("spaces.personalTree.get"),
              )).rootRef.rootSpaceRef.spaceId
    const uploads: Array<AppUploadReference> = []
    for (const [index, file] of common.files.entries())
      uploads.push(
        yield* sentFile({
          active,
          spaceId: filesSpaceId,
          uploadId: `upload.${index}.${requestId}`,
          file,
        }),
      )
    const requestedAt = yield* Clock.currentTimeMillis
    const answer = yield* decodeData(
      TurnAnswerSchema,
      yield* active.call("turns.submit", {
        body: {
          idempotencyKey: requestId,
          to,
          submission: {
            kind: "prompt",
            ...(text === ""
              ? {
                  summary: uploads.map((upload) => upload.fileName).join(", "),
                }
              : {}),
            parts: [
              ...(text === "" ? [] : [{ kind: "text", text }]),
              ...uploads.map(attachmentPart),
            ],
            metadata: { clientMessageId: requestId },
          },
          requestedAt: new Date(requestedAt).toISOString(),
        },
      }),
    )
    const taskId = answer.outcome.taskId
    if (common.json) {
      const sent = yield* sentTurn(active, taskId, requestId)
      yield* writeJson({
        type: answer.outcome.kind,
        taskId,
        spaceId: answer.outcome.spaceId,
        turnId: sent?.turnId ?? null,
        at: sent?.authoredAt ?? new Date(requestedAt - 1_000).toISOString(),
      })
    }
    if (common.detach) {
      if (!common.json) yield* writeOut(taskId)
      return
    }
    if (!common.json)
      yield* writeErr(
        dim(
          `${answer.outcome.kind === "task_created" ? "Started" : "Sent to"} ${taskId}`,
          yield* colorEnabled(common.environment),
        ),
      )
    yield* followTask({
      session: active,
      taskId,
      since: requestedAt - 1_000,
      output: {
        json: common.json,
        color: yield* colorEnabled(common.environment),
      },
    })
  })
}

export function pair(common: Common & { readonly computer: boolean }) {
  return Effect.gen(function* () {
    const active = yield* session(common)
    const created = yield* decodeData(
      PairingSchema,
      yield* active.call("users.me.devicePairings.create", {
        body: { kind: common.computer ? "computer" : "client" },
      }),
    )
    const link = `${active.connection.gatewayUrl}/#/pair/${created.code}`
    if (common.json) {
      yield* writeJson({
        code: created.code,
        link: common.computer ? null : link,
        expiresAt: created.expiresAt,
      })
      return
    }
    yield* writeOut(`Code: ${created.code}`)
    if (!common.computer) yield* writeOut(`Link: ${link}`)
    yield* writeOut(
      `It works once, until ${new Date(created.expiresAt).toLocaleTimeString()}.`,
    )
  })
}
