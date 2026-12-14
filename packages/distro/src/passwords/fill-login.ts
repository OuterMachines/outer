import {
  LOGIN_STAND_IN_PATTERN,
  PASSWORD_ONE_TIME_CODE_FIELD,
  PasswordFieldNameSchema,
  PasswordSiteSchema,
  PasswordUsernameSchema,
  passwordSiteIsLocal,
  passwordSiteMatches,
  type TypingDeclaration,
  TypingDeclarationSchema,
  type TypingPage,
  TypingPageSchema,
  loginStandInsOf,
} from "@outer/gate/contracts/passwords"
import type { PlaceOperation } from "@outer/gate/contracts/place-call"
import {
  OUTER_DEFERRED_MCP_TOOL_PREFIX,
  OUTER_MCP_TOOL_PREFIX,
} from "@outer/processor/executor"
import { Clock, type Context, Effect, Option, Result, Schema } from "effect"
import {
  McpHostRequestRefused,
  type McpHostRequest,
} from "#outer/apps/mcp-host-requests"
import {
  type PlaceCopyServices,
  type PlaceJudge,
  type PlaceRef,
  type PlaceSecretSend,
  TaskPlaces,
  type TaskPlacesApi,
} from "#outer/execution-host/task-places"
import { taskApprovalKey } from "#outer/task/persistence/request-task-projection"
import {
  type GatewayPluginArtifactRuntimeSource,
  sourceProviderCapabilities,
} from "#outer/plugins/runtime-source-schema"
import { scrubSecret } from "#outer/passwords/secret-scrub"
import { latestOwnAttempt } from "#outer/task/core/progress"
import { RequestTaskService } from "#outer/task/core/request-task"
import { TaskInteractionService } from "#outer/task/ingress/interaction-delivery"
import { TaskQueryService } from "#outer/task/queries/service"
import { personRef } from "@outer/gate/contracts/context-identity"
import { createRuntimeEvent } from "#outer/runtime/events"
import * as Crypto from "@outer/utils/crypto"

type Json = Schema.Schema.Type<typeof Schema.Json>
type JsonObject = Schema.Schema.Type<typeof Schema.JsonObject>

const TypingCallSchema = Schema.Struct({
  server: Schema.optional(Schema.NonEmptyString),
  tool: Schema.NonEmptyString,
  arguments: Schema.Record(Schema.String, Schema.Json),
})

const FillParamsSchema = Schema.Struct({
  callId: Schema.String,
  site: PasswordSiteSchema,
  username: Schema.optional(PasswordUsernameSchema),
  place: Schema.optional(Schema.NonEmptyString),
  calls: Schema.Array(TypingCallSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(8),
  ),
})
type FillParams = Schema.Schema.Type<typeof FillParamsSchema>

const TypingServerSchema = Schema.Struct({
  serverId: Schema.NonEmptyString,
  tools: Schema.optional(
    Schema.Array(Schema.Struct({ name: Schema.NonEmptyString })),
  ),
  typing: Schema.optional(Schema.Array(TypingDeclarationSchema)),
})
type TypingServer = Schema.Schema.Type<typeof TypingServerSchema>

const ToolResultSchema = Schema.Struct({
  isError: Schema.optional(Schema.Boolean),
  structuredContent: Schema.optional(Schema.Json),
})

const refused = (code: string, message: string) =>
  new McpHostRequestRefused({ code, message })

const SYSTEM_SUFFIX = /_(?:linux|macos|darwin|windows)$/u
const HARNESS_PREFIXES = [
  OUTER_MCP_TOOL_PREFIX,
  OUTER_DEFERRED_MCP_TOOL_PREFIX,
] as const

const withoutHarnessPrefix = (tool: string) => {
  const prefix = HARNESS_PREFIXES.find((candidate) =>
    tool.startsWith(candidate),
  )
  return prefix === undefined ? tool : tool.slice(prefix.length)
}

type OpenedLogin = {
  readonly username: string
  readonly values: Readonly<Record<string, string>>
}

const USERNAME_INPUT_TYPES = new Set(["", "text", "email", "tel"])
const CODE_INPUT_TYPES = new Set(["", "text", "tel", "number"])
const typeAttributePattern = /(?:^| )type=(\S*)/u

function typingServers(
  sources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>,
) {
  return sources.flatMap((source) =>
    sourceProviderCapabilities(source, "managed_mcp_server").flatMap(
      (capability) =>
        Option.toArray(
          Schema.decodeUnknownOption(TypingServerSchema)(capability),
        ),
    ),
  )
}

function toolNamesOf(server: TypingServer) {
  return new Set([
    ...(server.tools ?? []).map((tool) => tool.name),
    ...(server.typing ?? []).flatMap((typing) => [
      typing.tool,
      ...(typing.page === undefined ? [] : [typing.page.tool]),
    ]),
  ])
}

const segment = (text: string) =>
  text.toLowerCase().replaceAll(/[^a-z0-9]/gu, "_")

const prefixOf = (serverId: string) => `mcp_${segment(serverId)}_`

function knownTool(server: TypingServer, rest: string) {
  const names = [...toolNamesOf(server)]
  const bare = rest.replace(SYSTEM_SUFFIX, "")
  return (
    names.find((name) => name === rest || segment(name) === segment(rest)) ??
    names.find((name) => segment(name) === segment(bare)) ??
    rest
  )
}

function resolveTypingTool(input: {
  readonly servers: ReadonlyArray<TypingServer>
  readonly server: string | undefined
  readonly tool: string
}) {
  const named = withoutHarnessPrefix(input.tool)
  const byId = (id: string) =>
    input.servers.find(
      (server) =>
        server.serverId === id || segment(server.serverId) === segment(id),
    )
  const afterPrefix = (server: TypingServer) => {
    const prefix = prefixOf(server.serverId)
    return segment(named).startsWith(prefix)
      ? named.slice(prefix.length)
      : undefined
  }
  if (input.server !== undefined) {
    const server = byId(input.server)
    if (server === undefined) return Option.none()
    return Option.some({
      server,
      tool: knownTool(server, afterPrefix(server) ?? named),
    })
  }
  const dotted = named.split(".").filter((part) => part !== "tools")
  if (dotted.length >= 2) {
    const server = byId(dotted.slice(0, -1).join("."))
    const tool = dotted.at(-1)
    if (server !== undefined && tool !== undefined)
      return Option.some({ server, tool: knownTool(server, tool) })
  }
  const matched = input.servers
    .filter((server) => afterPrefix(server) !== undefined)
    .sort(
      (left, right) =>
        prefixOf(right.serverId).length - prefixOf(left.serverId).length,
    )[0]
  if (matched === undefined) return Option.none()
  return Option.some({
    server: matched,
    tool: knownTool(matched, afterPrefix(matched) ?? named),
  })
}

function stringsOf(value: Json): ReadonlyArray<string> {
  if (typeof value === "string") return [value]
  if (Array.isArray(value)) return value.flatMap(stringsOf)
  if (value !== null && typeof value === "object")
    return Object.values(value).flatMap(stringsOf)
  return []
}

function standInsOf(args: Readonly<Record<string, Json>>) {
  return [...new Set(stringsOf(args).flatMap(loginStandInsOf))]
}

function replaced(value: Json, values: Readonly<Record<string, string>>): Json {
  if (typeof value === "string")
    return value.replaceAll(
      LOGIN_STAND_IN_PATTERN,
      (whole, name: string) => values[name] ?? whole,
    )
  if (Array.isArray(value)) return value.map((item) => replaced(item, values))
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, replaced(item, values)]),
    )
  return value
}

function scrubbed(
  value: Json,
  login: { readonly username: string; readonly secrets: ReadonlyArray<string> },
): Json {
  if (typeof value === "string")
    return login.secrets.reduce(
      (text, secret) =>
        secret.length === 0
          ? text
          : scrubSecret(text, { username: login.username, secret }),
      value,
    )
  if (Array.isArray(value)) return value.map((item) => scrubbed(item, login))
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, scrubbed(item, login)]),
    )
  return value
}

export function scrubbedText(
  text: string,
  login: { readonly username: string; readonly secrets: ReadonlyArray<string> },
) {
  const out = scrubbed(text, login)
  return typeof out === "string" ? out : text
}

export function fillOperation(
  values: Readonly<Record<string, string>>,
): PlaceSecretSend["fill"] {
  return (operation) => {
    if (operation.kind === "mcp.call")
      return {
        ...operation,
        arguments: Object.fromEntries(
          Object.entries(operation.arguments ?? {}).map(([key, item]) => [
            key,
            replaced(item, values),
          ]),
        ),
      }
    if (
      operation.kind === "process.start" &&
      operation.environment !== undefined
    )
      return {
        ...operation,
        environment: Object.fromEntries(
          Object.entries(operation.environment).map(([key, item]) => [
            key,
            item.replaceAll(
              LOGIN_STAND_IN_PATTERN,
              (whole, name: string) => values[name] ?? whole,
            ),
          ]),
        ),
      }
    return operation
  }
}

function pageOf(url: string) {
  return Option.liftThrowable(() => new URL(url))().pipe(
    Option.filter(
      (parsed) => parsed.protocol === "https:" || parsed.protocol === "http:",
    ),
    Option.map((parsed) => ({
      secure: parsed.protocol === "https:",
      host: parsed.hostname.toLowerCase(),
    })),
  )
}

function siteRefusal(url: string, site: string) {
  const page = pageOf(url)
  if (Option.isNone(page))
    return `The page is on ${url || "a page with no address"}, not ${site}, so the saved login was not typed.`
  if (!passwordSiteMatches(page.value.host, site))
    return `The page is on ${page.value.host}, not ${site}, so the saved login was not typed.`
  if (!page.value.secure && !passwordSiteIsLocal(site))
    return `The page on ${page.value.host} is not served over https, so the saved login was not typed.`
  return null
}

function fieldRefusal(input: {
  readonly page: TypingPage
  readonly element: string
  readonly fields: ReadonlyArray<string>
}) {
  const ref = (input.page.refs ?? []).find(
    (candidate) => candidate.ref === input.element,
  )
  if (ref === undefined)
    return refused(
      "invalid_request",
      `The page has no element ${input.element} that takes typing, so the saved login was not typed. Read the page again and name one of its fields.`,
    )
  if (ref.frame !== "main")
    return refused(
      "site_mismatch",
      `The element ${input.element} is inside a frame, whose site could not be checked, so the saved login was not typed.`,
    )
  const type = (
    typeAttributePattern.exec(ref.label ?? "")?.[1] ?? ""
  ).toLowerCase()
  const isInput = ref.node.toLowerCase() === "input"
  const secrets = input.fields.filter(
    (field) => field !== "username" && field !== PASSWORD_ONE_TIME_CODE_FIELD,
  )
  if (secrets.length > 0)
    return isInput && type === "password"
      ? null
      : refused(
          "not_password_field",
          `The element ${input.element} is not a password field, so ${secrets.join(", ")} was not typed into it and the saved login was not typed.`,
        )
  if (input.fields.includes(PASSWORD_ONE_TIME_CODE_FIELD))
    return isInput && CODE_INPUT_TYPES.has(type)
      ? null
      : refused(
          "not_text_field",
          `The element ${input.element} is not a text or code field, so the one-time code was not typed into it and the saved login was not typed.`,
        )
  return isInput && USERNAME_INPUT_TYPES.has(type)
    ? null
    : refused(
        "not_text_field",
        `The element ${input.element} is not a text or email field, so the username was not typed into it and the saved login was not typed.`,
      )
}

export const quietJudge = (authorize: PlaceJudge["authorize"]): PlaceJudge => {
  const decided = new Map<
    string,
    { readonly allowed: boolean; readonly message?: string }
  >()
  return {
    local: undefined,
    intend: () => Effect.succeed({ disposition: "recorded" as const }),
    authorize: (asked) => {
      const key = JSON.stringify([
        asked.permission,
        asked.patterns.map((pattern) =>
          taskApprovalKey(asked.permission, pattern),
        ),
        asked.place.placeId,
      ])
      const known = decided.get(key)
      return known !== undefined
        ? Effect.succeed(known)
        : authorize(asked).pipe(
            Effect.tap((decision) =>
              Effect.sync(() => {
                if (decision.allowed) decided.set(key, decision)
              }),
            ),
          )
    },
    finish: () => Effect.void,
  }
}

export function taskPlaces() {
  return Effect.serviceOption(TaskPlaces).pipe(
    Effect.flatMap((places) =>
      Option.isSome(places)
        ? Effect.succeed(places.value)
        : Effect.fail(
            refused(
              "unavailable",
              "This Gateway does not reach a Task's places, so nothing was typed or run.",
            ),
          ),
    ),
  )
}

export function placeRefOf(
  places: TaskPlacesApi,
  taskId: string,
  placeId: string,
) {
  return places.describe(taskId, { tools: false, only: placeId }).pipe(
    Effect.map(([found]) => {
      const ref: PlaceRef = {
        placeId: found?.bareId ?? placeId,
        computerId: found?.computerId ?? "",
        name: found?.placeId ?? placeId,
        spoken: found?.spoken ?? placeId,
        shown: found?.name ?? placeId,
        key: placeId,
        computer: found?.computer ?? "",
      }
      return ref
    }),
    Effect.orElseSucceed(
      (): PlaceRef => ({
        placeId,
        computerId: "",
        name: placeId,
        spoken: placeId,
        shown: placeId,
        key: placeId,
        computer: "",
      }),
    ),
  )
}

const SelectionSchema = Schema.Struct({ optionId: Schema.String })

function askPerson(input: {
  readonly taskId: string
  readonly title: string
  readonly message: string
}) {
  return Effect.gen(function* () {
    const unasked = refused(
      "site_unchecked",
      "Outer could not ask the person whether to type the saved login here, so it was not typed.",
    )
    const interactions = yield* Effect.serviceOption(TaskInteractionService)
    const requests = yield* Effect.serviceOption(RequestTaskService)
    const crypto = yield* Effect.serviceOption(Crypto.Crypto)
    if (
      Option.isNone(interactions) ||
      Option.isNone(requests) ||
      Option.isNone(crypto)
    )
      return yield* unasked
    const queries = yield* Effect.serviceOption(TaskQueryService)
    if (Option.isNone(queries)) return yield* unasked
    const found = yield* queries.value
      .getTask(input.taskId)
      .pipe(Effect.orElseSucceed(() => Option.none()))
    if (Option.isNone(found)) return yield* unasked
    const task = found.value
    const attempt = latestOwnAttempt(task)
    if (attempt === undefined) return yield* unasked
    const personId = task.identity.personId
    const createdAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    const requestId = `passwords-fill:${yield* crypto.value.randomUUIDv4}`
    const attemptId = attempt.attemptId
    const asked = yield* interactions.value
      .request({
        requester: "passwords",
        interaction: {
          id: requestId,
          personId,
          kind: "permission",
          status: "pending",
          response: null,
          createdAt,
          updatedAt: createdAt,
          payload: {
            addressee: { kind: "person", principals: [personRef(personId)] },
            permission: "fill_login",
            patterns: [input.message],
            metadata: {
              spaceId: task.identity.spaceId,
              taskId: input.taskId,
              attemptId,
            },
            delivery: { kind: "app", taskId: input.taskId, attemptId },
            presentation: {
              title: input.title,
              message: input.message,
              options: [
                { id: "approve", label: "Type it", style: "primary" },
                { id: "deny", label: "Don't type", style: "danger" },
              ],
            },
            optionResolution: {
              approve: { outcome: "grant" },
              deny: { outcome: "reject" },
            },
          },
        },
        authorityContext: {
          permission: "fill_login",
          patterns: [input.message],
        },
        syncEvent: createRuntimeEvent({
          personId,
          type: "runtime.interaction.asked",
          source: "passwords",
          requestId,
          spaceId: task.identity.spaceId,
          properties: {
            requestId,
            kind: "permission",
            taskId: input.taskId,
            attemptId,
            permission: "fill_login",
            patterns: [input.message],
          },
        }),
      })
      .pipe(Effect.mapError(() => unasked))
    const answer = yield* requests.value
      .awaitAnswer({ requestTaskId: asked.requestTaskId })
      .pipe(Effect.mapError(() => unasked))
    return Option.match(
      Schema.decodeUnknownOption(SelectionSchema)(answer.response),
      {
        onNone: () => false,
        onSome: (selection) => selection.optionId === "approve",
      },
    )
  })
}

type PlannedCall = {
  readonly index: number
  readonly server: TypingServer
  readonly tool: string
  readonly arguments: Readonly<Record<string, Json>>
  readonly fields: ReadonlyArray<string>
  readonly typing: TypingDeclaration | undefined
}

function pageReport(input: {
  readonly places: TaskPlacesApi
  readonly taskId: string
  readonly placeId: string
  readonly callId: string
  readonly call: PlannedCall
  readonly page: NonNullable<TypingDeclaration["page"]>
  readonly judge: PlaceJudge
  readonly services: Context.Context<PlaceCopyServices>
}) {
  return Effect.gen(function* () {
    const copied = Object.fromEntries(
      (input.page.from ?? []).flatMap((name) => {
        const value = input.call.arguments[name]
        return value === undefined ? [] : [[name, value] as const]
      }),
    )
    const answered = yield* input.places.call({
      taskId: input.taskId,
      toolCallId: `${input.callId}:page:${String(input.call.index)}`,
      placeId: input.placeId,
      operation: {
        kind: "mcp.call",
        server: { serverId: input.call.server.serverId },
        name: input.page.tool,
        arguments: { ...copied, ...input.page.arguments },
        callId: `${input.callId}-page-${String(input.call.index)}`,
      },
      judge: input.judge,
      services: input.services,
      secret: { fill: (operation) => operation },
    })
    const unreadable = refused(
      "site_mismatch",
      `${input.page.tool} could not tell which page ${input.call.tool} would type into, so the saved login was not typed.${answered.ok ? "" : ` ${answered.message}`}`,
    )
    if (!answered.ok || answered.answer.kind !== "mcp.call")
      return yield* unreadable
    const result = Schema.decodeUnknownOption(ToolResultSchema)(
      answered.answer.result,
    )
    if (Option.isNone(result) || result.value.isError === true)
      return yield* unreadable
    const page = Schema.decodeUnknownOption(TypingPageSchema)(
      result.value.structuredContent,
    )
    if (Option.isNone(page)) return yield* unreadable
    return page.value
  })
}

function isStandInField(name: string) {
  return (
    name === "username" ||
    name === "password" ||
    Option.isSome(Schema.decodeUnknownOption(PasswordFieldNameSchema)(name))
  )
}

type FillTyped = {
  readonly answers: ReadonlyArray<Json>
  readonly typed: ReadonlyArray<string>
}

export function fillLogin<E>(input: {
  readonly request: McpHostRequest
  readonly params: FillParams
  readonly sources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
  readonly services: Context.Context<PlaceCopyServices>
  readonly authorize: PlaceJudge["authorize"]
  readonly open: (
    fields: ReadonlyArray<string>,
    use: (
      login: OpenedLogin,
    ) => Effect.Effect<Result.Result<FillTyped, McpHostRequestRefused>>,
  ) => Effect.Effect<
    {
      readonly entry: { readonly site: string }
      readonly result: Result.Result<FillTyped, McpHostRequestRefused>
    },
    E
  >
}) {
  return Effect.gen(function* () {
    const taskId = input.request.caller.taskId
    const callId = input.request.callId
    const places = yield* taskPlaces()
    const placeId = input.params.place ?? (yield* places.defaultPlace(taskId))
    if (placeId === undefined)
      return yield* refused(
        "invalid_request",
        "This Task has no default Place to type in; name one with place.",
      )
    const { name: placeName, spoken: placeSpoken } = yield* placeRefOf(
      places,
      taskId,
      placeId,
    )
    const app = yield* places.appPlace(taskId, placeId)
    const servers = typingServers(input.sources)
    const planned: Array<PlannedCall> = []
    for (const [index, call] of input.params.calls.entries()) {
      const resolved = resolveTypingTool({
        servers,
        server: call.server,
        tool: call.tool,
      })
      if (Option.isNone(resolved) && !app)
        return yield* refused(
          "invalid_request",
          `No tool server this Space offers answers ${call.server === undefined ? call.tool : `${call.server}'s ${call.tool}`}, so nothing was typed. Name the typing tool as you call it, such as mcp_cua-driver_browser_type.`,
        )
      const fields = standInsOf(call.arguments)
      const unknown = fields.find((field) => !isStandInField(field))
      if (unknown !== undefined)
        return yield* refused(
          "invalid_request",
          `{{${unknown}}} is not a field a saved login keeps, so nothing was typed.`,
        )
      const server = Option.isSome(resolved)
        ? resolved.value.server
        : { serverId: call.server ?? placeId }
      const tool = Option.isSome(resolved)
        ? resolved.value.tool
        : withoutHarnessPrefix(call.tool)
      planned.push({
        index,
        server,
        tool,
        arguments: call.arguments,
        fields,
        typing: server.typing?.find((typing) => typing.tool === tool),
      })
    }
    const wanted = [...new Set(planned.flatMap((call) => call.fields))]
    if (wanted.length === 0)
      return yield* refused(
        "invalid_request",
        "No call names a stand-in such as {{password}} where a value goes, so nothing was typed.",
      )
    const judge = quietJudge(input.authorize)
    const unchecked: Array<PlannedCall> = []
    for (const call of planned) {
      if (app) continue
      const page = call.typing?.page
      if (page === undefined) {
        if (call.fields.some((field) => field !== "username"))
          unchecked.push(call)
        continue
      }
      const report = yield* pageReport({
        places,
        taskId,
        placeId,
        callId,
        call,
        page,
        judge,
        services: input.services,
      })
      const wrongSite = siteRefusal(report.url, input.params.site)
      if (wrongSite !== null) return yield* refused("site_mismatch", wrongSite)
      const element = call.typing?.element
      if (element === undefined || report.refs === undefined) continue
      const named = call.arguments[element]
      if (typeof named !== "string")
        return yield* refused(
          "invalid_request",
          `${call.tool} names its field with ${element}; give it, so Outer can check the field before typing the saved login.`,
        )
      const wrongField = fieldRefusal({
        page: report,
        element: named,
        fields: call.fields,
      })
      if (wrongField !== null) return yield* wrongField
    }
    let siteAsked: boolean | undefined
    const askOnce = (tools: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        if (siteAsked !== undefined) return siteAsked
        siteAsked = yield* askPerson({
          taskId,
          title: `Type the saved login for ${input.params.site}?`,
          message: `Type the saved login for ${input.params.site} with ${tools.join(", ")} in ${placeSpoken}? Outer cannot check which site it types into there, so make sure ${input.params.site} is showing.`,
        })
        return siteAsked
      })
    if (unchecked.length > 0) {
      const agreed = yield* askOnce([
        ...new Set(unchecked.map((call) => call.tool)),
      ])
      if (!agreed)
        return yield* refused(
          "site_unchecked",
          `The person did not agree to type the saved login for ${input.params.site} in ${placeName}, where Outer cannot check the site, so nothing was typed.`,
        )
    }
    const secretFields = wanted.filter(
      (field) => field !== "username" && field !== "password",
    )
    const opened = yield* input.open(secretFields, (login) =>
      Effect.gen(function* () {
        const secrets = Object.entries(login.values)
          .filter(([name]) => name !== "username")
          .map(([, value]) => value)
        const scrub = { username: login.username, secrets }
        const missing = wanted.find(
          (field) => login.values[field] === undefined,
        )
        if (missing !== undefined)
          return yield* refused(
            "invalid_request",
            `The saved login keeps no ${missing}, so it was not typed.`,
          )
        const answers: Array<Json> = []
        const typed: Array<string> = []
        for (const call of planned) {
          const sendsSecret = call.fields.some((field) => field !== "username")
          const secret: PlaceSecretSend = {
            fill: fillOperation(login.values),
            ...(app
              ? {
                  site: (site: string | null) =>
                    site === null
                      ? sendsSecret
                        ? askOnce([call.tool]).pipe(
                            Effect.map((agreed) =>
                              agreed
                                ? null
                                : `The person did not agree to type the saved login for ${input.params.site} in ${placeName}, so it was not typed.`,
                            ),
                            Effect.orElseSucceed(
                              () =>
                                `Outer could not ask the person, so the saved login for ${input.params.site} was not typed.`,
                            ),
                          )
                        : Effect.succeed(null)
                      : Effect.succeed(siteRefusal(site, input.params.site)),
                }
              : {}),
          }
          const operation: PlaceOperation = {
            kind: "mcp.call",
            server: { serverId: call.server.serverId },
            name: call.tool,
            arguments: { ...call.arguments },
            callId: `${callId}-fill-${String(call.index)}`,
          }
          const answered = yield* places.call({
            taskId,
            toolCallId: `${callId}:fill:${String(call.index)}`,
            placeId,
            operation,
            judge,
            services: input.services,
            secret,
          })
          if (!answered.ok)
            return yield* refused(
              answered.code === "refused" ? "typing_refused" : "typing_failed",
              scrubbedText(
                `${call.tool} in ${placeName} did not type${typed.length === 0 ? "" : ` (${typed.join(", ")} were typed before it)`}: ${answered.message}`,
                scrub,
              ),
            )
          const result =
            answered.answer.kind === "mcp.call" ? answered.answer.result : null
          const failed = Option.exists(
            Schema.decodeUnknownOption(ToolResultSchema)(result),
            (decoded) => decoded.isError === true,
          )
          if (failed)
            return yield* refused(
              "typing_failed",
              `${call.tool} in ${placeName} answered with an error, so the saved login was not typed${typed.length === 0 ? "" : ` past ${typed.join(", ")}`}: ${JSON.stringify(scrubbed(result, scrub)).slice(0, 2000)}`,
            )
          answers.push(scrubbed(result, scrub))
          typed.push(...call.fields.filter((field) => !typed.includes(field)))
        }
        const done: FillTyped = { answers, typed }
        return done
      }).pipe(Effect.result),
    )
    const typed = opened.result
    if (Result.isFailure(typed)) return yield* typed.failure
    return {
      site: opened.entry.site,
      place: placeName,
      tools: [...new Set(planned.map((call) => call.tool))],
      filled: typed.success.typed,
      answers: typed.success.answers,
    }
  })
}

export const decodeFillParams = (params: JsonObject) =>
  Schema.decodeUnknownEffect(FillParamsSchema)(params, {
    onExcessProperty: "error",
  }).pipe(
    Effect.mapError(() =>
      refused("invalid_request", "The fill request's arguments are not valid."),
    ),
  )
