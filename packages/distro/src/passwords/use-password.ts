import {
  PasswordSiteSchema,
  PasswordUsernameSchema,
  loginStandIn,
} from "@outer/gate/contracts/passwords"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { runsAsItsOwner } from "@outer/gate/contracts/space-places"
import { placeOutputFollowing } from "@outer/gate/contracts/place-call"
import { Clock, type Context, Effect, Option, Result, Schema } from "effect"
import {
  McpHostRequestRefused,
  type McpHostJsonObject,
  type McpHostRequest,
} from "#outer/apps/mcp-host-requests"
import type {
  PlaceCopyServices,
  PlaceJudge,
  PlaceRef,
  TaskPlacesApi,
} from "#outer/execution-host/task-places"
import { TaskPlaceAuthority } from "#outer/execution-host/task-place"
import {
  fillOperation,
  placeRefOf,
  quietJudge,
  scrubbedText,
  taskPlaces,
} from "#outer/passwords/fill-login"
import * as Base64 from "effect/encoding/Base64"

const UseParamsSchema = Schema.Struct({
  callId: Schema.String,
  site: PasswordSiteSchema,
  username: Schema.optional(PasswordUsernameSchema),
  environment_variable: Schema.optional(
    Schema.String.check(Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/u)),
  ),
  command: Schema.String.check(Schema.isMinLength(1)),
  place: Schema.optional(Schema.NonEmptyString),
})
type UseParams = Schema.Schema.Type<typeof UseParamsSchema>

const refused = (code: string, message: string) =>
  new McpHostRequestRefused({ code, message })

const USE_OUTPUT_WAIT_MS = 30_000
const USE_DEADLINE_MS = 10 * 60 * 1000
const USE_OUTPUT_KEPT_BYTES = 1_048_576
const SECRET_FIELD = "password"
const SESSION_TOKEN_FIELD = "session_token"

function placeRunsAsOwner(input: {
  readonly taskId: string
  readonly place: Pick<PlaceRef, "placeId" | "computerId">
}) {
  return Effect.gen(function* () {
    const authority = yield* Effect.serviceOption(TaskPlaceAuthority)
    if (Option.isNone(authority)) return false
    const check = yield* authority.value
      .checkTask(input.taskId, {
        placeId: input.place.placeId,
        host: { computerId: input.place.computerId },
        source: "chosen",
        fallbacks: [],
      })
      .pipe(Effect.orElseSucceed(() => null))
    const declaration = check?.declaration ?? null
    return (
      check !== null &&
      check.refusal === null &&
      declaration !== null &&
      declaration.owner !== null &&
      ownerPrincipalRefsEqual(declaration.owner, check.space.owner) &&
      runsAsItsOwner(declaration)
    )
  }).pipe(Effect.orElseSucceed(() => false))
}

type Ran = {
  readonly exitCode: number | null
  readonly stdout: string
  readonly stderr: string
  readonly cutOff: boolean
}

const decoder = new TextDecoder()

function runInPlace(input: {
  readonly places: TaskPlacesApi
  readonly taskId: string
  readonly placeId: string
  readonly callId: string
  readonly command: string
  readonly environment: Readonly<Record<string, string>>
  readonly values: Readonly<Record<string, string>>
  readonly judge: PlaceJudge
  readonly services: Context.Context<PlaceCopyServices>
}) {
  return Effect.gen(function* () {
    const secret = { fill: fillOperation(input.values) }
    const started = yield* input.places.call({
      taskId: input.taskId,
      toolCallId: `${input.callId}:use:start`,
      placeId: input.placeId,
      operation: {
        kind: "process.start",
        command: input.command,
        shell: "bash",
        environment: input.environment,
        judge: { permission: "bash", command: input.command },
      },
      judge: input.judge,
      services: input.services,
      secret,
    })
    if (!started.ok)
      return yield* refused(
        started.code === "refused" ? "command_refused" : "unavailable",
        `The command was not run and the saved password was not used: ${started.message}`,
      )
    if (started.answer.kind !== "process.start")
      return yield* refused(
        "unavailable",
        "The place did not start the command, so the saved password was not used.",
      )
    const processId = started.answer.processId
    const stdoutParts: Array<Uint8Array> = []
    const stderrParts: Array<Uint8Array> = []
    const kept = { stdout: stdoutParts, stderr: stderrParts }
    const sizes = { stdout: 0, stderr: 0 }
    const notes: Array<string> = []
    const stderrOf = () => {
      const text = kept.stderr.map((part) => decoder.decode(part)).join("")
      if (notes.length === 0) return text
      const parted = text === "" || text.endsWith("\n") ? "" : "\n"
      return `${text}${parted}${notes.join("\n")}`
    }
    const begun = yield* Clock.currentTimeMillis
    let from = { stdout: 0, stderr: 0 }
    let round = 0
    for (;;) {
      round += 1
      const output = yield* input.places.call({
        taskId: input.taskId,
        toolCallId: `${input.callId}:use:output:${String(round)}`,
        placeId: input.placeId,
        operation: {
          kind: "process.output",
          processId,
          from,
          waitMs: USE_OUTPUT_WAIT_MS,
        },
        judge: input.judge,
        services: input.services,
      })
      if (!output.ok || output.answer.kind !== "process.output") {
        const ran: Ran = {
          exitCode: null,
          stdout: kept.stdout.map((part) => decoder.decode(part)).join(""),
          stderr: `${stderrOf()}${output.ok ? "" : `\n${output.message}`}`,
          cutOff: true,
        }
        return ran
      }
      const following = placeOutputFollowing(from, output.answer.output)
      if (!following.ok) {
        yield* input.places.call({
          taskId: input.taskId,
          toolCallId: `${input.callId}:use:stop`,
          placeId: input.placeId,
          operation: { kind: "process.stop", processId },
          judge: input.judge,
          services: input.services,
        })
        const ran: Ran = {
          exitCode: null,
          stdout: kept.stdout.map((part) => decoder.decode(part)).join(""),
          stderr: `${stderrOf()}\n${following.reason}`,
          cutOff: true,
        }
        return ran
      }
      from = following.reached
      if (output.answer.notes !== undefined) notes.push(output.answer.notes)
      for (const piece of output.answer.output) {
        const bytes = Base64.decode(piece.data)
        if (bytes._tag === "Failure") continue
        if (sizes[piece.stream] >= USE_OUTPUT_KEPT_BYTES) continue
        kept[piece.stream].push(bytes.success)
        sizes[piece.stream] += bytes.success.length
      }
      if (output.answer.exit !== null) {
        const ran: Ran = {
          exitCode: output.answer.exit.exitCode,
          stdout: kept.stdout.map((part) => decoder.decode(part)).join(""),
          stderr: stderrOf(),
          cutOff: false,
        }
        return ran
      }
      if ((yield* Clock.currentTimeMillis) - begun > USE_DEADLINE_MS) {
        yield* input.places.call({
          taskId: input.taskId,
          toolCallId: `${input.callId}:use:stop`,
          placeId: input.placeId,
          operation: { kind: "process.stop", processId },
          judge: input.judge,
          services: input.services,
        })
        const ran: Ran = {
          exitCode: null,
          stdout: kept.stdout.map((part) => decoder.decode(part)).join(""),
          stderr: stderrOf(),
          cutOff: true,
        }
        return ran
      }
    }
  })
}

export type UseSwapInjection =
  | { readonly kind: "header"; readonly placeholder: string }
  | {
      readonly kind: "aws_sigv4"
      readonly accessKeyId: string
      readonly secretAccessKey: string
      readonly sessionToken?: string
    }

export function usePassword<E>(input: {
  readonly request: McpHostRequest
  readonly params: UseParams
  readonly services: Context.Context<PlaceCopyServices>
  readonly authorize: PlaceJudge["authorize"]
  readonly open: (
    use: (login: {
      readonly kind: "login" | "token" | "aws_sigv4"
      readonly username: string
      readonly secret: string
      readonly sessionToken?: string
    }) => Effect.Effect<Result.Result<Ran, McpHostRequestRefused>>,
  ) => Effect.Effect<
    {
      readonly entry: {
        readonly site: string
        readonly kind: "login" | "token" | "aws_sigv4"
      }
      readonly ran: Result.Result<Ran, McpHostRequestRefused>
    },
    E
  >
  readonly swap: (
    use: (
      injection: UseSwapInjection,
    ) => Effect.Effect<Result.Result<Ran, McpHostRequestRefused>>,
  ) => Effect.Effect<
    {
      readonly entry: {
        readonly site: string
        readonly kind: "login" | "token" | "aws_sigv4"
      }
      readonly ran: Result.Result<Ran, McpHostRequestRefused>
    },
    E
  >
}) {
  return Effect.gen(function* () {
    const taskId = input.request.caller.taskId
    const places = yield* taskPlaces()
    const placeId = input.params.place ?? (yield* places.defaultPlace(taskId))
    if (placeId === undefined)
      return yield* refused(
        "invalid_request",
        "This Task has no place in use to run the command in; name one with place.",
      )
    const place = yield* placeRefOf(places, taskId, placeId)
    const placeName = place.name
    const judge = quietJudge(input.authorize)
    const decision = yield* judge.authorize({
      permission: "bash",
      patterns: [input.params.command],
      place,
    })
    if (!decision.allowed)
      return yield* refused(
        "command_refused",
        `The command was not run and the saved password was not opened: ${decision.message ?? `${placeName}'s command rules did not approve it.`}`,
      )
    const run = (
      environment: Readonly<Record<string, string>>,
      values: Readonly<Record<string, string>>,
    ) =>
      runInPlace({
        places,
        taskId,
        placeId,
        callId: input.request.callId,
        command: input.params.command,
        environment,
        values,
        judge,
        services: input.services,
      })
    const requireVariable = () =>
      input.params.environment_variable === undefined
        ? Effect.fail(
            refused(
              "invalid_request",
              "Name environment_variable when using a login or token password.",
            ),
          )
        : Effect.succeed(input.params.environment_variable)
    const owner = yield* placeRunsAsOwner({ taskId, place })
    if (owner) {
      const used = yield* input.open((login) =>
        Effect.gen(function* () {
          const envPairs: Array<readonly [string, string]> = []
          const valuePairs: Array<readonly [string, string]> = [
            [SECRET_FIELD, login.secret],
          ]
          const secrets = [login.secret]
          if (login.kind === "aws_sigv4") {
            envPairs.push(
              ["AWS_ACCESS_KEY_ID", login.username],
              ["AWS_SECRET_ACCESS_KEY", loginStandIn(SECRET_FIELD)],
            )
            if (login.sessionToken !== undefined) {
              envPairs.push([
                "AWS_SESSION_TOKEN",
                loginStandIn(SESSION_TOKEN_FIELD),
              ])
              valuePairs.push([SESSION_TOKEN_FIELD, login.sessionToken])
              secrets.push(login.sessionToken)
            }
          } else {
            const variable = yield* requireVariable()
            envPairs.push([variable, loginStandIn(SECRET_FIELD)])
          }
          const ran = yield* run(
            Object.fromEntries(envPairs),
            Object.fromEntries(valuePairs),
          )
          const scrub = { username: login.username, secrets }
          return {
            ...ran,
            stdout: scrubbedText(ran.stdout, scrub),
            stderr: scrubbedText(ran.stderr, scrub),
          }
        }).pipe(Effect.result),
      )
      if (Result.isFailure(used.ran)) return yield* used.ran.failure
      return {
        entry: used.entry,
        ran: used.ran.success,
        place: placeName,
        swapped: false,
      }
    }
    const used = yield* input.swap((injection) =>
      Effect.gen(function* () {
        if (injection.kind === "aws_sigv4") {
          const envPairs: Array<readonly [string, string]> = [
            ["AWS_ACCESS_KEY_ID", injection.accessKeyId],
            ["AWS_SECRET_ACCESS_KEY", injection.secretAccessKey],
          ]
          if (injection.sessionToken !== undefined)
            envPairs.push(["AWS_SESSION_TOKEN", injection.sessionToken])
          return yield* run(Object.fromEntries(envPairs), {})
        }
        const variable = yield* requireVariable()
        return yield* run({ [variable]: injection.placeholder }, {})
      }).pipe(Effect.result),
    )
    if (Result.isFailure(used.ran)) return yield* used.ran.failure
    return {
      entry: used.entry,
      ran: used.ran.success,
      place: placeName,
      swapped: true,
    }
  })
}

export const decodeUseParams = (params: McpHostJsonObject) =>
  Schema.decodeUnknownEffect(UseParamsSchema)(params, {
    onExcessProperty: "error",
  }).pipe(
    Effect.mapError(() =>
      refused("invalid_request", "The use request's arguments are not valid."),
    ),
  )
