import {
  TaskTriggerKeySchema,
  TaskWebhookConfigureInputSchema,
  TaskWebhookRotateInputSchema,
  TaskWebhookTestInputSchema,
  TaskWebhookConnectionInputSchema,
  TaskWebhookDetailsSchema,
  TaskWebhookConnectionSchema,
  TaskWebhookTestResultSchema,
} from "@outer/gate/contracts/task-trigger"
import { Effect, Schema } from "effect"
import {
  configureTaskWebhook,
  ownedTaskWebhook,
  readTaskWebhook,
  rotateTaskWebhook,
  taskWebhookConnection,
  testTaskWebhook,
  TaskWebhookManagementRefused,
} from "#outer/webhooks/task-management"
import {
  readJsonBody,
  jsonResponse,
  refusal,
  unauthorized,
} from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteHandler,
  type GatewayRouteInput,
  type GatewayRouteServices,
  routeParameter,
} from "#outer/gateway/http/routes/context"

type TaskWebhookAddress = {
  readonly taskId: string
  readonly triggerKey: typeof TaskTriggerKeySchema.Type
  readonly personId: string
}

type TaskWebhookAnswer =
  | typeof TaskWebhookDetailsSchema.Type
  | typeof TaskWebhookConnectionSchema.Type
  | typeof TaskWebhookTestResultSchema.Type

function webhookBody<A, I>(
  input: GatewayRouteInput,
  schema: Schema.Codec<A, I>,
) {
  return readJsonBody(input.request).pipe(
    Effect.flatMap((value) =>
      Schema.decodeUnknownEffect(schema)(value ?? {}, {
        onExcessProperty: "error",
      }),
    ),
    Effect.mapError(
      () =>
        new TaskWebhookManagementRefused({
          status: 400,
          code: "request_invalid",
          message: "Invalid Task webhook request.",
        }),
    ),
  )
}

function taskWebhookRoute<E, R extends GatewayRouteServices>(
  answer: (
    address: TaskWebhookAddress,
    input: GatewayRouteInput,
  ) => Effect.Effect<TaskWebhookAnswer, E, R>,
): GatewayRouteHandler {
  return (input) => {
    const { request, options } = input
    const personId = input.auth?.personId
    if (personId === undefined)
      return Effect.succeed(
        unauthorized(request, options, "An authenticated person is required."),
      )
    return Effect.gen(function* () {
      const taskId = routeParameter(input, "taskId")
      const triggerKey = yield* Schema.decodeUnknownEffect(
        TaskTriggerKeySchema,
      )(routeParameter(input, "triggerKey")).pipe(
        Effect.mapError(
          () =>
            new TaskWebhookManagementRefused({
              status: 400,
              code: "trigger_key_invalid",
              message: "Invalid webhook trigger key.",
            }),
        ),
      )
      const address = { taskId, triggerKey, personId }
      yield* ownedTaskWebhook(address)
      return jsonResponse(
        request,
        options,
        { ok: true, data: yield* answer(address, input) },
        200,
        { "cache-control": "no-store" },
      )
    }).pipe(
      Effect.catch((error) =>
        error instanceof TaskWebhookManagementRefused
          ? Effect.succeed(
              refusal(request, options, {
                status: error.status,
                code: error.code,
                message: error.message,
              }),
            )
          : Effect.fail(error),
      ),
    )
  }
}

export const taskWebhookOperations = {
  "task.webhooks.get": taskWebhookRoute((address) => readTaskWebhook(address)),
  "task.webhooks.configure": taskWebhookRoute((address, input) =>
    webhookBody(input, TaskWebhookConfigureInputSchema).pipe(
      Effect.flatMap((body) => configureTaskWebhook(address, body)),
    ),
  ),
  "task.webhooks.connection": taskWebhookRoute((address, input) =>
    webhookBody(input, TaskWebhookConnectionInputSchema).pipe(
      Effect.flatMap((body) => taskWebhookConnection(address, body.requestId)),
    ),
  ),
  "task.webhooks.rotate": taskWebhookRoute((address, input) =>
    webhookBody(input, TaskWebhookRotateInputSchema).pipe(
      Effect.flatMap((body) => rotateTaskWebhook(address, body)),
    ),
  ),
  "task.webhooks.test": taskWebhookRoute((address, input) =>
    webhookBody(input, TaskWebhookTestInputSchema).pipe(
      Effect.flatMap((body) => testTaskWebhook(address, body)),
    ),
  ),
} satisfies GatewayOperationHandlers
