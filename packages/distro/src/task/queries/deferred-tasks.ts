import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { LeadTaskHolderSchema } from "@outer/gate/contracts/lead"
import type { DeferredTaskSummary } from "@outer/gate/contracts/task"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, desc, eq, inArray, sql } from "drizzle-orm"
import { Array as Arr, Effect, Option, Schema } from "effect"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import {
  consistentRead,
  tableReadFamily,
} from "#outer/database/table-read-cache"
import {
  outerLeadFeed,
  outerLeadObjects,
  outerLeadTaskHeads,
} from "#outer/lead/lead-schema"
import { taskProgressFor } from "#outer/lead/task-heads"
import { spacesStoodIn } from "#outer/spaces/space-standing"

export type DeferredTasksRead = {
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly spaceId?: string
  readonly rootId?: string
}

const decodeHolder = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadTaskHolderSchema),
)

const cached = tableReadFamily<ReadonlyArray<DeferredTaskSummary>>(32)

export function listDeferredTasks(
  database: SqliteGatewayDatabaseService,
  input: DeferredTasksRead,
) {
  if (input.ownerPrincipal.kind !== "context_identity")
    return Effect.succeed([])
  const viewer = input.ownerPrincipal.contextIdentityId
  return cached(database).read(
    JSON.stringify([viewer, input.spaceId, input.rootId]),
    "",
    Effect.gen(function* () {
      const heads = outerLeadTaskHeads
      if (
        !(yield* database.db
          .select({ task: heads.task })
          .from(heads)
          .limit(1)
          .get())
      )
        return []
      const spaces = yield* spacesStoodIn(database, viewer)
      if (input.spaceId !== undefined && !spaces.has(input.spaceId)) return []
      const candidates = yield* database.db
        .select({
          owner: heads.owner,
          headArrived: sql<number>`exists (select 1 from ${outerLeadFeed} where ${outerLeadFeed.owner} = ${heads.owner} and ${outerLeadFeed.revision} = ${heads.head} and ${outerLeadFeed.task} = ${heads.task})`,
          taskId: heads.task,
          rootId: heads.rootId,
          spaceId: heads.space,
          snapshotHead: heads.head,
          head: sql<number>`max(${heads.head}, coalesce((select max(${outerLeadFeed.revision}) from ${outerLeadFeed} where ${outerLeadFeed.owner}=${heads.owner} and ${outerLeadFeed.task}=${heads.task}), 0))`,
          holderUpdate: outerLeadObjects.valueJson,
          settled: heads.settled,
          stateKnown: heads.stateKnown,
          outcome: heads.outcome,
          holder: heads.holder,
        })
        .from(heads)
        .leftJoin(
          outerLeadObjects,
          and(
            eq(outerLeadObjects.owner, heads.owner),
            eq(
              outerLeadObjects.key,
              sql`'task/' || ${heads.task} || '/holder'`,
            ),
            sql`${outerLeadObjects.revision} > ${heads.cutRevision}`,
          ),
        )
        .innerJoin(
          outerUserSpaces,
          and(
            eq(outerUserSpaces.id, heads.space),
            eq(outerUserSpaces.ownerPrincipalId, heads.owner),
          ),
        )
        .where(
          and(
            input.spaceId === undefined
              ? inArray(outerUserSpaces.id, [...spaces])
              : eq(outerUserSpaces.id, input.spaceId),
            input.rootId === undefined
              ? undefined
              : eq(heads.rootId, input.rootId),
          ),
        )
        .orderBy(desc(heads.head), heads.task)
        .all()
      const filled = new Set<string>()
      for (const [owner, rows] of Object.entries(
        Arr.groupBy(
          candidates.filter((row) => row.headArrived === 1),
          (row) => row.owner,
        ),
      )) {
        for (let offset = 0; offset < rows.length; offset += 256) {
          const page = rows.slice(offset, offset + 256)
          const progress = yield* taskProgressFor(
            database,
            owner,
            page.map((row) => row.taskId),
          )
          for (const row of progress)
            if (row.takenThrough >= row.head) filled.add(row.task)
        }
      }
      return candidates.flatMap(
        ({
          owner: _owner,
          headArrived: _headArrived,
          rootId,
          spaceId,
          stateKnown,
          settled,
          snapshotHead,
          holderUpdate,
          ...row
        }): readonly DeferredTaskSummary[] =>
          rootId === null || spaceId === null || filled.has(row.taskId)
            ? []
            : [
                {
                  ...row,
                  rootId,
                  spaceId,
                  holder:
                    holderUpdate === null
                      ? row.holder
                      : Option.getOrNull(
                          Option.map(
                            decodeHolder(holderUpdate),
                            (value) => value.computer,
                          ),
                        ),
                  outcome:
                    stateKnown && snapshotHead === row.head
                      ? row.outcome
                      : null,
                  state:
                    stateKnown && snapshotHead === row.head
                      ? settled
                        ? "settled"
                        : "open"
                      : "unknown",
                },
              ],
      )
    }).pipe((read) => consistentRead(read, database)),
  )
}
