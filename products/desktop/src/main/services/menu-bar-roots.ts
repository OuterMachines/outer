import {
  TaskSnapshotSchema,
  TaskCommandSnapshotSchema,
  taskSnapshotTitle,
  taskSnapshotStatus,
  taskSnapshotUpdatedAt,
} from "@outer/gate/contracts/task-commands"
import {
  createOuterGatewayClient,
  requestOuterGatewayInternalJson,
} from "@outer/sdk/gate/client"
import { Effect, Schema } from "effect"
import { GatewayTaskListResponseSchema } from "@outer/gate/contracts/gateway-api-operation-schemas"
import { SpaceListResultSchema } from "@outer/gate/contracts/spaces"
import type { ServerStatus } from "@/shared/ipc/server-ipc"
import { activeServerAuthToken } from "@main/services/sign-in-token"

const gatewayEnvelope = <A extends Schema.Top>(schema: A) =>
  Schema.Union([
    schema,
    Schema.Struct({ data: schema }),
    Schema.Struct({ data: Schema.Struct({ data: schema }) }),
  ]).pipe(Schema.decodeUnknownEffect)

const MENU_BAR_TASKS_READ = 20

export type MenuBarRoot = {
  taskId: string
  spaceSlug: string
  title: string
  status: ReturnType<typeof taskSnapshotStatus>
  unread: boolean
  updatedAt: string
}

function projectMenuBarRoots(
  snapshots: readonly (typeof TaskSnapshotSchema.Type)[],
  spaces: readonly { readonly id: string; readonly slug: string }[],
): readonly MenuBarRoot[] {
  return [...snapshots]
    .filter(
      (snapshot) => !snapshot.viewer?.archived && !snapshot.viewer?.hidden,
    )
    .sort(
      (left, right) =>
        Date.parse(taskSnapshotUpdatedAt(right)) -
        Date.parse(taskSnapshotUpdatedAt(left)),
    )
    .flatMap((taskTree) => {
      const space = spaces.find(
        (candidate) => candidate.id === taskTree.root.spaceRef.spaceId,
      )
      return space === undefined
        ? []
        : [
            {
              taskId: taskTree.subject.taskId,
              spaceSlug: space.slug,
              title: taskSnapshotTitle(taskTree),
              status: taskSnapshotStatus(taskTree),
              unread: taskTree.viewer?.unread === true,
              updatedAt: taskSnapshotUpdatedAt(taskTree),
            },
          ]
    })
}

export function loadMenuBarRoots(
  status: ServerStatus,
  fetch?: typeof globalThis.fetch,
): Promise<readonly MenuBarRoot[]> {
  return Effect.runPromise(
    Effect.gen(function* () {
      const authToken = yield* activeServerAuthToken(status)
      if (!authToken) {
        return yield* Effect.fail(
          new Error("Sign in to the active server to view Tasks."),
        )
      }

      const client = createOuterGatewayClient({
        baseUrl: status.url,
        authToken,
        fetch,
      })
      const request = (path: string) =>
        Effect.tryPromise({
          try: (signal) =>
            requestOuterGatewayInternalJson({
              client,
              method: "GET",
              path,
              signal,
            }),
          catch: (cause) =>
            cause instanceof Error
              ? cause
              : new Error("Could not load Tasks for the menu bar.", { cause }),
        })
      const listed = yield* request("/gateway/v1/internal/tasks").pipe(
        Effect.flatMap(gatewayEnvelope(GatewayTaskListResponseSchema)),
        Effect.map((envelope) =>
          "task" in envelope
            ? envelope
            : "task" in envelope.data
              ? envelope.data
              : envelope.data.data,
        ),
      )
      const spaces = yield* request("/gateway/v1/internal/spaces").pipe(
        Effect.flatMap(gatewayEnvelope(SpaceListResultSchema)),
        Effect.map((envelope) =>
          "spaces" in envelope
            ? envelope
            : "spaces" in envelope.data
              ? envelope.data
              : envelope.data.data,
        ),
      )
      const conversations = new Set(
        listed.task.flatMap((task) =>
          task.standing === true && task.declaration?.default === true
            ? [task.taskId]
            : [],
        ),
      )
      const conversationTasks = listed.task
        .filter(
          (task) =>
            task.standing !== true &&
            (task.lineage ?? []).some(
              (edge) =>
                edge.relation === "parent" &&
                edge.taskRef.kind === "task" &&
                conversations.has(edge.taskRef.taskId),
            ),
        )
        .toSorted((left, right) =>
          right.updatedAt.localeCompare(left.updatedAt),
        )
        .slice(0, MENU_BAR_TASKS_READ)
      const snapshots = yield* Effect.forEach(
        conversationTasks,
        (task) =>
          request(
            `/gateway/v1/internal/tasks/${encodeURIComponent(task.taskId)}/snapshot`,
          ).pipe(
            Effect.flatMap(gatewayEnvelope(TaskCommandSnapshotSchema)),
            Effect.map((envelope) =>
              "snapshot" in envelope
                ? envelope.snapshot
                : "snapshot" in envelope.data
                  ? envelope.data.snapshot
                  : envelope.data.data.snapshot,
            ),
          ),
        { concurrency: 4 },
      )
      return projectMenuBarRoots(snapshots, spaces.spaces)
    }).pipe(Effect.timeout("5 seconds")),
  )
}
