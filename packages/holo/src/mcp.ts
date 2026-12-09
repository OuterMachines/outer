import { callHolo } from "#holo/client"
import { COMMAND, VERSION } from "#holo/name"
import type { Session } from "#holo/session"
import { FILES_TOOL, filesToolDefinition } from "#holo/tool-schema"
import {
  Deferred,
  Effect,
  type FileSystem,
  Option,
  type Path,
  Schema,
} from "effect"

const IdSchema = Schema.Union([Schema.String, Schema.Number])

const MessageSchema = Schema.Struct({
  id: Schema.optional(IdSchema),
  method: Schema.optional(Schema.String),
  params: Schema.optional(Schema.Json),
})
const decodeMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(MessageSchema),
)

const ToolCallSchema = Schema.Struct({
  name: Schema.String,
  arguments: Schema.optional(Schema.Json),
})
const decodeToolCall = Schema.decodeUnknownOption(ToolCallSchema)
const decodeProtocol = Schema.decodeUnknownOption(
  Schema.Struct({ protocolVersion: Schema.String }),
)

const AnswerSchema = Schema.Struct({
  text: Schema.String,
  isError: Schema.Boolean,
  branchId: Schema.NullOr(Schema.String),
  branchName: Schema.NullOr(Schema.String),
})
const decodeAnswer = Schema.decodeUnknownOption(AnswerSchema)

const INSTRUCTIONS =
  "holo gives you a branch of your own in this repository. Change files with the files tool or in your checkout; nothing reaches the person's folder until you merge, and their uncommitted edits stay theirs. Before you finish, merge with preview: true to see what would land."

export const runMcp = (start: Session) =>
  Effect.gen(function* () {
    let session = start
    const ended = yield* Deferred.make<void>()
    const write = (message: Schema.Json) =>
      Effect.sync(() => {
        process.stdout.write(`${JSON.stringify(message)}\n`)
      })

    const answerTool = (params: Schema.Json | undefined) =>
      Effect.gen(function* () {
        const call = decodeToolCall(params)
        if (Option.isNone(call) || call.value.name !== FILES_TOOL)
          return {
            content: [
              { type: "text", text: `holo has one tool, ${FILES_TOOL}.` },
            ],
            isError: true,
          }
        const raw = yield* callHolo("files", {
          session,
          input: call.value.arguments ?? {},
        }).pipe(
          Effect.map((result) => decodeAnswer(result)),
          Effect.catch((failure) =>
            Effect.succeed(
              Option.some({
                text: failure.message,
                isError: true,
                branchId: session.branchId,
                branchName: session.branchName,
              }),
            ),
          ),
        )
        if (Option.isNone(raw))
          return {
            content: [
              {
                type: "text",
                text: "holo serve answered in a shape this holo does not read.",
              },
            ],
            isError: true,
          }
        const answer = raw.value
        if (!answer.isError)
          session = {
            ...session,
            branchId: answer.branchId,
            branchName: answer.branchName ?? session.branchName,
          }
        return {
          content: [{ type: "text", text: answer.text }],
          isError: answer.isError,
        }
      })

    const handle = (line: string) =>
      Effect.gen(function* () {
        const decoded = decodeMessage(line)
        if (Option.isNone(decoded)) return
        const { id, method, params } = decoded.value
        if (method === undefined || id === undefined) return
        if (method === "initialize")
          yield* write({
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: Option.match(decodeProtocol(params), {
                onNone: () => "2025-06-18",
                onSome: (asked) => asked.protocolVersion,
              }),
              capabilities: { tools: { listChanged: false } },
              serverInfo: { name: COMMAND, version: VERSION },
              instructions: INSTRUCTIONS,
            },
          })
        else if (method === "ping")
          yield* write({ jsonrpc: "2.0", id, result: {} })
        else if (method === "tools/list")
          yield* write({
            jsonrpc: "2.0",
            id,
            result: { tools: [filesToolDefinition] },
          })
        else if (method === "tools/call")
          yield* write({
            jsonrpc: "2.0",
            id,
            result: yield* answerTool(params),
          })
        else
          yield* write({
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: "Method not found" },
          })
      })

    const queue: Array<string> = []
    let busy = false
    const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
    const run = Effect.runForkWith(context)
    const drain = (): void => {
      if (busy) return
      const next = queue.shift()
      if (next === undefined) return
      busy = true
      run(
        handle(next).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              busy = false
              drain()
            }),
          ),
        ),
      )
    }
    void (async () => {
      const decoder = new TextDecoder()
      let buffered = ""
      for await (const chunk of Bun.stdin.stream()) {
        buffered += decoder.decode(chunk, { stream: true })
        let at = buffered.indexOf("\n")
        while (at >= 0) {
          const line = buffered.slice(0, at)
          buffered = buffered.slice(at + 1)
          if (line.trim() !== "") queue.push(line)
          at = buffered.indexOf("\n")
        }
        drain()
      }
      const finish = setInterval(() => {
        if (!busy && queue.length === 0) {
          clearInterval(finish)
          run(Deferred.succeed(ended, undefined))
        }
      }, 50)
    })()
    yield* Deferred.await(ended)
  })
