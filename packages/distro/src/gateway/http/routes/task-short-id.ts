import { spaceIdOrMain } from "#outer/spaces/designations"
import type { HttpServerRequest } from "effect/http"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Effect, Option } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { rootRowWhere } from "#outer/roots/root-space"
import { jsonResponse } from "#outer/gateway/http/responses"
import type { GatewayHttpServerOptions } from "#outer/gateway/http/types"
import { resolveSharedSpaceTaskReadability } from "#outer/roots/shared-space-visibility"
import {
  makeTaskShortIds,
  type TaskShortIdAmbiguous,
  type TaskShortIdCandidate,
  TaskShortIdUnreadable,
} from "#outer/task/short-id"
import * as NodeCrypto from "@outer/utils/node-crypto"

type RouteNamedTask =
  | { readonly kind: "named"; readonly id: string }
  | { readonly kind: "ambiguous"; readonly ambiguity: TaskShortIdAmbiguous }
  | {
      readonly kind: "not_root"
      readonly shortId?: string
      readonly taskId: string
      readonly rootId: string
    }

type NamedTaskPlace = Pick<
  TaskShortIdCandidate,
  "taskId" | "rootId" | "spaceId"
>

export function routeSpaceIds(input: {
  readonly spaceSlug: string | null
  readonly personId: string
}) {
  return spaceIdOrMain(input.personId, input.spaceSlug).pipe(
    Effect.map((spaceId) => [spaceId]),
    Effect.catchTag("SpaceDesignationRefused", () =>
      Effect.succeed<ReadonlyArray<string>>([]),
    ),
  )
}

export function viewerReadsCandidate(viewer: OwnerPrincipalRef) {
  return (candidate: NamedTaskPlace) =>
    resolveSharedSpaceTaskReadability({
      rootId: candidate.rootId,
      viewer,
    }).pipe(
      Effect.map(Option.isSome),
      Effect.mapError(
        (cause) =>
          new TaskShortIdUnreadable({
            message: "A short id candidate's visibility is unreadable.",
            cause,
          }),
      ),
    )
}

export function routeNamedTask<R, SE, SR>(input: {
  readonly named: "task" | "root"
  readonly text: string
  readonly spaceIds: Effect.Effect<ReadonlyArray<string>, SE, SR>
  readonly readable: (
    candidate: NamedTaskPlace,
  ) => Effect.Effect<boolean, TaskShortIdUnreadable, R>
}) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const exact = yield* db
      .select({
        taskId: taskRows.taskId,
        rootId: taskRows.rootId,
        spaceId: taskRows.spaceId,
      })
      .from(taskRows)
      .where(eq(taskRows.taskId, input.text))
      .get()
    if (
      exact !== undefined &&
      (input.named === "task" || exact.rootId === exact.taskId)
    )
      return { kind: "named", id: input.text } satisfies RouteNamedTask
    if (exact !== undefined)
      return (yield* input.readable(exact))
        ? ({
            kind: "not_root",
            taskId: exact.taskId,
            rootId: exact.rootId,
          } satisfies RouteNamedTask)
        : ({ kind: "named", id: input.text } satisfies RouteNamedTask)
    const spaceIds = yield* input.spaceIds
    if (spaceIds.length === 0)
      return { kind: "named", id: input.text } satisfies RouteNamedTask
    const shortIds = yield* makeTaskShortIds.pipe(
      Effect.provide(NodeCrypto.layer),
    )
    const context = yield* Effect.context<R>()
    const resolved = yield* shortIds
      .resolve({
        spaceIds,
        text: input.text,
        readable: (candidate) =>
          input.readable(candidate).pipe(Effect.provideContext(context)),
      })
      .pipe(
        Effect.map(Option.map((candidate) => candidate.taskId)),
        Effect.catchTag("TaskShortIdAmbiguous", (ambiguity) =>
          Effect.succeed({ kind: "ambiguous", ambiguity } as const),
        ),
      )
    if (!Option.isOption(resolved)) return resolved satisfies RouteNamedTask
    if (Option.isNone(resolved))
      return { kind: "named", id: input.text } satisfies RouteNamedTask
    if (input.named === "root") {
      const root = yield* db
        .select({ id: taskRows.rootId })
        .from(taskRows)
        .where(rootRowWhere(resolved.value))
        .get()
      const named = yield* db
        .select({ rootId: taskRows.rootId })
        .from(taskRows)
        .where(eq(taskRows.taskId, resolved.value))
        .get()
      if (root === undefined && named !== undefined)
        return {
          kind: "not_root",
          shortId: input.text,
          taskId: resolved.value,
          rootId: named.rootId,
        } satisfies RouteNamedTask
    }
    return { kind: "named", id: resolved.value } satisfies RouteNamedTask
  })
}

export function namedTaskRefusalResponse(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  named: Exclude<RouteNamedTask, { readonly kind: "named" }>,
) {
  if (named.kind === "ambiguous")
    return ambiguousShortIdResponse(request, options, named.ambiguity)
  return jsonResponse(
    request,
    options,
    {
      _tag: "OuterBadRequestError",
      name: "OuterBadRequestError",
      data: {
        message: `${
          named.shortId === undefined
            ? `Task ${named.taskId} is not a root Task.`
            : `Short id ${named.shortId} names Task ${named.taskId}, which is not a root Task.`
        } This operation reads or commands a whole Task tree, so it takes the tree's root, ${named.rootId}. To read this one Task, use task.get or task.transcript, or the read_task tool.`,
        code: "not_root",
        reason: "not_root",
        ...(named.shortId === undefined ? {} : { shortId: named.shortId }),
        taskId: named.taskId,
        rootId: named.rootId,
      },
    },
    400,
  )
}

export function treeCommandRefusalResponse(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  refused: {
    readonly taskId: string
    readonly rootId: string
    readonly kind: string
  },
) {
  return jsonResponse(
    request,
    options,
    {
      _tag: "OuterBadRequestError",
      name: "OuterBadRequestError",
      data: {
        message: `Task ${refused.taskId} is not a root Task. A ${refused.kind} command acts on the whole Task tree, so send it to the tree's root, ${refused.rootId}.`,
        code: "not_root",
        reason: "not_root",
        taskId: refused.taskId,
        rootId: refused.rootId,
      },
    },
    400,
  )
}

function ambiguousShortIdResponse(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  ambiguity: TaskShortIdAmbiguous,
) {
  return jsonResponse(
    request,
    options,
    {
      _tag: "OuterBadRequestError",
      name: "OuterBadRequestError",
      data: {
        message: ambiguity.message,
        reason: "ambiguous_short_id",
        shortId: ambiguity.shortId,
        candidates: ambiguity.candidates.map((candidate) =>
          candidate.title === undefined
            ? { taskId: candidate.taskId, shortId: candidate.shortId }
            : {
                taskId: candidate.taskId,
                shortId: candidate.shortId,
                title: candidate.title,
              },
        ),
      },
    },
    400,
  )
}
