import {
  DictationService,
  type DictationStateInput,
  DictationStateInputSchema,
  type DictationStateRequest,
  DictationStateRequestSchema,
  type DictationStateResult,
  GatewayRequestAuth,
  UsersAuthService,
} from "@outer/gate"
import type { AccountAgentDictation } from "@outer/gate/contracts/account-settings"
import { Data, Effect, Layer, Option, Schema } from "effect"
import { capturedServices } from "#outer/effect/captured-services"
import { nowIso } from "#outer/shared/time"
import { spaceIdOrMain } from "#outer/spaces/designations"
import { spaceRulesForSpace } from "#outer/spaces/space-rules"
import {
  accountSettingsForPerson,
  updateAccountSettings,
} from "#outer/users/account-settings"

const decodeDictationStateInput = Schema.decodeUnknownSync(
  DictationStateInputSchema,
)
const decodeDictationStateRequest = Schema.decodeUnknownSync(
  DictationStateRequestSchema,
)

function explicitDictationPersonId(inputPersonId: string) {
  return Effect.gen(function* () {
    const personId = inputPersonId
    const requestAuth = yield* Effect.serviceOption(GatewayRequestAuth)
    if (
      Option.isSome(requestAuth) &&
      requestAuth.value.auth &&
      requestAuth.value.auth.personId !== personId
    ) {
      return yield* Effect.fail(
        new Error("Dictation operation user does not match request auth."),
      )
    }
    return personId
  })
}

function resolveDictationPersonId(input?: { readonly personId?: string }) {
  return Effect.gen(function* () {
    const inputPersonId = input?.personId?.trim()
    if (inputPersonId) return yield* explicitDictationPersonId(inputPersonId)
    const auth = yield* UsersAuthService
    const personId = yield* auth.currentPersonId()
    if (personId) return personId
    return yield* Effect.fail(
      new Error("Dictation operation requires a user context."),
    )
  })
}

export function spaceAgentDictation(input: {
  readonly personId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const agentId = (yield* spaceRulesForSpace(input.spaceId))?.rules.policies
      .executionDefaults?.agentId
    if (agentId === undefined) return { agentId, dictation: undefined }
    const agent = (yield* accountSettingsForPerson(input.personId))?.agents?.[
      agentId
    ]
    return { agentId, dictation: agent?.dictation }
  })
}

export function dictationStateOf(
  dictation: AccountAgentDictation | undefined,
): DictationStateResult {
  const service = dictation?.service
  return {
    service: service ?? null,
    selectionMode:
      service === undefined ? "auto" : service === null ? "none" : "selected",
    updatedAt: nowIso(),
  }
}

export function readSpaceDictationState(input: {
  readonly personId: string
  readonly spaceSlug: string | null
}) {
  return Effect.gen(function* () {
    const spaceId = yield* spaceIdOrMain(input.personId, input.spaceSlug)
    return dictationStateOf(
      (yield* spaceAgentDictation({ personId: input.personId, spaceId }))
        .dictation,
    )
  })
}

function readDictationState(personId: string) {
  return readSpaceDictationState({ personId, spaceSlug: null })
}

export class DictationNeedsAgent extends Data.TaggedError(
  "DictationNeedsAgent",
)<{
  readonly message: string
}> {}

function writeDictationState(personId: string, input: DictationStateInput) {
  return Effect.gen(function* () {
    const spaceId = yield* spaceIdOrMain(personId, null)
    const { agentId } = yield* spaceAgentDictation({ personId, spaceId })
    if (agentId === undefined)
      return yield* new DictationNeedsAgent({
        message:
          "Your Main Space uses no agent, so it has no dictation to change. Choose an agent for it first.",
      })
    const service = Object.hasOwn(input, "service")
      ? (input.service ?? null)
      : undefined
    const mode =
      input.selectionMode ??
      (service === undefined ? undefined : service ? "selected" : "none")
    const settings = yield* updateAccountSettings({
      personId: personId,
      change: (current) => {
        const agent = current.agents?.[agentId]
        if (agent === undefined) return current
        const { service: _previous, ...rest } = agent.dictation ?? {}
        const dictation =
          mode === "auto"
            ? rest
            : mode === "none"
              ? { ...rest, service: null }
              : service
                ? { ...rest, service }
                : (agent.dictation ?? {})
        const { dictation: _dictation, ...others } = agent
        return {
          ...current,
          agents: {
            ...current.agents,
            [agentId]:
              Object.keys(dictation).length === 0
                ? others
                : { ...others, dictation },
          },
        }
      },
    })
    return dictationStateOf(settings.agents?.[agentId]?.dictation)
  })
}

const dictationState = (input: DictationStateRequest | undefined) =>
  Effect.gen(function* () {
    const decoded = decodeDictationStateRequest(input ?? {})
    if (decoded.personId?.trim())
      return yield* readDictationState(
        yield* explicitDictationPersonId(decoded.personId),
      )
    return yield* readDictationState(yield* resolveDictationPersonId(decoded))
  })

const changeDictationState = (input: DictationStateInput) =>
  Effect.gen(function* () {
    const decoded = decodeDictationStateInput(input)
    const personId = decoded.personId?.trim()
      ? yield* explicitDictationPersonId(decoded.personId)
      : yield* resolveDictationPersonId(decoded)
    return yield* writeDictationState(personId, decoded)
  })

export const outerDictationServiceLayer = Layer.effect(
  DictationService,
  Effect.gen(function* () {
    const services =
      yield* capturedServices<
        Effect.Services<
          ReturnType<typeof dictationState | typeof changeDictationState>
        >
      >()
    return DictationService.of({
      getState: (input) => dictationState(input).pipe(Effect.provide(services)),
      updateState: (input) =>
        changeDictationState(input).pipe(Effect.provide(services)),
    })
  }),
)
