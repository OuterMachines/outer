function componentRef(name: string) {
  return { $ref: `#/components/schemas/${name}` }
}

function jsonAnswer(name: string) {
  return {
    description: name,
    content: { "application/json": { schema: componentRef(name) } },
  }
}

function jsonBody(name: string, required: boolean) {
  return {
    required,
    content: { "application/json": { schema: componentRef(name) } },
  }
}

function pathParameter(name: string, description: string) {
  return {
    name,
    in: "path",
    required: true,
    description,
    schema: { type: "string" },
  }
}

function queryParameter(name: string, required: boolean, description: string) {
  return {
    name,
    in: "query",
    required,
    description,
    schema: { type: "string" },
  }
}

const taskParameter = pathParameter("taskId", "Task id or short id.")
const rootParameter = pathParameter(
  "taskId",
  "Id or short id of the root Task, or of any Task in its tree.",
)
const spaceSlugParameter = queryParameter(
  "spaceSlug",
  false,
  "The Space a short id is read in; its Main Space when absent.",
)
const evidenceTaskParameter = queryParameter(
  "taskId",
  true,
  "The Task whose Evidence is read.",
)

const answers = {
  "400": { description: "Bad request" },
  "401": { description: "Unauthorized" },
  "403": { description: "Forbidden" },
  "404": { description: "Not found" },
}

export const tasksOpenApiPaths = {
  "/gateway/v1/internal/tasks/views": {
    post: {
      tags: ["task"],
      operationId: "task.getMany",
      summary:
        "Read up to 100 Tasks' views at once, each as task.get answers it, naming the ones that cannot be read",
      requestBody: jsonBody("GatewayTaskViewsInput", true),
      responses: {
        "200": jsonAnswer("GatewayTaskViewsResponse"),
        ...answers,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/threads": {
    post: {
      tags: ["task"],
      operationId: "task.threads",
      summary:
        "Read the named threads hanging off a Task's thread, each with its reply count, as task.transcript lists them",
      parameters: [taskParameter],
      requestBody: jsonBody("GatewayTaskThreadsInput", true),
      responses: {
        "200": jsonAnswer("GatewayTaskThreadsResponse"),
        ...answers,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/tool-calls": {
    get: {
      tags: ["task"],
      operationId: "task.toolCalls",
      summary:
        "Read the tool calls a Task you author made, each with its Tools row, optionally for one Attempt",
      parameters: [
        taskParameter,
        spaceSlugParameter,
        queryParameter(
          "attemptId",
          false,
          "Only the calls of this Attempt of the Task.",
        ),
      ],
      responses: {
        "200": jsonAnswer("TaskToolCallRead"),
        ...answers,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/responses": {
    get: {
      tags: ["task"],
      operationId: "task.responses",
      summary:
        "Read the answers and summaries the Tasks of a Task tree recorded, newest first",
      parameters: [rootParameter, spaceSlugParameter],
      responses: {
        "200": jsonAnswer("GatewayTaskResponsesResponse"),
        ...answers,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/tasks": {
    get: {
      tags: ["task"],
      operationId: "task.listTree",
      summary:
        "Read the Tasks of a Task tree with its timeline, up to a limit, naming the Tasks the limit left out",
      parameters: [
        rootParameter,
        spaceSlugParameter,
        queryParameter(
          "limit",
          false,
          "How many Tasks to return, from 1 through 200; 50 when absent.",
        ),
      ],
      responses: {
        "200": jsonAnswer("GatewayTaskTreeListResponse"),
        ...answers,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/tasks/fork": {
    post: {
      tags: ["task"],
      operationId: "task.fork",
      summary:
        "Fork a Task of a Task tree into a new branch Task, carrying one of its outputs when one is named",
      parameters: [rootParameter, spaceSlugParameter],
      requestBody: jsonBody("GatewayTaskForkInput", true),
      responses: {
        "200": jsonAnswer("GatewayTaskForkResponse"),
        ...answers,
      },
    },
  },
  "/gateway/v1/internal/tasks/{taskId}/tasks/rewind": {
    post: {
      tags: ["task"],
      operationId: "task.rewind",
      summary:
        "Rewind a settled Task of a Task tree to one of its turns into a new Task",
      parameters: [rootParameter, spaceSlugParameter],
      requestBody: jsonBody("GatewayTaskRewindInput", true),
      responses: {
        "200": jsonAnswer("TaskRewindResult"),
        ...answers,
        "503": { description: "The rewind is unavailable now." },
      },
    },
  },
  "/gateway/v1/internal/evidence/records/{evidenceId}": {
    get: {
      tags: ["evidence"],
      operationId: "evidence.record",
      summary:
        "Read one Evidence record, or the conversation entry a journal:<entryId> id names, of a Task you can read",
      parameters: [
        pathParameter("evidenceId", "Evidence id, or journal:<entryId>."),
        queryParameter(
          "taskId",
          false,
          "The Task the record belongs to; required for a stored Evidence record.",
        ),
      ],
      responses: {
        "200": jsonAnswer("GatewayEvidenceRecordResponse"),
        ...answers,
      },
    },
  },
  "/gateway/v1/internal/evidence/artifacts": {
    get: {
      tags: ["evidence"],
      operationId: "evidence.artifacts",
      summary: "List the artifacts a Task's Attempts recorded",
      parameters: [evidenceTaskParameter],
      responses: {
        "200": jsonAnswer("GatewayEvidenceArtifactListResponse"),
        ...answers,
      },
    },
  },
  "/gateway/v1/internal/evidence/artifacts/{contentAddress}": {
    get: {
      tags: ["evidence"],
      operationId: "evidence.artifact",
      summary: "Read the listing of one artifact a Task's Attempts recorded",
      parameters: [
        pathParameter("contentAddress", "The artifact's content address."),
        evidenceTaskParameter,
      ],
      responses: {
        "200": jsonAnswer("GatewayEvidenceArtifactResponse"),
        ...answers,
      },
    },
  },
}
