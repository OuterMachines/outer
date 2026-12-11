import type { DesktopClientAppearanceTransferHostApi } from "@main/services/client-appearance-transfer-host"
import type { OuterClientAppearanceExportInput } from "@outer/client/appearance-transfer-host"
import {
  ClientAppearanceTransferHostIpc,
  DesktopClientAppearanceExportInputSchema,
} from "@/shared/ipc/client-appearance-transfer-host-ipc"
import type { IpcMain } from "electron"
import { ipcMain } from "electron"
import { Cause, Effect, Exit, FiberSet, Schema, Scope } from "effect"

const strictDecodeOptions = { onExcessProperty: "error" as const }

interface ClientAppearanceTransferHostIpcDependencies {
  readonly ipcMain: Pick<IpcMain, "handle" | "removeHandler">
  readonly isAppFrame?: (event: {
    readonly sender: { readonly id: number; readonly mainFrame: unknown }
    readonly senderFrame: { readonly url: string } | null
  }) => boolean
}

const combineCauses = (causes: ReadonlyArray<Cause.Cause<never>>) => {
  let combined = causes[0]
  for (const cause of causes.slice(1)) combined = Cause.combine(combined, cause)
  return combined
}

const releaseHandlers = (
  dependencies: ClientAppearanceTransferHostIpcDependencies,
  channels: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const failures: Array<Cause.Cause<never>> = []
    for (const channel of channels.toReversed()) {
      const removed = yield* Effect.exit(
        Effect.sync(() => dependencies.ipcMain.removeHandler(channel)),
      )
      if (Exit.isFailure(removed)) failures.push(removed.cause)
    }
    if (failures.length > 0) {
      return yield* Effect.failCause(combineCauses(failures))
    }
    return yield* Effect.void
  })

const response = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.match(effect, {
    onFailure: (failure) =>
      Object.freeze({ version: 1 as const, _tag: "failure" as const, failure }),
    onSuccess: (value) =>
      Object.freeze({ version: 1 as const, _tag: "success" as const, value }),
  })

const closeRegistration = (
  dependencies: ClientAppearanceTransferHostIpcDependencies,
  registered: ReadonlyArray<string>,
  requestScope: Scope.Closeable,
  closeAdmission: () => void,
) =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      closeAdmission()
      const handlersExit = yield* Effect.exit(
        releaseHandlers(dependencies, registered),
      )
      const requestsExit = yield* Effect.exit(
        Scope.close(requestScope, Exit.void),
      )
      if (Exit.isFailure(handlersExit) && Exit.isFailure(requestsExit)) {
        return yield* Effect.failCause(
          Cause.combine(handlersExit.cause, requestsExit.cause),
        )
      }
      if (Exit.isFailure(handlersExit)) {
        return yield* Effect.failCause(handlersExit.cause)
      }
      if (Exit.isFailure(requestsExit)) {
        return yield* Effect.failCause(requestsExit.cause)
      }
      return yield* Effect.void
    }),
  )

export const registerClientAppearanceTransferHostIpc = (
  api: DesktopClientAppearanceTransferHostApi,
  dependencies: ClientAppearanceTransferHostIpcDependencies = { ipcMain },
) =>
  Effect.acquireRelease(
    Effect.uninterruptible(
      Effect.gen(function* () {
        const requestScope = yield* Scope.make("sequential")
        const requests = yield* Scope.provide(requestScope)(
          FiberSet.make<object, never>(),
        )
        const runRequest = yield* FiberSet.runtimePromise(requests)()
        let accepting = true
        const closeAdmission = () => {
          accepting = false
        }
        const registered: Array<string> = []
        const installed = yield* Effect.exit(
          Effect.gen(function* () {
            yield* Effect.sync(() =>
              dependencies.ipcMain.handle(
                ClientAppearanceTransferHostIpc.importThemeProfile,
                (event) => {
                  if (
                    dependencies.isAppFrame &&
                    !dependencies.isAppFrame(event)
                  ) {
                    return Promise.reject(
                      new Error(
                        "Desktop appearance-transfer IPC is unavailable.",
                      ),
                    )
                  }
                  if (!accepting) {
                    return Promise.reject(
                      new Error("Desktop appearance-transfer IPC is closed."),
                    )
                  }
                  return runRequest(response(api.host.importThemeProfile))
                },
              ),
            )
            registered.push(ClientAppearanceTransferHostIpc.importThemeProfile)
            yield* Effect.sync(() =>
              dependencies.ipcMain.handle(
                ClientAppearanceTransferHostIpc.exportThemeProfile,
                (event, input: OuterClientAppearanceExportInput) => {
                  if (
                    dependencies.isAppFrame &&
                    !dependencies.isAppFrame(event)
                  ) {
                    return Promise.reject(
                      new Error(
                        "Desktop appearance-transfer IPC is unavailable.",
                      ),
                    )
                  }
                  return accepting
                    ? runRequest(
                        response(
                          Effect.sync(() =>
                            Schema.decodeUnknownSync(
                              DesktopClientAppearanceExportInputSchema,
                              strictDecodeOptions,
                            )(input),
                          ).pipe(Effect.flatMap(api.host.exportThemeProfile)),
                        ),
                      )
                    : Promise.reject(
                        new Error("Desktop appearance-transfer IPC is closed."),
                      )
                },
              ),
            )
            registered.push(ClientAppearanceTransferHostIpc.exportThemeProfile)
          }),
        )
        if (Exit.isFailure(installed)) {
          const rolledBack = yield* Effect.exit(
            closeRegistration(
              dependencies,
              registered,
              requestScope,
              closeAdmission,
            ),
          )
          return yield* Exit.isFailure(rolledBack)
            ? Effect.failCause(Cause.combine(installed.cause, rolledBack.cause))
            : Effect.failCause(installed.cause)
        }
        return { closeAdmission, registered, requestScope }
      }),
    ),
    ({ closeAdmission, registered, requestScope }) =>
      closeRegistration(dependencies, registered, requestScope, closeAdmission),
  ).pipe(Effect.asVoid)
