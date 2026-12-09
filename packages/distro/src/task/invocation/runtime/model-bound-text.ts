import type {
  RunnerExecutorOpen,
  RunnerExecutorTurnInput,
  RunnerHarnessRebuild,
} from "@outer/invocation-runtime-protocol"
import type { Types } from "effect"
import { redactCredentialTextForModel } from "@outer/utils/credential-text"

function rebuildForModel(rebuild: RunnerHarnessRebuild): RunnerHarnessRebuild {
  const masked: Types.Mutable<RunnerHarnessRebuild> = {
    ...rebuild,
    text: redactCredentialTextForModel(rebuild.text),
  }
  if (rebuild.missed !== undefined)
    masked.missed = redactCredentialTextForModel(rebuild.missed)
  return masked
}

export function turnInputForModel(
  input: RunnerExecutorTurnInput,
): RunnerExecutorTurnInput {
  const masked: Types.Mutable<RunnerExecutorTurnInput> = {
    ...input,
    text: redactCredentialTextForModel(input.text),
  }
  if (input.textIfUntaken !== undefined)
    masked.textIfUntaken = redactCredentialTextForModel(input.textIfUntaken)
  if (input.textIfHeld !== undefined)
    masked.textIfHeld = redactCredentialTextForModel(input.textIfHeld)
  if (input.rebuildContext !== undefined)
    masked.rebuildContext = rebuildForModel(input.rebuildContext)
  return masked
}

export function openStartForModel(
  start: NonNullable<RunnerExecutorOpen["start"]>,
): NonNullable<RunnerExecutorOpen["start"]> {
  return start.rebuildContext === undefined
    ? start
    : { ...start, rebuildContext: rebuildForModel(start.rebuildContext) }
}
