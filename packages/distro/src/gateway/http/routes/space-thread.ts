import { asReadOnlySqliteWork } from "#outer/database/sqlite-transaction"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  type ContextIdentityRef,
  personRef,
} from "@outer/gate/contracts/context-identity"
import {
  SpaceThreadAskAnswerRequestSchema,
  SpaceThreadConfigDraftSubmitRequestSchema,
  SpaceThreadSnapshotRequestSchema,
  SpaceThreadStartedRunsRequestSchema,
} from "@outer/gate/contracts/space-thread"
import { Effect } from "effect"
import {
  forbidden,
  jsonResponse,
  ok,
  readJsonBody,
  refusal,
  type RefusalStatus,
  unauthorized,
} from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteContext,
  GatewayRouteResult,
} from "#outer/gateway/http/routes/context"
import {
  answerSpaceThreadAsk,
  SpaceThreadAskAnswerError,
} from "#outer/spaces/thread/ask-answer"
import {
  SpaceThreadProjectionError,
  SpaceThreadProjectionService,
} from "#outer/spaces/thread/space-thread-projector"
import {
  PersonConfigDraftRefused,
  submitPersonConfigDraft,
} from "#outer/task/composition/person-config-draft"

const strict = { onExcessProperty: "error" } as const

const CONFIG_DRAFT_REFUSAL_STATUS = {
  ask_not_found: 404,
  ask_closed: 409,
  config_draft_missing: 409,
  config_draft_applied_by_app: 409,
  config_draft_not_permitted: 403,
  config_for_the_person: 409,
  config_invalid: 400,
  config_failed: 409,
} as const satisfies Record<PersonConfigDraftRefused["code"], RefusalStatus>

export function configDraftRefused(
  context: GatewayRouteContext,
  refused: PersonConfigDraftRefused,
) {
  return refusal(context.request, context.options, {
    status: CONFIG_DRAFT_REFUSAL_STATUS[refused.code],
    code: refused.code,
    message: refused.message,
  })
}

type VoiceViewer = {
  readonly viewer: ContextIdentityRef
  readonly personId: string
}

function voiceRoute<R>(
  context: GatewayRouteContext,
  run: (caller: VoiceViewer) => GatewayRouteResult<R>,
) {
  return Effect.gen(function* () {
    const { request, options } = context
    if (context.auth?.authPrincipal === "app_token")
      return forbidden(
        request,
        options,
        "Space threads require authenticated member access.",
      )
    const personId = context.auth?.personId
    if (!personId)
      return unauthorized(
        request,
        options,
        "Space threads require authentication.",
      )
    return yield* run({ viewer: personRef(personId), personId })
  }).pipe(
    Effect.catch((error) => {
      if (error instanceof SpaceThreadProjectionError)
        return Effect.succeed(
          jsonResponse(
            context.request,
            context.options,
            { code: error.code, message: error.message },
            error.code === "unauthorized_scope"
              ? 403
              : error.code === "scope_unavailable"
                ? 404
                : 500,
          ),
        )
      if (error instanceof PersonConfigDraftRefused)
        return Effect.succeed(configDraftRefused(context, error))
      if (error instanceof SpaceThreadAskAnswerError)
        return Effect.succeed(
          error.code === "reply_refused"
            ? refusal(context.request, context.options, {
                status: 409,
                code: error.code,
                message: error.message,
              })
            : jsonResponse(
                context.request,
                context.options,
                { code: error.code, message: error.message },
                error.code === "viewer_refused" ||
                  error.code === "ask_not_in_scope"
                  ? 403
                  : 500,
              ),
        )
      return Effect.fail(error)
    }),
  )
}

export const spaceThreadOperations = {
  "internal.spaceThread.snapshot": (input) =>
    voiceRoute(input, ({ viewer }) =>
      Effect.gen(function* () {
        const snapshot = yield* decodeRequest(
          SpaceThreadSnapshotRequestSchema,
          strict,
        )(yield* readJsonBody(input.request))
        const projection = yield* SpaceThreadProjectionService
        return ok(
          input.request,
          input.options,
          yield* projection
            .project({
              viewer,
              scope: snapshot.scope,
              window: snapshot.window,
            })
            .pipe(asReadOnlySqliteWork),
        )
      }),
    ),
  "internal.spaceThread.startedRuns": (input) =>
    voiceRoute(input, ({ viewer }) =>
      Effect.gen(function* () {
        const runs = yield* decodeRequest(
          SpaceThreadStartedRunsRequestSchema,
          strict,
        )(yield* readJsonBody(input.request))
        const projection = yield* SpaceThreadProjectionService
        return ok(
          input.request,
          input.options,
          yield* projection
            .startedRuns({ viewer, ...runs })
            .pipe(asReadOnlySqliteWork),
        )
      }),
    ),
  "internal.spaceThread.answerAsk": (input) =>
    voiceRoute(input, ({ viewer, personId }) =>
      Effect.gen(function* () {
        const ask = yield* decodeRequest(
          SpaceThreadAskAnswerRequestSchema,
          strict,
        )(yield* readJsonBody(input.request))
        return ok(input.request, input.options, {
          answer: yield* answerSpaceThreadAsk({
            viewer,
            personId,
            ...ask,
          }),
        })
      }),
    ),
  "internal.spaceThread.submitConfigDraft": (input) =>
    voiceRoute(input, ({ viewer, personId }) =>
      Effect.gen(function* () {
        const { scope, ...submission } = yield* decodeRequest(
          SpaceThreadConfigDraftSubmitRequestSchema,
          strict,
        )(yield* readJsonBody(input.request))
        return ok(
          input.request,
          input.options,
          yield* submitPersonConfigDraft(
            { personId, ...submission },
            {
              mayApply: () => Effect.void,
              answer: (response) =>
                answerSpaceThreadAsk({
                  viewer,
                  personId,
                  scope,
                  interactionRequestId: submission.interactionRequestId,
                  response,
                }),
            },
          ),
        )
      }),
    ),
} satisfies GatewayOperationHandlers
