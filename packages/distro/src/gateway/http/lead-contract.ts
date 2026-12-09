import { contractRevisionsChain } from "@outer/gate/contracts/contract-translation"
import { LEAD_PROTOCOL } from "@outer/gate/contracts/lead"
import {
  LEAD_CONNECTION_RULES,
  LEAD_PROTOCOL_OLDEST,
  LEAD_SIGNED_BODIES,
  type LeadConnectionRule,
} from "@outer/gate/contracts/lead-connection-wire"
import {
  LEAD_FRAME_SCHEMAS,
  LEAD_FRAME_SIGNED,
  LEAD_VERB_SCHEMAS,
  LEAD_WIRE_CONSTANTS,
} from "@outer/gate/contracts/lead-wire"
import type { PeerContractRule } from "@outer/gate/contracts/peer-wire"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Predicate, Schema } from "effect"
import {
  type AddressedProjection,
  addressedProjection,
  type ContractBreak,
  type ContractProjection,
  distinctBreaks,
  messageKey,
  PROJECTION_OPTIONS,
  reference,
  referenced,
  ruleCovers,
  sameButOptionalAdded,
  sameVersionBreaks,
  splitMessageKey,
  strictUnder,
  translatedSchema,
} from "#outer/gateway/http/contract-baseline"
import { openApiComponentSchemas } from "#outer/gateway/http/openapi-schema-components"

type Json = Schema.Json

export const LEAD_BASELINE_PATH =
  "packages/gate/src/contracts/lead-baseline.json"

const VERB = "lead:"
const FRAME = "lead-frame:"
const CONSTANT = "lead-constant:"
const COMPONENT = "contract:"
const AT_SAME_LEAD_PROTOCOL = "at the same lead protocol"

const LeadBaselineFormSchema = Schema.Struct({
  landing: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  wire: Schema.String,
  type: Schema.optionalKey(Schema.String),
})
type LeadBaselineForm = typeof LeadBaselineFormSchema.Type

const LeadBaselineSchema = Schema.Struct({
  leadProtocol: Schema.Int,
  spoken: Schema.Array(Schema.Int).check(Schema.isMinLength(1)),
  messages: Schema.Record(Schema.String, Schema.Array(LeadBaselineFormSchema)),
  definitions: Schema.Record(Schema.String, Schema.Json),
})
type LeadBaseline = typeof LeadBaselineSchema.Type

const decodeBaseline = Schema.decodeUnknownEffect(
  Schema.fromJsonString(LeadBaselineSchema),
)
const decodeDefinitions = Schema.decodeUnknownEffect(
  Schema.Record(Schema.String, Schema.Json),
)
const decodeJson = Schema.decodeUnknownEffect(Schema.Json)

export class LeadContractError extends Schema.TaggedError<LeadContractError>()(
  "LeadContractError",
  { message: Schema.String },
) {}

export type ParentLeadBaseline =
  | { readonly kind: "read"; readonly commit: string; readonly text: string }
  | { readonly kind: "none"; readonly commit: string }
  | { readonly kind: "merge"; readonly commit: string }
  | { readonly kind: "unread"; readonly reason: string }

const verbs = Object.entries(LEAD_VERB_SCHEMAS)
const frames = Object.entries(LEAD_FRAME_SCHEMAS)
const directions = ["request", "response"] as const
const verbSigned = new Map(Object.entries(LEAD_SIGNED_BODIES))
const frameSigned = new Map(Object.entries(LEAD_FRAME_SIGNED))

const isJsonObject = (value: Json | undefined): value is Schema.JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value)

const componentOf = (key: string) => `${COMPONENT}${key.replace(" ", ":")}`

function wireComponents(side: (schema: Schema.Top) => Schema.Top) {
  return Object.fromEntries([
    ...verbs.flatMap(([verb, sides]) =>
      directions.map((direction) => [
        componentOf(messageKey(`${VERB}${verb}`, direction)),
        side(sides[direction]),
      ]),
    ),
    ...frames.map(([frame, schema]) => [
      componentOf(messageKey(`${FRAME}${frame}`, "request")),
      side(schema),
    ]),
  ])
}

const constantMessages = Effect.forEach(
  Object.entries(LEAD_WIRE_CONSTANTS),
  ([name, value]) =>
    Effect.map(decodeJson(value), (decoded) => [
      componentOf(messageKey(`${CONSTANT}${name}`, "request")),
      { const: decoded },
    ]),
).pipe(Effect.map((entries) => Object.fromEntries(entries)))

const messageKeys = (): ReadonlyArray<string> => [
  ...verbs.flatMap(([verb]) =>
    directions.map((direction) => messageKey(`${VERB}${verb}`, direction)),
  ),
  ...frames.map(([frame]) => messageKey(`${FRAME}${frame}`, "request")),
  ...Object.keys(LEAD_WIRE_CONSTANTS).map((name) =>
    messageKey(`${CONSTANT}${name}`, "request"),
  ),
]

const projectLeadWire = Effect.gen(function* () {
  const definitions = yield* decodeDefinitions({
    ...openApiComponentSchemas(
      wireComponents((schema) => schema),
      PROJECTION_OPTIONS,
    ),
    ...(yield* constantMessages),
  })
  const typeDefinitions = yield* decodeDefinitions(
    openApiComponentSchemas(wireComponents(Schema.toType), PROJECTION_OPTIONS),
  )
  const keys = messageKeys()
  return {
    messages: Object.fromEntries(
      keys.map((key) => [key, reference(componentOf(key))]),
    ),
    definitions,
    typeMessages: Object.fromEntries(
      keys
        .filter((key) => !key.startsWith(CONSTANT))
        .map((key) => [key, reference(componentOf(key))]),
    ),
    typeDefinitions,
  } satisfies ContractProjection
})

function signedOf(key: string): ReadonlyArray<ReadonlyArray<string>> {
  const { message, direction } = splitMessageKey(key)
  if (message.startsWith(VERB))
    return verbSigned.get(message.slice(VERB.length))?.[direction] ?? [[]]
  if (message.startsWith(FRAME))
    return frameSigned.get(message.slice(FRAME.length)) ?? [[]]
  return [[]]
}

function sortedForms(
  messages: LeadBaseline["messages"],
): Readonly<Record<string, ReadonlyArray<LeadBaselineForm>>> {
  return Object.fromEntries(
    Object.keys(messages)
      .sort()
      .map((key) => [key, messages[key] ?? []]),
  )
}

function baselineText(baseline: LeadBaseline): string {
  const lines = (entries: ReadonlyArray<readonly [string, Json]>) =>
    [...entries]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(
        ([key, value], at, all) =>
          `    ${canonicalJson(key)}: ${canonicalJson(value)}${at === all.length - 1 ? "" : ","}`,
      )
  return [
    "{",
    `  "leadProtocol": ${baseline.leadProtocol},`,
    `  "spoken": ${canonicalJson([...baseline.spoken])},`,
    `  "messages": {`,
    ...lines(
      Object.entries(sortedForms(baseline.messages)).map(([key, forms]) => [
        key,
        forms.map(
          (form): Json =>
            form.type === undefined
              ? { landing: form.landing, wire: form.wire }
              : { landing: form.landing, wire: form.wire, type: form.type },
        ),
      ]),
    ),
    "  },",
    `  "definitions": {`,
    ...lines(Object.entries(baseline.definitions)),
    "  }",
    "}",
    "",
  ].join("\n")
}

function sameForm(
  left: Omit<LeadBaselineForm, "landing">,
  right: Omit<LeadBaselineForm, "landing">,
) {
  return left.wire === right.wire && left.type === right.type
}

function reachable(
  messages: LeadBaseline["messages"],
  definitions: Readonly<Record<string, Json>>,
) {
  const kept: Record<string, Json> = {}
  const visit = (value: Json | undefined) => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    if (!isJsonObject(value)) return
    const target = referenced(value)
    if (target !== null && kept[target] === undefined) {
      kept[target] = definitions[target] ?? null
      visit(definitions[target])
    }
    for (const inner of Object.values(value)) visit(inner)
  }
  for (const forms of Object.values(messages))
    for (const form of forms) {
      for (const digest of [form.wire, form.type])
        if (digest !== undefined && kept[digest] === undefined) {
          kept[digest] = definitions[digest] ?? null
          visit(definitions[digest])
        }
    }
  return kept
}

function freshBaseline(current: AddressedProjection): LeadBaseline {
  const messages = Object.fromEntries(
    Object.entries(current.messages).map(([key, form]) => [
      key,
      [{ ...form, landing: 0 }],
    ]),
  )
  return {
    leadProtocol: LEAD_PROTOCOL_OLDEST,
    spoken: [LEAD_PROTOCOL],
    messages,
    definitions: reachable(messages, current.definitions),
  }
}

function stillSpoken(recorded: LeadBaseline): LeadBaseline | null {
  const landings = recorded.spoken.flatMap((spoken, landing) =>
    spoken >= LEAD_PROTOCOL_OLDEST ? [landing] : [],
  )
  if (landings.length === 0) return null
  const first = landings[0] ?? 0
  const messages = Object.fromEntries(
    Object.entries(recorded.messages).flatMap(([key, forms]) => {
      const before = forms.filter((form) => form.landing <= first).at(-1)
      const after = forms.filter((form) => form.landing > first)
      const kept = [
        ...(before === undefined ? [] : [{ ...before, landing: first }]),
        ...after,
      ].map((form) => ({ ...form, landing: form.landing - first }))
      return kept.length === 0 ? [] : [[key, kept] as const]
    }),
  )
  return {
    leadProtocol: LEAD_PROTOCOL_OLDEST,
    spoken: recorded.spoken.slice(first),
    messages,
    definitions: reachable(messages, recorded.definitions),
  }
}

function withCurrent(
  recorded: LeadBaseline,
  current: AddressedProjection,
): LeadBaseline {
  const keys = new Set([
    ...Object.keys(recorded.messages),
    ...Object.keys(current.messages),
  ])
  const landing = recorded.spoken.length
  const moved = new Set(
    [...keys].filter((key) => {
      const landed = current.messages[key]
      const last = (recorded.messages[key] ?? []).at(-1)
      return (
        landed !== undefined && (last === undefined || !sameForm(last, landed))
      )
    }),
  )
  if (moved.size === 0 && recorded.spoken.at(-1) === LEAD_PROTOCOL)
    return recorded
  const messages = Object.fromEntries(
    [...keys].map((key) => {
      const kept = recorded.messages[key] ?? []
      const landed = current.messages[key]
      return [
        key,
        landed === undefined || !moved.has(key)
          ? kept
          : [...kept, { ...landed, landing }],
      ]
    }),
  )
  return {
    leadProtocol: LEAD_PROTOCOL_OLDEST,
    spoken: [...recorded.spoken, LEAD_PROTOCOL],
    messages,
    definitions: reachable(messages, {
      ...recorded.definitions,
      ...current.definitions,
    }),
  }
}

const recordedFrom = (
  parent: ParentLeadBaseline,
  current: AddressedProjection,
) =>
  Effect.gen(function* () {
    if (parent.kind === "unread")
      return yield* new LeadContractError({ message: parent.reason })
    if (parent.kind === "none" || parent.kind === "merge")
      return { baseline: freshBaseline(current), parent: null }
    const recorded = yield* decodeBaseline(parent.text).pipe(
      Effect.mapError(
        (cause) =>
          new LeadContractError({
            message: `${LEAD_BASELINE_PATH} at ${parent.commit.slice(0, 10)} cannot be read: ${cause.message}`,
          }),
      ),
    )
    const spoken =
      recorded.leadProtocol === LEAD_PROTOCOL_OLDEST
        ? recorded
        : stillSpoken(recorded)
    return {
      baseline:
        spoken === null ? freshBaseline(current) : withCurrent(spoken, current),
      parent: spoken === null ? null : parent.commit,
    }
  })

type LeadView = ContractProjection & { readonly spoken: number }

function views(recorded: LeadBaseline): ReadonlyArray<LeadView> {
  return recorded.spoken.map((spoken, landing) => {
    const forms = Object.entries(recorded.messages).flatMap(([key, kept]) => {
      const form = kept.filter((each) => each.landing <= landing).at(-1)
      return form === undefined ? [] : [[key, form] as const]
    })
    return {
      spoken,
      messages: Object.fromEntries(
        forms.map(([key, form]) => [key, reference(form.wire)]),
      ),
      definitions: recorded.definitions,
      typeMessages: Object.fromEntries(
        forms.flatMap(([key, form]) =>
          form.type === undefined ? [] : [[key, reference(form.type)]],
        ),
      ),
      typeDefinitions: recorded.definitions,
    }
  })
}

function addressedCurrent(current: AddressedProjection): ContractProjection {
  return {
    messages: Object.fromEntries(
      Object.entries(current.messages).map(([key, form]) => [
        key,
        reference(form.wire),
      ]),
    ),
    definitions: current.definitions,
    typeMessages: Object.fromEntries(
      Object.entries(current.messages).flatMap(([key, form]) =>
        form.type === undefined ? [] : [[key, reference(form.type)]],
      ),
    ),
    typeDefinitions: current.definitions,
  }
}

function verbBodies(
  side: ContractProjection,
  messages: Readonly<Record<string, Json>> | undefined,
  definitions: Readonly<Record<string, Json>> | undefined,
): Readonly<Record<string, Json>> {
  const opaque: Record<string, Json> = {}
  for (const [key, root] of Object.entries(messages ?? {})) {
    if (!splitMessageKey(key).message.startsWith(VERB)) continue
    const seen = new Set<string>()
    let body = referenced(root)
    while (body !== null && !seen.has(body)) {
      seen.add(body)
      const next = referenced(definitions?.[body])
      if (next === null) break
      body = next
    }
    if (body !== null) opaque[body] = { "x-lead-verb": key }
  }
  return Object.keys(opaque).length === 0
    ? (definitions ?? side.definitions)
    : { ...definitions, ...opaque }
}

function withVerbsOpaque(side: ContractProjection): ContractProjection {
  return {
    ...side,
    definitions: verbBodies(side, side.messages, side.definitions),
    typeDefinitions: verbBodies(side, side.typeMessages, side.typeDefinitions),
  }
}

function changesOf(
  view: ContractProjection,
  current: ContractProjection,
): ReadonlyArray<ContractBreak> {
  const breaks: Array<ContractBreak> = []
  for (const [key, old] of Object.entries(view.messages)) {
    const { message, direction } = splitMessageKey(key)
    const kept = current.messages[key]
    if (kept === undefined || kept === null) {
      breaks.push({ message, direction, pointer: "", change: "removed" })
      continue
    }
    const framed = message.startsWith(FRAME)
    const before = framed ? withVerbsOpaque(view) : view
    const after = framed ? withVerbsOpaque(current) : current
    const strict = strictUnder(signedOf(key))
    if (
      sameButOptionalAdded(
        old,
        before.definitions,
        kept,
        after.definitions,
        new Set(),
        [],
        strict,
      ) &&
      sameButOptionalAdded(
        before.typeMessages?.[key],
        before.typeDefinitions ?? {},
        after.typeMessages?.[key],
        after.typeDefinitions ?? {},
        new Set(),
        [],
        strict,
      )
    )
      continue
    const asked = messageKey(message, "request")
    const narrowed = (side: ContractProjection, schema: Json) => {
      const typed = side.typeMessages?.[key]
      return {
        ...side,
        messages: { [asked]: schema },
        typeMessages: typed === undefined ? {} : { [asked]: typed },
      }
    }
    breaks.push(
      ...sameVersionBreaks(
        message,
        narrowed(before, old),
        narrowed(after, kept),
        old,
        kept,
        AT_SAME_LEAD_PROTOCOL,
      ).breaks.map((broken) => ({ ...broken, direction })),
    )
  }
  return distinctBreaks(breaks)
}

function rulesFor(
  key: string,
  spoken: number,
): ReadonlyArray<LeadConnectionRule> {
  const { message, direction } = splitMessageKey(key)
  return LEAD_CONNECTION_RULES.filter(
    (rule) =>
      rule.message === message &&
      rule.direction === direction &&
      rule.protocol > spoken &&
      rule.protocol <= LEAD_PROTOCOL &&
      rule.change.kind !== "retire",
  )
}

const asPeerRule = (rule: LeadConnectionRule): PeerContractRule => ({
  ...rule,
  peerProtocol: rule.protocol,
})

function translatedChanges(
  view: LeadView,
  current: ContractProjection,
): ReadonlyArray<ContractBreak> {
  const found = changesOf(view, current)
  const ruled = Object.keys(view.messages).filter(
    (key) => rulesFor(key, view.spoken).length > 0,
  )
  if (ruled.length === 0) return found
  const merged = { ...view.definitions, ...current.definitions }
  const mergedTypes = {
    ...view.typeDefinitions,
    ...current.typeDefinitions,
  }
  const side = (
    from: ContractProjection,
    to: ContractProjection,
    travel: "up" | "down",
  ): ContractProjection => {
    const messages = { ...from.messages }
    const typeMessages = { ...from.typeMessages }
    for (const key of ruled) {
      const rules = rulesFor(key, view.spoken).map(asPeerRule)
      messages[key] =
        translatedSchema(
          from.messages[key],
          merged,
          () => ({ schema: to.messages[key], definitions: merged }),
          rules,
          travel,
        ) ?? null
      if (typeMessages[key] !== undefined)
        typeMessages[key] =
          translatedSchema(
            typeMessages[key],
            mergedTypes,
            () => ({
              schema: to.typeMessages?.[key],
              definitions: mergedTypes,
            }),
            rules,
            travel,
          ) ?? null
    }
    return {
      messages,
      typeMessages,
      definitions: merged,
      typeDefinitions: mergedTypes,
    }
  }
  const isRuled = (broken: ContractBreak) =>
    ruled.includes(messageKey(broken.message, broken.direction))
  return distinctBreaks([
    ...found.filter((broken) => !isRuled(broken)),
    ...changesOf(side(view, current, "up"), current).filter(isRuled),
    ...changesOf(view, side(current, view, "down")).filter(isRuled),
  ])
}

function chainProblem(
  rule: LeadConnectionRule,
  signed: ReadonlyArray<ReadonlyArray<string>>,
): string | undefined {
  return Effect.runSync(
    Effect.try({
      try: () => {
        for (const upward of [true, false])
          contractRevisionsChain({ revisions: [[rule]], upward, signed })
      },
      catch: (cause) =>
        cause instanceof Error ? cause.message : String(cause),
    }).pipe(
      Effect.match({
        onFailure: (problem): string | undefined => problem,
        onSuccess: () => undefined,
      }),
    ),
  )
}

function ruleProblems(
  breaks: ReadonlyArray<ContractBreak>,
): ReadonlyArray<string> {
  const problems: Array<string> = []
  for (const rule of LEAD_CONNECTION_RULES) {
    if (!rule.message.startsWith(VERB))
      problems.push(
        `Lead rule ${rule.id} names ${rule.message}: a rule translates only a verb's request or answer (lead:<verb>).`,
      )
    if (rule.protocol <= LEAD_PROTOCOL_OLDEST || rule.protocol > LEAD_PROTOCOL)
      problems.push(
        `Lead rule ${rule.id} is at lead protocol ${rule.protocol}, outside this build's range ${LEAD_PROTOCOL_OLDEST + 1}..${LEAD_PROTOCOL}: remove it once the oldest passes it.`,
      )
    if (rule.change.kind === "retire")
      problems.push(
        `Lead rule ${rule.id} retires a message: a lead verb is never retired by a rule; move LEAD_PROTOCOL_OLDEST past it instead.`,
      )
    const signed = verbSigned.get(rule.message.slice(VERB.length))?.[
      rule.direction
    ]
    const compiled =
      signed === undefined ? undefined : chainProblem(rule, signed)
    if (compiled !== undefined)
      problems.push(`Lead rule ${rule.id} does not compile: ${compiled}`)
    if (!breaks.some((broken) => ruleCovers(rule, broken)))
      problems.push(
        `Lead rule ${rule.id} translates nothing: no recorded form of ${rule.message} ${rule.direction} below lead protocol ${rule.protocol} differs where it points.`,
      )
  }
  return problems
}

type LeadContractReport = {
  readonly spoken: ReadonlyArray<number>
  readonly breaks: ReadonlyArray<ContractBreak>
  readonly uncovered: ReadonlyArray<ContractBreak>
  readonly problems: ReadonlyArray<string>
}

export const recordLeadBaseline = (parent: ParentLeadBaseline) =>
  Effect.gen(function* () {
    const current = addressedProjection(yield* projectLeadWire)
    const made = yield* recordedFrom(parent, current)
    const last = made.baseline.spoken.length - 1
    return {
      text: baselineText(made.baseline),
      parent: made.parent,
      landings: made.baseline.spoken.length,
      added: Object.values(made.baseline.messages).filter((forms) =>
        forms.some((form) => form.landing === last),
      ).length,
    }
  })

export const checkLeadContract = (input: {
  readonly parent: ParentLeadBaseline
  readonly committed: string | null
}) =>
  Effect.gen(function* () {
    const addressed = addressedProjection(yield* projectLeadWire)
    const made = yield* recordedFrom(input.parent, addressed)
    const problems: Array<string> = []
    if (LEAD_PROTOCOL < LEAD_PROTOCOL_OLDEST)
      problems.push(
        `LEAD_PROTOCOL ${LEAD_PROTOCOL} is below LEAD_PROTOCOL_OLDEST ${LEAD_PROTOCOL_OLDEST}.`,
      )
    if (Math.max(...made.baseline.spoken) > LEAD_PROTOCOL)
      problems.push(
        `A landed build spoke lead protocol ${Math.max(...made.baseline.spoken)}, above this build's LEAD_PROTOCOL ${LEAD_PROTOCOL}: the newest never moves back.`,
      )
    if (input.committed !== baselineText(made.baseline))
      problems.push(
        `${LEAD_BASELINE_PATH} is not what \`bun run contract:lead-baseline\` makes from ${made.parent === null ? "this tree alone" : made.parent.slice(0, 10)}: run it and commit the file.`,
      )
    const current = addressedCurrent(addressed)
    const allBreaks: Array<ContractBreak> = []
    const uncovered: Array<ContractBreak> = []
    for (const view of views(made.baseline)) {
      allBreaks.push(...changesOf(view, current))
      uncovered.push(...translatedChanges(view, current))
    }
    problems.push(...ruleProblems(allBreaks))
    return {
      spoken: made.baseline.spoken,
      breaks: distinctBreaks(allBreaks),
      uncovered: distinctBreaks(uncovered),
      problems,
    } satisfies LeadContractReport
  })
