import { personRef } from "@outer/gate/contracts/context-identity"
import { GatewaySocketUpgrade } from "@outer/gate/http"
import {
  type PluginCommandDeclaration,
  PluginCommandDeclarationSchema,
  PluginCommandOpenSchema,
  PluginCommandSocketControlSchema,
} from "@outer/gate/contracts/place-server"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Deferred, Duration, Effect, Option, Schema } from "effect"
import { HttpServerResponse } from "effect/http"
import { Socket } from "effect/socket"
import {
  forbidden,
  notFound,
  ok,
  unauthorized,
} from "#outer/gateway/http/responses"
import type {
  GatewayNonApiHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"
import { socketUpgradeResponse } from "#outer/gateway/http/socket-auth"
import {
  listActiveGatewayPluginRuntimeSourcesForUser,
  pluginScopeForSpace,
} from "#outer/plugins/plugin-sources"
import { sourceProviderCapabilities } from "#outer/plugins/runtime-source-schema"
import { resolveCommandSpace } from "#outer/runtime/services/command-runtime-context"
import { defaultRootFor } from "#outer/spaces/default-root"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { TaskPlaces } from "#outer/execution-host/task-places"
import { HandleService } from "#outer/handles/service"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import type {
  PluginCommandInput,
  PluginCommandOutcome,
  PluginHandleHeld,
} from "#outer/execution-host/plugin-command-peer"

const ServerCommandsSchema = Schema.Struct({
  serverId: Schema.String,
  wake: Schema.optional(Schema.String),
  commands: Schema.Array(PluginCommandDeclarationSchema),
})

const decodeOpen = Schema.decodeUnknownOption(
  Schema.fromJsonString(PluginCommandOpenSchema),
)

const decodeControl = Schema.decodeUnknownOption(
  Schema.fromJsonString(PluginCommandSocketControlSchema),
)

const OPEN_FRAME_WAIT = Duration.seconds(10)

const WAKE_WITHIN = Duration.seconds(10)

const SIGNED_IN_ONLY =
  "A plugin's command is run only by a person signed in with their own login."

const OWNER_ONLY =
  "Only the Space's owner reaches what its plugins hold from the outer command."

const NO_SPACE = "The Space could not be found; name one with --space."

const personOf = (context: GatewayRouteContext) => {
  const { auth } = context
  const personId =
    auth?.authPrincipal === "user_access_token" &&
    auth.fleetSession === undefined
      ? auth.personId
      : undefined
  return personId === undefined || personId === null || personId === ""
    ? undefined
    : personId
}

const ownedSpace = (personId: string, spaceSlug: string | undefined) =>
  resolveCommandSpace({
    personId,
    requestedThread: null,
    spaceSlug,
  }).pipe(
    Effect.option,
    Effect.map((space) =>
      Option.isNone(space) || space.value.spaceId === null
        ? ({ kind: "missing" } as const)
        : space.value.own
          ? ({ kind: "own", spaceId: space.value.spaceId } as const)
          : ({ kind: "not_own" } as const),
    ),
  )

const declaredCommands = (personId: string, spaceId: string) =>
  pluginScopeForSpace({ spaceId, personId }).pipe(
    Effect.flatMap((scope) =>
      listActiveGatewayPluginRuntimeSourcesForUser(personId, {
        scope: scope.spaceId === null ? null : scope,
      }),
    ),
    Effect.map((sources) =>
      sources.flatMap((source) =>
        sourceProviderCapabilities(source, "managed_mcp_server").flatMap(
          (capability) =>
            Option.match(
              Schema.decodeUnknownOption(ServerCommandsSchema)(capability),
              {
                onNone: () => [],
                onSome: (server) =>
                  server.commands.map((declared) => ({
                    serverId: server.serverId,
                    wake: server.wake,
                    declared,
                  })),
              },
            ),
        ),
      ),
    ),
    Effect.orElseSucceed(() => []),
  )

function listPluginCommands(context: GatewayRouteContext) {
  const { request, options, url } = context
  return Effect.gen(function* () {
    const personId = personOf(context)
    if (personId === undefined)
      return unauthorized(request, options, SIGNED_IN_ONLY)
    const space = yield* ownedSpace(
      personId,
      url.searchParams.get("space") ?? undefined,
    )
    if (space.kind === "not_own") return forbidden(request, options, OWNER_ONLY)
    if (space.kind === "missing") return notFound(request, options, NO_SPACE)
    const named = new Map<string, string | undefined>()
    for (const { declared } of yield* declaredCommands(personId, space.spaceId))
      if (!named.has(declared.command))
        named.set(declared.command, declared.description)
    return ok(request, options, {
      commands: [...named].map(([command, description]) =>
        description === undefined ? { command } : { command, description },
      ),
    })
  })
}

const toolArguments = (
  words: ReadonlyArray<string>,
  rest: string | undefined,
) => {
  const named: Record<string, string> = {}
  let place: string | undefined
  const free: Array<string> = []
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] ?? ""
    if (word === "--") {
      free.push(...words.slice(index + 1))
      break
    }
    const flag = /^--([a-z][a-z0-9-]*)(?:=(.*))?$/u.exec(word)
    if (flag === null) {
      free.push(word)
      continue
    }
    const value = flag[2] ?? words[index + 1] ?? ""
    if (flag[2] === undefined) index += 1
    if (flag[1] === "place") place = value
    else named[flag[1] ?? ""] = value
  }
  if (rest !== undefined && free.length > 0) named[rest] = free.join(" ")
  return { place, named }
}

const sizeOf = (value: number | undefined, fallback: number) =>
  value !== undefined && value > 0 && value <= 1000 ? value : fallback

type CommandTarget = {
  readonly spaceId: string
  readonly serverId: string
  readonly wake: string | undefined
}

type OwnedSpace = {
  readonly id: string
  readonly slug: string
  readonly name: string
}

const ownedSpaces = (personId: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* database.db
      .select({
        id: outerUserSpaces.id,
        slug: outerUserSpaces.slug,
        name: outerUserSpaces.displayName,
      })
      .from(outerUserSpaces)
      .where(
        and(
          eq(outerUserSpaces.ownerPrincipalKind, "context_identity"),
          eq(
            outerUserSpaces.ownerPrincipalId,
            personRef(personId).contextIdentityId,
          ),
        ),
      )
      .all()
  }).pipe(Effect.orElseSucceed((): ReadonlyArray<OwnedSpace> => []))

const commandTargets = (input: {
  readonly personId: string
  readonly command: string
  readonly spaceIds: ReadonlyArray<string>
}) =>
  Effect.forEach(input.spaceIds, (spaceId) =>
    declaredCommands(input.personId, spaceId).pipe(
      Effect.map((declared) =>
        declared
          .filter((entry) => entry.declared.command === input.command)
          .slice(0, 1)
          .map(
            (entry): CommandTarget => ({
              spaceId,
              serverId: entry.serverId,
              wake: entry.wake,
            }),
          ),
      ),
    ),
  ).pipe(Effect.map((targets) => targets.flat()))

function commandLocated(input: {
  readonly personId: string
  readonly command: string
  readonly words: ReadonlyArray<string>
  readonly spaceId: string
  readonly named: boolean
  readonly here: CommandTarget | undefined
}) {
  return Effect.gen(function* () {
    const places = yield* TaskPlaces
    const owned = yield* ownedSpaces(input.personId)
    const targets = yield* commandTargets({
      personId: input.personId,
      command: input.command,
      spaceIds: input.named ? [input.spaceId] : owned.map((space) => space.id),
    })
    const looked = yield* Effect.forEach(
      [...new Set(targets.map((target) => target.serverId))],
      (serverId) =>
        places.pluginHandles({
          personId: input.personId,
          serverId,
          words: input.words,
          spaceIds: targets
            .filter((target) => target.serverId === serverId)
            .map((target) => target.spaceId),
          every:
            input.here?.serverId === serverId ? input.here.spaceId : undefined,
        }),
    )
    const held = looked.flatMap((lookup) => lookup.held)
    const unasked = looked.flatMap((lookup) => lookup.unasked)
    const exact = held.filter((handle) => input.words.includes(handle.handleId))
    const exactIn = [...new Set(exact.map((handle) => handle.spaceId))]
    const spaceNamed = (spaceId: string) => {
      const space = owned.find((entry) => entry.id === spaceId)
      return space === undefined
        ? spaceId
        : `${space.name} (--space ${space.slug})`
    }
    const asked = `outer ${input.command} ${input.words.join(" ")}`
    const searched =
      owned.find((entry) => entry.id === input.spaceId)?.name ?? input.spaceId
    const nothing = [
      input.named
        ? `Nothing in the places of ${searched}, on this computer or your others, answered ${asked}.`
        : `Nothing in the places of ${searched}, on this computer or your others, answered ${asked}, and no other Space of yours holds what it names; name one with --space.`,
      ...unasked.map((line) => `${line}.`),
    ].join(" ")
    if (exactIn.length > 1)
      return {
        kind: "clash",
        message: `${[...new Set(exact.map((handle) => handle.handleId))].join(", ")} is in more than one of your Spaces: ${exactIn.map(spaceNamed).join(", ")}. Name one with --space.`,
      } as const
    const target =
      exactIn.length === 1
        ? targets.find((entry) => entry.spaceId === exactIn[0])
        : input.here
    if (target === undefined)
      return { kind: "nothing", message: nothing } as const
    return exact.length > 0
      ? ({
          kind: "located",
          target,
          held: exact,
          unasked: [],
          nothing,
        } as const)
      : ({
          kind: "located",
          target,
          held: held.filter((handle) => handle.spaceId === target.spaceId),
          unasked,
          nothing,
        } as const)
  })
}

const answeredSomething = (outcome: PluginCommandOutcome) =>
  outcome.kind === "stream" || outcome.outputs.length > 0

function openPluginCommandStream(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const personId = personOf(context)
    if (personId === undefined)
      return unauthorized(request, options, SIGNED_IN_ONLY)
    const upgraded = yield* Effect.orDie((yield* GatewaySocketUpgrade).upgrade)
    const { write } = yield* upgraded.socket.writer
    const pull = yield* Effect.map(
      upgraded.socket.reader,
      (reader) => reader.pull,
    )
    const control = (
      value: Schema.Schema.Type<typeof PluginCommandSocketControlSchema>,
    ) => write(JSON.stringify(value)).pipe(Effect.ignore)
    const finish = (exitCode: number, output: string) =>
      Effect.gen(function* () {
        if (output !== "") yield* control({ output })
        yield* control({ exit: exitCode })
        yield* write(new Socket.CloseEvent(1000)).pipe(Effect.ignore)
        return HttpServerResponse.empty(socketUpgradeResponse({}))
      })
    const first = yield* pull.pipe(
      Effect.timeoutOption(OPEN_FRAME_WAIT),
      Effect.orElseSucceed(() => Option.none()),
    )
    const [frame, ...afterOpen] = Option.getOrElse(first, () => [])
    const opened = typeof frame === "string" ? decodeOpen(frame) : Option.none()
    if (Option.isNone(opened))
      return yield* finish(
        2,
        "A plugin command's socket opens with a frame naming its command, its words, its Space and its terminal's size, and this one did not.",
      )
    const { command, words } = opened.value
    const named = (opened.value.space?.trim() ?? "") !== ""
    const space = yield* ownedSpace(personId, opened.value.space)
    if (space.kind === "not_own") return yield* finish(1, OWNER_ONLY)
    if (space.kind === "missing") return yield* finish(2, NO_SPACE)
    const spaceId = space.spaceId
    const notACommand = `outer ${command} is not a command of Outer or of a plugin you have on in this Space.`
    const places = yield* TaskPlaces
    const [verb, ...rest] = words
    const heard: PluginCommandInput["heard"] = (heardFrame) =>
      heardFrame.end === true
        ? control({
            exit: heardFrame.exitCode ?? 0,
            ...(heardFrame.message === undefined
              ? {}
              : { output: heardFrame.message }),
          })
        : heardFrame.data === undefined
          ? Effect.void
          : write(Buffer.from(heardFrame.data, "base64")).pipe(Effect.ignore)
    const ask = (
      target: CommandTarget,
      held: ReadonlyArray<PluginHandleHeld>,
    ) =>
      places.pluginCommand({
        spaceId: target.spaceId,
        personId,
        serverId: target.serverId,
        argv: words,
        stream: `stream-${crypto.randomUUID()}`,
        cols: sizeOf(opened.value.cols, 120),
        rows: sizeOf(opened.value.rows, 32),
        heard,
        held,
      })
    const wakeIn = (
      target: CommandTarget,
      held: ReadonlyArray<PluginHandleHeld>,
    ) =>
      target.wake === undefined
        ? Effect.succeed([])
        : wakeHolders({
            personId,
            spaceId: target.spaceId,
            serverId: target.serverId,
            tool: target.wake,
            held,
          })
    const relayStream = (
      outcome: Extract<PluginCommandOutcome, { readonly kind: "stream" }>,
    ) =>
      Effect.gen(function* () {
        yield* control({ streaming: true, place: outcome.place })
        const personEnded = yield* Deferred.make<void>()
        const relay = (message: Uint8Array | string) => {
          if (typeof message !== "string")
            return outcome.send({
              data: Buffer.from(message).toString("base64"),
            })
          const asked = decodeControl(message)
          if (Option.isNone(asked)) return Effect.void
          if (asked.value.end === true)
            return write(new Socket.CloseEvent(1000)).pipe(
              Effect.ignore,
              Effect.andThen(Deferred.succeed(personEnded, undefined)),
              Effect.asVoid,
            )
          return asked.value.cols !== undefined &&
            asked.value.rows !== undefined
            ? outcome.send({
                cols: asked.value.cols,
                rows: asked.value.rows,
              })
            : Effect.void
        }
        const relayAll = Effect.gen(function* () {
          yield* Effect.forEach(afterOpen, relay, { discard: true })
          while (true)
            yield* Effect.forEach(yield* pull, relay, { discard: true })
        })
        yield* Effect.raceFirst(
          Effect.raceFirst(
            relayAll.pipe(Effect.ignore),
            Deferred.await(personEnded),
          ),
          outcome.done,
        ).pipe(
          Effect.ensuring(
            write(new Socket.CloseEvent(1000)).pipe(
              Effect.ignore,
              Effect.andThen(outcome.send({ end: true })),
            ),
          ),
        )
        return HttpServerResponse.empty(socketUpgradeResponse({}))
      })
    const answerWith = (
      outcome: PluginCommandOutcome,
      notes: ReadonlyArray<string>,
    ) => {
      if (outcome.kind === "stream") return relayStream(outcome)
      const many = outcome.outputs.length > 1
      return finish(
        Math.max(...outcome.outputs.map((answer) => answer.exitCode)),
        [
          ...outcome.outputs
            .filter((answer) => answer.output !== "")
            .map((answer) =>
              many || verb === "ls"
                ? `${answer.place}:\n${answer.output}`
                : answer.output,
            ),
          ...notes.map((note) => `${note}.`),
        ].join("\n"),
      )
    }
    const handlesService = yield* Effect.serviceOption(HandleService)
    if (Option.isSome(handlesService)) {
      const gatewayCommand = yield* handlesService.value.gatewayCommandInfo({
        personId,
        command,
      })
      if (Option.isSome(gatewayCommand)) {
        if (
          !named &&
          verb !== undefined &&
          gatewayCommand.value.list === verb
        ) {
          const owned = yield* ownedSpaces(personId)
          const listed = yield* Effect.forEach(
            owned,
            (space) =>
              handlesService.value
                .runGatewayHandleCommand({
                  personId,
                  spaceId: space.id,
                  command,
                  argv: words,
                })
                .pipe(
                  Effect.map((result) => ({ space, result })),
                  Effect.orElseSucceed(() => ({
                    space,
                    result: Option.none(),
                  })),
                ),
            { concurrency: 4 },
          )
          const blocks = listed.flatMap(({ space, result }) => {
            if (Option.isNone(result) || !result.value.handled) return []
            const text = result.value.output.trim()
            if (text.length === 0) return []
            return [`${space.name} (--space ${space.slug})\n${text}`]
          })
          const exitCode = Math.max(
            0,
            ...listed.map(({ result }) =>
              Option.isSome(result) ? result.value.exitCode : 0,
            ),
          )
          return yield* finish(
            exitCode,
            blocks.length === 0
              ? `outer ${command} ${words.join(" ")} listed nothing in any of your Spaces.`
              : blocks.join("\n\n"),
          )
        }
        const answered = yield* handlesService.value
          .runGatewayHandleCommand({
            personId,
            spaceId,
            command,
            argv: words,
          })
          .pipe(
            Effect.orElseSucceed(() =>
              Option.some({
                handled: true,
                exitCode: 1,
                output: `outer ${command} ${words.join(" ")} failed.`,
              }),
            ),
          )
        if (Option.isSome(answered) && answered.value.handled)
          return yield* finish(answered.value.exitCode, answered.value.output)
      }
    }
    const found = (yield* declaredCommands(personId, spaceId)).find(
      (entry) => entry.declared.command === command,
    )
    if (found === undefined && named) return yield* finish(2, notACommand)
    const here =
      found === undefined
        ? undefined
        : { spaceId, serverId: found.serverId, wake: found.wake }
    const tool = found?.declared.tools?.find((entry) => entry.verb === verb)
    if (found !== undefined && tool !== undefined)
      return yield* runTool({
        personId,
        spaceId,
        serverId: found.serverId,
        tool,
        words: rest,
        finish,
      })
    if (!named && verb !== undefined && found?.declared.list === verb) {
      const owned = yield* ownedSpaces(personId)
      const targets = yield* commandTargets({
        personId,
        command,
        spaceIds: owned.map((space) => space.id),
      })
      const listed = yield* Effect.forEach(
        targets,
        (target) =>
          Effect.gen(function* () {
            const located = yield* places.pluginHandles({
              personId,
              serverId: target.serverId,
              words,
              spaceIds: [target.spaceId],
              every: target.spaceId,
            })
            const unwoken = yield* wakeIn(target, located.held)
            const outcome = yield* ask(target, located.held)
            return {
              target,
              outputs: outcome.kind === "outputs" ? outcome.outputs : [],
              unasked: [...located.unasked, ...unwoken],
            }
          }),
        { concurrency: 4 },
      )
      const spaceNamed = (target: CommandTarget) => {
        const space = owned.find((entry) => entry.id === target.spaceId)
        return space === undefined
          ? target.spaceId
          : `${space.name} (--space ${space.slug})`
      }
      const blocks = listed.flatMap((entry) => {
        const shown = entry.outputs.filter((answer) => answer.output !== "")
        return shown.length === 0
          ? []
          : [
              [
                spaceNamed(entry.target),
                ...shown.map((answer) => `${answer.place}:\n${answer.output}`),
              ].join("\n"),
            ]
      })
      const notes = [...new Set(listed.flatMap((entry) => entry.unasked))].map(
        (note) => `${note}.`,
      )
      const exitCode = Math.max(
        0,
        ...listed.flatMap((entry) =>
          entry.outputs.map((answer) => answer.exitCode),
        ),
      )
      return yield* finish(
        exitCode,
        [
          blocks.length === 0
            ? `outer ${command} ${words.join(" ")} listed nothing in any of your Spaces: ${targets.map((target) => spaceNamed(target)).join(", ")}.`
            : blocks.join("\n\n"),
          ...notes,
        ].join("\n"),
      )
    }
    const located = yield* commandLocated({
      personId,
      command,
      words,
      spaceId,
      named,
      here,
    })
    if (located.kind === "clash") return yield* finish(2, located.message)
    if (located.kind === "nothing")
      return yield* here === undefined
        ? finish(2, notACommand)
        : finish(1, located.message)
    const unwoken = yield* wakeIn(located.target, located.held)
    const outcome = yield* ask(located.target, located.held)
    if (!answeredSomething(outcome))
      return yield* finish(
        1,
        [located.nothing, ...unwoken.map((note) => `${note}.`)].join(" "),
      )
    return yield* answerWith(outcome, [...located.unasked, ...unwoken])
  })
}

const personJudge = {
  local: undefined,
  intend: () => Effect.succeed({ disposition: "recorded" as const }),
  authorize: () => Effect.succeed({ allowed: true }),
  finish: () => Effect.void,
}

function wakeHolders(input: {
  readonly personId: string
  readonly spaceId: string
  readonly serverId: string
  readonly tool: string
  readonly held: ReadonlyArray<PluginHandleHeld>
}) {
  return Effect.gen(function* () {
    const none: ReadonlyArray<string> = []
    if (input.held.length === 0) return none
    const places = yield* TaskPlaces
    const here = yield* (yield* LocalComputerIdentity)
      .current()
      .pipe(Effect.option)
    if (Option.isNone(here)) return none
    const holding = [...new Set(input.held.map((held) => held.key))].map(
      (key) => {
        const at = key.lastIndexOf("@")
        return at > 0
          ? { bareId: key.slice(0, at), computerId: key.slice(at + 1) }
          : { bareId: key, computerId: here.value.computerId }
      },
    )
    const root = yield* defaultRootFor({
      spaceId: input.spaceId,
      viewer: input.personId,
    }).pipe(Effect.orElseSucceed(() => Option.none()))
    if (Option.isNone(root)) return none
    const taskId = root.value.taskId
    const described = yield* places
      .describe(taskId)
      .pipe(Effect.orElseSucceed(() => []))
    const unwoken = yield* Effect.forEach(
      described.filter(
        (place) =>
          place.refusal === null &&
          place.app === undefined &&
          holding.some(
            (held) =>
              held.bareId === place.bareId &&
              held.computerId === place.computerId,
          ),
      ),
      (place) =>
        places
          .call({
            taskId,
            toolCallId: `person-command:${crypto.randomUUID()}`,
            placeId: place.placeId,
            person: input.personId,
            operation: {
              kind: "mcp.call",
              server: { serverId: input.serverId },
              name: input.tool,
              arguments: {},
            },
            judge: personJudge,
          })
          .pipe(
            Effect.timeoutOption(WAKE_WITHIN),
            Effect.map((woken) =>
              Option.isSome(woken)
                ? none
                : [
                    `${place.spoken} did not answer within ${String(Duration.toSeconds(WAKE_WITHIN))} seconds, so only what was already running there answered`,
                  ],
            ),
          ),
      { concurrency: "unbounded" },
    )
    return unwoken.flat()
  })
}

function runTool(input: {
  readonly personId: string
  readonly spaceId: string
  readonly serverId: string
  readonly tool: NonNullable<PluginCommandDeclaration["tools"]>[number]
  readonly words: ReadonlyArray<string>
  readonly finish: (
    exitCode: number,
    output: string,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse>
}) {
  return Effect.gen(function* () {
    const places = yield* TaskPlaces
    const root = yield* defaultRootFor({
      spaceId: input.spaceId,
      viewer: input.personId,
    }).pipe(Effect.orElseSucceed(() => Option.none()))
    if (Option.isNone(root))
      return yield* input.finish(
        1,
        "This Space has no conversation of yours to open it in yet.",
      )
    const taskId = root.value.taskId
    const { place, named } = toolArguments(input.words, input.tool.rest)
    const placeId = place ?? (yield* places.defaultPlace(taskId))
    if (placeId === undefined)
      return yield* input.finish(
        1,
        "This Space has no default place; name one with --place.",
      )
    const result = yield* places.call({
      taskId,
      toolCallId: `person-command:${crypto.randomUUID()}`,
      placeId,
      person: input.personId,
      operation: {
        kind: "mcp.call",
        server: { serverId: input.serverId },
        name: input.tool.tool,
        arguments: named,
      },
      judge: personJudge,
    })
    if (!result.ok) return yield* input.finish(1, result.message)
    if (result.answer.kind !== "mcp.call")
      return yield* input.finish(1, "The place answered in another shape.")
    const answered = Schema.decodeUnknownOption(
      Schema.Struct({
        content: Schema.Array(
          Schema.Struct({ text: Schema.optional(Schema.String) }),
        ),
        isError: Schema.optional(Schema.Boolean),
      }),
    )(result.answer.result)
    if (Option.isNone(answered))
      return yield* input.finish(1, "The place answered in another shape.")
    return yield* input.finish(
      answered.value.isError === true ? 1 : 0,
      answered.value.content.map((part) => part.text ?? "").join("\n"),
    )
  })
}

export const pluginCommandStreamNonApiRoutes = {
  "plugins.commands": listPluginCommands,
  "plugins.commandStream": openPluginCommandStream,
} satisfies GatewayNonApiHandlers
