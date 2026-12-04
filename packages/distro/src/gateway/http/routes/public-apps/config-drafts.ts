import { AppConfigDraftSubmitInputSchema } from "@outer/gate/contracts/app-management"
import type { ConfigDraft } from "@outer/gate/contracts/config-draft"
import { Effect } from "effect"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import { ok, readJsonBody, unauthorized } from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"
import { appOperationAllowed } from "#outer/gateway/http/routes/public-apps/access"
import { configDraftRefused } from "#outer/gateway/http/routes/space-thread"
import {
  type PersonConfigDraftAsk,
  PersonConfigDraftRefused,
  submitPersonConfigDraft,
} from "#outer/task/composition/person-config-draft"
import { submitInteractionReply } from "#outer/task/ingress/interaction-reply"

function managementOperationOf(draft: ConfigDraft) {
  switch (draft.subject) {
    case "space":
      return draft.action === "create"
        ? "apps.spaces.create"
        : draft.action === "delete"
          ? "apps.spaces.delete"
          : "apps.spaces.profile.update"
    case "space_agents":
    case "place":
      return "apps.spaces.executionSettings.update"
    case "folder":
      return "apps.folders.change"
    case "provider":
      return "apps.providers.disconnect"
    case "computer":
      return "apps.computers.change"
    case "app":
      return draft.action === "create"
        ? "apps.appProductPlugins.install"
        : draft.action === "delete"
          ? "apps.appProductPlugins.uninstall"
          : "apps.appProductPlugins.enable"
    default:
      return undefined
  }
}

const notPermitted = (message: string) =>
  Effect.fail(
    new PersonConfigDraftRefused({
      code: "config_draft_not_permitted",
      message,
    }),
  )

function appMayApply(context: GatewayRouteContext) {
  return (ask: PersonConfigDraftAsk) => {
    const auth = context.auth
    if (!(auth?.appSpaceIds ?? []).includes(ask.spaceId))
      return notPermitted(
        "This app is not approved for the Space that asked, so nothing was changed.",
      )
    const operation = managementOperationOf(ask.draft)
    return operation !== undefined &&
      appOperationAllowed(operation, auth?.appScopes)
      ? Effect.void
      : notPermitted(
          "This app is not approved to make this change, so nothing was changed.",
        )
  }
}

function submitAppConfigDraft(context: GatewayRouteContext) {
  return Effect.gen(function* () {
    const { auth, request, options } = context
    const personId = auth?.personId
    if (!personId)
      return unauthorized(
        request,
        options,
        "Submitting a drafted change requires a paired person.",
      )
    const submission = yield* decodeRequest(AppConfigDraftSubmitInputSchema, {
      onExcessProperty: "error",
    })(yield* readJsonBody(request))
    return ok(
      request,
      options,
      yield* submitPersonConfigDraft(
        { personId, ...submission },
        {
          mayApply: appMayApply(context),
          answer: (response) =>
            submitInteractionReply({
              personId,
              requestId: submission.interactionRequestId,
              response,
            }),
        },
      ),
    )
  }).pipe(
    Effect.catchTag("PersonConfigDraftRefused", (error) =>
      Effect.succeed(configDraftRefused(context, error)),
    ),
  )
}

export const publicAppConfigDraftOperations = {
  "apps.configDrafts.submit": (input) => submitAppConfigDraft(input),
} satisfies GatewayOperationHandlers
