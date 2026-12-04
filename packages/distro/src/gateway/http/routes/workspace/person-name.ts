import {
  type PersonName,
  PersonNameUpdateInputSchema,
} from "@outer/gate/contracts/space-rules"
import { Effect, Schema } from "effect"
import {
  jsonResponse,
  ok,
  readJsonBody,
  refusal,
  unauthorized,
} from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteContext,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"
import { authenticatedSpaceOperationContext } from "#outer/gateway/http/routes/space-operation-context"
import {
  changePersonName,
  PersonNameError,
  readPersonName,
} from "#outer/users/person-name"

function refused(context: GatewayRouteContext, error: PersonNameError) {
  if (error.code === "storage_failed")
    return jsonResponse(
      context.request,
      context.options,
      {
        _tag: "PersonNameError",
        name: "PersonNameError",
        data: { code: error.code, message: error.message },
      },
      500,
    )
  return refusal(context.request, context.options, {
    status:
      error.code === "account_missing"
        ? 404
        : error.code === "not_authorized"
          ? 403
          : error.code === "base_changed"
            ? 409
            : 400,
    code: error.code,
    message: error.message,
  })
}

function personNameAnswer(input: GatewayRouteInput) {
  return <R>(effect: Effect.Effect<PersonName, PersonNameError, R>) =>
    effect.pipe(
      Effect.map((name) => ok(input.request, input.options, name)),
      Effect.catchTag("PersonNameError", (error) =>
        Effect.succeed(refused(input, error)),
      ),
    )
}

function personNameRefusal(input: GatewayRouteInput) {
  return unauthorized(
    input.request,
    input.options,
    "A stable authenticated person is required.",
  )
}

function readName(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) return personNameRefusal(input)
    return yield* personNameAnswer(input)(readPersonName(operationContext))
  })
}

function changeName(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const operationContext = yield* authenticatedSpaceOperationContext(input)
    if (!operationContext) return personNameRefusal(input)
    const body = (yield* readJsonBody(input.request)) ?? {}
    return yield* personNameAnswer(input)(
      Schema.decodeUnknownEffect(PersonNameUpdateInputSchema)(body, {
        onExcessProperty: "error",
      }).pipe(
        Effect.mapError(
          (cause) =>
            new PersonNameError({
              code: "rules_invalid",
              message: "Enter a name of up to 80 characters.",
              cause,
            }),
        ),
        Effect.flatMap(({ name }) =>
          changePersonName({ context: operationContext, name }),
        ),
      ),
    )
  })
}

export const personNameOperations = {
  "users.me.name.get": readName,
  "users.me.name.update": changeName,
} satisfies GatewayOperationHandlers
