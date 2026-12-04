import type { TaskId } from "@outer/gate/contracts/task"
import { TaskIdSchema } from "@outer/gate/contracts/task"
import { Effect, Schema } from "effect"

const utf8Encoder = new TextEncoder()

function compareTaskIds(left: TaskId, right: TaskId) {
  const leftBytes = utf8Encoder.encode(left)
  const rightBytes = utf8Encoder.encode(right)
  const sharedLength = Math.min(leftBytes.length, rightBytes.length)
  for (let index = 0; index < sharedLength; index += 1) {
    const leftByte = leftBytes[index]
    const rightByte = rightBytes[index]
    if (leftByte === undefined || rightByte === undefined) break
    const difference = leftByte - rightByte
    if (difference !== 0) return difference
  }
  return leftBytes.length - rightBytes.length
}

const decodeTaskIds = Schema.decodeUnknownEffect(
  Schema.Array(TaskIdSchema).check(Schema.isMinLength(1)),
)

export function canonicalTaskLeaseSet(taskIds: ReadonlyArray<string>) {
  return Effect.map(decodeTaskIds(taskIds), (decodedTaskIds) =>
    [...new Set(decodedTaskIds)].sort(compareTaskIds),
  )
}
