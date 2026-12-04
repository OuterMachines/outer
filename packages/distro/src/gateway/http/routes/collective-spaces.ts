import { personRef } from "@outer/gate/contracts/context-identity"
import {
  CollectiveSpaceInputSchema,
  COLLECTIVE_SPACE_INSTANTIATION_SCHEMA_VERSION,
} from "@outer/gate/contracts/collective-space-commands"
import { UsersAuthService } from "@outer/gate"

import {
  CollectiveSpaceService,
  CollectiveSpaceManagementError,
} from "#outer/collectives/collective-space-service"
import { jsonResponse, ok, readJsonBody } from "#outer/gateway/http/responses"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import type { GatewayOperationHandlers } from "#outer/gateway/http/routes/context"
import { Effect } from "effect"

export const collectiveSpacesOperations = {
  "gateway.internal.collective.instantiate": (input) => {
    const { request, options } = input
    return Effect.gen(function* () {
      const users = yield* UsersAuthService
      const personId = input.auth?.personId ?? (yield* users.currentPersonId())
      const actor = personRef(personId)
      const service = yield* CollectiveSpaceService
      const body = yield* decodeRequest(CollectiveSpaceInputSchema, {
        onExcessProperty: "error",
      })(yield* readJsonBody(request))
      return ok(
        request,
        options,
        yield* service.create({
          personId,
          command: {
            schemaVersion: COLLECTIVE_SPACE_INSTANTIATION_SCHEMA_VERSION,
            ...body,
            actor,
          },
        }),
      )
    }).pipe(
      Effect.catch((error) =>
        error instanceof CollectiveSpaceManagementError
          ? Effect.succeed(
              jsonResponse(request, options, { error: error.message }, 403),
            )
          : Effect.fail(error),
      ),
    )
  },
} satisfies GatewayOperationHandlers
