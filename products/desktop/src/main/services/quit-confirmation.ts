import { app, dialog, type MessageBoxOptions } from "electron"
import { Effect, Schema } from "effect"
import {
  createOuterGatewayClient,
  requestOuterGatewayInternalJson,
} from "@outer/sdk/gate/client"
import { GatewayTaskListResponseSchema } from "@outer/gate/contracts/gateway-api-operation-schemas"
import { Log } from "@main/services/log"
import { DesktopGatewayChanges } from "@main/services/gateway-changes"
import { activeServerAuthToken } from "@main/services/sign-in-token"

type QuitIntent = "quit" | "quit-and-install" | "restart"

const WAIT_WATCHDOG = "30 seconds"

const decodeTaskList = Schema.decodeUnknownEffect(
  Schema.Union([
    GatewayTaskListResponseSchema,
    Schema.Struct({ data: GatewayTaskListResponseSchema }),
  ]),
)

const countRunningTasks = (input: {
  readonly url: string
  readonly authToken: string
}) =>
  Effect.gen(function* () {
    const client = createOuterGatewayClient({
      baseUrl: input.url,
      authToken: input.authToken,
    })
    const listed = yield* Effect.tryPromise((signal) =>
      requestOuterGatewayInternalJson({
        client,
        method: "GET",
        path: "/gateway/v1/internal/tasks?status=running",
        signal,
      }),
    ).pipe(Effect.flatMap(decodeTaskList))
    const tasks = "task" in listed ? listed.task : listed.data.task
    return new Set(tasks.map((task) => task.rootRef.taskId)).size
  }).pipe(
    Effect.timeout("3 seconds"),
    Effect.catch(() => Effect.succeed(0)),
  )

const quitWarning = (input: {
  readonly intent: QuitIntent
  readonly running: number
  readonly productName: string
}): MessageBoxOptions => {
  const working = `${input.productName} is working on ${input.running === 1 ? "1 Task" : `${input.running} Tasks`}.`
  const detail =
    input.intent === "restart"
      ? `${working} Restarting now to install the update will interrupt that work.`
      : input.intent === "quit-and-install"
        ? `${working} Quitting now installs the update, which will interrupt that work.`
        : `${working} Quitting stops ${input.productName} and interrupts that work. Close the window instead to keep ${input.running === 1 ? "it" : "them"} running from the menu bar.`
  return {
    type: "warning",
    message: `${input.productName} is still working`,
    detail,
    buttons: [
      `Wait for ${input.productName}`,
      input.intent === "restart" ? "Restart anyway" : "Quit anyway",
      "Cancel",
    ],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  }
}

export namespace DesktopQuitConfirmation {
  const log = Log.create({ service: "quit-confirmation" })
  let generation = 0

  const cachedStatus = Effect.tryPromise(
    () => import("@main/services/server"),
  ).pipe(
    Effect.map(({ OuterServer }) => OuterServer.getCachedStatus()),
    Effect.orElseSucceed(() => null),
  )

  const runningTasks = Effect.gen(function* () {
    const status = yield* cachedStatus
    if (status === null) return 0
    const authToken = yield* activeServerAuthToken(status)
    if (!authToken) return 0
    return yield* countRunningTasks({ url: status.url, authToken })
  }).pipe(Effect.catch(() => Effect.succeed(0)))

  const waitUntilIdle = (asked: number): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      const changed = yield* DesktopGatewayChanges.changes(yield* cachedStatus)
      while (true) {
        yield* changed.pipe(Effect.timeoutOption(WAIT_WATCHDOG))
        if (asked !== generation) return false
        const running = yield* runningTasks
        if (asked !== generation) return false
        if (running === 0) return true
      }
    }).pipe(Effect.scoped)

  export const confirm = (intent: QuitIntent) =>
    Effect.gen(function* () {
      generation += 1
      const asked = generation
      const running = yield* runningTasks
      if (running === 0) return true
      const choice = yield* Effect.tryPromise(() =>
        dialog.showMessageBox(
          quitWarning({ intent, running, productName: app.getName() }),
        ),
      ).pipe(Effect.catch(() => Effect.succeed({ response: 1 })))
      if (asked !== generation || choice.response === 2) return false
      if (choice.response === 1) return true
      log.info("waiting for running Tasks before quitting", { intent, running })
      return yield* waitUntilIdle(asked)
    })
}
