import { isPersonalDevice } from "#outer/gateway/http/paired-device-operations"
import { listJoinedSharedSpaces } from "#outer/spaces/shared-rooms/guest-room-proxy"
import { AppConnectionService } from "@outer/gate"
import { Effect, Option } from "effect"
import { PairedUploadService } from "#outer/apps/paired-upload-service"
import { ok } from "#outer/gateway/http/responses"
import type { GatewayOperationHandlers } from "#outer/gateway/http/routes/context"

export const publicAppConnectionOperations = {
  "apps.connection.current": ({ request, options, auth }) =>
    Effect.gen(function* () {
      const apps = yield* AppConnectionService
      const current = yield* apps.currentConnection()
      if (
        !current.connection ||
        !auth ||
        !isPersonalDevice(auth) ||
        !auth.appScopes?.includes("spaces.read")
      )
        return ok(request, options, current)
      const joined = yield* listJoinedSharedSpaces(auth.personId)
      const spaceSlugs = [
        ...new Set([
          ...current.connection.spaceSlugs,
          ...joined.map((room) => room.localSlug),
        ]),
      ]
      return ok(request, options, {
        connection: { ...current.connection, spaceSlugs },
      })
    }),
  "apps.connection.revoke": ({ request, options }) =>
    Effect.gen(function* () {
      const apps = yield* AppConnectionService
      const current = yield* apps.currentConnection()
      const result = yield* apps.revokeCurrentConnection()
      const pairedUploads = yield* Effect.serviceOption(PairedUploadService)
      if (current.connection && Option.isSome(pairedUploads)) {
        yield* pairedUploads.value.purgeConnection(current.connection.id)
      }
      return ok(request, options, result)
    }),
  "apps.user.current": ({ request, options }) =>
    Effect.gen(function* () {
      const apps = yield* AppConnectionService
      return ok(request, options, yield* apps.currentUser())
    }),
} satisfies GatewayOperationHandlers
