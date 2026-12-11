import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  CollectiveAdminInputSchema,
  CollectiveCreateInputSchema,
  type CollectiveContextRef,
  CollectiveGatewayInputSchema,
  CollectiveInviteAnswerInputSchema,
  CollectiveInviteInputSchema,
  CollectiveMemberCommandInputSchema,
  type CollectiveCommandResult,
  decodeCollectiveCommandResult,
  decodeCollectiveContextRef,
  decodeCollectiveManagementSnapshot,
} from "@outer/gate/contracts/collective-context"
import { CollectivePolicyInputSchema } from "@outer/gate/contracts/managed-policy"
import { Effect, Schema } from "effect"
import {
  CollectiveCommandError,
  CollectiveCommands,
  type CollectiveCommandsApi,
} from "#outer/collectives/collective-commands"
import { ok, readJsonBody, refusal } from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteInput,
  type GatewayRouteResult,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { isPersonPrincipal } from "#outer/gateway/http/routes/authorization"
import { OuterUsersRepository } from "#outer/users/repository"

const COLLECTIVE_CONTEXT_ID = /^col_[a-z2-7]{52}$/u

type CollectiveCaller = {
  readonly personId: string
  readonly commands: CollectiveCommandsApi
}

type CollectiveTargetCaller = CollectiveCaller & {
  readonly collective: CollectiveContextRef
}

function errorResponse(
  context: GatewayRouteContext,
  error: CollectiveCommandError,
) {
  return refusal(context.request, context.options, {
    status:
      error.code === "refused"
        ? 403
        : error.code === "not_found"
          ? 404
          : error.code === "conflict"
            ? 409
            : error.code === "invalid"
              ? 400
              : 503,
    code: error.code,
    message: error.message,
  })
}

function body<S extends Schema.Top>(context: GatewayRouteContext, schema: S) {
  return readJsonBody(context.request).pipe(
    Effect.flatMap((value) =>
      decodeRequest(schema, { onExcessProperty: "error" })(value ?? {}),
    ),
  )
}

function commandResult<R>(
  context: GatewayRouteContext,
  effect: Effect.Effect<CollectiveCommandResult, CollectiveCommandError, R>,
) {
  return effect.pipe(
    Effect.map((value) =>
      ok(
        context.request,
        context.options,
        decodeCollectiveCommandResult(value),
      ),
    ),
  )
}

function collectiveRoute<R>(
  input: GatewayRouteInput,
  run: (caller: CollectiveCaller) => GatewayRouteResult<R>,
) {
  return Effect.gen(function* () {
    const personId = input.auth?.personId
    if (!personId)
      return yield* Effect.fail(
        new CollectiveCommandError({
          code: "refused",
          message: "Collective commands require an authenticated person.",
        }),
      )
    const commands = yield* CollectiveCommands
    return yield* run({ personId, commands })
  }).pipe(
    Effect.catch((error) =>
      error instanceof CollectiveCommandError
        ? Effect.succeed(errorResponse(input, error))
        : Effect.fail(error),
    ),
  )
}

function collectiveTargetRoute<R>(
  input: GatewayRouteInput,
  run: (caller: CollectiveTargetCaller) => GatewayRouteResult<R>,
) {
  return collectiveRoute(input, (caller) => {
    const collectiveContextId = routeParameter(input, "collectiveContextId")
    if (!COLLECTIVE_CONTEXT_ID.test(collectiveContextId))
      return Effect.succeed(undefined)
    return run({
      ...caller,
      collective: decodeCollectiveContextRef({
        kind: "collective",
        collectiveContextId,
      }),
    })
  })
}

export const collectivesOperations = {
  "gateway.internal.collectives.list": (input) =>
    collectiveRoute(input, ({ personId, commands }) =>
      Effect.gen(function* () {
        return ok(
          input.request,
          input.options,
          decodeCollectiveManagementSnapshot(
            yield* commands.snapshot({ personId }),
          ),
        )
      }),
    ),
  "gateway.internal.collectives.create": (input) =>
    collectiveRoute(input, ({ personId, commands }) =>
      Effect.gen(function* () {
        const command = yield* body(input, CollectiveCreateInputSchema)
        return yield* commandResult(
          input,
          commands.create({
            personId,
            commandId: command.commandId,
            display: command.display,
          }),
        )
      }),
    ),
  "gateway.internal.collectives.invite": (input) =>
    collectiveTargetRoute(input, ({ personId, commands, collective }) =>
      Effect.gen(function* () {
        const command = yield* body(input, CollectiveInviteInputSchema)
        return yield* commandResult(
          input,
          commands.invite({
            personId,
            collective,
            commandId: command.commandId,
            invitee: command.invitee,
          }),
        )
      }),
    ),
  "gateway.internal.collectives.answerInvite": (input) =>
    collectiveTargetRoute(input, ({ personId, commands, collective }) =>
      Effect.gen(function* () {
        const command = yield* body(input, CollectiveInviteAnswerInputSchema)
        return yield* commandResult(
          input,
          commands.answerInvite({
            personId,
            collective,
            inviteId: routeParameter(input, "inviteId"),
            commandId: command.commandId,
            answer: command.answer,
          }),
        )
      }),
    ),
  "gateway.internal.collectives.leave": (input) =>
    collectiveTargetRoute(input, ({ personId, commands, collective }) =>
      Effect.gen(function* () {
        const command = yield* body(input, CollectiveMemberCommandInputSchema)
        return yield* commandResult(
          input,
          commands.leave({
            personId,
            collective,
            commandId: command.commandId,
          }),
        )
      }),
    ),
  "gateway.internal.collectives.policy.set": (input) =>
    collectiveTargetRoute(input, ({ personId, commands, collective }) =>
      Effect.gen(function* () {
        const command = yield* body(input, CollectivePolicyInputSchema)
        return yield* commandResult(
          input,
          commands.setPolicy({
            personId,
            collective,
            policy: command.policy,
            commandId: command.commandId,
          }),
        )
      }),
    ),
  "gateway.internal.collectives.setGateway": (input) =>
    collectiveTargetRoute(input, ({ personId, commands, collective }) =>
      Effect.gen(function* () {
        const command = yield* body(input, CollectiveGatewayInputSchema)
        const login = yield* (yield* OuterUsersRepository).loginOfPerson(
          personId,
        )
        return yield* commandResult(
          input,
          commands.setGateway({
            personId,
            collective,
            computerId: routeParameter(input, "computerId"),
            enrolled: command.enrolled,
            mayActForThisComputer:
              isPersonPrincipal(input.auth) &&
              login?.role === "admin" &&
              login.status === "active",
            commandId: command.commandId,
          }),
        )
      }),
    ),
  "gateway.internal.collectives.removeMember": (input) =>
    collectiveTargetRoute(input, ({ personId, commands, collective }) =>
      Effect.gen(function* () {
        const command = yield* body(input, CollectiveMemberCommandInputSchema)
        return yield* commandResult(
          input,
          commands.removeMember({
            personId,
            collective,
            member: {
              kind: "context_identity",
              contextIdentityId: routeParameter(input, "contextIdentityId"),
            },
            commandId: command.commandId,
          }),
        )
      }),
    ),
  "gateway.internal.collectives.setAdmin": (input) =>
    collectiveTargetRoute(input, ({ personId, commands, collective }) =>
      Effect.gen(function* () {
        const command = yield* body(input, CollectiveAdminInputSchema)
        return yield* commandResult(
          input,
          commands.setAdmin({
            personId,
            collective,
            member: {
              kind: "context_identity",
              contextIdentityId: routeParameter(input, "contextIdentityId"),
            },
            admin: command.admin,
            commandId: command.commandId,
          }),
        )
      }),
    ),
} satisfies GatewayOperationHandlers
