import { nativeAnswerValues } from "#outer/task/core/request-answer"
import type { AppPendingRequest } from "@outer/gate/contracts/apps"
import type { GatewayRecord } from "@outer/gate/contracts/common"
import {
  PASSWORD_REQUEST_PAYLOAD_KEY,
  PasswordRequestSchema,
  passwordScopeOf,
} from "@outer/gate/contracts/passwords"
import {
  APPROVAL_FIELD_ID,
  approvalQuestion,
  type Question,
  questionOfPayload,
} from "@outer/gate/contracts/question"
import { Option, Schema } from "effect"

const PASSWORD_HOLDER_FIELD_ID = "holder" as const
const PASSWORD_USERNAME_FIELD_ID = "username" as const
const TEXT_FIELD_ID = "answer" as const

const PresentationSchema = Schema.Struct({
  presentation: Schema.Struct({
    title: Schema.optional(Schema.String),
    message: Schema.String,
    options: Schema.optional(
      Schema.Array(
        Schema.Struct({
          id: Schema.Trim.check(Schema.isMinLength(1)),
          label: Schema.Trim.check(Schema.isMinLength(1)),
          description: Schema.optional(Schema.String),
          style: Schema.optional(
            Schema.Literals(["primary", "secondary", "danger"]),
          ),
        }),
      ),
    ),
  }),
})

type RequestQuestion = {
  readonly kind: AppPendingRequest["kind"]
  readonly question: Question
  readonly password?: AppPendingRequest["password"]
}

const HOLDER_LABELS = {
  space: "This Space's passwords",
  keychain: "My keychain",
  external: "External password manager",
} as const

function passwordQuestion(payload: GatewayRecord, prompt: string) {
  const request = Schema.decodeUnknownOption(PasswordRequestSchema)(
    payload[PASSWORD_REQUEST_PAYLOAD_KEY],
  )
  if (Option.isNone(request)) return undefined
  const { site, username, kind, holders } = request.value
  return {
    kind: "question",
    password: {
      site,
      username,
      kind,
      holders,
      ...passwordScopeOf(request.value),
    },
    question: {
      prompt,
      fields: [
        {
          kind: "choice",
          id: PASSWORD_HOLDER_FIELD_ID,
          label: "Save to",
          options: holders.map((holder) => ({
            id: holder,
            label: HOLDER_LABELS[holder],
          })),
        },
        ...(username === null
          ? [
              {
                kind: "text" as const,
                id: PASSWORD_USERNAME_FIELD_ID,
                label: "Username",
              },
            ]
          : []),
      ],
    },
  } satisfies RequestQuestion
}

function requestAsQuestion(
  payload: GatewayRecord,
): RequestQuestion | undefined {
  const asked = questionOfPayload(payload)
  if (asked !== undefined) return { kind: "question", question: asked }
  const shown = Schema.decodeUnknownOption(PresentationSchema)(payload)
  if (Option.isNone(shown)) return undefined
  const { title, message, options } = shown.value.presentation
  const prompt = message.trim() === "" ? (title ?? "").trim() : message.trim()
  if (prompt === "") return undefined
  const password = passwordQuestion(payload, prompt)
  if (password !== undefined) return password
  const approval = approvalQuestion({
    title,
    message: prompt,
    options: (options ?? []).map((option) => {
      const described =
        option.description === undefined || option.description.trim() === ""
          ? {}
          : { description: option.description.trim() }
      return {
        id: option.id,
        label: option.label,
        ...described,
        ...(option.style === undefined ? {} : { style: option.style }),
      }
    }),
  })
  if (approval !== undefined) return { kind: "approval", question: approval }
  return {
    kind: "question",
    question: {
      prompt,
      ...(title === undefined || title.trim() === ""
        ? {}
        : { title: title.trim() }),
      fields: [{ kind: "text", id: TEXT_FIELD_ID, label: "Answer" }],
    },
  }
}

const ValuesSchema = Schema.Struct({
  values: Schema.Record(Schema.String, Schema.Unknown),
})
const PickedSchema = Schema.Tuple([Schema.String])

const ChannelAnswerSchema = Schema.Struct({
  decision: Schema.Literals(["submit", "decline", "cancel"]),
  content: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
})

export function responseForRequest(input: {
  readonly payload: GatewayRecord
  readonly response: GatewayRecord
}): GatewayRecord {
  const question = questionOfPayload(input.payload)
  if (question !== undefined) {
    const decision = Schema.decodeUnknownOption(ChannelAnswerSchema)(
      input.response,
    )
    if (
      input.payload.nativeInput === true ||
      Option.isNone(decision) ||
      input.response.values !== undefined
    )
      return input.response
    return decision.value.decision === "submit"
      ? {
          values:
            nativeAnswerValues({ question, response: input.response }) ?? {},
        }
      : { outcome: "skipped" }
  }
  const answered = Schema.decodeUnknownOption(ValuesSchema)(input.response)
  if (Option.isNone(answered)) return input.response
  const served = requestAsQuestion(input.payload)
  if (served === undefined) return input.response
  const { values: _values, ...rest } = input.response
  const values = answered.value.values
  if (served.kind === "approval") {
    const picked = Schema.decodeUnknownOption(PickedSchema)(
      values[APPROVAL_FIELD_ID],
    )
    return Option.isSome(picked)
      ? { ...rest, optionId: picked.value[0] }
      : input.response
  }
  if (served.password !== undefined) return input.response
  const said = values[TEXT_FIELD_ID]
  return typeof said === "string" ? { ...rest, answer: said } : input.response
}
