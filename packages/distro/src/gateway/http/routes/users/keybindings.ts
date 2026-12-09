import { decodeRequest } from "#outer/gateway/http/request-decode"
import { UsersAuthService } from "@outer/gate"
import { Effect } from "effect"
import {
  deleteKeybindingRule,
  KeybindingDeleteInput,
  KeybindingRule,
  loadKeybindingsState,
  upsertKeybindingRule,
} from "#outer/users/services/keybindings"
import { badRequest, ok, readJsonBody } from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"

function keybindingsPerson(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const auth = yield* UsersAuthService
    return input.auth?.personId ?? (yield* auth.currentPersonId())
  })
}

function readKeybindings(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const personId = yield* keybindingsPerson(input)
    return yield* loadKeybindingsState({ personId }).pipe(
      Effect.map((state) => ok(input.request, input.options, state)),
      Effect.catchTag("KeybindingsConfigError", (error) =>
        Effect.succeed(badRequest(input.request, input.options, error.message)),
      ),
    )
  })
}

function setKeybinding(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const personId = yield* keybindingsPerson(input)
    const rule = yield* decodeRequest(KeybindingRule)(
      yield* readJsonBody(input.request),
    )
    return yield* upsertKeybindingRule({ personId, rule }).pipe(
      Effect.map((state) => ok(input.request, input.options, state)),
      Effect.catchTag("KeybindingsConfigError", (error) =>
        Effect.succeed(badRequest(input.request, input.options, error.message)),
      ),
    )
  })
}

function deleteKeybinding(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const personId = yield* keybindingsPerson(input)
    const deletion = yield* decodeRequest(KeybindingDeleteInput)(
      yield* readJsonBody(input.request),
    )
    return yield* deleteKeybindingRule({
      personId,
      command: deletion.command,
      key: deletion.key,
    }).pipe(
      Effect.map((state) => ok(input.request, input.options, state)),
      Effect.catchTag("KeybindingsConfigError", (error) =>
        Effect.succeed(badRequest(input.request, input.options, error.message)),
      ),
    )
  })
}

export const userKeybindingOperations = {
  "users.me.keybindings.get": readKeybindings,
  "users.me.keybindings.set": setKeybinding,
  "users.me.keybindings.delete": deleteKeybinding,
} satisfies GatewayOperationHandlers
