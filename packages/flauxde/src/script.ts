import { Predicate, Schema } from "effect"

const SCRIPT_DIRECTIVE = "model-script:"

const ConversationMediaSchema = Schema.Struct({
  mediaType: Schema.String,
  dataBase64: Schema.String,
})

export type ConversationMedia = typeof ConversationMediaSchema.Type

const ConversationPartSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("text"), text: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("tool_call"),
    id: Schema.String,
    name: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("tool_result"),
    id: Schema.String,
    text: Schema.String,
    images: Schema.optionalKey(Schema.Array(ConversationMediaSchema)),
  }),
  Schema.Struct({
    kind: Schema.Literals(["image", "file"]),
    ...ConversationMediaSchema.fields,
  }),
])

export type ConversationPart = typeof ConversationPartSchema.Type

const ConversationMessageSchema = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  parts: Schema.Array(ConversationPartSchema),
})

export type ConversationMessage = typeof ConversationMessageSchema.Type

const OfferedToolSchema = Schema.Struct({
  name: Schema.String,
  schema: Schema.Json,
  freeform: Schema.Boolean,
  deferred: Schema.Boolean,
  description: Schema.optionalKey(Schema.String),
})

export type OfferedTool = typeof OfferedToolSchema.Type

export const ConversationSchema = Schema.Struct({
  system: Schema.optionalKey(Schema.String),
  messages: Schema.Array(ConversationMessageSchema),
  tools: Schema.Array(OfferedToolSchema),
  hostedTools: Schema.optionalKey(Schema.Array(Schema.String)),
})

export type Conversation = typeof ConversationSchema.Type

export const ConversationMatchSchema = Schema.Union([
  Schema.Struct({
    messageIncludes: Schema.Array(Schema.NonEmptyString).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(8),
    ),
    systemIncludes: Schema.optional(Schema.NonEmptyString),
    toolName: Schema.optional(Schema.NonEmptyString),
  }),
  Schema.Struct({ toolName: Schema.NonEmptyString }),
  Schema.Struct({
    toolCount: Schema.Int.check(
      Schema.isBetween({ minimum: 0, maximum: 1024 }),
    ),
    systemIncludes: Schema.optional(Schema.NonEmptyString),
  }),
])

function messageTexts(conversation: Conversation) {
  return conversation.messages.flatMap((message) =>
    message.parts.flatMap((part) =>
      part.kind === "text" || part.kind === "tool_result" ? [part.text] : [],
    ),
  )
}

export function textOccurrences(conversation: Conversation, text: string) {
  if (text === "") return 0
  let count = 0
  for (const candidate of messageTexts(conversation)) {
    let at = candidate.indexOf(text)
    while (at !== -1) {
      count += 1
      at = candidate.indexOf(text, at + text.length)
    }
  }
  return count
}

const DATA_URL_MEDIA = /^data:([^;]+);base64,(.*)$/su

export function dataUrlMedia(url: string): ConversationMedia | undefined {
  const image = DATA_URL_MEDIA.exec(url)
  return image?.[1] !== undefined && image[2] !== undefined
    ? { mediaType: image[1], dataBase64: image[2] }
    : undefined
}

function decodedByteLength(dataBase64: string) {
  const data = dataBase64.replace(/\s/gu, "")
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding)
}

export function conversationImages(conversation: Conversation) {
  const described = (
    image: ConversationMedia,
    role: ConversationMessage["role"],
    toolCallId: string | null,
  ) => ({
    role,
    toolCallId,
    mediaType: image.mediaType,
    bytes: decodedByteLength(image.dataBase64),
  })
  return conversation.messages.flatMap((message) =>
    message.parts.flatMap((part) => {
      if (part.kind === "image") return [described(part, message.role, null)]
      if (part.kind === "tool_result")
        return (part.images ?? []).map((image) =>
          described(image, message.role, part.id),
        )
      return []
    }),
  )
}

export function matchesConversation(
  conversation: Conversation,
  match: typeof ConversationMatchSchema.Type,
) {
  if ("messageIncludes" in match) {
    const texts = messageTexts(conversation)
    return (
      match.messageIncludes.every((text) =>
        texts.some((candidate) => candidate.includes(text)),
      ) &&
      (match.systemIncludes === undefined ||
        (conversation.system ?? "").includes(match.systemIncludes)) &&
      (match.toolName === undefined ||
        conversation.tools.some((tool) => tool.name === match.toolName))
    )
  }
  return "toolName" in match
    ? conversation.tools.some((tool) => tool.name === match.toolName)
    : conversation.tools.length === match.toolCount &&
        (match.systemIncludes === undefined ||
          (conversation.system ?? "").includes(match.systemIncludes))
}

const TokenCount = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 100_000_000 }),
)
const StatedUsageSchema = Schema.Struct({
  input: TokenCount,
  output: TokenCount,
  cacheRead: Schema.optional(TokenCount),
  cacheWrite: Schema.optional(TokenCount),
  cacheWriteHour: Schema.optional(TokenCount),
  cacheWriteFiveMinutes: Schema.optional(TokenCount),
})
export type StatedUsage = typeof StatedUsageSchema.Type

const NumberedLinesSchema = Schema.Struct({
  count: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_536 })),
  width: Schema.Int.check(Schema.isBetween({ minimum: 8, maximum: 128 })),
  first: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 90_000_000 })),
  ),
})

function numberedLines(input: typeof NumberedLinesSchema.Type) {
  const first = input.first ?? 1
  return Array.from(
    { length: input.count },
    (_, index) =>
      `${String(first + index).padStart(8, "0")}${".".repeat(input.width - 8)}`,
  ).join("\n")
}

const MAX_DELAY_MS = 86_400_000
const MAX_USAGE_LIMIT_SECONDS = 86_400 * 30
const MAX_TOKEN_COUNT = 100_000_000
const MAX_FROM_TOOL_RESULT_REGEX_LENGTH = 256
const NESTED_QUANTIFIER_PATTERN =
  /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/u

function parseBoundedWholeNumber(raw: string, max: number): number | undefined {
  if (!/^\d+$/u.test(raw)) return undefined
  const value = Number(raw)
  return Number.isSafeInteger(value) && value >= 0 && value <= max
    ? value
    : undefined
}

export const ScriptActionSchema = Schema.Union([
  Schema.Struct({ say: Schema.String }),
  Schema.Struct({ sayLines: NumberedLinesSchema }),
  Schema.Struct({ shell: Schema.String }),
  Schema.Struct({
    tool: Schema.String,
    input: Schema.optional(
      Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.Json)]),
    ),
  }),
  Schema.Struct({ status: Schema.Literal(429) }),
  Schema.Struct({
    usageLimitResetsInSeconds: Schema.Int.check(
      Schema.isBetween({ minimum: 0, maximum: MAX_USAGE_LIMIT_SECONDS }),
    ),
  }),
  Schema.Struct({
    delayMs: Schema.Int.check(
      Schema.isBetween({ minimum: 0, maximum: MAX_DELAY_MS }),
    ),
  }),
  Schema.Struct({ wait: Schema.Literal(true) }),
  Schema.Struct({ hold: Schema.Literal(true) }),
  Schema.Struct({ fail: Schema.String }),
  Schema.Struct({ contextTooLong: Schema.Literal(true) }),
  Schema.Struct({ requestTooLarge: Schema.Literal(true) }),
  Schema.Struct({ failInStream: Schema.Literal(true) }),
  Schema.Struct({ usage: StatedUsageSchema }),
  Schema.Struct({ model: Schema.NonEmptyString }),
])
export type ScriptAction = Schema.Schema.Type<typeof ScriptActionSchema>

const ScriptRuleSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  match: ConversationMatchSchema,
  actions: Schema.Array(ScriptActionSchema).check(Schema.isMaxLength(128)),
})
export const ScriptRulesSchema = Schema.Array(ScriptRuleSchema).check(
  Schema.isMaxLength(32),
)

export type ProviderFailure =
  | "context_too_long"
  | "request_too_large"
  | "in_stream"

export type ReplyStep =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "tool_call"
      readonly name: string
      readonly input: Schema.Json
      readonly freeform: boolean
    }

export type ScriptedStep =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "tool_call"
      readonly id: string
      readonly name: string
      readonly input: Schema.Json
      readonly freeform: boolean
    }

type ScriptedReply =
  | {
      readonly steps: ReadonlyArray<ReplyStep>
      readonly delayMs: number
      readonly hold: boolean
      readonly rateLimited: boolean
      readonly failure: string | null
      readonly providerFailure: ProviderFailure | null
      readonly usage: StatedUsage | null
      readonly model: string | null
      readonly usageLimit: {
        readonly key: string
        readonly resetsInSeconds: number
      } | null
    }
  | { readonly invalid: string }

type ParsedScript =
  | { readonly actions: ReadonlyArray<ScriptAction> }
  | { readonly invalid: string }

const decodeInput = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
)

function toolAction(rest: string): ScriptAction {
  const space = rest.search(/\s/u)
  const tool = space === -1 ? rest : rest.slice(0, space)
  const raw = space === -1 ? "" : rest.slice(space).trim()
  if (raw === "") return { tool }
  if (!raw.startsWith("{")) return { tool, input: raw }
  const input = decodeInput(raw)
  return input._tag === "Some"
    ? { tool, input: input.value }
    : { tool, input: raw }
}

function parseAction(raw: string): ParsedScript {
  const trimmed = raw.trim()
  if (trimmed === "") return { actions: [] }
  const space = trimmed.indexOf(" ")
  const verb = space === -1 ? trimmed : trimmed.slice(0, space)
  const rest = space === -1 ? "" : trimmed.slice(space + 1).trim()
  switch (verb) {
    case "say":
      return { actions: [{ say: rest }] }
    case "shell":
      return { actions: [{ shell: rest }] }
    case "tool":
      return rest === ""
        ? { invalid: `"${trimmed}" names no tool` }
        : { actions: [toolAction(rest)] }
    case "429":
      return { actions: [{ status: 429 }] }
    case "wait":
      return { actions: [{ wait: true }] }
    case "limit": {
      const seconds = parseBoundedWholeNumber(rest, MAX_USAGE_LIMIT_SECONDS)
      return seconds !== undefined
        ? { actions: [{ usageLimitResetsInSeconds: seconds }] }
        : {
            invalid: `"${trimmed}" is not a usage limit reset in whole seconds`,
          }
    }
    case "hold":
      return rest === ""
        ? { actions: [{ hold: true }] }
        : { invalid: `"${trimmed}" gives hold words, and hold takes none` }
    case "delay": {
      const delayMs = parseBoundedWholeNumber(rest, MAX_DELAY_MS)
      return delayMs !== undefined
        ? { actions: [{ delayMs }] }
        : { invalid: `"${trimmed}" is not a delay in whole milliseconds` }
    }
    case "fail":
      return rest === ""
        ? { invalid: `"${trimmed}" gives the failure no message` }
        : { actions: [{ fail: rest }] }
    case "toolong":
      return rest === ""
        ? { actions: [{ contextTooLong: true }] }
        : { invalid: `"${trimmed}" gives toolong words, and it takes none` }
    case "streamfail":
      return rest === ""
        ? { actions: [{ failInStream: true }] }
        : { invalid: `"${trimmed}" gives streamfail words, and it takes none` }
    case "usage": {
      const counts = rest.split(/\s+/u)
      const input =
        counts.length === 2
          ? parseBoundedWholeNumber(counts[0] ?? "", MAX_TOKEN_COUNT)
          : undefined
      const output =
        counts.length === 2
          ? parseBoundedWholeNumber(counts[1] ?? "", MAX_TOKEN_COUNT)
          : undefined
      return input !== undefined && output !== undefined
        ? {
            actions: [
              {
                usage: {
                  input,
                  output,
                },
              },
            ],
          }
        : {
            invalid: `"${trimmed}" is not usage as input and output token counts`,
          }
    }
    default:
      return {
        invalid: `"${trimmed}" starts with "${verb}", which is not say, shell, tool, 429, limit, wait, hold, delay, fail, toolong, streamfail or usage`,
      }
  }
}

export function parseScript(directive: string): ParsedScript {
  const actions: Array<ScriptAction> = []
  for (const raw of directive.split(";")) {
    const parsed = parseAction(raw)
    if ("invalid" in parsed) return parsed
    actions.push(...parsed.actions)
  }
  return { actions }
}

function textOf(message: ConversationMessage) {
  return message.parts
    .flatMap((part) => (part.kind === "text" ? [part.text] : []))
    .join("\n")
}

function directiveIn(text: string): string | undefined {
  const at = text.lastIndexOf(SCRIPT_DIRECTIVE)
  if (at === -1) return undefined
  return text
    .slice(at + SCRIPT_DIRECTIVE.length)
    .split("\n")[0]
    ?.trim()
}

function personTurn(message: ConversationMessage | undefined) {
  return (
    message?.role === "user" &&
    message.parts.some((part) => part.kind === "text") &&
    !message.parts.some((part) => part.kind === "tool_result")
  )
}

type ScriptStart =
  | {
      readonly at: number
      readonly key: string
      readonly actions: ReadonlyArray<ScriptAction>
    }
  | { readonly invalid: string }

function scriptStart(
  conversation: Conversation,
  fixture: ReadonlyArray<ScriptAction> | undefined,
): ScriptStart | undefined {
  for (let index = conversation.messages.length - 1; index >= 0; index -= 1) {
    const message = conversation.messages[index]
    if (message?.role !== "user") continue
    const directive = directiveIn(textOf(message))
    if (directive === undefined) continue
    const parsed = parseScript(directive)
    return "invalid" in parsed
      ? {
          invalid: `The model script "${directive}" has a bad directive: ${parsed.invalid}.`,
        }
      : { at: index, key: directive, actions: parsed.actions }
  }
  if (fixture === undefined) return undefined
  const at = conversation.messages.findIndex(personTurn)
  return at === -1
    ? undefined
    : { at, key: JSON.stringify(fixture), actions: fixture }
}

const SHELL_TOOL_NAMES = [
  "bash",
  "shell",
  "exec_command",
  "shell_command",
  "local_shell",
  "run_shell_command",
  "terminal",
]

function isJsonObject(value: Schema.Json): value is Schema.JsonObject {
  return Predicate.isObject(value) && !Array.isArray(value)
}

function schemaObject(
  schema: Schema.Json,
): Readonly<Record<string, Schema.Json>> {
  return isJsonObject(schema) ? schema : {}
}

function propertiesOf(schema: Schema.Json) {
  return schemaObject(schemaObject(schema).properties ?? null)
}

function requiredOf(schema: Schema.Json): ReadonlyArray<string> {
  const required = schemaObject(schema).required
  return Array.isArray(required) ? required.filter(Predicate.isString) : []
}

function typeOf(schema: Schema.Json) {
  const declared = schemaObject(schema).type
  if (Predicate.isString(declared)) return declared
  if (Array.isArray(declared))
    return declared.find(
      (candidate): candidate is string =>
        Predicate.isString(candidate) && candidate !== "null",
    )
  return schemaObject(schema).properties === undefined ? "string" : "object"
}

function acceptsNull(schema: Schema.Json): boolean {
  const object = schemaObject(schema)
  const declared = object.type
  return (
    declared === "null" ||
    (Array.isArray(declared) && declared.includes("null")) ||
    [object.anyOf, object.oneOf].some(
      (variants) =>
        Array.isArray(variants) &&
        variants.some((variant) => acceptsNull(variant)),
    )
  )
}

function fillSchema(schema: Schema.Json, hint: string, depth = 0): Schema.Json {
  if (depth > 6) return null
  const object = schemaObject(schema)
  if (object.const !== undefined) return object.const
  const options = object.enum
  if (Array.isArray(options) && options.length > 0) return options[0] ?? null
  if (acceptsNull(schema)) return null
  for (const key of ["anyOf", "oneOf", "allOf"]) {
    const variants = object[key]
    if (Array.isArray(variants) && variants[0] !== undefined)
      return fillSchema(variants[0], hint, depth + 1)
  }
  switch (typeOf(schema)) {
    case "object": {
      const properties = propertiesOf(schema)
      return Object.fromEntries(
        requiredOf(schema).flatMap((name) => {
          const property = properties[name]
          return property === undefined
            ? []
            : [[name, fillSchema(property, hint, depth + 1)]]
        }),
      )
    }
    case "array":
      return [fillSchema(object.items ?? { type: "string" }, hint, depth + 1)]
    case "boolean":
      return false
    case "integer":
    case "number":
      return 1
    default:
      return hint
  }
}

function findShellTool(tools: ReadonlyArray<OfferedTool>) {
  const structured = tools.filter((tool) => !tool.freeform)
  return (
    structured.find((tool) =>
      SHELL_TOOL_NAMES.includes(tool.name.toLowerCase()),
    ) ?? structured.find((tool) => /shell|bash/u.test(tool.name.toLowerCase()))
  )
}

function shellCall(
  tools: ReadonlyArray<OfferedTool>,
  command: string,
): ReplyStep | string {
  const tool = findShellTool(tools)
  if (tool === undefined)
    return `No shell tool was offered; the tools were: ${toolList(tools)}.`
  const properties = propertiesOf(tool.schema)
  const key =
    ["command", "cmd", "script"].find((name) => name in properties) ?? "command"
  const filled = schemaObject(fillSchema(tool.schema, command))
  const asArray = typeOf(properties[key] ?? null) === "array"
  return {
    kind: "tool_call",
    name: tool.name,
    input: { ...filled, [key]: asArray ? ["bash", "-lc", command] : command },
    freeform: false,
  }
}

const FromToolResultSchema = Schema.Struct({ fromToolResult: Schema.String })

type ResolvedInput =
  | { readonly resolved: string | Readonly<Record<string, Schema.Json>> }
  | { readonly missing: string }
  | { readonly invalid: string }

type ResolvedValue =
  | { readonly resolved: Schema.Json }
  | { readonly missing: string }
  | { readonly invalid: string }

function compileFromToolResultPattern(
  source: string,
): { readonly regex: RegExp } | { readonly invalid: string } {
  if (source.length > MAX_FROM_TOOL_RESULT_REGEX_LENGTH) {
    return {
      invalid: `fromToolResult pattern exceeds ${MAX_FROM_TOOL_RESULT_REGEX_LENGTH} characters`,
    }
  }
  if (NESTED_QUANTIFIER_PATTERN.test(source)) {
    return {
      invalid: `fromToolResult pattern "${source}" uses unsafe nested quantifiers`,
    }
  }
  try {
    return { regex: new RegExp(source, "u") }
  } catch (error) {
    return {
      invalid: `fromToolResult pattern "${source}" is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

function resolveValue(
  value: Schema.Json,
  results: ReadonlyArray<string>,
): ResolvedValue {
  if (value === null || typeof value !== "object") return { resolved: value }
  const reference = Schema.decodeUnknownOption(FromToolResultSchema)(value)
  if (reference._tag === "Some") {
    const compiled = compileFromToolResultPattern(
      reference.value.fromToolResult,
    )
    if ("invalid" in compiled) return compiled
    let found: string | undefined
    for (let index = results.length - 1; index >= 0; index -= 1) {
      const candidate = results[index]
      if (candidate === undefined) continue
      const match = compiled.regex.exec(candidate)?.[1]
      if (match !== undefined) {
        found = match
        break
      }
    }
    if (found === undefined) return { missing: reference.value.fromToolResult }
    return { resolved: /^-?\d+$/u.test(found) ? Number(found) : found }
  }
  if (Array.isArray(value)) {
    const items: Array<Schema.Json> = []
    for (const item of value) {
      const resolved = resolveValue(item, results)
      if ("missing" in resolved || "invalid" in resolved) return resolved
      items.push(resolved.resolved)
    }
    return { resolved: items }
  }
  const fields: Record<string, Schema.Json> = {}
  for (const [key, field] of Object.entries(value)) {
    const resolved = resolveValue(field, results)
    if ("missing" in resolved || "invalid" in resolved) return resolved
    fields[key] = resolved.resolved
  }
  return { resolved: fields }
}

function resolveInput(
  given: string | Readonly<Record<string, Schema.Json>>,
  results: ReadonlyArray<string>,
): ResolvedInput {
  if (Predicate.isString(given)) return { resolved: given }
  const resolved: Record<string, Schema.Json> = {}
  for (const [key, value] of Object.entries(given)) {
    const field = resolveValue(value, results)
    if ("missing" in field || "invalid" in field) return field
    resolved[key] = field.resolved
  }
  return { resolved }
}

function namedCall(
  tools: ReadonlyArray<OfferedTool>,
  name: string,
  given: string | Readonly<Record<string, Schema.Json>> | undefined,
  results: ReadonlyArray<string>,
): ReplyStep | string {
  const tool =
    tools.find((candidate) => candidate.name === name) ??
    tools.find(
      (candidate) =>
        candidate.name.endsWith(`__${name}`) ||
        candidate.name.endsWith(`.${name}`) ||
        candidate.name.endsWith(`/${name}`),
    ) ??
    tools.find((candidate) => {
      const stem = `${name.replace(/[^0-9A-Za-z_]/gu, "_")}_`
      return (
        candidate.name.startsWith(stem) &&
        /^[0-9a-z]+$/u.test(candidate.name.slice(stem.length))
      )
    })
  if (tool === undefined)
    return `No tool named ${name} was offered; the tools were: ${toolList(tools)}.`
  const resolved = resolveInput(given ?? {}, results)
  if ("invalid" in resolved) return resolved.invalid
  if ("missing" in resolved)
    return `No tool result matches ${resolved.missing}.`
  const input = resolved.resolved
  if (tool.freeform)
    return {
      kind: "tool_call",
      name: tool.name,
      input: Predicate.isString(input) ? input : JSON.stringify(input),
      freeform: true,
    }
  return {
    kind: "tool_call",
    name: tool.name,
    input: {
      ...schemaObject(fillSchema(tool.schema, name)),
      ...(Predicate.isString(input) ? {} : input),
    },
    freeform: false,
  }
}

function toolList(tools: ReadonlyArray<OfferedTool>) {
  return tools.length === 0 ? "none" : tools.map((tool) => tool.name).join(", ")
}

function lastToolResult(messages: ReadonlyArray<ConversationMessage>) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const parts = messages[index]?.parts ?? []
    for (let part = parts.length - 1; part >= 0; part -= 1) {
      const candidate = parts[part]
      if (candidate?.kind === "tool_result") return candidate.text
    }
  }
  return undefined
}

function assistantTurnsAfter(
  messages: ReadonlyArray<ConversationMessage>,
  at: number,
) {
  return messages
    .slice(at + 1)
    .filter(
      (message, index, after) =>
        message.role === "assistant" && after[index - 1]?.role !== "assistant",
    ).length
}

type RateLimitLedger = {
  readonly serve: (key: string, scripted: number) => boolean
}

export function makeRateLimitLedger(): RateLimitLedger {
  const served = new Map<string, number>()
  return {
    serve: (key, scripted) => {
      const count = served.get(key) ?? 0
      if (count >= scripted) return false
      served.set(key, count + 1)
      return true
    },
  }
}

type ScriptTurn = {
  readonly steps: Array<ReplyStep>
  readonly unmade: Array<string>
  delayMs: number
  hold: boolean
  rateLimits: number
  usageLimitResetsInSeconds: number | null
  failure: string | null
  providerFailure: ProviderFailure | null
  usage: StatedUsage | null
  model: string | null
}

type TurnAction = Exclude<ScriptAction, { readonly wait: true }>

function personSegments(
  actions: ReadonlyArray<ScriptAction>,
): ReadonlyArray<ReadonlyArray<TurnAction>> {
  const segments: Array<Array<TurnAction>> = [[]]
  for (const action of actions) {
    if ("wait" in action) segments.push([])
    else segments.at(-1)?.push(action)
  }
  return segments
}

function scriptTurns(
  actions: ReadonlyArray<TurnAction>,
  tools: ReadonlyArray<OfferedTool>,
  results: ReadonlyArray<string>,
  oneReply: boolean,
): ReadonlyArray<ScriptTurn> {
  const turns: Array<ScriptTurn> = []
  const fresh = (): ScriptTurn => ({
    steps: [],
    unmade: [],
    delayMs: 0,
    hold: false,
    rateLimits: 0,
    usageLimitResetsInSeconds: null,
    failure: null,
    providerFailure: null,
    usage: null,
    model: null,
  })
  let current = fresh()
  const close = () => {
    turns.push(current)
    current = fresh()
  }
  for (const action of actions) {
    if ("say" in action) current.steps.push({ kind: "text", text: action.say })
    else if ("sayLines" in action)
      current.steps.push({ kind: "text", text: numberedLines(action.sayLines) })
    else if ("delayMs" in action)
      current.delayMs = Math.min(MAX_DELAY_MS, current.delayMs + action.delayMs)
    else if ("hold" in action) current.hold = true
    else if ("fail" in action) current.failure = action.fail
    else if ("contextTooLong" in action)
      current.providerFailure = "context_too_long"
    else if ("requestTooLarge" in action)
      current.providerFailure = "request_too_large"
    else if ("failInStream" in action) current.providerFailure = "in_stream"
    else if ("usage" in action) current.usage = action.usage
    else if ("model" in action) current.model = action.model
    else if ("status" in action) current.rateLimits += 1
    else if ("usageLimitResetsInSeconds" in action)
      current.usageLimitResetsInSeconds = action.usageLimitResetsInSeconds
    else {
      const call =
        "shell" in action
          ? shellCall(tools, action.shell)
          : namedCall(tools, action.tool, action.input, results)
      if (Predicate.isString(call)) {
        current.steps.push({ kind: "text", text: call })
        current.unmade.push(call)
        continue
      }
      current.steps.push(call)
      if (!oneReply) close()
    }
  }
  turns.push(current)
  return turns
}

export function planReply(input: {
  readonly conversation: Conversation
  readonly fixture: ReadonlyArray<ScriptAction> | undefined
  readonly responseActions?: ReadonlyArray<ScriptAction>
  readonly heldRequestId?: string
  readonly rateLimits: RateLimitLedger
}): ScriptedReply {
  const { conversation } = input
  const script =
    input.responseActions === undefined
      ? scriptStart(conversation, input.fixture)
      : {
          at: 0,
          key: [
            input.heldRequestId ?? "",
            JSON.stringify(input.responseActions),
          ].join("\u001f"),
          actions: input.responseActions,
        }
  if (script === undefined)
    return {
      steps: [{ kind: "text", text: "No model script was given." }],
      delayMs: 0,
      hold: false,
      rateLimited: false,
      failure: null,
      providerFailure: null,
      usage: null,
      model: null,
      usageLimit: null,
    }
  if ("invalid" in script) return script
  const personTurns = conversation.messages.flatMap((message, index) =>
    index === script.at || (index > script.at && personTurn(message))
      ? [index]
      : [],
  )
  const at =
    input.responseActions === undefined ? (personTurns.at(-1) ?? script.at) : 0
  const segments = personSegments(script.actions)
  const segment =
    segments[
      input.responseActions === undefined
        ? Math.min(personTurns.length, segments.length) - 1
        : 0
    ] ?? []
  const turns = scriptTurns(
    segment,
    conversation.tools,
    conversation.messages
      .slice(at)
      .flatMap((message) => message.parts)
      .flatMap((part) => (part.kind === "tool_result" ? [part.text] : [])),
    input.responseActions !== undefined,
  )
  const made =
    input.responseActions === undefined
      ? assistantTurnsAfter(conversation.messages, at)
      : 0
  const turn = turns[made] ?? {
    steps: [],
    unmade: [],
    delayMs: 0,
    hold: false,
    rateLimits: 0,
    usageLimitResetsInSeconds: null,
    failure: null,
    providerFailure: null,
    usage: null,
    model: null,
  }
  const steps = [...turn.steps]
  if (
    !steps.some((step) => step.kind === "text" || step.kind === "tool_call") &&
    made >= turns.length - 1
  ) {
    const last = lastToolResult(conversation.messages.slice(at))
    steps.push({
      kind: "text",
      text:
        last === undefined ? "Done." : `Done. Last tool result: ${last.trim()}`,
    })
  }
  const rateLimited =
    turn.rateLimits > 0 &&
    input.rateLimits.serve(
      `${script.key}\u001f${at}\u001f${made}`,
      turn.rateLimits,
    )
  return {
    steps: rateLimited ? [] : steps,
    delayMs: turn.delayMs,
    hold: turn.hold,
    rateLimited,
    failure: turn.failure,
    providerFailure: turn.providerFailure,
    usage: turn.usage,
    model: turn.model,
    usageLimit:
      turn.usageLimitResetsInSeconds === null
        ? null
        : {
            key: `${script.key}\u001f${at}\u001f${made}`,
            resetsInSeconds: turn.usageLimitResetsInSeconds,
          },
  }
}

export function unmadeToolCalls(input: {
  readonly conversation: Conversation
  readonly actions: ReadonlyArray<ScriptAction>
}): ReadonlyArray<string> {
  return scriptTurns(
    personSegments(input.actions)[0] ?? [],
    input.conversation.tools,
    input.conversation.messages
      .flatMap((message) => message.parts)
      .flatMap((part) => (part.kind === "tool_result" ? [part.text] : [])),
    true,
  ).flatMap((turn) => turn.unmade)
}

export function unansweredToolCalls(
  conversation: Conversation,
): ReadonlyArray<string> {
  const parts = conversation.messages.flatMap((message) => message.parts)
  const answered = new Set(
    parts.flatMap((part) => (part.kind === "tool_result" ? [part.id] : [])),
  )
  return parts.flatMap((part) =>
    part.kind === "tool_call" && !answered.has(part.id) ? [part.id] : [],
  )
}

export function estimateTokens(text: string) {
  return Math.max(1, Math.ceil(text.length / 4))
}
