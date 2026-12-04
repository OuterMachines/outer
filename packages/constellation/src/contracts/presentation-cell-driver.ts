import type { GatewayRecord } from "@outer/gate/contracts/common"
import type {
  PresentationActionDeclaration,
  PresentationActionEnvelope,
} from "@outer/gate/contracts/presentation-action"
import type { PresentationCellChannelFrame } from "@outer/services/presentation-cell"
import { Effect } from "effect"

interface PresentationCellDriverHostBindingOperations {
  readonly frameIngress: {
    readonly install: Effect.Effect<void>
    readonly take: Effect.Effect<PresentationCellChannelFrame>
    readonly publish: (
      frame: PresentationCellChannelFrame,
    ) => Effect.Effect<void>
  }
  readonly frameEgress: {
    readonly take: Effect.Effect<PresentationCellChannelFrame>
    readonly publish: (
      frame: PresentationCellChannelFrame,
    ) => Effect.Effect<void>
  }
  readonly actionEnvelopeIngress: {
    readonly install: Effect.Effect<void>
    readonly take: Effect.Effect<PresentationActionEnvelope>
    readonly decodeInput: (
      declaration: PresentationActionDeclaration,
      input: GatewayRecord,
    ) => Effect.Effect<GatewayRecord>
    readonly publish: (
      envelope: PresentationActionEnvelope,
    ) => Effect.Effect<void>
  }
  readonly terminal: {
    readonly await: Effect.Effect<void>
    readonly release: Effect.Effect<void>
  }
}

interface PresentationCellDriverHostBindingRecord {
  phase: "fresh" | "active" | "released"
  readonly operations: PresentationCellDriverHostBindingOperations
}

const bindingRecords = new WeakMap<
  PresentationCellDriverHostBinding,
  PresentationCellDriverHostBindingRecord
>()

const freezeOperations = (
  operations: PresentationCellDriverHostBindingOperations,
): PresentationCellDriverHostBindingOperations =>
  Object.freeze({
    frameIngress: Object.freeze({ ...operations.frameIngress }),
    frameEgress: Object.freeze({ ...operations.frameEgress }),
    actionEnvelopeIngress: Object.freeze({
      ...operations.actionEnvelopeIngress,
    }),
    terminal: Object.freeze({ ...operations.terminal }),
  })

export class PresentationCellDriverHostBinding {
  static make(
    operations: PresentationCellDriverHostBindingOperations,
  ): PresentationCellDriverHostBinding {
    const binding = new PresentationCellDriverHostBinding()
    bindingRecords.set(binding, {
      phase: "fresh",
      operations: freezeOperations(operations),
    })
    return Object.freeze(binding)
  }

  private constructor() {}
}

export const claimPresentationCellDriverHostBinding = (
  binding: PresentationCellDriverHostBinding,
): PresentationCellDriverHostBindingOperations => {
  const record = bindingRecords.get(binding)
  if (record === undefined || record.phase !== "fresh") {
    throw new TypeError(
      "Presentation Cell driver requires one fresh genuine Host binding.",
    )
  }
  record.phase = "active"
  return record.operations
}

export const releasePresentationCellDriverHostBinding = (
  binding: PresentationCellDriverHostBinding,
): Effect.Effect<void> => {
  const record = bindingRecords.get(binding)
  if (record === undefined || record.phase === "fresh") {
    return Effect.die(
      new TypeError(
        "Presentation Cell driver cannot release an unclaimed Host binding.",
      ),
    )
  }
  if (record.phase === "released") return Effect.void
  record.phase = "released"
  return record.operations.terminal.release
}
