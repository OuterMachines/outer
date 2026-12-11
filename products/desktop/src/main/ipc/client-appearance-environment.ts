import type { DesktopClientAppearanceEnvironmentApi } from "@main/services/client-appearance-environment"
import {
  ClientAppearanceEnvironmentIpc,
  DesktopClientAppearanceEnvironmentInstalledSchema,
  type DesktopClientAppearanceEnvironmentLiveEvent,
  DesktopClientAppearanceEnvironmentUninstalledSchema,
} from "@outer/client/desktop-shell-contract"
import type { IpcMain, WebContents } from "electron"
import { ipcMain } from "electron"
import { Cause, Effect, Exit, Fiber, Schema, Stream } from "effect"

const strictDecodeOptions = { onExcessProperty: "error" as const }
interface EncodedInstalledReceipt {
  readonly version: 1
  readonly installed: true
}
interface EncodedUninstalledReceipt {
  readonly version: 1
  readonly uninstalled: true
}

interface ClientAppearanceEnvironmentIpcDependencies {
  readonly ipcMain: Pick<IpcMain, "handle" | "removeHandler">
}

interface SubscriberState {
  readonly sender: WebContents
  readonly buffered: Array<DesktopClientAppearanceEnvironmentLiveEvent>
  readonly destroyedListener: () => void
  snapshotSequence: number | undefined
  installed: boolean
}

const unavailable = (): DesktopClientAppearanceEnvironmentLiveEvent =>
  Object.freeze({ version: 1, _tag: "unavailable", redacted: true })

const sequentialCause = (causes: ReadonlyArray<Cause.Cause<never>>) => {
  let combined = causes[0]
  for (const cause of causes.slice(1)) {
    combined = Cause.combine(combined, cause)
  }
  return combined
}

export const registerClientAppearanceEnvironmentIpc = (
  api: DesktopClientAppearanceEnvironmentApi,
  dependencies: ClientAppearanceEnvironmentIpcDependencies = { ipcMain },
) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const subscribers = new Map<WebContents, SubscriberState>()
      const retainedTerminalCauses: Array<Cause.Cause<never>> = []
      let terminalEvent: DesktopClientAppearanceEnvironmentLiveEvent | undefined

      const removeSubscriber = (
        sender: WebContents,
        expected?: SubscriberState,
      ) => {
        const state = subscribers.get(sender)
        if (
          state === undefined ||
          (expected !== undefined && state !== expected)
        ) {
          return
        }
        subscribers.delete(sender)
        sender.removeListener("destroyed", state.destroyedListener)
      }

      const publish = (event: DesktopClientAppearanceEnvironmentLiveEvent) => {
        if (event._tag === "unavailable") terminalEvent ??= event
        for (const state of subscribers.values()) {
          if (state.sender.isDestroyed()) {
            removeSubscriber(state.sender, state)
            continue
          }
          if (!state.installed) {
            state.buffered.push(event)
            continue
          }
          state.sender.send(ClientAppearanceEnvironmentIpc.changed, event)
        }
      }

      const changeWorker = yield* Effect.forkScoped(
        api.changes.pipe(
          Stream.tap((change) => Effect.sync(() => publish(change))),
          Stream.runDrain,
          Effect.matchCauseEffect({
            onFailure: (cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.sync(() => {
                    retainedTerminalCauses.push(cause)
                    publish(unavailable())
                  }),
            onSuccess: () =>
              Effect.sync(() => {
                retainedTerminalCauses.push(
                  Cause.die(
                    new Error(
                      "The Desktop appearance environment source completed while its owner was active.",
                    ),
                  ),
                )
                publish(unavailable())
              }),
          }),
        ),
      )

      dependencies.ipcMain.handle(
        ClientAppearanceEnvironmentIpc.snapshot,
        async (event) => {
          removeSubscriber(event.sender)
          let state: SubscriberState
          const destroyedListener = () => removeSubscriber(event.sender, state)
          state = {
            sender: event.sender,
            buffered: terminalEvent === undefined ? [] : [terminalEvent],
            destroyedListener,
            snapshotSequence: undefined,
            installed: false,
          }
          subscribers.set(event.sender, state)
          event.sender.on("destroyed", destroyedListener)
          try {
            const snapshot = await Effect.runPromise(api.snapshot)
            state.snapshotSequence = snapshot.sequence
            return snapshot
          } catch (cause) {
            removeSubscriber(event.sender, state)
            throw cause
          }
        },
      )
      dependencies.ipcMain.handle(
        ClientAppearanceEnvironmentIpc.installed,
        (event, receipt: EncodedInstalledReceipt) => {
          Schema.decodeUnknownSync(
            DesktopClientAppearanceEnvironmentInstalledSchema,
            strictDecodeOptions,
          )(receipt)
          const state = subscribers.get(event.sender)
          if (state?.snapshotSequence === undefined) {
            throw new Error(
              "Desktop appearance environment installation requires a current snapshot receipt.",
            )
          }
          state.installed = true
          for (const buffered of state.buffered.splice(0)) {
            if (
              buffered._tag === "unavailable" ||
              buffered.sequence > state.snapshotSequence
            ) {
              state.sender.send(
                ClientAppearanceEnvironmentIpc.changed,
                buffered,
              )
            }
          }
        },
      )
      dependencies.ipcMain.handle(
        ClientAppearanceEnvironmentIpc.uninstalled,
        (event, receipt: EncodedUninstalledReceipt) => {
          Schema.decodeUnknownSync(
            DesktopClientAppearanceEnvironmentUninstalledSchema,
            strictDecodeOptions,
          )(receipt)
          removeSubscriber(event.sender)
        },
      )

      return {
        changeWorker,
        subscribers,
        removeSubscriber,
        takeTerminalCauses: () => {
          const causes = retainedTerminalCauses.splice(0)
          terminalEvent = undefined
          return causes
        },
      }
    }),
    ({ changeWorker, subscribers, removeSubscriber, takeTerminalCauses }) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const cleanupCauses: Array<Cause.Cause<never>> = []
          const removeHandler = (channel: string) =>
            Effect.exit(
              Effect.sync(() => dependencies.ipcMain.removeHandler(channel)),
            )
          for (const channel of [
            ClientAppearanceEnvironmentIpc.snapshot,
            ClientAppearanceEnvironmentIpc.installed,
            ClientAppearanceEnvironmentIpc.uninstalled,
          ]) {
            const removed = yield* removeHandler(channel)
            if (Exit.isFailure(removed)) cleanupCauses.push(removed.cause)
          }
          yield* Fiber.interrupt(changeWorker)
          for (const state of Array.from(subscribers.values())) {
            const removed = yield* Effect.exit(
              Effect.sync(() => removeSubscriber(state.sender, state)),
            )
            if (Exit.isFailure(removed)) cleanupCauses.push(removed.cause)
          }
          const retainedCauses = [...takeTerminalCauses(), ...cleanupCauses]
          if (retainedCauses.length > 0) {
            yield* Effect.failCause(sequentialCause(retainedCauses))
          }
        }),
      ),
  ).pipe(Effect.asVoid)
