import {
  ComposerQueryInputSchema,
  ComposerQueryResultSchema,
  ComposerService,
} from "@outer/gate"
import { Effect, Schema } from "effect"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import { ok, readJsonBody, unauthorized } from "#outer/gateway/http/responses"
import type { GatewayOperationHandlers } from "#outer/gateway/http/routes/context"
import { authenticatedSpaceOperationContext } from "#outer/gateway/http/routes/space-operation-context"

const decodeComposerQueryInput = decodeRequest(ComposerQueryInputSchema, {
  onExcessProperty: "error",
})
const decodeComposerQueryResult = Schema.decodeUnknownEffect(
  ComposerQueryResultSchema,
  { onExcessProperty: "error" },
)

export const composerOperations = {
  "composer.query": (input) => {
    const { options, request } = input
    return Effect.gen(function* () {
      const operationContext = yield* authenticatedSpaceOperationContext(input)
      if (!operationContext) {
        return unauthorized(
          request,
          options,
          "A stable authenticated Space principal is required.",
        )
      }

      const composer = yield* ComposerService
      const query = yield* decodeComposerQueryInput(
        yield* readJsonBody(request),
      )
      const result = yield* composer.query(operationContext, query)
      return ok(request, options, yield* decodeComposerQueryResult(result))
    })
  },
} satisfies GatewayOperationHandlers
