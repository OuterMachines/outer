import type { ResourceObserverPublisher } from "@outer/constellation"
import { Effect, Layer, Queue, Schema, Semaphore, Stream } from "effect"
import {
  AppSettingsResultSchema,
  type AppSettingsCommand,
  type AppSettingsRecordEncoded,
  type AppSettingsResult,
} from "#internal/app-settings-contract"
import {
  OuterClientAppSettings,
  appSettingsUnavailable,
} from "#internal/app-settings"

export {
  AppSettingsCommandSchema,
  AppSettingsRecordSchema,
  AppSettingsResultSchema,
  type AppSettingsCommand,
  type AppSettingsGeneralPatch,
  type AppSettingsRecord,
  type AppSettingsResult,
  type AppSettingsUpdates,
} from "#internal/app-settings-contract"
export { appSettingsUnavailable } from "#internal/app-settings"

export const makeAppSettingsLayer = ({
  invoke,
  subscribeToChanges,
  signOut,
}: {
  readonly invoke: (command: AppSettingsCommand) => Promise<AppSettingsResult>
  readonly subscribeToChanges?: (onChange: () => void) => () => void
  readonly signOut: Effect.Effect<void, unknown>
}) =>
  Layer.effect(
    OuterClientAppSettings,
    Effect.gen(function* () {
      const semaphore = yield* Semaphore.make(1)
      const subscribers = new Set<
        ResourceObserverPublisher<AppSettingsRecordEncoded>
      >()
      const request = (command: AppSettingsCommand) =>
        Effect.tryPromise(() => invoke(command)).pipe(
          Effect.timeout("30 seconds"),
          Effect.flatMap(Schema.decodeUnknownEffect(AppSettingsResultSchema)),
          Effect.mapError(appSettingsUnavailable),
          Effect.flatMap((result) =>
            result.kind === "success"
              ? Effect.succeed(result.record)
              : Effect.fail(result.failure),
          ),
        )
      const publishLive = (record: AppSettingsRecordEncoded) =>
        Effect.forEach(subscribers, (subscriber) => subscriber.live(record), {
          discard: true,
        })
      const command = (value: AppSettingsCommand) =>
        semaphore.withPermit(request(value).pipe(Effect.flatMap(publishLive)))
      const changes = Stream.callback<void>((queue) =>
        Effect.acquireRelease(
          Effect.sync(
            () =>
              subscribeToChanges?.(() => {
                Queue.offerUnsafe(queue, undefined)
              }) ?? (() => undefined),
          ),
          (unsubscribe) => Effect.sync(unsubscribe),
        ),
      )
      return {
        observe: ({ publish }) =>
          Effect.gen(function* () {
            yield* semaphore.withPermit(
              Effect.gen(function* () {
                const record = yield* request({ kind: "read" })
                yield* publish.initial(record)
                yield* publish.drain
                subscribers.add(publish)
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    subscribers.delete(publish)
                  }),
                )
              }),
            )
            if (subscribeToChanges !== undefined)
              yield* Effect.forkScoped(
                Stream.runForEach(changes, () =>
                  command({ kind: "read" }).pipe(Effect.ignore),
                ),
              )
            yield* Effect.never
          }),
        updateGeneral: ({ patch }) => command({ kind: "update", patch }),
        runUpdate: ({ step }) =>
          command({
            kind: step === "check" ? "check-for-updates" : "install-update",
          }),
        changeCommandLine: ({ step }) =>
          command({
            kind:
              step === "install"
                ? "install-command-line"
                : "remove-command-line",
          }),
        resetData: command({ kind: "reset-data" }),
        signOut: signOut.pipe(Effect.mapError(appSettingsUnavailable)),
      }
    }),
  )
