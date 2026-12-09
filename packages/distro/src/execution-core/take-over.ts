import { Effect } from "effect"
import type { AttemptRow } from "#outer/execution-core/ports"
import { crashAndWake, crashed } from "#outer/execution-core/crash"

function takenOverBecause(computer: string, removed: boolean) {
  return `This computer took the Task over because ${computer} ${removed ? "was removed from your computers" : "stopped answering"} while it ran this Attempt, so the Attempt cannot pick up where it left off. The changes this Task made in its copies of its folders on ${computer} that were not merged stay there: its copies here start from the folders' merged heads, so check the files it wrote or changed there before relying on them.`
}

function takenOverTold(computer: string, removed: boolean) {
  return `${takenOverBecause(computer, removed)} What it did after ${computer} last reached this computer is not known here.`
}

function restoredBecause(backupTakenAt: string | undefined) {
  const taken = backupTakenAt === undefined ? "" : ` taken at ${backupTakenAt}`
  return `This computer was restored from a backup${taken}, so the Attempt that was running when the backup was taken cannot pick up where it left off.`
}

function restoredTold(backupTakenAt: string | undefined) {
  return `${restoredBecause(backupTakenAt)} What the Task did after the backup was taken, the messages it sent and the files it changed included, is not known here: check before relying on it or doing it again.`
}

export function cutOffByTakeOver(
  attempt: AttemptRow,
  computer: string,
  wake: "carry_on" | "starts_again",
  restored: { readonly backupTakenAt: string | undefined } | undefined,
  removed: boolean,
) {
  const because =
    restored === undefined
      ? takenOverBecause(computer, removed)
      : restoredBecause(restored.backupTakenAt)
  const told =
    restored === undefined
      ? takenOverTold(computer, removed)
      : restoredTold(restored.backupTakenAt)
  return wake === "carry_on"
    ? crashAndWake(attempt, because, told)
    : crashed(attempt, because).pipe(Effect.asVoid)
}
