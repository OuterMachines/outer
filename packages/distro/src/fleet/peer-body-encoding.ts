import { constants, zstdCompressSync, zstdDecompressSync } from "node:zlib"
import {
  FLEET_FACT_SYNC_ZSTD_ENCODING,
  FLEET_FACT_SYNC_ZSTD_FROM_BYTES,
} from "@outer/gate/contracts/fleet-fact-sync"
import type { GatewayUnknownValue } from "@outer/gate"
import { Data, Effect } from "effect"

export class PeerBodyEncodingError extends Data.TaggedError(
  "PeerBodyEncodingError",
)<{ readonly message: string; readonly cause?: unknown }> {}

export type PeerBodyEncoding = "identity" | typeof FLEET_FACT_SYNC_ZSTD_ENCODING

type EncodedPeerBody = {
  readonly bytes: Uint8Array
  readonly encoding: PeerBodyEncoding
}

const ZSTD_LEVEL = 3

export const peerFetchInit: RequestInit = Object.assign(
  {
    redirect: "manual",
    credentials: "omit",
    cache: "no-store",
  } satisfies RequestInit,
  { decompress: false },
)

export function acceptsZstd(header: string | undefined) {
  return (header ?? "")
    .split(",")
    .some(
      (coding) =>
        coding.split(";")[0]?.trim().toLowerCase() ===
        FLEET_FACT_SYNC_ZSTD_ENCODING,
    )
}

export function compressPeerBytes(plain: Uint8Array, zstd: boolean) {
  return Effect.try({
    try: (): EncodedPeerBody =>
      !zstd || plain.byteLength < FLEET_FACT_SYNC_ZSTD_FROM_BYTES
        ? { bytes: plain, encoding: "identity" }
        : {
            bytes: new Uint8Array(
              zstdCompressSync(plain, {
                params: { [constants.ZSTD_c_compressionLevel]: ZSTD_LEVEL },
              }),
            ),
            encoding: FLEET_FACT_SYNC_ZSTD_ENCODING,
          },
    catch: (cause) =>
      new PeerBodyEncodingError({
        message: "The peer message could not be compressed.",
        cause,
      }),
  })
}

export function encodePeerBody(value: GatewayUnknownValue, zstd: boolean) {
  return Effect.try({
    try: () => new TextEncoder().encode(JSON.stringify(value)),
    catch: (cause) =>
      new PeerBodyEncodingError({
        message: "The peer message could not be encoded.",
        cause,
      }),
  }).pipe(Effect.flatMap((plain) => compressPeerBytes(plain, zstd)))
}

export function peerBodyEncodingOf(header: string | undefined) {
  return header === FLEET_FACT_SYNC_ZSTD_ENCODING
    ? FLEET_FACT_SYNC_ZSTD_ENCODING
    : "identity"
}

export function decodePeerBody(input: {
  readonly bytes: Uint8Array
  readonly encoding: PeerBodyEncoding
  readonly maxBytes: number
}): Effect.Effect<Uint8Array, PeerBodyEncodingError> {
  if (input.encoding === "identity") return Effect.succeed(input.bytes)
  return Effect.try({
    try: () =>
      new Uint8Array(
        zstdDecompressSync(input.bytes, { maxOutputLength: input.maxBytes }),
      ),
    catch: (cause) =>
      new PeerBodyEncodingError({
        message:
          "The compressed peer message could not be read within its byte allowance.",
        cause,
      }),
  })
}
