import type { DesktopClientLocalStateHostApi } from "@main/services/client-local-state-host"
import type { OuterClientAppearanceCompareAndSet } from "@outer/client/local-state-host"
import {
  ClientLocalStateHostIpc,
  DesktopClientAppearanceCompareAndSetInputSchema,
  DesktopClientAppearanceInstalledSchema,
  type DesktopClientAppearanceLiveEvent,
} from "@outer/client/desktop-shell-contract"
import type { IpcMain, IpcMainEvent, WebContents } from "electron"
import { ipcMain } from "electron"
import { Cause, Effect, Fiber, Schema, Stream } from "effect"

const strictDecodeOptions = { onExcessProperty: "error" as const }
type EncodedCompareAndSetInput = OuterClientAppearanceCompareAndSet
interface EncodedInstalledReceipt {
  readonly version: 1
  readonly installed: true
}

interface ClientLocalStateHostIpcDependencies {
  readonly ipcMain: Pick<
    IpcMain,
    "handle" | "on" | "removeHandler" | "removeListener"
  >
  readonly isAppFrame?: (event: {
    readonly sender: { readonly id: number; readonly mainFrame: unknown }
    readonly senderFrame: { readonly url: string } | null
  }) => boolean
}

interface SubscriberState {
  readonly sender: WebContents
  readonly buffered: Array<DesktopClientAppearanceLiveEvent>
  readonly destroyedListener: () => void
  snapshotSequence: number | undefined
  installed: boolean
}

const sourceFailure = (): DesktopClientAppearanceLiveEvent => ({
  version: 1,
  _tag: "failure",
  failure: {
    version: 1,
    _tag: "local-state-host-failure",
    operation: "changes",
    reason: "source-completed",
    redacted: true,
  },
})

const response = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.match(effect, {
    onFailure: (failure) =>
      Object.freeze({ version: 1 as const, _tag: "failure" as const, failure }),
    onSuccess: (value) =>
      Object.freeze({ version: 1 as const, _tag: "success" as const, value }),
  })

export const registerClientLocalStateHostIpc = (
  api: DesktopClientLocalStateHostApi,
  dependencies: ClientLocalStateHostIpcDependencies = { ipcMain },
) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const subscribers = new Map<WebContents, SubscriberState>()
      let terminalEvent: DesktopClientAppearanceLiveEvent | undefined
      const removeSubscriber = (
        sender: WebContents,
        expected?: SubscriberState,
      ) => {
        const state = subscribers.get(sender)
        if (
          state === undefined ||
          (expected !== undefined && state !== expected)
        )
          return
        subscribers.delete(sender)
        sender.removeListener("destroyed", state.destroyedListener)
      }
      const publish = (event: DesktopClientAppearanceLiveEvent) => {
        if (event._tag === "failure") terminalEvent ??= event
        for (const state of subscribers.values()) {
          if (state.sender.isDestroyed()) {
            removeSubscriber(state.sender, state)
            continue
          }
          if (!state.installed) {
            state.buffered.push(event)
            continue
          }
          state.sender.send(ClientLocalStateHostIpc.changed, event)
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
                : Effect.sync(() => publish(sourceFailure())),
            onSuccess: () => Effect.sync(() => publish(sourceFailure())),
          }),
        ),
      )

      const requireAppFrame = (event: {
        readonly sender: { readonly id: number; readonly mainFrame: unknown }
        readonly senderFrame: { readonly url: string } | null
      }) => {
        if (dependencies.isAppFrame && !dependencies.isAppFrame(event)) {
          throw new Error("Desktop local-state IPC is unavailable.")
        }
      }

      dependencies.ipcMain.handle(ClientLocalStateHostIpc.read, (event) => {
        requireAppFrame(event)
        return Effect.runPromise(response(api.host.readAppearance))
      })
      dependencies.ipcMain.handle(
        ClientLocalStateHostIpc.compareAndSet,
        (event, value: EncodedCompareAndSetInput) => {
          requireAppFrame(event)
          return Effect.runPromise(
            response(
              api.host.compareAndSetAppearance(
                Schema.decodeUnknownSync(
                  DesktopClientAppearanceCompareAndSetInputSchema,
                  strictDecodeOptions,
                )(value),
              ),
            ),
          )
        },
      )
      dependencies.ipcMain.handle(
        ClientLocalStateHostIpc.resetCorrupt,
        (event) => {
          requireAppFrame(event)
          return Effect.runPromise(response(api.host.resetCorruptAppearance))
        },
      )
      dependencies.ipcMain.handle(
        ClientLocalStateHostIpc.allocateProfileId,
        (event) => {
          requireAppFrame(event)
          return Effect.runPromise(response(api.host.allocateThemeProfileId))
        },
      )
      dependencies.ipcMain.handle(
        ClientLocalStateHostIpc.snapshot,
        async (event) => {
          requireAppFrame(event)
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
        ClientLocalStateHostIpc.installed,
        (event, receipt: EncodedInstalledReceipt) => {
          requireAppFrame(event)
          Schema.decodeUnknownSync(
            DesktopClientAppearanceInstalledSchema,
            strictDecodeOptions,
          )(receipt)
          const state = subscribers.get(event.sender)
          if (state?.snapshotSequence === undefined) {
            throw new Error(
              "Desktop local-state installation requires a current snapshot receipt.",
            )
          }
          state.installed = true
          for (const buffered of state.buffered.splice(0)) {
            if (
              buffered._tag === "failure" ||
              buffered.sequence > state.snapshotSequence
            ) {
              state.sender.send(ClientLocalStateHostIpc.changed, buffered)
            }
          }
        },
      )
      const uninstallHandler = (event: IpcMainEvent) => {
        removeSubscriber(event.sender)
      }
      dependencies.ipcMain.on(
        ClientLocalStateHostIpc.uninstalled,
        uninstallHandler,
      )

      return {
        changeWorker,
        subscribers,
        uninstallHandler,
        removeSubscriber,
      }
    }),
    ({ changeWorker, subscribers, uninstallHandler, removeSubscriber }) =>
      Effect.gen(function* () {
        for (const channel of [
          ClientLocalStateHostIpc.read,
          ClientLocalStateHostIpc.compareAndSet,
          ClientLocalStateHostIpc.resetCorrupt,
          ClientLocalStateHostIpc.allocateProfileId,
          ClientLocalStateHostIpc.snapshot,
          ClientLocalStateHostIpc.installed,
        ]) {
          dependencies.ipcMain.removeHandler(channel)
        }
        dependencies.ipcMain.removeListener(
          ClientLocalStateHostIpc.uninstalled,
          uninstallHandler,
        )
        yield* Fiber.interrupt(changeWorker)
        for (const state of Array.from(subscribers.values())) {
          removeSubscriber(state.sender, state)
        }
      }),
  ).pipe(Effect.asVoid)
