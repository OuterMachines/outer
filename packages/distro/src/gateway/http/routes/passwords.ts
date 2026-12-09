import {
  PasswordAnswerCommandSchema,
  PasswordRemoveCommandSchema,
  PasswordSaveCommandSchema,
  PasswordTokenSaveCommandSchema,
} from "@outer/gate/contracts/passwords"
import { Effect, Option, Schema } from "effect"
import {
  badRequest,
  forbidden,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteContext,
  GatewayRouteResult,
} from "#outer/gateway/http/routes/context"
import { answerPasswordRequest } from "#outer/passwords/answer"
import { PasswordRefused } from "#outer/passwords/vault-service"
import {
  removePassword,
  saveAccountToken,
  savePassword,
  vaultView,
} from "#outer/passwords/vault-view"
import { RequestAnswerRefused } from "#outer/task/core/request-answer"

const refusedResponse = (
  context: GatewayRouteContext,
  refusal: PasswordRefused,
) =>
  refusal.code === "not_addressee" || refusal.code === "keychain_not_reachable"
    ? forbidden(context.request, context.options, refusal.message)
    : badRequest(context.request, context.options, refusal.message)

const isRefusal = (cause: unknown): cause is PasswordRefused =>
  cause instanceof PasswordRefused

function passwordRoute(
  context: GatewayRouteContext,
  route: "answer" | "list" | "save" | "remove",
): GatewayRouteResult {
  const { request, options } = context
  return Effect.gen(function* () {
    const auth = context.auth
    if (
      !auth ||
      auth.authPrincipal === "app_token" ||
      auth.authPrincipal === "computer_token" ||
      auth.apiGrant !== undefined
    )
      return unauthorized(
        request,
        options,
        route === "answer"
          ? "Answering a password request requires the signed-in person."
          : "Only the signed-in person reads and changes their saved passwords; an agent asks for one with a request.",
      )
    if (route === "list")
      return yield* vaultView(auth.personId).pipe(
        Effect.map((view) => ok(request, options, view)),
        Effect.catchIf(isRefusal, (refusal) =>
          Effect.succeed(refusedResponse(context, refusal)),
        ),
      )
    const body = yield* readJsonBody(request)
    const decode = <S extends Schema.Top>(schema: S) =>
      Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(
        body ?? {},
      ).pipe(Effect.option)
    if (route === "save") {
      const command = yield* decode(PasswordSaveCommandSchema)
      if (Option.isNone(command))
        return badRequest(
          request,
          options,
          "A saved password names its Space, holder, site, username and kind, and carries the password.",
        )
      return yield* savePassword({
        personId: auth.personId,
        command: command.value,
      }).pipe(
        Effect.map((entry) => ok(request, options, entry)),
        Effect.catchIf(isRefusal, (refusal) =>
          Effect.succeed(refusedResponse(context, refusal)),
        ),
      )
    }
    if (route === "remove") {
      const command = yield* decode(PasswordRemoveCommandSchema)
      if (Option.isNone(command))
        return badRequest(
          request,
          options,
          "Removing a password names its Space, holder, site and username.",
        )
      return yield* removePassword({
        personId: auth.personId,
        command: command.value,
      }).pipe(
        Effect.map((result) => ok(request, options, result)),
        Effect.catchIf(isRefusal, (refusal) =>
          Effect.succeed(refusedResponse(context, refusal)),
        ),
      )
    }
    const command = yield* decode(PasswordAnswerCommandSchema)
    if (Option.isNone(command))
      return badRequest(
        request,
        options,
        "A password answer names its request and carries the password.",
      )
    const answered = yield* answerPasswordRequest({
      personId: auth.personId,
      command: command.value,
    }).pipe(
      Effect.map((value) => ({ ok: true as const, value })),
      Effect.catchIf(
        (cause): cause is PasswordRefused | RequestAnswerRefused =>
          cause instanceof PasswordRefused ||
          cause instanceof RequestAnswerRefused,
        (refusal) => Effect.succeed({ ok: false as const, refusal }),
      ),
    )
    if (answered.ok) return ok(request, options, answered.value)
    return answered.refusal instanceof PasswordRefused &&
      answered.refusal.code === "not_addressee"
      ? forbidden(request, options, answered.refusal.message)
      : badRequest(request, options, answered.refusal.message)
  })
}

function savePairedToken(context: GatewayRouteContext): GatewayRouteResult {
  const { request, options } = context
  return Effect.gen(function* () {
    const auth = context.auth
    if (!auth?.appPairedDevice || !auth.appEverySpace || auth.apiGrant)
      return forbidden(
        request,
        options,
        "Saving a token requires a paired personal device approved for every Space.",
      )
    const command = yield* Schema.decodeUnknownEffect(
      PasswordTokenSaveCommandSchema,
      { onExcessProperty: "error" },
    )((yield* readJsonBody(request)) ?? {}).pipe(Effect.option)
    if (Option.isNone(command))
      return badRequest(
        request,
        options,
        "A saved token names its site and name, and carries the token.",
      )
    return yield* saveAccountToken({
      personId: auth.personId,
      command: command.value,
    }).pipe(
      Effect.map((entry) => ok(request, options, entry)),
      Effect.catchIf(isRefusal, (refusal) =>
        Effect.succeed(refusedResponse(context, refusal)),
      ),
    )
  })
}

export const passwordOperations = {
  "gateway.internal.passwords.list": (input) => passwordRoute(input, "list"),
  "gateway.internal.passwords.save": (input) => passwordRoute(input, "save"),
  "gateway.internal.passwords.answer": (input) =>
    passwordRoute(input, "answer"),
  "gateway.internal.passwords.remove": (input) =>
    passwordRoute(input, "remove"),
  "apps.passwords.save": savePairedToken,
} satisfies GatewayOperationHandlers
