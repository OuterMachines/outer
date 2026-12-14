import type { TaskView } from "@outer/gate/contracts/task"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/sqlite-core"
import { Effect, Option } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import type { TaskQueryService } from "#outer/task/queries/service"

function runsInWorkspaceOf(
  task: Pick<TaskView, "place">,
  parentTaskId: string,
) {
  return task.place?.parentWorkspace === parentTaskId
}

function workspaceChildRows(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly parentTaskId: string
  readonly open: boolean
}) {
  const parent = alias(taskRows, "parent")
  return input.database.db
    .select({ taskId: taskRows.taskId })
    .from(taskRows)
    .where(
      and(
        eq(
          taskRows.rootId,
          input.database.db
            .select({ rootId: parent.rootId })
            .from(parent)
            .where(eq(parent.taskId, input.parentTaskId)),
        ),
        input.open ? sql`${taskRows.settlementJson} IS NULL` : undefined,
        eq(
          sql`json_extract(${taskRows.definitionJson}, '$.place.parentWorkspace')`,
          input.parentTaskId,
        ),
      ),
    )
    .orderBy(taskRows.taskId)
    .all()
    .pipe(Effect.map((rows) => rows.map((row) => row.taskId)))
}

function openWorkspaceChildIds(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly parentTaskId: string
}) {
  return workspaceChildRows({ ...input, open: true })
}

export function workspaceChildIds(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly parentTaskId: string
}) {
  return workspaceChildRows({ ...input, open: false })
}

function workspaceChildrenAmong<E, R, E2, R2>(input: {
  readonly open: Effect.Effect<ReadonlyArray<string>, E, R>
  readonly getTask: (
    taskId: string,
  ) => Effect.Effect<Option.Option<TaskView>, E2, R2>
  readonly parentTaskId: string
}) {
  return Effect.gen(function* () {
    const children = yield* Effect.forEach(yield* input.open, input.getTask)
    return children.flatMap((child) =>
      Option.isSome(child) && runsInWorkspaceOf(child.value, input.parentTaskId)
        ? [child.value]
        : [],
    )
  })
}

export function openWorkspaceChildren(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly tasks: Pick<typeof TaskQueryService.Service, "getTask">
  readonly parentTaskId: string
}) {
  return workspaceChildrenAmong({
    open: openWorkspaceChildIds(input),
    getTask: input.tasks.getTask,
    parentTaskId: input.parentTaskId,
  })
}

type NoticedChild = Pick<TaskView, "taskId" | "title" | "status">

function childLine(entry: {
  readonly child: NoticedChild
  readonly wakes: boolean
}) {
  const child = entry.child
  return `- Task ${child.taskId} [${child.status}]${child.title === undefined ? "" : ` ${child.title}`}${entry.wakes ? "; it wakes you with its result when it ends" : "; it does not wake you when it ends (read_task reads its result)"}`
}

export function workspaceChildrenNotice(
  children: ReadonlyArray<{
    readonly child: NoticedChild
    readonly elsewhere: string | null
    readonly wakes: boolean
  }>,
) {
  const here = children.filter((entry) => entry.elsewhere === null)
  const away = [
    ...new Set(children.flatMap((entry) => entry.elsewhere ?? [])),
  ].map((computer) => ({
    computer,
    children: children.filter((entry) => entry.elsewhere === computer),
  }))
  return [
    ...(here.length === 0
      ? []
      : [
          "Still running in your working copy (its edits appear in your working copy as it works and land with you):",
          ...here.map(childLine),
        ]),
    ...away.flatMap((group) => [
      `Still running in your working copy on ${group.computer}, where you ran before (its edits are in your working copy there, not in your working copy here; tools.files.task action merge merges them there):`,
      ...group.children.map(childLine),
    ]),
  ].join("\n")
}
