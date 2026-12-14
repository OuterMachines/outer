import { cpus, loadavg, totalmem } from "node:os"
import type { ExecutionSurfaceOffer } from "@outer/gate/contracts"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  and,
  eq,
  gt,
  isNotNull,
  isNull,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm"
import { Effect } from "effect"
import { outerExecutionSurfaceReservations as reservations } from "#outer/database/execution-host-schema"
import { executionAttempts } from "#outer/execution-core/schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { observeAvailableMemoryBytes } from "#outer/execution-host/local-execution-surface-observation"
import type { spaceVmSizeAttemptCapacity } from "#outer/execution-host/space-vm-size"
import { TASK_GRAPH_CHILD_CREATOR } from "#outer/task/persistence/repository"

export function activeAgentChildren(database: SqliteGatewayDatabaseService) {
  return database.db
    .select({
      taskId: taskRows.taskId,
    })
    .from(taskRows)
    .where(
      and(
        isNotNull(taskRows.parentId),
        isNull(taskRows.settlementJson),
        or(
          eq(taskRows.status, "running"),
          and(
            eq(taskRows.status, "waiting"),
            notExists(
              database.db
                .select({ taskId: executionAttempts.taskId })
                .from(executionAttempts)
                .where(eq(executionAttempts.taskId, taskRows.taskId)),
            ),
          ),
        ),
        sql`json_extract(${taskRows.definitionJson}, '$.origin.source') = ${TASK_GRAPH_CHILD_CREATOR}`,
        sql`json_extract(${taskRows.definitionJson}, '$.origin.metadata.agentPlacement') = 'auto'`,
      ),
    )
    .all()
}

export function agentChildCapacity(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly computerId: string
  readonly holdsHere: (id: string) => boolean
  readonly at: string
}) {
  return Effect.gen(function* () {
    const task = sql<string>`json_extract(${reservations.requestJson}, '$.binding.operationRef.taskId')`
    const held = yield* input.database.db
      .select({
        taskId: task,
        slots: reservations.concurrentAttempts,
        memory: reservations.memoryBytes,
        cpu: reservations.cpuMillis,
      })
      .from(reservations)
      .where(
        and(
          eq(reservations.targetComputerId, input.computerId),
          eq(reservations.status, "active"),
          gt(reservations.expiresAt, input.at),
          ne(task, input.taskId),
        ),
      )
      .all()
    const charged = new Set(held.map((row) => row.taskId))
    const active = (yield* activeAgentChildren(input.database)).filter(
      (row) => row.taskId !== input.taskId && input.holdsHere(row.taskId),
    )
    const pending = active.filter((row) => !charged.has(row.taskId)).length
    const slots = held.reduce((sum, row) => sum + row.slots, 0)
    const memory = held.reduce((sum, row) => sum + row.memory, 0)
    const cpu = held.reduce((sum, row) => sum + row.cpu, 0)
    const total = totalmem()
    const available = yield* observeAvailableMemoryBytes(total)
    const cores = cpus().length
    const load = loadavg()[0] ?? 0
    return (
      offer: ExecutionSurfaceOffer,
      sized: ReturnType<typeof spaceVmSizeAttemptCapacity>,
    ) => {
      const { attempts, attemptSize } = offer.capacity
      const needed = sized?.slots ?? 1
      const nextCpu = sized?.cpuMillis ?? attemptSize.cpuMillis
      const nextRam = sized?.memoryBytes ?? attemptSize.memoryBytes
      const cpuLeft = cores * 1000 - cpu - pending * nextCpu
      const ramLeft = Math.min(available, total - memory) - pending * nextRam
      const room =
        attempts === null
          ? active.length === 0
            ? needed
            : 0
          : attempts - slots - pending * needed
      if (room < needed || cpuLeft < nextCpu || ramLeft < nextRam) return null
      const pressure = Math.round(
        1000 *
          (Math.max(load, (cores * 1000 - cpuLeft) / 1000) / cores +
            (total - ramLeft) / total +
            (slots + pending) / (attempts ?? cores)),
      )
      return { pressure, room }
    }
  })
}
