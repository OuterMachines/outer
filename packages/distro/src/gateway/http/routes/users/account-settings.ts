import { UsersAuthService } from "@outer/gate"
import {
  ACCOUNT_SETTINGS_PATH as ACCOUNT_SETTINGS_FILE,
  AccountSettingsChangeInputSchema,
} from "@outer/gate/contracts/account-settings"
import { Effect, Schema } from "effect"
import {
  badRequest,
  forbidden,
  notFound,
  ok,
  readJsonBody,
  refusal,
} from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteContext,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"
import {
  accountSettingsChange,
  accountSettingsView,
} from "#outer/users/account-settings-view"
import type { AccountSettingsError } from "#outer/users/account-settings"
import { syncSpacesToAgents } from "#outer/spaces/space-agents"

export const refreshSpaceAgents = (personId: string) =>
  syncSpacesToAgents(personId).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Spaces could not follow an agent change.", {
        cause,
      }),
    ),
    Effect.forkDetach,
  )

export function settingsRefusal(
  context: GatewayRouteContext,
  error: AccountSettingsError,
) {
  const { request, options } = context
  switch (error.code) {
    case "invalid":
      return badRequest(request, options, error.message)
    case "not_authorized":
      return forbidden(request, options, error.message)
    case "not_found":
      return notFound(request, options, error.message)
    case "base_changed":
    case "storage_failed":
      return refusal(request, options, {
        status: 409,
        code: error.code,
        message: error.message,
      })
  }
  return error.code satisfies never
}

function accountSettingsPerson(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    return (
      input.auth?.personId ??
      (yield* (yield* UsersAuthService).currentPersonId())
    )
  })
}

function readAccountSettings(input: GatewayRouteInput) {
  const { request, options } = input
  return Effect.gen(function* () {
    const personId = yield* accountSettingsPerson(input)
    return yield* accountSettingsView({ personId: personId }).pipe(
      Effect.map((view) => ok(request, options, view)),
      Effect.catchTag("AccountSettingsError", (error) =>
        Effect.succeed(settingsRefusal(input, error)),
      ),
    )
  })
}

function changeAccountSettings(input: GatewayRouteInput) {
  const { request, options } = input
  return Effect.gen(function* () {
    const personId = yield* accountSettingsPerson(input)
    const grant = input.auth?.apiGrant
    const change = yield* Schema.decodeUnknownEffect(
      AccountSettingsChangeInputSchema,
    )(yield* readJsonBody(request), { onExcessProperty: "error" }).pipe(
      Effect.option,
    )
    if (change._tag === "None")
      return badRequest(
        request,
        options,
        "The account settings change is invalid.",
      )
    return yield* accountSettingsChange({
      personId: personId,
      author:
        grant === undefined
          ? { kind: "person" }
          : {
              kind: "attempt",
              attemptId: grant.attemptId,
              taskId: grant.taskId,
            },
      files: change.value.files,
      baseVersionId: change.value.baseVersionId,
    }).pipe(
      Effect.tap((result) =>
        result.applied &&
        change.value.files.some((file) => file.path === ACCOUNT_SETTINGS_FILE)
          ? refreshSpaceAgents(personId)
          : Effect.void,
      ),
      Effect.map((result) => ok(request, options, result)),
      Effect.catchTag("AccountSettingsError", (error) =>
        Effect.succeed(settingsRefusal(input, error)),
      ),
    )
  })
}

export const accountSettingsOperations = {
  "gateway.internal.accountSettings.get": readAccountSettings,
  "gateway.internal.accountSettings.change": changeAccountSettings,
} satisfies GatewayOperationHandlers
