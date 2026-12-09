import { createHash, X509Certificate } from "node:crypto"
import { connect } from "node:tls"
import { COMPUTER_TLS_SERVER_NAME } from "@outer/gate/contracts/computer-addresses"
import { Effect, Schema } from "effect"
import { driverError } from "#environment-driver/contracts"
import { selectJson } from "#environment-driver/selection"
import { requestJson } from "#environment-driver/transport"

const PREFIX = "/gateway/v1/"
const PIN_DEADLINE_MS = 10_000

export function pinnedCertificate(origin: string, pin: string) {
  return Effect.callback<string, ReturnType<typeof driverError>>((resume) => {
    const url = new URL(origin)
    const socket = connect({
      host: url.hostname,
      port: Number(url.port === "" ? 443 : url.port),
      servername: COMPUTER_TLS_SERVER_NAME,
      rejectUnauthorized: false,
    })
    const timer = setTimeout(() => {
      socket.destroy()
      resume(
        Effect.fail(
          driverError(
            "operation_failed",
            `${origin} did not finish a TLS handshake within ${PIN_DEADLINE_MS} ms.`,
          ),
        ),
      )
    }, PIN_DEADLINE_MS)
    socket.once("secureConnect", () => {
      clearTimeout(timer)
      const raw = socket.getPeerCertificate().raw
      socket.end()
      const served = createHash("sha256").update(raw).digest("hex")
      resume(
        served === pin
          ? Effect.succeed(new X509Certificate(raw).toString())
          : Effect.fail(
              driverError(
                "verification_failed",
                `${origin} served a certificate with sha256 ${served}, not the pinned ${pin}.`,
              ),
            ),
      )
    })
    socket.once("error", (error: Error) => {
      clearTimeout(timer)
      resume(
        Effect.fail(
          driverError(
            "operation_failed",
            `${origin} could not be reached over TLS: ${error.message}`,
          ),
        ),
      )
    })
    return Effect.sync(() => {
      clearTimeout(timer)
      socket.destroy()
    })
  })
}

export function readGatewayPath(input: {
  readonly origin: string
  readonly token: string
  readonly path: string
  readonly address?: string | undefined
  readonly pin?: string | undefined
  readonly select?: string | undefined
  readonly timeoutMs?: number | undefined
}) {
  return Effect.gen(function* () {
    const refused = driverError(
      "invalid_input",
      "api get reads one path under /gateway/v1/ on the environment's own Gateway, or at one address given with address.",
    )
    if (
      !input.path.startsWith(PREFIX) ||
      input.path.includes("\\") ||
      input.path.includes("#")
    )
      return yield* refused
    const origin = yield* Effect.try({
      try: () =>
        input.address === undefined
          ? input.origin
          : new URL(input.address).origin,
      catch: () => refused,
    })
    if (input.pin !== undefined && !origin.startsWith("https://"))
      return yield* driverError(
        "invalid_input",
        "A pin checks the certificate of an https address.",
      )
    const url = yield* Effect.try({
      try: () => new URL(input.path, origin),
      catch: () => refused,
    })
    if (
      url.origin !== origin ||
      !url.pathname.startsWith(PREFIX) ||
      url.username !== "" ||
      url.password !== "" ||
      `${url.pathname}${url.search}` !== input.path
    )
      return yield* refused
    const ca =
      input.pin === undefined
        ? undefined
        : yield* pinnedCertificate(origin, input.pin)
    const response = yield* requestJson({
      url: url.href,
      method: "GET",
      headers: { authorization: `Bearer ${input.token}` },
      timeoutMs: input.timeoutMs ?? 30_000,
      tls:
        ca === undefined
          ? undefined
          : { ca, serverName: COMPUTER_TLS_SERVER_NAME },
    }).pipe(
      Effect.mapError((cause) =>
        driverError(
          "operation_failed",
          `The Gateway did not answer the read with bounded JSON: ${String(cause)}`,
        ),
      ),
    )
    if (response.status < 200 || response.status >= 300)
      return yield* driverError(
        "operation_failed",
        `The Gateway refused the read (HTTP ${response.status}).`,
      )
    const result: Schema.Json = {
      status: response.status,
      path: input.path,
      ...(input.address === undefined ? {} : { address: origin }),
      data: response.body,
    }
    return input.select === undefined
      ? result
      : yield* selectJson(result, input.select)
  })
}
