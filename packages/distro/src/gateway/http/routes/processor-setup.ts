import {
  ProcessorSetupImportCommandSchema,
  SetupPermissionsGrantCommandSchema,
} from "@outer/gate/contracts/processor-setup"
import { Effect, Option, Schema } from "effect"
import {
  ProcessorSetupImportError,
  processorSetupStatus,
  importProcessorAccounts,
} from "#outer/processor-setup/processor-setup-service"
import {
  grantSetupPermissions,
  SetupPermissionsGrantError,
  setupPermissionsStatus,
} from "#outer/processor-setup/setup-permissions"
import { ProcessorSetupProbes } from "#outer/processor-setup/processor-setup-probes"
import {
  badRequest,
  notFound,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteContext,
  GatewayRouteResult,
} from "#outer/gateway/http/routes/context"

function ownerPersonId(context: GatewayRouteContext) {
  const auth = context.auth
  return auth &&
    (auth.apiGrant !== undefined ||
      (auth.authPrincipal !== "app_token" &&
        auth.authPrincipal !== "computer_token"))
    ? auth.personId
    : null
}

function ownerRoute<R>(
  context: GatewayRouteContext,
  run: (personId: string) => GatewayRouteResult<R>,
): GatewayRouteResult<R> {
  const personId = ownerPersonId(context)
  if (!personId)
    return Effect.succeed(
      unauthorized(
        context.request,
        context.options,
        "Processor setup requires an authenticated owner.",
      ),
    )
  return run(personId)
}

export const processorSetupOperations = {
  "gateway.internal.processorSetup.get": (input) =>
    ownerRoute(input, (personId) =>
      Effect.gen(function* () {
        return ok(
          input.request,
          input.options,
          yield* processorSetupStatus({ personId }),
        )
      }),
    ),
  "gateway.internal.processorSetup.permissions": (input) =>
    ownerRoute(input, (personId) =>
      Effect.gen(function* () {
        return ok(input.request, input.options, {
          permissions: yield* setupPermissionsStatus({
            personId,
            host: yield* (yield* ProcessorSetupProbes).host(),
          }),
        })
      }),
    ),
  "gateway.internal.processorSetup.grantPermissions": (input) =>
    ownerRoute(input, (personId) =>
      Effect.gen(function* () {
        const { request, options } = input
        const command = yield* readJsonBody(request).pipe(
          Effect.flatMap((body) =>
            Schema.decodeUnknownEffect(SetupPermissionsGrantCommandSchema, {
              onExcessProperty: "error",
            })(body ?? {}),
          ),
          Effect.option,
        )
        if (Option.isNone(command))
          return badRequest(
            request,
            options,
            "The permission grant command is invalid.",
          )
        const granted = yield* grantSetupPermissions({
          personId,
          host: yield* (yield* ProcessorSetupProbes).host(),
          ...command.value,
        }).pipe(
          Effect.map((permissions) => ({ ok: true as const, permissions })),
          Effect.catch((error) =>
            error instanceof SetupPermissionsGrantError
              ? Effect.succeed({ ok: false as const, error })
              : Effect.fail(error),
          ),
        )
        if (granted.ok)
          return ok(request, options, { permissions: granted.permissions })
        return granted.error.code === "unknown_server"
          ? notFound(request, options, granted.error.message)
          : badRequest(request, options, granted.error.message)
      }),
    ),
  "gateway.internal.processorSetup.importAccounts": (input) =>
    ownerRoute(input, (personId) =>
      Effect.gen(function* () {
        const { request, options } = input
        const command = yield* readJsonBody(request).pipe(
          Effect.flatMap((body) =>
            Schema.decodeUnknownEffect(ProcessorSetupImportCommandSchema, {
              onExcessProperty: "error",
            })(body ?? {}),
          ),
          Effect.option,
        )
        if (Option.isNone(command))
          return badRequest(
            request,
            options,
            "The account import command is invalid.",
          )
        const result = yield* importProcessorAccounts({
          personId,
          source: command.value.source,
        }).pipe(
          Effect.map((value) => ({ ok: true as const, value })),
          Effect.catch((error) =>
            error instanceof ProcessorSetupImportError
              ? Effect.succeed({ ok: false as const, error })
              : Effect.fail(error),
          ),
        )
        if (result.ok) return ok(request, options, result.value)
        return result.error.code === "unknown_source"
          ? notFound(request, options, result.error.message)
          : badRequest(request, options, result.error.message)
      }),
    ),
} satisfies GatewayOperationHandlers
