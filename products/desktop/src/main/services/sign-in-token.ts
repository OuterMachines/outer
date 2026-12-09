import { session } from "electron"
import { Effect } from "effect"
import type { ServerStatus } from "@/shared/ipc/server-ipc"
import {
  SIGN_IN_COOKIE,
  SIGN_IN_COOKIE_PATH,
} from "@main/services/outer-connection"

export const signInCookieToken = (url: string) =>
  Effect.tryPromise(() =>
    session.defaultSession.cookies.get({
      url: new URL(`${SIGN_IN_COOKIE_PATH}/`, url).href,
      name: SIGN_IN_COOKIE,
    }),
  ).pipe(
    Effect.map((cookies) => cookies[0]?.value.trim() || undefined),
    Effect.catch(() => Effect.succeed(undefined)),
  )

export const activeServerAuthToken = (status: ServerStatus) => {
  const savedToken = status.authToken?.trim()
  return savedToken ? Effect.succeed(savedToken) : signInCookieToken(status.url)
}
