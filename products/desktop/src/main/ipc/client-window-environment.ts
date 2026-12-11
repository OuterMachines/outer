import type {
  DesktopClientWindowEnvironmentApi,
  DesktopClientWindowEnvironmentWindow,
} from "@main/services/client-window-environment"
import {
  ClientWindowEnvironmentIpc,
  DesktopClientApplicationActivityInstalledSchema,
  type DesktopClientApplicationActivityLiveEvent,
  DesktopClientApplicationActivityUninstalledSchema,
  DesktopClientFocusInstalledSchema,
  type DesktopClientFocusLiveEvent,
  DesktopClientFocusUninstalledSchema,
} from "@outer/client/desktop-shell-contract"
import type { IpcMain, WebContents } from "electron"
import { BrowserWindow, ipcMain } from "electron"
import { Cause, Effect, Exit, Fiber, Schema, Stream } from "effect"

const strictDecodeOptions = Object.freeze({
  onExcessProperty: "error",
})

interface EncodedInstalledReceipt {
  readonly version: 1
  readonly installed: true
}

interface EncodedUninstalledReceipt {
  readonly version: 1
  readonly uninstalled: true
}

interface SubscriberState<Event> {
  readonly sender: WebContents
  readonly generation: number
  readonly buffered: Array<Event>
  readonly destroyedListener: () => void
  snapshotSequence: number
  installed: boolean
}

type IpcHandler = Parameters<IpcMain["handle"]>[1]

interface HandlerRegistration {
  readonly channel: string
  readonly handler: IpcHandler
}

interface ClientWindowEnvironmentIpcDependencies {
  readonly ipcMain: Pick<IpcMain, "handle" | "removeHandler">
  readonly windowFromWebContents: (
    sender: WebContents,
  ) => DesktopClientWindowEnvironmentWindow | null
}

const sequentialCause = (causes: ReadonlyArray<Cause.Cause<never>>) => {
  let combined = causes[0]
  for (const cause of causes.slice(1)) {
    combined = Cause.combine(combined, cause)
  }
  return combined
}

const activityUnavailable = (): DesktopClientApplicationActivityLiveEvent =>
  Object.freeze({ version: 1, _tag: "unavailable", redacted: true })

const focusUnavailable = (): DesktopClientFocusLiveEvent =>
  Object.freeze({ version: 1, _tag: "unavailable", redacted: true })

export const registerClientWindowEnvironmentIpc = (
  api: DesktopClientWindowEnvironmentApi,
  dependencies: ClientWindowEnvironmentIpcDependencies = {
    ipcMain,
    windowFromWebContents: (sender) => BrowserWindow.fromWebContents(sender),
  },
) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const activitySubscribers = new Map<
        WebContents,
        SubscriberState<DesktopClientApplicationActivityLiveEvent>
      >()
      const focusSubscribers = new Map<
        WebContents,
        SubscriberState<DesktopClientFocusLiveEvent>
      >()
      const retainedTerminalCauses = new Map<
        "activity" | "focus",
        Cause.Cause<never>
      >()
      const retainedCauses: Array<Cause.Cause<never>> = []
      const registrations: Array<HandlerRegistration> = []
      let activityTransportTerminal = false
      let focusTransportTerminal = false
      let accepting = true
      let cleaned = false

      const retain = (cause: unknown) => retainedCauses.push(Cause.die(cause))

      const retainTerminal = (
        signal: "activity" | "focus",
        cause: Cause.Cause<never>,
      ) => {
        if (retainedTerminalCauses.has(signal)) return false
        retainedTerminalCauses.set(signal, cause)
        retainedCauses.push(cause)
        return true
      }

      const removeActivitySubscriber = (
        sender: WebContents,
        expected?: SubscriberState<DesktopClientApplicationActivityLiveEvent>,
      ) => {
        const state = activitySubscribers.get(sender)
        if (
          state === undefined ||
          (expected !== undefined && state !== expected)
        ) {
          return
        }
        activitySubscribers.delete(sender)
        try {
          sender.removeListener("destroyed", state.destroyedListener)
        } catch (cause) {
          retain(cause)
        }
      }

      const removeFocusSubscriber = (
        sender: WebContents,
        expected?: SubscriberState<DesktopClientFocusLiveEvent>,
      ) => {
        const state = focusSubscribers.get(sender)
        if (
          state === undefined ||
          (expected !== undefined && state !== expected)
        ) {
          return
        }
        focusSubscribers.delete(sender)
        try {
          sender.removeListener("destroyed", state.destroyedListener)
        } catch (cause) {
          retain(cause)
        }
      }

      const send = (
        signal: "activity" | "focus",
        state:
          | SubscriberState<DesktopClientApplicationActivityLiveEvent>
          | SubscriberState<DesktopClientFocusLiveEvent>,
        channel: string,
        event:
          | DesktopClientApplicationActivityLiveEvent
          | DesktopClientFocusLiveEvent,
      ) => {
        if (!accepting) return false
        try {
          if (state.sender.isDestroyed()) {
            if (signal === "activity") removeActivitySubscriber(state.sender)
            else removeFocusSubscriber(state.sender)
            return false
          }
          state.sender.send(channel, event)
          return true
        } catch (cause) {
          retain(cause)
          if (signal === "activity") removeActivitySubscriber(state.sender)
          else removeFocusSubscriber(state.sender)
          return false
        }
      }

      const publishActivity = (
        generation: number,
        event: DesktopClientApplicationActivityLiveEvent,
      ) => {
        if (!accepting) return
        for (const state of activitySubscribers.values()) {
          if (state.generation !== generation) continue
          if (!state.installed) {
            state.buffered.push(event)
            continue
          }
          send(
            "activity",
            state,
            ClientWindowEnvironmentIpc.activityChanged,
            event,
          )
        }
      }

      const publishFocus = (
        generation: number,
        event: DesktopClientFocusLiveEvent,
      ) => {
        if (!accepting) return
        for (const state of focusSubscribers.values()) {
          if (state.generation !== generation) continue
          if (!state.installed) {
            state.buffered.push(event)
            continue
          }
          send("focus", state, ClientWindowEnvironmentIpc.focusChanged, event)
        }
      }

      const terminalizeActivitySubscribers = () => {
        activityTransportTerminal = true
        const terminal = activityUnavailable()
        for (const state of Array.from(activitySubscribers.values())) {
          if (state.installed) {
            send(
              "activity",
              state,
              ClientWindowEnvironmentIpc.activityChanged,
              terminal,
            )
          } else {
            state.buffered.push(terminal)
          }
        }
      }

      const terminalizeFocusSubscribers = () => {
        focusTransportTerminal = true
        const terminal = focusUnavailable()
        for (const state of Array.from(focusSubscribers.values())) {
          if (state.installed) {
            send(
              "focus",
              state,
              ClientWindowEnvironmentIpc.focusChanged,
              terminal,
            )
          } else {
            state.buffered.push(terminal)
          }
        }
      }

      const activityWorker = yield* Effect.forkScoped(
        api.activityChanges.pipe(
          Stream.tap(({ generation, event }) =>
            Effect.sync(() => publishActivity(generation, event)),
          ),
          Stream.runDrain,
          Effect.matchCauseEffect({
            onFailure: (cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.sync(() => {
                    if (retainTerminal("activity", cause))
                      terminalizeActivitySubscribers()
                  }),
            onSuccess: () =>
              Effect.sync(() => {
                const cause = Cause.die(
                  new Error(
                    "The Desktop activity source completed while its owner was active.",
                  ),
                )
                if (retainTerminal("activity", cause))
                  terminalizeActivitySubscribers()
              }),
          }),
        ),
      )

      const focusWorker = yield* Effect.forkScoped(
        api.focusChanges.pipe(
          Stream.tap(({ generation, event }) =>
            Effect.sync(() => publishFocus(generation, event)),
          ),
          Stream.runDrain,
          Effect.matchCauseEffect({
            onFailure: (cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.sync(() => {
                    if (retainTerminal("focus", cause))
                      terminalizeFocusSubscribers()
                  }),
            onSuccess: () =>
              Effect.sync(() => {
                const cause = Cause.die(
                  new Error(
                    "The Desktop focus source completed while its owner was active.",
                  ),
                )
                if (retainTerminal("focus", cause))
                  terminalizeFocusSubscribers()
              }),
          }),
        ),
      )

      const cleanup = Effect.uninterruptible(
        Effect.gen(function* () {
          if (cleaned) return undefined
          cleaned = true
          accepting = false
          yield* Fiber.interrupt(activityWorker)
          const activityAwait = yield* Fiber.await(activityWorker)
          yield* Fiber.interrupt(focusWorker)
          const focusAwait = yield* Fiber.await(focusWorker)
          for (const exit of [activityAwait, focusAwait]) {
            if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
              retainedCauses.push(exit.cause)
            }
          }
          for (const registration of registrations.toReversed()) {
            const removed = yield* Effect.exit(
              Effect.sync(() =>
                dependencies.ipcMain.removeHandler(registration.channel),
              ),
            )
            if (Exit.isFailure(removed)) retainedCauses.push(removed.cause)
          }
          registrations.length = 0
          for (const state of Array.from(activitySubscribers.values())) {
            removeActivitySubscriber(state.sender, state)
          }
          for (const state of Array.from(focusSubscribers.values())) {
            removeFocusSubscriber(state.sender, state)
          }
          const causes = [...retainedCauses]
          retainedTerminalCauses.clear()
          retainedCauses.length = 0
          if (causes.length > 0)
            yield* Effect.failCause(sequentialCause(causes))
          return undefined
        }),
      )

      const register = (channel: string, handler: IpcHandler) =>
        Effect.sync(() => {
          dependencies.ipcMain.handle(channel, handler)
          registrations.push(Object.freeze({ channel, handler }))
        })

      const handlersInstalled = yield* Effect.exit(
        Effect.gen(function* () {
          yield* register(
            ClientWindowEnvironmentIpc.activitySnapshot,
            (event) => {
              if (!accepting) throw new Error("Desktop activity IPC is closed.")
              removeActivitySubscriber(event.sender)
              const window = dependencies.windowFromWebContents(event.sender)
              if (window === null) {
                throw new Error(
                  "Desktop activity snapshot requires an owned BrowserWindow.",
                )
              }
              const { generation, snapshot } = api.activitySnapshot(window)
              let state: SubscriberState<DesktopClientApplicationActivityLiveEvent>
              const destroyedListener = () =>
                removeActivitySubscriber(event.sender, state)
              state = {
                sender: event.sender,
                generation,
                buffered: activityTransportTerminal
                  ? [activityUnavailable()]
                  : [],
                destroyedListener,
                snapshotSequence: snapshot.sequence,
                installed: false,
              }
              activitySubscribers.set(event.sender, state)
              try {
                event.sender.on("destroyed", destroyedListener)
              } catch (cause) {
                retain(cause)
                removeActivitySubscriber(event.sender, state)
                throw cause
              }
              return snapshot
            },
          )
          yield* register(
            ClientWindowEnvironmentIpc.activityInstalled,
            (event, receipt: EncodedInstalledReceipt) => {
              if (!accepting) throw new Error("Desktop activity IPC is closed.")
              Schema.decodeUnknownSync(
                DesktopClientApplicationActivityInstalledSchema,
                strictDecodeOptions,
              )(receipt)
              const state = activitySubscribers.get(event.sender)
              if (state === undefined) {
                throw new Error(
                  "Desktop activity installation requires a current snapshot.",
                )
              }
              state.installed = true
              for (const buffered of state.buffered.splice(0)) {
                if (
                  buffered._tag === "unavailable" ||
                  buffered.sequence > state.snapshotSequence
                ) {
                  if (
                    !send(
                      "activity",
                      state,
                      ClientWindowEnvironmentIpc.activityChanged,
                      buffered,
                    )
                  )
                    break
                }
              }
            },
          )
          yield* register(
            ClientWindowEnvironmentIpc.activityUninstalled,
            (event, receipt: EncodedUninstalledReceipt) => {
              Schema.decodeUnknownSync(
                DesktopClientApplicationActivityUninstalledSchema,
                strictDecodeOptions,
              )(receipt)
              removeActivitySubscriber(event.sender)
            },
          )

          yield* register(ClientWindowEnvironmentIpc.focusSnapshot, (event) => {
            if (!accepting) throw new Error("Desktop focus IPC is closed.")
            removeFocusSubscriber(event.sender)
            const window = dependencies.windowFromWebContents(event.sender)
            if (window === null) {
              throw new Error(
                "Desktop focus snapshot requires an owned BrowserWindow.",
              )
            }
            const { generation, snapshot } = api.focusSnapshot(window)
            let state: SubscriberState<DesktopClientFocusLiveEvent>
            const destroyedListener = () =>
              removeFocusSubscriber(event.sender, state)
            state = {
              sender: event.sender,
              generation,
              buffered: focusTransportTerminal ? [focusUnavailable()] : [],
              destroyedListener,
              snapshotSequence: snapshot.sequence,
              installed: false,
            }
            focusSubscribers.set(event.sender, state)
            try {
              event.sender.on("destroyed", destroyedListener)
            } catch (cause) {
              retain(cause)
              removeFocusSubscriber(event.sender, state)
              throw cause
            }
            return snapshot
          })
          yield* register(
            ClientWindowEnvironmentIpc.focusInstalled,
            (event, receipt: EncodedInstalledReceipt) => {
              if (!accepting) throw new Error("Desktop focus IPC is closed.")
              Schema.decodeUnknownSync(
                DesktopClientFocusInstalledSchema,
                strictDecodeOptions,
              )(receipt)
              const state = focusSubscribers.get(event.sender)
              if (state === undefined) {
                throw new Error(
                  "Desktop focus installation requires a current snapshot.",
                )
              }
              state.installed = true
              for (const buffered of state.buffered.splice(0)) {
                if (
                  buffered._tag === "unavailable" ||
                  buffered.sequence > state.snapshotSequence
                ) {
                  if (
                    !send(
                      "focus",
                      state,
                      ClientWindowEnvironmentIpc.focusChanged,
                      buffered,
                    )
                  )
                    break
                }
              }
            },
          )
          yield* register(
            ClientWindowEnvironmentIpc.focusUninstalled,
            (event, receipt: EncodedUninstalledReceipt) => {
              Schema.decodeUnknownSync(
                DesktopClientFocusUninstalledSchema,
                strictDecodeOptions,
              )(receipt)
              removeFocusSubscriber(event.sender)
            },
          )
        }),
      )

      if (Exit.isFailure(handlersInstalled)) {
        const cleanedExit = yield* Effect.exit(cleanup)
        if (Exit.isFailure(cleanedExit)) {
          return yield* Effect.failCause(
            Cause.combine(handlersInstalled.cause, cleanedExit.cause),
          )
        }
        return yield* Effect.failCause(handlersInstalled.cause)
      }

      return {
        cleanup,
      }
    }),
    ({ cleanup }) => cleanup,
  ).pipe(Effect.asVoid)
