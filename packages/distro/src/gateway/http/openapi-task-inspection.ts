import { TaskInspectionFrameSchema } from "@outer/gate/contracts/task-inspection"

const taskParameter = {
  name: "taskId",
  in: "path",
  required: true,
  schema: { type: "string" },
}
const attemptParameter = {
  name: "attemptId",
  in: "query",
  schema: { type: "string" },
}

const inspectionError = {
  "application/json": {
    schema: {
      type: "object",
      properties: { error: { type: "string" } },
      required: ["error"],
      additionalProperties: false,
    },
  },
}

function inspectionPath(
  operationId: string,
  component: string,
  parameters: ReadonlyArray<object>,
  watch = false,
) {
  return {
    get: {
      operationId,
      tags: ["task inspection"],
      description:
        "Read existing Task state with owner authority or an existing delegated Task credential. Does not issue credentials, exchange sessions, or persist usage, receipts, or observer state.",
      parameters: [taskParameter, ...parameters],
      responses: {
        "200": {
          description: watch
            ? "Existing Task events; independent initial read; coalescing and loss are possible. Protected Attempt clients use explicit snapshot polling."
            : "Bounded authorized observation.",
          content: {
            [watch ? "text/event-stream" : "application/json"]: {
              schema: { $ref: `#/components/schemas/${component}` },
            },
          },
        },
        "400": { description: "Invalid selection.", content: inspectionError },
        "401": {
          description:
            "An active owner credential or existing delegated Task authority is required.",
          content: inspectionError,
        },
        "404": {
          description: "Not available to this reader.",
          content: inspectionError,
        },
        "413": {
          description: "Observation exceeds its byte limit.",
          content: inspectionError,
        },
        "503": {
          description: "Observation source is unavailable.",
          content: inspectionError,
        },
      },
    },
  }
}

export const taskInspectionOpenApiSchemas = {
  TaskInspectionFrame: TaskInspectionFrameSchema,
}
export const taskInspectionOpenApiPaths = {
  "/gateway/v1/internal/tasks/{taskId}/inspection/artifacts/{contentAddress}":
    inspectionPath("task.inspection.artifact", "TaskInspectionArtifact", [
      {
        name: "contentAddress",
        in: "path",
        required: true,
        schema: { type: "string" },
      },
    ]),
  "/gateway/v1/internal/tasks/{taskId}/inspection": inspectionPath(
    "task.inspection.get",
    "TaskInspection",
    [attemptParameter],
  ),
  "/gateway/v1/internal/tasks/{taskId}/inspection/history": inspectionPath(
    "task.inspection.history",
    "TaskInspectionHistory",
    [
      {
        name: "limit",
        in: "query",
        schema: { type: "integer", minimum: 1, maximum: 500, default: 100 },
      },
      {
        name: "cursor",
        in: "query",
        schema: { type: "string", maxLength: 4096 },
      },
    ],
  ),
  "/gateway/v1/internal/tasks/{taskId}/inspection/entries/{entryId}":
    inspectionPath("task.inspection.entry", "TaskInspectionEntry", [
      {
        name: "entryId",
        in: "path",
        required: true,
        schema: { type: "string" },
      },
    ]),
  "/gateway/v1/internal/tasks/{taskId}/inspection/watch": inspectionPath(
    "task.inspection.watch",
    "TaskInspectionFrame",
    [attemptParameter],
    true,
  ),
}
