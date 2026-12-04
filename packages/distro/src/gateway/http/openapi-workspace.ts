import { UserUsageExportResponse } from "#outer/gateway/http/routes/users/usage"
import { LatencyReportSchema } from "@outer/gate/contracts/latency-report"

const componentRef = (name: string) => ({
  $ref: `#/components/schemas/${name}`,
})

const jsonContent = (component: string) => ({
  "application/json": { schema: componentRef(component) },
})

const success = (component: string) => ({
  description: component,
  content: jsonContent(component),
})

const requestBody = (component: string, required: boolean) => ({
  required,
  content: jsonContent(component),
})

const pathParameter = (name: string) => ({
  name,
  in: "path",
  required: true,
  schema: { type: "string" },
})

const queryParameter = (name: string, description: string) => ({
  name,
  in: "query",
  required: false,
  description,
  schema: { type: "string" },
})

const spaceSlugParameter = pathParameter("spaceSlug")

const principalRequired = {
  description: "A stable authenticated Space principal is required.",
}

export const workspaceOpenApiComponentSchemas = {
  UserUsageExport: UserUsageExportResponse,
  LatencyReport: LatencyReportSchema,
}

const usageParameters = [
  queryParameter("period", "all, day, month or range."),
  queryParameter("day", "The day of a day period, YYYY-MM-DD."),
  queryParameter("month", "The month of a month period, YYYY-MM."),
  queryParameter("date", "The day or month when day or month is absent."),
  queryParameter("from", "The start of a range period."),
  queryParameter("before", "The end of a range period."),
  queryParameter("limit", "How many debit ids to return, at most 1000."),
  queryParameter("spaceSlug", "Narrows usage to one Space by its name."),
  queryParameter("spaceId", "Narrows usage to one Space by its id."),
  queryParameter("threadId", "Narrows usage to one thread."),
  queryParameter("runId", "Narrows usage to one run."),
  queryParameter("rootId", "Narrows usage to one root Task."),
  queryParameter("taskId", "Narrows usage to one Task."),
  queryParameter("attemptId", "Narrows usage to one Attempt."),
  queryParameter(
    "orchestrationRunId",
    "Narrows usage to one orchestration run.",
  ),
  queryParameter("computerId", "Narrows usage to one computer."),
  queryParameter(
    "groupBy",
    "Projects usage by task, root, model, space or debit.",
  ),
  queryParameter("bucket", "Buckets the projection by hour or day."),
  queryParameter("timeZone", "The IANA time zone of the buckets."),
  queryParameter("rowLimit", "How many projected rows to return."),
  queryParameter("cursor", "The projection cursor to continue from."),
  queryParameter("attemptLimit", "How many Attempts the projection lists."),
  queryParameter("attempts", "Whether the projection lists Attempts."),
]

const usageResponses = {
  "200": success("UserUsageExport"),
  "400": {
    description: "The period, scope, projection or Space named is not valid.",
  },
  "401": { description: "Authentication is required." },
}

export const workspaceOpenApiPaths = {
  "/gateway/v1/internal/users/me/usage": {
    get: {
      tags: ["users"],
      operationId: "users.me.usage.get",
      summary: "Read the person's usage",
      description:
        "The person's metered usage over a period: totals, cost, attribution and the debits behind them, optionally narrowed to a Space, Task, Attempt or computer and projected into groups and time buckets.",
      parameters: usageParameters,
      responses: usageResponses,
    },
  },
  "/gateway/v1/apps/usage": {
    get: {
      tags: ["paired apps"],
      operationId: "apps.usage.get",
      summary: "Read the person's usage as a paired app",
      description:
        "The person's metered usage over a period, as users.me.usage.get answers it: totals, cost, attribution and the debits behind them, optionally narrowed to a Space, Task, Attempt or computer and projected into groups and time buckets.",
      parameters: usageParameters,
      responses: usageResponses,
    },
  },
  "/gateway/v1/internal/users/me/latency": {
    get: {
      tags: ["users"],
      operationId: "users.me.latency.get",
      summary: "Read the time from an Attempt's start to its first model call",
      description:
        "For the Attempts this computer ran in the last days whose model calls were made on the asking person's model connection (in a shared Space, Attempts other members' messages started count too): the time from each Attempt's start, or its fresh Task's creation, to its first model call, as count, median, 90th percentile and worst, grouped by harness, by what started the Attempt, by the path its start took and by whether scheduled runs were starting with it. A message that waited behind a running Attempt is counted from when its Attempt started. Timings and counts only.",
      parameters: [
        queryParameter(
          "days",
          "How many days back to read, given once, a whole number from 1 to 30 in plain digits; 7 when absent.",
        ),
      ],
      responses: {
        "200": success("LatencyReport"),
        "400": {
          description: "days is repeated or not a whole number from 1 to 30.",
        },
        "401": { description: "Authentication is required." },
        "503": {
          description: "This computer's store could not be read just now.",
        },
      },
    },
  },
  "/gateway/v1/internal/users/me/keybindings": {
    post: {
      tags: ["users"],
      operationId: "users.me.keybindings.set",
      summary: "Set a keybinding",
      description:
        "Adds or replaces one keybinding rule in the person's keybindings file and answers the file's rules and issues.",
      requestBody: requestBody("KeybindingRule", true),
      responses: {
        "200": success("KeybindingsState"),
        "400": {
          description: "The rule is not valid or the file cannot be written.",
        },
        "401": { description: "Authentication is required." },
      },
    },
    delete: {
      tags: ["users"],
      operationId: "users.me.keybindings.delete",
      summary: "Remove a keybinding",
      description:
        "Removes the keybinding rules for a command, or for a command and key, and answers the file's rules and issues.",
      requestBody: requestBody("KeybindingDeleteInput", true),
      responses: {
        "200": success("KeybindingsState"),
        "400": {
          description:
            "The removal is not valid or the file cannot be written.",
        },
        "401": { description: "Authentication is required." },
      },
    },
  },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/environment/callables": {
    get: {
      tags: ["spaces"],
      operationId: "spaces.environment.callables",
      summary: "Read a Space environment's callables",
      parameters: [spaceSlugParameter],
      responses: {
        "200": success("SpaceEnvironmentCallables"),
        "401": principalRequired,
        "404": { description: "The Space was not found." },
      },
    },
  },
  "/gateway/v1/internal/users/me/spaces/{spaceSlug}/environment/diagnostics": {
    get: {
      tags: ["spaces"],
      operationId: "spaces.environment.diagnostics",
      summary: "Read a Space environment's diagnostics",
      parameters: [spaceSlugParameter],
      responses: {
        "200": success("SpaceEnvironmentDiagnostics"),
        "401": principalRequired,
        "404": { description: "The Space was not found." },
      },
    },
  },
  "/gateway/v1/internal/spaces/rules/schema.json": {
    get: {
      tags: ["spaces"],
      operationId: "spaces.rulesSchema.get",
      summary: "Read the Space rules JSON Schema",
      description:
        "The JSON Schema a Space's rules file is written against, with the models and model access providers this Gateway offers under x-outer-environment.",
      responses: {
        "200": success("SpaceRulesAuthoringJsonSchema"),
      },
    },
  },
}
