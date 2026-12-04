import type { IncomingMessage, ServerResponse } from "node:http"
import { EXE_SITE } from "#environment-driver/contracts"

const FAKE_KEY = /^outer-fake-exe-([a-z0-9][a-z0-9-]*)$/u
const EXE_SET_REGION = /^set-region '?([a-z]{3})'?$/u
const EXE_STAND_IN_REGION = "lax"
const EXE_LOGIN_WITHOUT_SET_REGION = "no-set-region"
const accountRegions = new Map<string, string>()

export function isExeSite(hostname: string) {
  return hostname === EXE_SITE
}

function presentedLogin(authorization: string | undefined) {
  const [scheme = "", value = ""] = (authorization ?? "")
    .trim()
    .split(/\s+/u, 2)
  if (scheme.toLowerCase() !== "bearer") return undefined
  return FAKE_KEY.exec(value)?.[1]
}

export function recordedExeAuthorization(authorization: string | undefined) {
  if (authorization === undefined || authorization.length === 0) return null
  const [, value = ""] = authorization.trim().split(/\s+/u, 2)
  return FAKE_KEY.test(value) ? value : "unrecognised"
}

function answer(
  response: ServerResponse,
  status: number,
  body: string,
  contentType = "application/json",
) {
  response.writeHead(status, { "content-type": contentType })
  response.end(body)
}

export function answerExe(input: {
  readonly request: IncomingMessage
  readonly response: ServerResponse
  readonly body: string
}) {
  const path = new URL(input.request.url ?? "/", "https://exe.dev").pathname
  if (input.request.method !== "POST" || path !== "/exec")
    return answer(input.response, 404, JSON.stringify({ error: "not found" }))
  const login = presentedLogin(input.request.headers.authorization)
  if (login === undefined)
    return answer(
      input.response,
      401,
      JSON.stringify({ error: "invalid API key" }),
    )
  const command = input.body.trim()
  if (command === "whoami")
    return answer(input.response, 200, `${login}@exe.test\n`, "text/plain")
  if (command === "whoami --json")
    return answer(
      input.response,
      200,
      JSON.stringify({
        email: `${login}@exe.test`,
        region: accountRegions.get(login) ?? EXE_STAND_IN_REGION,
        ssh_keys: [],
      }),
    )
  const moved = EXE_SET_REGION.exec(command)?.[1]
  if (moved !== undefined) {
    if (login.startsWith(EXE_LOGIN_WITHOUT_SET_REGION))
      return answer(
        input.response,
        403,
        JSON.stringify({ error: "this API key may not run set-region" }),
      )
    accountRegions.set(login, moved)
    return answer(input.response, 200, JSON.stringify({ region: moved }))
  }
  if (command === "ls --json" || command === "ls -l --json")
    return answer(input.response, 200, JSON.stringify({ vms: [] }))
  return answer(
    input.response,
    422,
    JSON.stringify({
      error: `the exe.dev stand-in does not run ${command.split(" ", 1)[0] ?? command}`,
    }),
  )
}
