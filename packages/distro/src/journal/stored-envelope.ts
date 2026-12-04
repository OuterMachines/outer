import { FleetFactEnvelopeSchema } from "@outer/gate/contracts/fleet-fact"
import type { FleetFactEnvelope } from "@outer/gate/contracts/fleet-fact"
import { Effect, Schema } from "effect"

const ENVELOPES_KEPT = 256
const LONGEST_ENVELOPE_KEPT = 16_384

const decodeEnvelopeText = Schema.decodeUnknownEffect(
  Schema.fromJsonString(FleetFactEnvelopeSchema),
)

const decodedEnvelopes = new Map<string, FleetFactEnvelope>()
const storedLengths = new WeakMap<FleetFactEnvelope, number>()

export function storedEnvelopeLength(envelope: FleetFactEnvelope) {
  return storedLengths.get(envelope)
}

function keepStoredEnvelope(envelopeJson: string, envelope: FleetFactEnvelope) {
  if (envelopeJson.length > LONGEST_ENVELOPE_KEPT) return
  decodedEnvelopes.set(envelopeJson, envelope)
  if (decodedEnvelopes.size > ENVELOPES_KEPT) {
    const oldest = decodedEnvelopes.keys().next()
    if (oldest.done !== true) decodedEnvelopes.delete(oldest.value)
  }
}

export function rememberStoredEnvelope(
  envelopeJson: string,
  envelope: FleetFactEnvelope,
) {
  storedLengths.set(envelope, envelopeJson.length)
  keepStoredEnvelope(envelopeJson, envelope)
}

export function decodeStoredEnvelope(envelopeJson: string) {
  const known = decodedEnvelopes.get(envelopeJson)
  if (known !== undefined) return Effect.succeed(known)
  const decoded = decodeEnvelopeText(envelopeJson).pipe(
    Effect.tap((envelope) =>
      Effect.sync(() => storedLengths.set(envelope, envelopeJson.length)),
    ),
  )
  if (envelopeJson.length > LONGEST_ENVELOPE_KEPT) return decoded
  return decoded.pipe(
    Effect.tap((envelope) =>
      Effect.sync(() => keepStoredEnvelope(envelopeJson, envelope)),
    ),
  )
}
