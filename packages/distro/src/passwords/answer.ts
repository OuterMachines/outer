import { personRef } from "@outer/gate/contracts/context-identity"
import {
  PASSWORD_REQUEST_PAYLOAD_KEY,
  PasswordRequestSchema,
  passwordApprovalOf,
  passwordScopeOf,
  type PasswordAnswerCommand,
  type PasswordAnswerResult,
  type PasswordRequestAnswer,
} from "@outer/gate/contracts/passwords"
import { Effect, Option, Redacted, Schema } from "effect"
import { KEYCHAIN_NOT_REACHABLE } from "#outer/passwords/vault"
import { PasswordRefused, PasswordVault } from "#outer/passwords/vault-service"
import { readInteractionToAnswer } from "#outer/runtime/interaction-read-authority"
import { invalidateMcpRunPreflightCache } from "#outer/runtime/services/mcp-run-preflight"
import { submitInteractionReply } from "#outer/task/ingress/interaction-reply"

const refuse = (
  code: PasswordRefused["code"],
  message: string,
): Effect.Effect<never, PasswordRefused> =>
  Effect.fail(new PasswordRefused({ code, message }))

export function answerPasswordRequest(input: {
  readonly personId: string
  readonly command: PasswordAnswerCommand
}) {
  return Effect.gen(function* () {
    const viewer = personRef(input.personId)
    const answerable = yield* readInteractionToAnswer({
      viewer,
      requestId: input.command.requestId,
    }).pipe(
      Effect.catchTag("InteractionAddressingRefusal", () =>
        refuse(
          "not_addressee",
          "This password request is not addressed to you.",
        ),
      ),
    )
    if (!answerable)
      return yield* refuse(
        "not_addressee",
        "This password request is not addressed to you.",
      )
    const interaction = answerable.interaction
    const request = Schema.decodeUnknownOption(PasswordRequestSchema)(
      interaction.payload[PASSWORD_REQUEST_PAYLOAD_KEY],
      { onExcessProperty: "error" },
    )
    if (Option.isNone(request))
      return yield* refuse(
        "invalid_request",
        "This request does not ask for a password.",
      )
    if (interaction.status !== "pending")
      return yield* refuse(
        "invalid_request",
        "This password request was already answered, so nothing was saved.",
      )
    const holder =
      input.command.holder ??
      (request.value.holders.length === 1
        ? request.value.holders[0]
        : undefined)
    if (holder === undefined)
      return yield* refuse(
        "invalid_request",
        "Choose whether this Space or your keychain keeps the password.",
      )
    if (!request.value.holders.includes(holder))
      return yield* refuse("keychain_not_reachable", KEYCHAIN_NOT_REACHABLE)
    const username = request.value.username ?? input.command.username
    if (
      username === undefined ||
      (input.command.username !== undefined &&
        input.command.username !== username)
    )
      return yield* refuse(
        "invalid_request",
        request.value.username === null
          ? "Type the username that goes with this password."
          : `This request is for the login ${request.value.username}.`,
      )
    const fields = input.command.fields ?? {}
    const unanswered = (request.value.fields ?? []).filter(
      (name) => fields[name] === undefined,
    )
    if (unanswered.length > 0)
      return yield* refuse(
        "invalid_request",
        `Type the login's ${unanswered.join(", ")} too.`,
      )
    const keepsPassword = request.value.keepsPassword === true
    if (keepsPassword !== (input.command.password === undefined))
      return yield* refuse(
        "invalid_request",
        keepsPassword
          ? "This request keeps the login's saved password; type only its fields."
          : "Type the password.",
      )
    const vault = yield* PasswordVault
    if (holder === "keychain") {
      const places = yield* vault.places(answerable.askingSpaceId)
      if (
        places.keychain === null ||
        places.keychain.owner.kind !== "context_identity" ||
        places.keychain.owner.contextIdentityId !== viewer.contextIdentityId
      )
        return yield* refuse("keychain_not_reachable", KEYCHAIN_NOT_REACHABLE)
    }
    if (input.command.password === undefined)
      yield* vault.addFields({
        spaceId: answerable.askingSpaceId,
        holder,
        site: request.value.site,
        username,
        fields: Redacted.make(fields),
      })
    else
      yield* vault.save({
        spaceId: answerable.askingSpaceId,
        holder,
        site: request.value.site,
        username,
        kind: request.value.kind,
        scope: passwordScopeOf({
          paths: input.command.paths ?? request.value.paths,
          methods: input.command.methods ?? request.value.methods,
        }),
        secret: Redacted.make(input.command.password),
        fields: Redacted.make(fields),
        name: request.value.name,
        ...passwordApprovalOf({
          requireApproval:
            input.command.requireApproval ?? request.value.requireApproval,
        }),
        sourceId: input.command.sourceId ?? request.value.sourceId,
        personId: input.personId,
      })
    if (request.value.name !== undefined)
      yield* invalidateMcpRunPreflightCache({ personId: input.personId })
    const response: PasswordRequestAnswer = { saved: true, holder, username }
    yield* submitInteractionReply({
      personId: input.personId,
      requestId: input.command.requestId,
      response,
      passwordAnswer: true,
    })
    return {
      requestId: input.command.requestId,
      saved: true,
      site: request.value.site,
      username,
      holder,
    } satisfies PasswordAnswerResult
  })
}
