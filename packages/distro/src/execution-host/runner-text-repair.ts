import {
  decodeRunnerEnvelope,
  decodeRunnerEnvelopeJson,
  type RunnerEnvelope,
} from "@outer/invocation-runtime-protocol"
import { Schema } from "effect"
import {
  mayHoldLoneSurrogate,
  wellFormedJsonValue,
} from "#outer/shared/well-formed-json"

type DecodedRunnerEnvelope = {
  readonly envelope: RunnerEnvelope
  readonly repairedCharacters: number
}

const decodeJsonText = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
)

const repairedEnvelopes = new WeakMap<RunnerEnvelope, number>()

export function decodeWellFormedRunnerEnvelope(
  line: string,
): DecodedRunnerEnvelope {
  if (!mayHoldLoneSurrogate(line))
    return { envelope: decodeRunnerEnvelopeJson(line), repairedCharacters: 0 }
  const repaired = wellFormedJsonValue(decodeJsonText(line))
  const envelope = decodeRunnerEnvelope(repaired.value)
  if (repaired.repairedCharacters > 0)
    repairedEnvelopes.set(envelope, repaired.repairedCharacters)
  return { envelope, repairedCharacters: repaired.repairedCharacters }
}

export function repairedCharactersOf(envelope: RunnerEnvelope): number {
  return repairedEnvelopes.get(envelope) ?? 0
}
