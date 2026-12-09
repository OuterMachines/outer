import { Cause, Effect, Exit, Schema } from "effect"

import type { ActionDefinitionId } from "#contracts/action"

type ContextFreeCodec = Schema.Codec<unknown, unknown>

const ActionSuccessFactBatchMint = Object.freeze({})

interface ActionSuccessFactRecord {
  readonly encoded: unknown
  readonly decoded: unknown
}

export class ActionSuccessFactBatch {
  readonly #mint: typeof ActionSuccessFactBatchMint
  readonly actionId: ActionDefinitionId
  readonly facts: ReadonlyArray<ActionSuccessFactRecord>

  constructor(
    mint: typeof ActionSuccessFactBatchMint,
    options: {
      readonly actionId: ActionDefinitionId
      readonly facts: ReadonlyArray<ActionSuccessFactRecord>
    },
  ) {
    if (mint !== ActionSuccessFactBatchMint) {
      throw new TypeError(
        "Action success fact batches can only be minted by the Action executor.",
      )
    }
    this.#mint = mint
    this.actionId = options.actionId
    this.facts = Object.freeze([...options.facts])
    Object.freeze(this)
  }

  get isRuntimeMinted(): boolean {
    return this.#mint === ActionSuccessFactBatchMint
  }
}

export const makeActionSuccessFactBatch = <
  Success extends ContextFreeCodec,
  OutcomeFact extends ContextFreeCodec,
>(options: {
  readonly actionId: ActionDefinitionId
  readonly outcomeFacts: {
    readonly codec: OutcomeFact
    readonly map: (
      success: Success["Type"],
    ) => ReadonlyArray<OutcomeFact["Type"]>
  }
  readonly success: Success["Type"]
}): ActionSuccessFactBatch => {
  const mapped = options.outcomeFacts.map(options.success)
  if (!Array.isArray(mapped)) {
    throw new Error(
      "Action outcome-fact mappers must return an ordered fact array.",
    )
  }
  const facts = mapped.map((fact): ActionSuccessFactRecord => {
    const encoded = Schema.encodeSync(options.outcomeFacts.codec)(fact, {
      onExcessProperty: "error",
    })
    const decoded = Schema.decodeUnknownSync(options.outcomeFacts.codec)(
      encoded,
      { onExcessProperty: "error" },
    )
    return Object.freeze({ encoded, decoded })
  })
  return new ActionSuccessFactBatch(ActionSuccessFactBatchMint, {
    actionId: options.actionId,
    facts,
  })
}

export interface ResourceRefreshPort {
  readonly admit: (batch: ActionSuccessFactBatch) => Effect.Effect<void>
}

const promoteToDefectCause = <E>(cause: Cause.Cause<E>): Cause.Cause<never> =>
  // SAFETY: Schema decoding defects preserve the Cause structure while leaving no recoverable typed failure at this consumer boundary.
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- A non-parse consumer decoding Cause leaves the typed channel as a framework defect without changing its structure.
  cause as Cause.Cause<never>

export const matchConsumerFact = (
  consumer: ContextFreeCodec,
  encodedFact: ActionSuccessFactRecord["encoded"],
): Effect.Effect<"match" | "no-match"> =>
  Effect.suspend(() => {
    const exit = Schema.decodeUnknownExit(consumer)(encodedFact, {
      onExcessProperty: "error",
    })
    if (Exit.isSuccess(exit)) return Effect.succeed("match" as const)
    const reasons = exit.cause.reasons
    const ordinaryParseFailure =
      reasons.length > 0 &&
      reasons.every(
        (reason) =>
          Cause.isFailReason(reason) && Schema.isSchemaError(reason.error),
      )
    return ordinaryParseFailure
      ? Effect.succeed("no-match" as const)
      : Effect.failCause(promoteToDefectCause(exit.cause))
  })
