import { CurrentLocationSchema } from "@outer/gate/contracts/current-location"
import { SecretNameSchema } from "@outer/gate/contracts/account-settings"
import { PasswordSiteSchema } from "@outer/gate/contracts/passwords"
import type { GatewayRecord } from "@outer/gate/contracts/common"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  ConfigDraftGroupSchema,
  ConfigDraftImagesSchema,
  ConfigDraftOutcomeSchema,
  ConfigDraftSchema,
  configDraftOutcomeOf,
} from "@outer/gate/contracts/config-draft"
import { Option, Predicate, Schema } from "effect"

const Text = Schema.Trim.check(Schema.isMinLength(1))

export const QUESTION_PAYLOAD_KEY = "question" as const
export const QUESTION_ASK_PAYLOAD_KEY = "ask" as const

export const QUESTION_FIELD_KINDS = [
  "choice",
  "text",
  "secret",
  "file",
  "location",
  "config",
] as const
export type QuestionFieldKind = (typeof QUESTION_FIELD_KINDS)[number]

export const QUESTION_ASKED_FIELD_KINDS = [
  "choice",
  "text",
  "secret",
  "file",
  "location",
] as const

const fieldCommon = {
  id: Text.annotate({
    description: "The field's id; its answer comes back under this id.",
  }),
  label: Text.annotate({ description: "What the person reads next to it." }),
  description: Schema.optional(Text),
  optional: Schema.optional(Schema.Boolean).annotate({
    description: "true lets the person leave this field unanswered.",
  }),
}

export const QuestionChoiceOptionSchema = Schema.Struct({
  id: Text,
  label: Text,
  description: Schema.optional(Text),
  recommended: Schema.optional(Schema.Boolean).annotate({
    description:
      "true marks the option you recommend, shown to the person as Recommended. Mark at most one option of a choice.",
  }),
  style: Schema.optional(Schema.Literals(["primary", "secondary", "danger"])),
})
export type QuestionChoiceOption = Schema.Schema.Type<
  typeof QuestionChoiceOptionSchema
>

const distinctOptions = (options: ReadonlyArray<{ readonly id: string }>) =>
  new Set(options.map((option) => option.id)).size === options.length
    ? undefined
    : "A choice lists each option id once."

const oneRecommendation = (
  options: ReadonlyArray<{ readonly recommended?: boolean | undefined }>,
) =>
  options.filter((option) => option.recommended === true).length <= 1
    ? undefined
    : "A choice recommends at most one option."

export const QuestionChoiceFieldSchema = Schema.Struct({
  ...fieldCommon,
  kind: Schema.Literal("choice"),
  options: Schema.Array(QuestionChoiceOptionSchema)
    .check(
      Schema.isMinLength(1),
      Schema.makeFilter(distinctOptions),
      Schema.makeFilter(oneRecommendation),
    )
    .annotate({
      description: "The list the person picks from: any list you supply.",
    }),
  multiple: Schema.optional(Schema.Boolean).annotate({
    description: "true lets the person pick several options.",
  }),
  display: Schema.optional(Schema.Literals(["buttons", "dropdown"])).annotate({
    description: "How the list is shown; buttons when omitted.",
  }),
}).annotate({ identifier: "QuestionChoiceField" })

export const QuestionTextFieldSchema = Schema.Struct({
  ...fieldCommon,
  kind: Schema.Literal("text"),
}).annotate({ identifier: "QuestionTextField" })

export const QuestionSecretFieldSchema = Schema.Struct({
  ...fieldCommon,
  kind: Schema.Literal("secret"),
  name: SecretNameSchema.annotate({
    description:
      'The name the secret is saved under as a token in the answering person\'s Passwords vault, such as openai-api-key. The person types the secret, it is saved under this name, and your answer is only {"savedAs": name}: you never read its value. Pass that name where a Gateway API operation takes a secret by reference.',
  }),
  site: PasswordSiteSchema.annotate({
    description:
      "The site the token is for, its API host, such as api.openai.com. It is sent only there.",
  }),
}).annotate({ identifier: "QuestionSecretField" })

export const QuestionFileFieldSchema = Schema.Struct({
  ...fieldCommon,
  kind: Schema.Literal("file"),
}).annotate({
  identifier: "QuestionFileField",
  description:
    "The person attaches a file, which appears in your folder copy under .outer/files/.",
})

export const QuestionLocationValueSchema = Schema.Struct({
  latitude: CurrentLocationSchema.fields.latitude,
  longitude: CurrentLocationSchema.fields.longitude,
  accuracyMeters: Schema.optional(CurrentLocationSchema.fields.accuracyMeters),
  capturedAt: Schema.optional(CurrentLocationSchema.fields.capturedAt),
}).annotate({ identifier: "QuestionLocationValue" })
export type QuestionLocationValue = typeof QuestionLocationValueSchema.Type

export const QuestionLocationFieldSchema = Schema.Struct({
  ...fieldCommon,
  kind: Schema.Literal("location"),
}).annotate({ identifier: "QuestionLocationField" })

export const QuestionConfigFieldSchema = Schema.Struct({
  ...fieldCommon,
  kind: Schema.Literal("config"),
  draft: ConfigDraftSchema,
  images: Schema.optional(ConfigDraftImagesSchema),
  group: Schema.optional(ConfigDraftGroupSchema),
}).annotate({
  identifier: "QuestionConfigField",
  description:
    "A drafted change the person edits and submits in a form; sent only by draft_config.",
})
export type QuestionConfigField = typeof QuestionConfigFieldSchema.Type

export const QuestionFieldSchema = Schema.Union([
  QuestionChoiceFieldSchema,
  QuestionTextFieldSchema,
  QuestionSecretFieldSchema,
  QuestionFileFieldSchema,
  QuestionLocationFieldSchema,
  QuestionConfigFieldSchema,
]).annotate({ identifier: "QuestionField" })
export type QuestionField = Schema.Schema.Type<typeof QuestionFieldSchema>

const fieldsIssue = (fields: ReadonlyArray<QuestionField>) => {
  if (new Set(fields.map((field) => field.id)).size !== fields.length)
    return "A question names each field id once."
  if (fields.length > 1 && fields.some((field) => field.kind === "location"))
    return "A location field is the only field of its question."
  if (fields.length > 1 && fields.some((field) => field.kind === "config"))
    return "A drafted change is the only field of its question."
  const secrets = fields.flatMap((field) =>
    field.kind === "secret" ? [field.name] : [],
  )
  if (new Set(secrets).size !== secrets.length)
    return "A question saves each secret under its own name."
  return undefined
}

export const QuestionSchema = Schema.Struct({
  prompt: Text.annotate({ description: "What is asked, in one message." }),
  title: Schema.optional(Text),
  fields: Schema.Array(QuestionFieldSchema)
    .check(Schema.isMinLength(1), Schema.makeFilter(fieldsIssue))
    .annotate({
      description:
        "One or more fields, each a choice, text, secret, file or location. The answer is one value per field, by field id. Ask a list that depends on an earlier answer in a later question.",
    }),
}).annotate({ identifier: "Question" })
export type Question = Schema.Schema.Type<typeof QuestionSchema>

export const QuestionReferenceSchema = Schema.Struct({
  passOn: Text.annotate({
    description:
      "A question or card a Task below you asked, by its request Task's id: it is passed on unchanged, by reference, and its answer goes straight to the Task that asked.",
  }),
}).annotate({ identifier: "QuestionReference" })

const QuestionFieldInputSchema = Schema.Struct({
  kind: Schema.Literals(QUESTION_ASKED_FIELD_KINDS).annotate({
    description:
      "choice picks from options; text takes words; secret is saved, never shown to you; file is attached under .outer/files/; location is the only field of its question.",
  }),
  ...fieldCommon,
  options: Schema.optional(Schema.Array(QuestionChoiceOptionSchema)).annotate({
    description: "choice only, and required: the list the person picks from.",
  }),
  multiple: Schema.optional(Schema.Boolean).annotate({
    description: "choice only: true lets the person pick several.",
  }),
  display: Schema.optional(Schema.Literals(["buttons", "dropdown"])).annotate({
    description: "choice only: buttons when omitted.",
  }),
  name: Schema.optional(SecretNameSchema).annotate({
    description:
      'secret only, and required: the name it is saved under as a token in the person\'s Passwords vault, such as openai-api-key. Your answer is only {"savedAs": name}.',
  }),
  site: Schema.optional(PasswordSiteSchema).annotate({
    description:
      "secret only, and required: the site the token is for, its API host, such as api.openai.com.",
  }),
})

const QuestionInputSchema = Schema.Struct({
  prompt: QuestionSchema.fields.prompt,
  title: QuestionSchema.fields.title,
  fields: Schema.Array(QuestionFieldInputSchema),
}).pipe(Schema.decodeTo(QuestionSchema))

export const QuestionOrReferenceSchema = Schema.Union([
  QuestionInputSchema,
  QuestionReferenceSchema,
])
export type QuestionOrReference = Schema.Schema.Type<
  typeof QuestionOrReferenceSchema
>

export function passesQuestionOn(
  question: QuestionOrReference,
): question is Schema.Schema.Type<typeof QuestionReferenceSchema> {
  return "passOn" in question
}

export const QuestionAskSchema = Schema.Union([
  Schema.Struct({ to: Schema.Literal("person") }),
  Schema.Struct({ to: Schema.Literal("parent"), parentTaskId: Text }),
])
export type QuestionAsk = Schema.Schema.Type<typeof QuestionAskSchema>

export const QuestionFileValueSchema = Schema.Struct({
  name: Text,
  mediaType: Text,
  sizeBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  sha256: Text,
  uploadId: Schema.optional(Text),
  path: Schema.optional(Text),
})
export type QuestionFileValue = Schema.Schema.Type<
  typeof QuestionFileValueSchema
>

export function questionFileFieldIds(
  question: Question,
): ReadonlyArray<string> {
  return question.fields.flatMap((field) =>
    field.kind === "file" ? [field.id] : [],
  )
}

export const QuestionSecretValueSchema = Schema.Struct({
  savedAs: SecretNameSchema,
})
export type QuestionSecretValue = Schema.Schema.Type<
  typeof QuestionSecretValueSchema
>

const ChoiceValueSchema = Schema.Array(Text)
const FileValueSchema = Schema.Array(QuestionFileValueSchema)

export const QuestionFieldValueSchema = Schema.Union([
  Schema.String,
  ChoiceValueSchema,
  QuestionSecretValueSchema,
  QuestionLocationValueSchema,
  FileValueSchema,
  ConfigDraftOutcomeSchema,
]).annotate({
  identifier: "QuestionFieldValue",
  description:
    "One field's answer: a choice's picked option ids, a text's words, the name a secret was saved under (never its value), a file field's files, or what the person did with a drafted change. A question of one single-pick choice may instead come back with the person's own words as text.",
})
export type QuestionFieldValue = Schema.Schema.Type<
  typeof QuestionFieldValueSchema
>

export const QuestionValuesSchema = Schema.Record(
  Schema.String,
  QuestionFieldValueSchema,
)
export type QuestionValues = Schema.Schema.Type<typeof QuestionValuesSchema>

const LooseQuestionSchema = Schema.Struct({
  fields: Schema.Array(Schema.Struct({ kind: Schema.Unknown })),
})

export function questionFieldRefusal(question: unknown): string | undefined {
  const loose = Schema.decodeUnknownOption(LooseQuestionSchema)(question)
  if (Option.isNone(loose)) return undefined
  const kinds: ReadonlyArray<unknown> = QUESTION_ASKED_FIELD_KINDS
  const unknown = loose.value.fields.find(
    (field) => !kinds.includes(field.kind),
  )
  if (unknown === undefined) return undefined
  return unknown.kind === "config"
    ? "question_field_unsupported: a drafted change is sent with draft_config, not as a question field; nothing was sent or asked."
    : `question_field_unsupported: ${JSON.stringify(unknown.kind)} is not a kind of field. A question's fields are ${QUESTION_ASKED_FIELD_KINDS.join(", ")}; nothing was sent or asked.`
}

const decodeQuestion = Schema.decodeUnknownOption(QuestionSchema)
const decodeAsk = Schema.decodeUnknownOption(QuestionAskSchema)

export function questionOfPayload(
  payload: GatewayRecord,
): Question | undefined {
  return Option.getOrUndefined(decodeQuestion(payload[QUESTION_PAYLOAD_KEY]))
}

export function questionAskOfPayload(
  payload: GatewayRecord,
): QuestionAsk | undefined {
  return Option.getOrUndefined(decodeAsk(payload[QUESTION_ASK_PAYLOAD_KEY]))
}

export const QUESTION_SHOWN_FIELD_KINDS = [
  "choice",
  "text",
  "secret",
  "file",
] as const

const QUESTION_SHOWN_ALONE_FIELD_KINDS: ReadonlyArray<QuestionFieldKind> = [
  "location",
  "config",
]

export function questionShownAlone(question: Question) {
  const [only, ...more] = question.fields
  return (
    only !== undefined &&
    more.length === 0 &&
    QUESTION_SHOWN_ALONE_FIELD_KINDS.includes(only.kind)
  )
}

export function questionShownToPerson(question: Question) {
  if (questionShownAlone(question)) return true
  const shown: ReadonlyArray<string> = QUESTION_SHOWN_FIELD_KINDS
  return question.fields.every((field) => shown.includes(field.kind))
}

export function questionChoiceOptions(
  question: Question,
): ReadonlyArray<QuestionChoiceOption> {
  const only = question.fields.length === 1 ? question.fields[0] : undefined
  return only?.kind === "choice" && only.multiple !== true ? only.options : []
}

export function questionTakesOwnWords(question: Question) {
  return questionChoiceOptions(question).length > 0
}

function fieldValueIssue(
  field: QuestionField,
  value: unknown,
  ownWords: boolean,
): string | undefined {
  switch (field.kind) {
    case "choice": {
      if (ownWords && Predicate.isString(value))
        return value.trim() === ""
          ? `Field ${field.id} is answered with an option or the person's own words.`
          : undefined
      const picked = Schema.decodeUnknownOption(ChoiceValueSchema)(value)
      if (Option.isNone(picked))
        return `Field ${field.id} is answered with a list of its option ids.`
      if (picked.value.length === 0 && field.optional !== true)
        return `Field ${field.id} needs a choice.`
      if (picked.value.length > 1 && field.multiple !== true)
        return `Field ${field.id} takes exactly one choice.`
      if (new Set(picked.value).size !== picked.value.length)
        return `Field ${field.id} names each choice once.`
      const offered = new Set(field.options.map((option) => option.id))
      const stray = picked.value.find((id) => !offered.has(id))
      return stray === undefined
        ? undefined
        : `Field ${field.id} does not offer ${stray}.`
    }
    case "location":
      return Schema.is(QuestionLocationValueSchema)(value)
        ? undefined
        : `Field ${field.id} needs valid latitude and longitude.`
    case "config":
      return configDraftOutcomeOf(value) === undefined
        ? `Field ${field.id} is answered with what the person did with the drafted change.`
        : undefined
    case "text":
      return Predicate.isString(value) &&
        (value.trim() !== "" || field.optional === true)
        ? undefined
        : `Field ${field.id} is answered with text.`
    case "secret": {
      const saved = Schema.decodeUnknownOption(QuestionSecretValueSchema)(
        value,
        { onExcessProperty: "error" },
      )
      if (Option.isNone(saved))
        return `Field ${field.id} is answered only with where the secret was saved, never with its value.`
      return field.name === saved.value.savedAs
        ? undefined
        : `Field ${field.id} is answered with the secret saved as ${field.name}.`
    }
    case "file": {
      const files = Schema.decodeUnknownOption(FileValueSchema)(value, {
        onExcessProperty: "error",
      })
      if (Option.isNone(files))
        return `Field ${field.id} is answered with the files the person attached.`
      return files.value.length === 0 && field.optional !== true
        ? `Field ${field.id} needs a file.`
        : undefined
    }
  }
  return field satisfies never
}

export function questionValuesIssue(
  question: Question,
  values: QuestionAnswerValues,
  ownWords: boolean,
): string | undefined {
  const takesOwnWords = ownWords && questionTakesOwnWords(question)
  const ids = new Set(question.fields.map((field) => field.id))
  const stray = Object.keys(values).find((id) => !ids.has(id))
  if (stray !== undefined) return `This question has no field ${stray}.`
  for (const field of question.fields) {
    const value = values[field.id]
    if (value === undefined) {
      if (field.optional === true) continue
      return `Field ${field.id} is not answered.`
    }
    const issue = fieldValueIssue(field, value, takesOwnWords)
    if (issue !== undefined) return issue
  }
  return undefined
}

export const QuestionAnswerValuesSchema = Schema.Record(
  Schema.String,
  Schema.Unknown,
)
export type QuestionAnswerValues = Schema.Schema.Type<
  typeof QuestionAnswerValuesSchema
>

const OneFieldAnswerSchema = Schema.Struct({
  optionId: Schema.optional(Schema.String),
  answer: Schema.optional(Schema.String),
  values: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
})

export type QuestionResponseValues =
  | { readonly kind: "values"; readonly values: QuestionAnswerValues }
  | { readonly kind: "refused"; readonly issue: string }

function singleValues(values: QuestionAnswerValues) {
  return Object.fromEntries(
    Object.entries(values).map(([field, value]) => [
      field,
      Array.isArray(value) && value.length === 1 ? value[0] : value,
    ]),
  )
}

export function questionValuesOfResponse(
  question: Question,
  response: unknown,
): QuestionResponseValues {
  const decoded = Schema.decodeUnknownOption(OneFieldAnswerSchema)(response)
  const several = {
    kind: "refused",
    issue:
      "Answer this question with one value per field; a secret is answered only with where it was saved.",
  } as const
  if (Option.isNone(decoded)) return several
  const { values } = decoded.value
  if (values !== undefined) {
    if (
      decoded.value.optionId === undefined &&
      decoded.value.answer === undefined
    )
      return { kind: "values", values }
    const alone = questionValuesOfResponse(question, {
      optionId: decoded.value.optionId,
      answer: decoded.value.answer,
    })
    return alone.kind === "values" &&
      canonicalJson(singleValues(alone.values)) ===
        canonicalJson(singleValues(values))
      ? { kind: "values", values }
      : {
          kind: "refused",
          issue:
            "The answer names an option or text beside values that say something else; answer one way.",
        }
  }
  const only = question.fields.length === 1 ? question.fields[0] : undefined
  if (only === undefined || (only.kind !== "choice" && only.kind !== "text"))
    return several
  const { optionId, answer } = decoded.value
  if (optionId === undefined && answer === undefined)
    return { kind: "values", values: {} }
  if (only.kind === "text")
    return answer === undefined
      ? {
          kind: "refused",
          issue: `Field ${only.id} is answered with text.`,
        }
      : { kind: "values", values: { [only.id]: answer } }
  if (optionId !== undefined)
    return { kind: "values", values: { [only.id]: [optionId] } }
  const said = (answer ?? "").trim().toLowerCase()
  const meant = only.options.find(
    (option) =>
      option.id.toLowerCase() === said || option.label.toLowerCase() === said,
  )
  if (meant !== undefined)
    return { kind: "values", values: { [only.id]: [meant.id] } }
  return questionTakesOwnWords(question) && said !== ""
    ? { kind: "values", values: { [only.id]: (answer ?? "").trim() } }
    : {
        kind: "refused",
        issue: `Field ${only.id} is answered with one of its options: ${only.options.map((option) => option.id).join(", ")}.`,
      }
}

export const APPROVAL_FIELD_ID = "decision" as const

export function approvalQuestion(input: {
  readonly title?: string | undefined
  readonly message: string
  readonly options: ReadonlyArray<QuestionChoiceOption>
}): Question | undefined {
  if (input.options.length === 0 || input.message.trim() === "")
    return undefined
  return {
    prompt: input.message.trim(),
    ...(input.title === undefined || input.title.trim() === ""
      ? {}
      : { title: input.title.trim() }),
    fields: [
      {
        kind: "choice",
        id: APPROVAL_FIELD_ID,
        label: "Decision",
        options: input.options,
        display: "buttons",
      },
    ],
  }
}

const ElicitationPropertySchema = Schema.Struct({
  type: Schema.optional(Schema.Unknown),
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  enum: Schema.optional(Schema.Array(Schema.Unknown)),
  enumNames: Schema.optional(Schema.Array(Schema.String)),
  oneOf: Schema.optional(
    Schema.Array(
      Schema.Struct({
        const: Schema.Unknown,
        title: Schema.optional(Schema.String),
      }),
    ),
  ),
  anyOf: Schema.optional(
    Schema.Array(
      Schema.Struct({
        const: Schema.Unknown,
        title: Schema.optional(Schema.String),
      }),
    ),
  ),
  items: Schema.optional(Schema.Unknown),
})
type ElicitationProperty = Schema.Schema.Type<typeof ElicitationPropertySchema>

const ElicitationSchemaSchema = Schema.Struct({
  type: Schema.optional(Schema.Literal("object")),
  properties: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  required: Schema.optional(Schema.Array(Schema.String)),
})

export type ElicitationFieldType =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "strings"

export type ElicitationQuestion = {
  readonly fields: ReadonlyArray<QuestionField>
  readonly types: Readonly<Record<string, ElicitationFieldType>>
}

const text = (value: string | undefined) =>
  value === undefined || value.trim() === "" ? undefined : value.trim()

function describe(property: ElicitationProperty) {
  const description = text(property.description)
  return description === undefined ? {} : { description }
}

function optionsOf(
  property: ElicitationProperty,
): ReadonlyArray<QuestionChoiceOption> | undefined {
  const titled = property.oneOf ?? property.anyOf
  if (titled !== undefined) {
    const options = titled.flatMap((entry) =>
      typeof entry.const === "string" && entry.const.trim() !== ""
        ? [
            {
              id: entry.const.trim(),
              label: text(entry.title) ?? entry.const.trim(),
            },
          ]
        : [],
    )
    return options.length === titled.length ? options : undefined
  }
  if (property.enum === undefined) return undefined
  const names = property.enumNames ?? []
  const options = property.enum.flatMap((entry, index) =>
    typeof entry === "string" && entry.trim() !== ""
      ? [{ id: entry.trim(), label: text(names[index]) ?? entry.trim() }]
      : [],
  )
  return options.length === property.enum.length ? options : undefined
}

function elicitationField(input: {
  readonly id: string
  readonly property: ElicitationProperty
  readonly required: boolean
}):
  | { readonly field: QuestionField; readonly type: ElicitationFieldType }
  | undefined {
  const { id, property } = input
  if (id.trim() !== id || id === "") return undefined
  const common = {
    id,
    label: text(property.title) ?? id,
    ...describe(property),
    ...(input.required ? {} : { optional: true }),
  }
  if (property.type === "boolean")
    return {
      type: "boolean",
      field: {
        ...common,
        kind: "choice",
        options: [
          { id: "true", label: "Yes" },
          { id: "false", label: "No" },
        ],
      },
    }
  if (property.type === "array") {
    const items = Schema.decodeUnknownOption(ElicitationPropertySchema)(
      property.items,
    )
    const options = Option.isSome(items) ? optionsOf(items.value) : undefined
    return options === undefined || options.length === 0
      ? undefined
      : {
          type: "strings",
          field: { ...common, kind: "choice", options, multiple: true },
        }
  }
  if (property.type === "number" || property.type === "integer")
    return { type: property.type, field: { ...common, kind: "text" } }
  if (property.type !== "string" && property.type !== undefined)
    return undefined
  const options = optionsOf(property)
  if (options !== undefined && options.length > 0)
    return {
      type: "string",
      field: { ...common, kind: "choice", options, display: "dropdown" },
    }
  if (
    property.enum !== undefined ||
    property.oneOf !== undefined ||
    property.anyOf !== undefined
  )
    return undefined
  return { type: "string", field: { ...common, kind: "text" } }
}

export function questionFromElicitation(
  requested: unknown,
): ElicitationQuestion | undefined {
  const schema = Schema.decodeUnknownOption(ElicitationSchemaSchema)(requested)
  if (Option.isNone(schema)) return undefined
  const required = new Set(schema.value.required ?? [])
  const fields: Array<QuestionField> = []
  const types: Record<string, ElicitationFieldType> = {}
  for (const [id, raw] of Object.entries(schema.value.properties ?? {})) {
    const property = Schema.decodeUnknownOption(ElicitationPropertySchema)(raw)
    if (Option.isNone(property)) return undefined
    const mapped = elicitationField({
      id,
      property: property.value,
      required: required.has(id),
    })
    if (mapped === undefined) return undefined
    fields.push(mapped.field)
    types[id] = mapped.type
  }
  return { fields, types }
}

const ElicitationContentSchema = Schema.Record(
  Schema.String,
  Schema.Union([
    Schema.String,
    Schema.Number,
    Schema.Boolean,
    Schema.Array(Schema.String),
  ]),
)
export type ElicitationContent = Schema.Schema.Type<
  typeof ElicitationContentSchema
>

export function elicitationContentOfValues(input: {
  readonly types: Readonly<Record<string, ElicitationFieldType>>
  readonly values: QuestionAnswerValues
}): ElicitationContent {
  const content: {
    -readonly [id in keyof ElicitationContent]: ElicitationContent[id]
  } = {}
  for (const [id, type] of Object.entries(input.types)) {
    const value = input.values[id]
    if (value === undefined) continue
    const picked = Schema.decodeUnknownOption(ChoiceValueSchema)(value)
    if (type === "strings") {
      if (Option.isSome(picked)) content[id] = picked.value
      continue
    }
    const first = Option.isSome(picked) ? picked.value[0] : value
    if (!Predicate.isString(first)) continue
    if (type === "boolean") content[id] = first === "true"
    else if (type === "number" || type === "integer") {
      const parsed = Number(first)
      if (Number.isFinite(parsed)) content[id] = parsed
    } else content[id] = first
  }
  return content
}

export function questionSecretNames(question: Question) {
  return question.fields.flatMap((field) =>
    field.kind === "secret" ? [field.name] : [],
  )
}
