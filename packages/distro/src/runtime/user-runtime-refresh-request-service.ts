import { Context as EffectContext, type Effect, Schema } from "effect"
import type { PlatformError } from "effect/PlatformError"

export type UserRuntimeRefreshRequest = {
  readonly personId: string
  readonly spaceId: string
  readonly pluginIds: ReadonlyArray<string> | "all"
  readonly reason: string
}

export type UserRuntimeRefreshRequestError =
  | Error
  | Schema.SchemaError
  | PlatformError

export type UserRuntimeRefreshRequestOwner<R> = (
  input: UserRuntimeRefreshRequest,
) => Effect.Effect<boolean, UserRuntimeRefreshRequestError, R>

type UserRuntimeRefreshRequestServiceApi = {
  readonly request: (
    input: UserRuntimeRefreshRequest,
  ) => Effect.Effect<boolean, UserRuntimeRefreshRequestError>
}

export class UserRuntimeRefreshRequestService extends EffectContext.Service<
  UserRuntimeRefreshRequestService,
  UserRuntimeRefreshRequestServiceApi
>()("@outer/distro/UserRuntimeRefreshRequestService") {}
