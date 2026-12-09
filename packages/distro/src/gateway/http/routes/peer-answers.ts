import type { GatewayUnknownValue } from "@outer/gate"
import { FLEET_FACT_SYNC_ZSTD_ENCODING } from "@outer/gate/contracts/fleet-fact-sync"
import { Effect } from "effect"
import { type HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  acceptsZstd,
  encodePeerBody,
  type PeerBodyEncoding,
} from "#outer/fleet/peer-body-encoding"
import type { GatewayHttpServerOptions } from "#outer/gateway/http/types"
import { ok } from "#outer/gateway/http/responses"

export function peerRequestEncoding(
  headers: Readonly<Record<string, string | undefined>>,
): PeerBodyEncoding | undefined {
  const encoding = headers["content-encoding"] ?? "identity"
  if (encoding === "identity") return "identity"
  return encoding === FLEET_FACT_SYNC_ZSTD_ENCODING
    ? FLEET_FACT_SYNC_ZSTD_ENCODING
    : undefined
}

export function peerOk(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  data: GatewayUnknownValue,
) {
  return encodePeerBody(
    { ok: true, data },
    acceptsZstd(request.headers["accept-encoding"]),
  ).pipe(
    Effect.map((encoded) =>
      HttpServerResponse.uint8Array(encoded.bytes, {
        status: 200,
        contentType: "application/json",
        headers:
          encoded.encoding === "identity"
            ? {}
            : { "content-encoding": encoded.encoding },
      }),
    ),
    Effect.orElseSucceed(() => ok(request, options, data)),
  )
}
