import {
  PLUGIN_COMMAND_MCP_METHOD,
  PLUGIN_STREAM_MCP_METHOD,
  PluginCommandAnswerSchema,
  type PluginStreamFrame,
  PluginStreamFrameSchema,
} from "@outer/gate/contracts/place-server"
import type {
  PlacePeerAction,
  PlacePeerReply,
} from "@outer/gate/contracts/place-peer"
import {
  Clock,
  Deferred,
  Duration,
  Schedule,
  Effect,
  Option,
  Schema,
  Scope,
  Semaphore,
  Struct,
} from "effect"
import type { PlaceToolServerClient } from "#outer/execution-host/place-tool-servers"

export type PluginStreamSend = Omit<PluginStreamFrame, "stream">

export type PluginCommandInput = {
  readonly spaceId: string
  readonly personId: string
  readonly serverId: string
  readonly argv: ReadonlyArray<string>
  readonly stream: string
  readonly cols: number
  readonly rows: number
  readonly heard: (frame: PluginStreamFrame) => Effect.Effect<void>
  readonly held?: ReadonlyArray<PluginHandleHeld>
}

export type PluginHandleHeld = {
  readonly spaceId: string
  readonly taskId: string
  readonly handleId: string
  readonly key: string
}

export type PluginHandlesInput = {
  readonly personId: string
  readonly serverId: string
  readonly words: ReadonlyArray<string>
  readonly spaceIds: ReadonlyArray<string>
  readonly every?: string | undefined
}

export type PluginHandlesFound = {
  readonly held: ReadonlyArray<PluginHandleHeld>
  readonly unasked: ReadonlyArray<string>
}

export type PluginCommandOutput = {
  readonly place: string
  readonly exitCode: number
  readonly output: string
}

export type PluginCommandOutcome =
  | {
      readonly kind: "outputs"
      readonly outputs: ReadonlyArray<PluginCommandOutput>
    }
  | {
      readonly kind: "stream"
      readonly place: string
      readonly send: (frame: PluginStreamSend) => Effect.Effect<void>
      readonly done: Effect.Effect<void>
    }

export type PluginCommandServer = {
  readonly place: string
  readonly client: PlaceToolServerClient
  readonly streams: Map<
    string,
    (frame: Schema.Json | undefined) => Effect.Effect<void>
  >
}

type PluginCommandAsk = Pick<
  PluginCommandInput,
  "personId" | "argv" | "stream" | "cols" | "rows" | "heard"
>

const decodeFrame = Schema.decodeUnknownOption(PluginStreamFrameSchema)
const decodeAnswer = Schema.decodeUnknownOption(PluginCommandAnswerSchema)

export function askPluginServers(
  instances: ReadonlyArray<PluginCommandServer>,
  input: PluginCommandAsk,
) {
  return Effect.gen(function* () {
    const outputs: Array<PluginCommandOutput> = []
    for (const server of instances) {
      const ended = yield* Deferred.make<void>()
      const removeHandler = Effect.sync(() => {
        if (server.streams.get(input.stream) === handler)
          server.streams.delete(input.stream)
      })
      const handler = (params: Schema.Json | undefined) =>
        Effect.gen(function* () {
          const frame = decodeFrame(params)
          if (Option.isNone(frame)) return
          yield* input.heard(frame.value)
          if (frame.value.end === true) {
            yield* removeHandler
            yield* Deferred.succeed(ended, undefined)
          }
        })
      server.streams.set(input.stream, handler)
      const asked = yield* server.client
        .request(PLUGIN_COMMAND_MCP_METHOD, {
          argv: [...input.argv],
          person: input.personId,
          stream: input.stream,
          cols: input.cols,
          rows: input.rows,
        })
        .pipe(
          Effect.option,
          Effect.onInterrupt(() => removeHandler),
        )
      const answer = Option.flatMap(asked, decodeAnswer)
      if (
        Option.isNone(answer) ||
        !answer.value.handled ||
        answer.value.streaming !== true
      )
        yield* removeHandler
      if (Option.isNone(answer) || !answer.value.handled) continue
      if (answer.value.streaming === true)
        return {
          kind: "stream" as const,
          place: server.place,
          send: (frame: PluginStreamSend) =>
            server.client.notify(PLUGIN_STREAM_MCP_METHOD, {
              ...frame,
              stream: input.stream,
            }),
          done: Effect.raceFirst(
            Deferred.await(ended),
            Effect.gen(function* () {
              while (server.client.alive()) yield* Effect.sleep("1 second")
            }),
          ).pipe(Effect.ensuring(removeHandler)),
        } satisfies PluginCommandOutcome
      outputs.push({
        place: server.place,
        exitCode: answer.value.exitCode ?? 0,
        output: answer.value.output ?? "",
      })
    }
    return { kind: "outputs" as const, outputs } satisfies PluginCommandOutcome
  })
}

const PULL_WAITS = Duration.seconds(5)
const UNASKED_ENDS_AFTER_MILLIS = 30_000
const SWEEP_EVERY = Duration.seconds(5)

type HostedStream = {
  readonly frames: Array<PluginStreamSend>
  base: number
  starting: boolean
  ended: boolean
  lastAskedAt: number
  woken: Deferred.Deferred<void>
  send: ((frame: PluginStreamSend) => Effect.Effect<void>) | undefined
}

type PluginCommandAction = Extract<PlacePeerAction, { kind: "plugin_command" }>
type PluginStreamAction = Extract<PlacePeerAction, { kind: "plugin_stream" }>

export const makeHostedPluginStreams = (scope: Scope.Scope) =>
  Effect.gen(function* () {
    const streams = new Map<string, HostedStream>()
    const keyOf = (fromComputer: string, personId: string, stream: string) =>
      `${fromComputer}\u0000${personId}\u0000${stream}`

    const wake = (held: HostedStream) =>
      Effect.gen(function* () {
        const woken = held.woken
        held.woken = yield* Deferred.make<void>()
        yield* Deferred.succeed(woken, undefined)
      })

    const sweep = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      for (const [key, held] of streams) {
        if (held.starting) continue
        if (now - held.lastAskedAt <= UNASKED_ENDS_AFTER_MILLIS) continue
        streams.delete(key)
        if (!held.ended && held.send !== undefined)
          yield* held.send({ end: true })
      }
    })
    yield* Effect.sleep(SWEEP_EVERY).pipe(
      Effect.andThen(sweep),
      Effect.forever,
      Effect.forkIn(scope),
    )

    const command = (input: {
      readonly fromComputer: string
      readonly personId: string
      readonly place: string
      readonly instances: ReadonlyArray<PluginCommandServer>
      readonly action: PluginCommandAction
    }) =>
      Effect.gen(function* () {
        const key = keyOf(
          input.fromComputer,
          input.personId,
          input.action.stream,
        )
        const held: HostedStream = {
          frames: [],
          base: 0,
          starting: true,
          ended: false,
          lastAskedAt: yield* Clock.currentTimeMillis,
          woken: yield* Deferred.make<void>(),
          send: undefined,
        }
        streams.set(key, held)
        const outcome = yield* askPluginServers(input.instances, {
          personId: input.personId,
          argv: input.action.argv,
          stream: input.action.stream,
          cols: input.action.cols,
          rows: input.action.rows,
          heard: (heardFrame) =>
            Effect.gen(function* () {
              const frame = Struct.omit(heardFrame, ["stream"])
              held.frames.push(frame)
              if (frame.end === true) held.ended = true
              yield* wake(held)
            }),
        }).pipe(
          Effect.onError(() =>
            Effect.sync(() => {
              if (streams.get(key) === held) streams.delete(key)
            }),
          ),
        )
        held.starting = false
        held.lastAskedAt = yield* Clock.currentTimeMillis
        if (outcome.kind === "outputs") {
          if (streams.get(key) === held) streams.delete(key)
          return {
            kind: "plugin_command" as const,
            outputs: outcome.outputs.map((output) => ({
              ...output,
              place: input.place,
            })),
          } satisfies PlacePeerReply
        }
        held.send = outcome.send
        yield* outcome.done.pipe(
          Effect.andThen(
            Effect.gen(function* () {
              if (held.ended) return
              held.frames.push({ end: true })
              held.ended = true
              yield* wake(held)
            }),
          ),
          Effect.forkIn(scope),
        )
        return {
          kind: "plugin_command" as const,
          outputs: [],
          streaming: true as const,
        } satisfies PlacePeerReply
      })

    const step = (input: {
      readonly fromComputer: string
      readonly personId: string
      readonly action: PluginStreamAction
    }) =>
      Effect.gen(function* () {
        const key = keyOf(
          input.fromComputer,
          input.personId,
          input.action.stream,
        )
        const held = streams.get(key)
        if (held === undefined)
          return {
            kind: "plugin_stream" as const,
            frames: [],
            next: input.action.after,
            ended: true,
          } satisfies PlacePeerReply
        held.lastAskedAt = yield* Clock.currentTimeMillis
        if (input.action.frames.length > 0) {
          for (const frame of input.action.frames)
            if (held.send !== undefined && !held.ended) yield* held.send(frame)
          return {
            kind: "plugin_stream" as const,
            frames: [],
            next: held.base + held.frames.length,
            ended: held.ended,
          } satisfies PlacePeerReply
        }
        const acknowledged = Math.min(
          Math.max(input.action.after - held.base, 0),
          held.frames.length,
        )
        held.frames.splice(0, acknowledged)
        held.base += acknowledged
        if (held.frames.length === 0 && !held.ended)
          yield* Deferred.await(held.woken).pipe(
            Effect.timeoutOption(PULL_WAITS),
          )
        held.lastAskedAt = yield* Clock.currentTimeMillis
        const frames = [...held.frames]
        const next = held.base + frames.length
        if (held.ended && frames.length === 0) streams.delete(key)
        return {
          kind: "plugin_stream" as const,
          frames,
          next,
          ended: held.ended,
        } satisfies PlacePeerReply
      })

    return { command, step }
  })

const UNDELIVERED_SENT_AGAIN_AFTER = Duration.millis(500)
const UNDELIVERED_SENT_AGAIN_WITHIN = Duration.seconds(60)

export function remotePluginStream<
  E extends { readonly message: string },
>(input: {
  readonly place: string
  readonly stream: string
  readonly send: (
    action: PluginStreamAction,
  ) => Effect.Effect<PlacePeerReply, E>
  readonly heard: (frame: PluginStreamFrame) => Effect.Effect<void>
  readonly notDelivered: (failure: E) => boolean
}) {
  return Effect.gen(function* () {
    const sending = yield* Semaphore.make(1)
    const ask = (frames: ReadonlyArray<PluginStreamSend>, after: number) =>
      input.send({
        kind: "plugin_stream",
        stream: input.stream,
        frames: [...frames],
        after,
      })
    const pulled = Effect.gen(function* () {
      let after = 0
      while (true) {
        const reply = yield* ask([], after)
        if (reply.kind !== "plugin_stream") return
        for (const frame of reply.frames)
          yield* input.heard({ ...frame, stream: input.stream })
        after = reply.next
        if (reply.ended) {
          if (reply.frames.length > 0) yield* ask([], after)
          return
        }
      }
    }).pipe(
      Effect.catch((failure: E) =>
        input.heard({
          stream: input.stream,
          end: true,
          exitCode: 1,
          message: failure.message,
        }),
      ),
    )
    return {
      kind: "stream" as const,
      place: input.place,
      send: (frame: PluginStreamSend) =>
        sending.withPermits(1)(
          ask([frame], 0).pipe(
            Effect.retry({
              while: input.notDelivered,
              schedule: Schedule.spaced(UNDELIVERED_SENT_AGAIN_AFTER),
            }),
            Effect.timeoutOption(UNDELIVERED_SENT_AGAIN_WITHIN),
            Effect.ignore,
          ),
        ),
      done: pulled,
    } satisfies PluginCommandOutcome
  })
}
