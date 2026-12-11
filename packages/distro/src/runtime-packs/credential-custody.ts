import {
  RuntimePackCredentialBindingRefSchema,
  type RuntimePackCredentialBindingRef,
} from "@outer/gate/contracts/runtime-packs"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Clock, Context, Data, Effect, Layer, Schema, Semaphore } from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import * as Crypto from "@outer/utils/crypto"

const DEFAULT_TTL_MS = 5 * 60_000
const MAXIMUM_TTL_MS = 60 * 60_000
const MAXIMUM_ENTRIES = 32
const MAXIMUM_VALUE_LENGTH = 65_536
const entryName = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u
const forbiddenEntryName =
  /^(?:PATH$|LD_|DYLD_|LDR_|GLIBC_|NODE_|BUN_|JSC_|OUTER_)/u

export class RuntimePackCredentialCustodyError extends Data.TaggedError(
  "RuntimePackCredentialCustodyError",
)<{
  readonly code:
    | "invalid_entries"
    | "unknown_reference"
    | "version_mismatch"
    | "audience_mismatch"
    | "expired"
    | "exhausted"
  readonly message: string
}> {}

type RuntimePackCredentialCustodySeal = {
  readonly purpose: string
  readonly audience?: string
  readonly entries: Readonly<Record<string, string>>
  readonly ttlMs?: number
  readonly maximumRedemptions?: number
}

type RuntimePackCredentialCustodyRedemption = {
  readonly purpose: string
  readonly entries: Readonly<Record<string, string>>
}

type RuntimePackCredentialCustodyApi = {
  readonly seal: (
    input: RuntimePackCredentialCustodySeal,
  ) => Effect.Effect<
    RuntimePackCredentialBindingRef,
    RuntimePackCredentialCustodyError
  >
  readonly redeem: (input: {
    readonly binding: RuntimePackCredentialBindingRef
    readonly audience: string
  }) => Effect.Effect<
    RuntimePackCredentialCustodyRedemption,
    RuntimePackCredentialCustodyError
  >
  /**
   * Redeems several bindings as one unit: every binding is validated
   * (reference, version, audience, expiry, remaining redemptions) before any
   * envelope is consumed, so a request whose later binding is refused leaves
   * its earlier bindings redeemable for a retry.
   */
  readonly redeemAll: (input: {
    readonly bindings: ReadonlyArray<RuntimePackCredentialBindingRef>
    readonly audience: string
  }) => Effect.Effect<
    ReadonlyArray<RuntimePackCredentialCustodyRedemption>,
    RuntimePackCredentialCustodyError
  >
  readonly revoke: (reference: string) => Effect.Effect<void>
}

export class RuntimePackCredentialCustody extends Context.Service<
  RuntimePackCredentialCustody,
  RuntimePackCredentialCustodyApi
>()("@outer/distro/RuntimePackCredentialCustody") {}

type Envelope = {
  readonly reference: string
  readonly versionFingerprint: `sha256:${string}`
  readonly purpose: string
  readonly audience: string | null
  readonly entries: Readonly<Record<string, string>>
  readonly expiresAtMs: number
  remainingRedemptions: number
}

function custodyError(
  code: RuntimePackCredentialCustodyError["code"],
  message: string,
) {
  return new RuntimePackCredentialCustodyError({ code, message })
}

function validEntries(entries: Readonly<Record<string, string>>) {
  const names = Object.keys(entries)
  return (
    names.length > 0 &&
    names.length <= MAXIMUM_ENTRIES &&
    names.every(
      (name) =>
        entryName.test(name) &&
        !forbiddenEntryName.test(name) &&
        typeof entries[name] === "string" &&
        entries[name].length <= MAXIMUM_VALUE_LENGTH &&
        !entries[name].includes("\0"),
    )
  )
}

const decodeBinding = Schema.decodeUnknownEffect(
  RuntimePackCredentialBindingRefSchema,
  { onExcessProperty: "error" },
)

export const runtimePackCredentialCustodyLayer = Layer.effect(
  RuntimePackCredentialCustody,
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const digest = (parts: ReadonlyArray<string>) =>
      sha256Hex(parts).pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.mapError(() =>
          custodyError(
            "invalid_entries",
            "Runtime-pack credential custody could not digest its envelope.",
          ),
        ),
      )
    const envelopes = new Map<string, Envelope>()
    const redeemGate = Semaphore.makeUnsafe(1)
    const sweep = (nowMs: number) => {
      for (const [reference, envelope] of envelopes) {
        if (envelope.expiresAtMs <= nowMs || envelope.remainingRedemptions <= 0)
          envelopes.delete(reference)
      }
    }
    return RuntimePackCredentialCustody.of({
      seal: (input) =>
        Effect.gen(function* () {
          if (
            !validEntries(input.entries) ||
            !input.purpose.trim() ||
            (input.audience !== undefined && !input.audience.trim())
          ) {
            return yield* Effect.fail(
              custodyError(
                "invalid_entries",
                "Runtime-pack credential custody refuses malformed entries.",
              ),
            )
          }
          if (
            (input.ttlMs !== undefined &&
              (!Number.isFinite(input.ttlMs) || input.ttlMs <= 0)) ||
            (input.maximumRedemptions !== undefined &&
              (!Number.isFinite(input.maximumRedemptions) ||
                input.maximumRedemptions < 1 ||
                !Number.isInteger(input.maximumRedemptions)))
          ) {
            return yield* Effect.fail(
              custodyError(
                "invalid_entries",
                "Runtime-pack credential custody requires finite positive TTL and redemption limits.",
              ),
            )
          }
          const nowMs = yield* Clock.currentTimeMillis
          sweep(nowMs)
          const ttlMs = Math.min(
            Math.max(1, Math.trunc(input.ttlMs ?? DEFAULT_TTL_MS)),
            MAXIMUM_TTL_MS,
          )
          const nonce = yield* crypto.randomUUIDv4.pipe(
            Effect.mapError(() =>
              custodyError(
                "invalid_entries",
                "Runtime-pack credential custody could not mint an envelope nonce.",
              ),
            ),
          )
          const reference = `rpc_${Buffer.from(
            (yield* digest([`reference\0${nonce}\0${input.purpose}`])).slice(
              0,
              48,
            ),
            "hex",
          ).toString("base64url")}`
          const versionFingerprint = `sha256:${yield* digest([
            canonicalJson({
              purpose: input.purpose,
              audience: input.audience ?? null,
              names: Object.keys(input.entries).sort(),
              nonce,
            }),
          ])}` as const
          const binding = yield* decodeBinding({
            reference,
            versionFingerprint,
          }).pipe(
            Effect.mapError(() =>
              custodyError(
                "invalid_entries",
                "Runtime-pack credential custody minted a malformed reference.",
              ),
            ),
          )
          envelopes.set(reference, {
            reference,
            versionFingerprint,
            purpose: input.purpose,
            audience: input.audience ?? null,
            entries: Object.freeze({ ...input.entries }),
            expiresAtMs: nowMs + ttlMs,
            remainingRedemptions: Math.max(1, input.maximumRedemptions ?? 1),
          })
          return binding
        }),
      redeem: (input) =>
        redeemGate.withPermits(1)(
          Effect.gen(function* () {
            const nowMs = yield* Clock.currentTimeMillis
            sweep(nowMs)
            const envelope = yield* admit(input.binding, input.audience, nowMs)
            return consume(envelope)
          }),
        ),
      redeemAll: (input) =>
        redeemGate.withPermits(1)(
          Effect.gen(function* () {
            const nowMs = yield* Clock.currentTimeMillis
            sweep(nowMs)
            const admitted: Envelope[] = []
            for (const binding of input.bindings) {
              const envelope = yield* admit(binding, input.audience, nowMs)
              if (admitted.includes(envelope)) {
                return yield* Effect.fail(
                  custodyError(
                    "exhausted",
                    "Runtime-pack credential binding is named twice in one redemption.",
                  ),
                )
              }
              admitted.push(envelope)
            }
            return admitted.map(consume)
          }),
        ),
      revoke: (reference) =>
        Effect.sync(() => {
          envelopes.delete(reference)
        }),
    })
    // Validation and consumption are split so `redeemAll` can refuse before
    // it consumes anything.
    function admit(
      candidate: RuntimePackCredentialBindingRef,
      audience: string,
      nowMs: number,
    ): Effect.Effect<Envelope, RuntimePackCredentialCustodyError> {
      return Effect.gen(function* () {
        const binding = yield* decodeBinding(candidate).pipe(
          Effect.mapError(() =>
            custodyError(
              "unknown_reference",
              "Runtime-pack credential binding reference is malformed.",
            ),
          ),
        )
        const envelope = envelopes.get(binding.reference)
        if (!envelope) {
          return yield* Effect.fail(
            custodyError(
              "unknown_reference",
              "Runtime-pack credential binding reference is unknown, expired, or already redeemed.",
            ),
          )
        }
        if (envelope.versionFingerprint !== binding.versionFingerprint) {
          return yield* Effect.fail(
            custodyError(
              "version_mismatch",
              "Runtime-pack credential binding version does not match its sealed envelope.",
            ),
          )
        }
        if (envelope.audience !== null && envelope.audience !== audience) {
          return yield* Effect.fail(
            custodyError(
              "audience_mismatch",
              "Runtime-pack credential binding was sealed for another plugin cell.",
            ),
          )
        }
        if (envelope.expiresAtMs <= nowMs) {
          envelopes.delete(binding.reference)
          return yield* Effect.fail(
            custodyError(
              "expired",
              "Runtime-pack credential binding expired before redemption.",
            ),
          )
        }
        if (envelope.remainingRedemptions <= 0) {
          envelopes.delete(binding.reference)
          return yield* Effect.fail(
            custodyError(
              "exhausted",
              "Runtime-pack credential binding has no redemptions left.",
            ),
          )
        }
        return envelope
      })
    }
    function consume(
      envelope: Envelope,
    ): RuntimePackCredentialCustodyRedemption {
      envelope.remainingRedemptions -= 1
      if (envelope.remainingRedemptions <= 0)
        envelopes.delete(envelope.reference)
      return { purpose: envelope.purpose, entries: envelope.entries }
    }
  }),
)
