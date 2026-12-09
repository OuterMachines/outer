import { UsersAuthService } from "@outer/gate"
import { Effect } from "effect"
import {
  imageSelection,
  listImageServices,
  readSpaceImageState,
} from "#outer/apps/services/image-selection"
import { ok } from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"

function imagesPerson(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const auth = yield* UsersAuthService
    return input.auth?.personId ?? (yield* auth.currentPersonId())
  })
}

function readImages(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const personId = yield* imagesPerson(input)
    const space = input.url.searchParams.get("space")
    const state = yield* readSpaceImageState({
      personId,
      spaceSlug: space === null || space.trim() === "" ? null : space,
    })
    return ok(
      input.request,
      input.options,
      imageSelection(state, yield* listImageServices({ personId })),
    )
  })
}

export const imageOperations = {
  "users.me.images.get": readImages,
} satisfies GatewayOperationHandlers
