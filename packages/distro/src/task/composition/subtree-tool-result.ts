import { SpaceSubtreeCommandReceiptSchema } from "@outer/gate/contracts/space-subtree-command"
import { Effect, Schema } from "effect"
import type { SpaceSubtreeCommandOutcome } from "#outer/spaces/subtree/commands"

export function subtreeCommandOutput(outcome: SpaceSubtreeCommandOutcome) {
  return Schema.encodeEffect(SpaceSubtreeCommandReceiptSchema)(
    outcome.receipt,
  ).pipe(
    Effect.map((receipt) => ({
      summary:
        outcome.receipt.created.length === 0
          ? `Committed ${outcome.receipt.command} command ${outcome.receipt.commandId}.`
          : `Created, with any Tasks nested under them: ${outcome.receipt.created.map((entry) => (entry.key === null ? entry.taskId : `${entry.key} (${entry.taskId})`)).join(", ")}.`,
      evidenceRefs: [],
      output: receipt,
    })),
  )
}
