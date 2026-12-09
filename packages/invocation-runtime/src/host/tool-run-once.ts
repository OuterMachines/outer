import { toolCallRerunKey } from "@outer/invocation-runtime/host/tool-dispatch-call-id"
import {
  type CanonicalJsonInput,
  canonicalJsonBytes,
} from "@outer/utils/canonical-json"
import { wellFormedValue } from "@outer/utils/well-formed-text"
import { Effect } from "effect"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"
import * as NodeCrypto from "@outer/utils/node-crypto"

export type RecordToolIntent = (payload: {
  readonly toolCallId: string
  readonly toolName: string
  readonly phase: "intent" | "result"
  readonly inputDigest?: string
}) => Promise<{
  readonly disposition: "recorded" | "interrupted" | "kept"
  readonly message?: string
}>

export const TOOL_CALL_NOT_RECORDED_MESSAGE =
  "Outer could not record this call before it runs, so it does not run."

export const TOOL_CALL_CUT_OFF_MESSAGE =
  "interrupted: this call was cut off before and may have run, so it is not run again."

export function toolCallInputDigest(
  input: CanonicalJsonInput,
): Promise<string> {
  return Effect.gen(function* () {
    const digest = yield* (yield* Crypto.Crypto).digest(
      "SHA-256",
      canonicalJsonBytes(wellFormedValue(input, { characters: 0 })),
    )
    return `sha256:${Hex.encode(digest)}`
  }).pipe(Effect.provide(NodeCrypto.layer), Effect.runPromise)
}

export async function runToolCallOnce<Result>(input: {
  readonly record: RecordToolIntent | undefined
  readonly toolCallId: string
  readonly toolName: string
  readonly input: CanonicalJsonInput
  readonly refused: (message: string) => Result
  readonly run: () => Promise<Result>
}): Promise<Result> {
  if (!input.record) return input.refused(TOOL_CALL_NOT_RECORDED_MESSAGE)
  const record = input.record
  const run = {
    toolCallId: toolCallRerunKey(input.toolCallId),
    toolName: input.toolName,
  }
  const intent = await record({
    ...run,
    phase: "intent",
    inputDigest: await toolCallInputDigest(input.input),
  })
  if (intent.disposition !== "recorded")
    return input.refused(intent.message ?? TOOL_CALL_CUT_OFF_MESSAGE)
  return input
    .run()
    .finally(() => record({ ...run, phase: "result" }).catch(() => undefined))
}
