import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"

export type WriteClock = {
  generation: number
  readonly writtenAt: Map<string, number>
  readonly clients: WeakSet<object>
}

const clocks = new Map<string, WriteClock>()

export function writeClockOf(
  database: Pick<
    SqliteGatewayDatabaseService,
    "path" | "client" | "onWritesAhead" | "onCommittedWrites"
  >,
) {
  const clock = clocks.get(database.path) ?? {
    generation: 0,
    writtenAt: new Map<string, number>(),
    clients: new WeakSet<object>(),
  }
  clocks.set(database.path, clock)
  if (!clock.clients.has(database.client)) {
    clock.clients.add(database.client)
    const tick = (tables: ReadonlySet<string>) => {
      clock.generation += 1
      for (const table of tables) clock.writtenAt.set(table, clock.generation)
    }
    database.onWritesAhead(tick)
    database.onCommittedWrites(tick)
  }
  return clock
}
