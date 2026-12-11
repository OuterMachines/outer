import {
  ProcessorSetupImportCommandSchema,
  SetupPermissionsGrantCommandSchema,
} from "@outer/gate/contracts/processor-setup"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option, Schema } from "effect"
import { outerServerSettings } from "#outer/database/identity-auth-schema"
import { personIsActiveAdmin } from "#outer/users/repository"
import { isPersonPrincipal } from "#outer/gateway/http/routes/authorization"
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
  forbidden,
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

function ownerRoute<R>(
  context: GatewayRouteContext,
  run: (personId: string) => GatewayRouteResult<R>,
) {
  return Effect.gen(function* () {
    const auth = context.auth
    if (!auth)
      return unauthorized(
        context.request,
        context.options,
        "Processor setup requires an authenticated owner.",
      )
    if (!isPersonPrincipal(auth))
      return forbidden(
        context.request,
        context.options,
        "Processor setup requires this computer's signed-in owner.",
      )
    const owner = yield* (yield* SqliteGatewayDatabase).db
      .select({ personId: outerServerSettings.hostOwnerPersonId })
      .from(outerServerSettings)
      .get()
    const allowed =
      auth.authPrincipal === "admin_env" ||
      (owner?.personId != null
        ? owner.personId === auth.personId
        : yield* personIsActiveAdmin(auth.personId))
    if (!allowed)
      return forbidden(
        context.request,
        context.options,
        "Only this computer's owner may inspect or configure processor setup.",
      )
    return yield* run(auth.personId)
  })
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
