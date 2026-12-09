import type { ComputerTurnTaken } from "@outer/gate/contracts/computer-setup"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"

const SEEN_TURNS_KEPT = 20_000

const seenTurns = new WeakMap<object, Map<string, ComputerTurnTaken>>()

const seenTurnsOn = (database: SqliteGatewayDatabaseService) => {
  const held = seenTurns.get(database.db)
  if (held !== undefined) return held
  const made = new Map<string, ComputerTurnTaken>()
  seenTurns.set(database.db, made)
  return made
}

const seenKey = (taskId: string, turnId: string) =>
  JSON.stringify([taskId, turnId])

export function seenTurnsKnown(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly tasks: ReadonlyArray<string>
  readonly turnIds: ReadonlyArray<string>
  readonly running: ReadonlySet<string>
}) {
  const known = seenTurnsOn(input.database)
  const found: Array<ComputerTurnTaken> = []
  for (const taskId of input.tasks)
    for (const turnId of input.turnIds) {
      const taken = known.get(seenKey(taskId, turnId))
      if (
        taken !== undefined &&
        taken.attemptId !== null &&
        input.running.has(taken.attemptId)
      )
        found.push(taken)
    }
  return found
}

export function seenTurnAt(
  database: SqliteGatewayDatabaseService,
  turn: {
    readonly taskId: string
    readonly turnId: string
    readonly attemptId: string
  },
) {
  const taken = seenTurnsOn(database).get(seenKey(turn.taskId, turn.turnId))
  return taken?.attemptId === turn.attemptId
    ? (taken.at ?? undefined)
    : undefined
}

export function rememberSeenTurns(
  database: SqliteGatewayDatabaseService,
  turns: ReadonlyArray<ComputerTurnTaken>,
) {
  const known = seenTurnsOn(database)
  for (const turn of turns) {
    known.delete(seenKey(turn.taskId, turn.turnId))
    known.set(seenKey(turn.taskId, turn.turnId), turn)
  }
  for (const key of known.keys()) {
    if (known.size <= SEEN_TURNS_KEPT) break
    known.delete(key)
  }
}
