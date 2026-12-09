import { Effect } from "effect"

const BYTES_BETWEEN_COLLECTIONS = 32 * 1024 * 1024

export function makeTransferCollector() {
  let transferred = 0
  return (bytes: number) =>
    Effect.sync(() => {
      transferred += bytes
      if (transferred < BYTES_BETWEEN_COLLECTIONS) return
      transferred = 0
      Bun.gc(false)
    })
}
