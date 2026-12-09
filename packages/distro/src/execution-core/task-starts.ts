import { Clock, Effect } from "effect"

const TASK_START_QUIET_MS = 5_000
const TASK_START_LOOK_EVERY = "50 millis"

const taskStarts = { lastBeganAt: Number.NEGATIVE_INFINITY }

export const taskStartBegan = Clock.currentTimeMillis.pipe(
  Effect.map((now) => {
    taskStarts.lastBeganAt = now
  }),
)

export const untilNoTaskStarting = Effect.gen(function* () {
  while (
    (yield* Clock.currentTimeMillis) - taskStarts.lastBeganAt <
    TASK_START_QUIET_MS
  )
    yield* Effect.sleep(TASK_START_LOOK_EVERY)
})
