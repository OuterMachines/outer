import type {
  LeadComputerSyncCatchingUp,
  LeadComputerSyncFault,
} from "@outer/gate/contracts/lead-connection"

const tasksOf = (count: number) => `${count} ${count === 1 ? "Task" : "Tasks"}`

const faultSentence = (fault: LeadComputerSyncFault) => {
  switch (fault.kind) {
    case "task_sync_stalled":
      return `Sync stuck on ${tasksOf(fault.taskCount)}`
    case "task_checkpoint_mismatch":
      return undefined
    default:
      return fault satisfies never
  }
}

export const computerSyncFaultSentence = (
  faults: ReadonlyArray<LeadComputerSyncFault> | undefined,
) => {
  if (faults === undefined || faults.length === 0) return undefined
  const sentences = faults
    .map(faultSentence)
    .filter((sentence): sentence is string => sentence !== undefined)
  return sentences.length === 0 ? undefined : sentences.join(" · ")
}

export const computerSyncCatchingUpSentence = (
  catchingUp: LeadComputerSyncCatchingUp | undefined,
) =>
  catchingUp === undefined
    ? undefined
    : `Catching up on ${tasksOf(catchingUp.taskCount)}`
