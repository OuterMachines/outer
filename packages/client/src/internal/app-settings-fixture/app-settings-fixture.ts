import type { ResourceObserverPublisher } from "@outer/constellation"
import { Effect, Layer, Schema } from "effect"

import {
  appSettingsUnavailable,
  type AppSettingsGeneralPatch,
  type AppSettingsRecord,
  type AppSettingsRecordEncoded,
  AppSettingsRecordSchema,
  AppSettingsGeneralPatchSchema,
} from "#internal/app-settings-contract"
import {
  OuterClientAppSettings,
  type OuterClientAppSettingsService,
} from "#internal/app-settings"

export const AppSettingsFixtureId = "app-settings-record" as const

const decodeRecord = Schema.decodeUnknownSync(AppSettingsRecordSchema, {
  onExcessProperty: "error",
})
const encodeRecord = Schema.encodeSync(AppSettingsRecordSchema)

/** The mock's General page: everything on, stable channel. */
export const APP_SETTINGS_FIXTURE_RECORD: AppSettingsRecord = decodeRecord({
  version: 1,
  account: {
    name: "Sam Rivera",
    description: "Manage your account, plan, and usage.",
  },
  general: {
    launchAtLogin: true,
    menuBar: true,
    installUpdatesAutomatically: true,
    updateChannel: "stable",
  },
  updateChannels: ["stable", "beta", "local"],
  updates: { currentVersion: "0.42.0", status: "up-to-date" },
  releaseServer: { address: "http://127.0.0.1:47100/" },
  developer: {
    enabled: false,
    exportTraces: false,
    endpoint: "",
    protocol: "http/protobuf",
    host: "desktop",
    revision: "",
    hasToken: false,
  },
  commandLine: { onPath: false },
  resetData: {},
})

const definedEntries = ({
  releaseServerAddress: _releaseServerAddress,
  developer: _developer,
  ...patch
}: AppSettingsGeneralPatch): Partial<AppSettingsRecord["general"]> =>
  Schema.decodeUnknownSync(AppSettingsGeneralPatchSchema)(
    Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    ),
  )

const releaseServerAfter = (
  record: AppSettingsRecord,
  address: string | undefined,
) =>
  address === undefined || record.releaseServer === undefined
    ? Effect.succeed(record.releaseServer)
    : Effect.try(() => new URL(address.trim())).pipe(
        Effect.filterOrFail(
          (url) =>
            url.protocol === "https:" ||
            (url.protocol === "http:" &&
              /^(?:127\.\d+\.\d+\.\d+|localhost|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|(?:[a-z0-9-]+\.)+ts\.net)$/u.test(
                url.hostname,
              )),
        ),
        Effect.map((url) => ({
          address: `${url.origin}${url.pathname.replace(/\/$/u, "")}/`,
        })),
        Effect.mapError(appSettingsUnavailable),
      )

/**
 * An in-memory application settings record: every observer receives it as
 * its initial publication, and each General patch republishes it live.
 */
export const makeAppSettingsFixtureLayer = (
  initial: AppSettingsRecord = APP_SETTINGS_FIXTURE_RECORD,
): Layer.Layer<OuterClientAppSettings> =>
  Layer.sync(OuterClientAppSettings, () => {
    let record = initial
    const subscribers = new Set<
      ResourceObserverPublisher<AppSettingsRecordEncoded>
    >()
    const publishRecord = () => {
      const encoded = encodeRecord(record)
      return Effect.forEach(
        Array.from(subscribers),
        (subscriber) => subscriber.live(encoded),
        { discard: true },
      )
    }
    const service: OuterClientAppSettingsService = {
      observe: ({ publish }) =>
        Effect.gen(function* () {
          yield* publish.initial(encodeRecord(record))
          yield* publish.drain
          subscribers.add(publish)
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              subscribers.delete(publish)
            }),
          )
          yield* Effect.never
        }),
      updateGeneral: ({ patch }) =>
        Effect.gen(function* () {
          const releaseServer = yield* releaseServerAfter(
            record,
            patch.releaseServerAddress,
          )
          record = {
            ...record,
            general: { ...record.general, ...definedEntries(patch) },
          }
          if (releaseServer !== undefined) record = { ...record, releaseServer }
          if (patch.developer && record.developer) {
            const { bearerToken, ...developer } = patch.developer
            record = {
              ...record,
              developer: {
                ...developer,
                host: record.developer.host,
                revision: String(Number(record.developer.revision) + 1),
                hasToken:
                  bearerToken === undefined
                    ? record.developer.hasToken &&
                      developer.endpoint === record.developer.endpoint
                    : bearerToken !== null,
              },
            }
          }
          yield* publishRecord()
        }),
      runUpdate: ({ step }) =>
        Effect.gen(function* () {
          if (record.updates === undefined) return
          if (step === "check") {
            record = {
              ...record,
              updates: {
                ...record.updates,
                status: "available",
                availableVersion: "0.43.0",
              },
            }
            yield* publishRecord()
            return
          }
          if (
            record.updates.status === "available" ||
            record.updates.status === "download-failed"
          ) {
            record = {
              ...record,
              updates: {
                ...record.updates,
                status: "downloading",
                downloadPercent: 14,
              },
            }
            yield* publishRecord()
            yield* Effect.gen(function* () {
              for (const percent of [42, 74, 100]) {
                yield* Effect.sleep("450 millis")
                if (record.updates === undefined) return
                record = {
                  ...record,
                  updates: {
                    ...record.updates,
                    status: "downloading",
                    downloadPercent: percent,
                  },
                }
                yield* publishRecord()
              }
              yield* Effect.sleep("450 millis")
              if (record.updates === undefined) return
              record = {
                ...record,
                updates: {
                  currentVersion: record.updates.currentVersion,
                  status: "downloaded",
                  ...(record.updates.availableVersion === undefined
                    ? {}
                    : { availableVersion: record.updates.availableVersion }),
                },
              }
              yield* publishRecord()
            }).pipe(Effect.forkDetach)
            return
          }
          if (
            record.updates.status === "downloaded" ||
            record.updates.status === "install-failed"
          ) {
            const nextVersion =
              record.updates.availableVersion ?? record.updates.currentVersion
            record = {
              ...record,
              updates: { ...record.updates, restarting: true },
            }
            yield* publishRecord()
            yield* Effect.gen(function* () {
              yield* Effect.sleep("900 millis")
              record = {
                ...record,
                updates: {
                  currentVersion: nextVersion,
                  status: "up-to-date",
                },
              }
              yield* publishRecord()
            }).pipe(Effect.forkDetach)
          }
        }),
      changeCommandLine: ({ step }) =>
        Effect.suspend(() => {
          if (record.commandLine === undefined) return Effect.void
          record = {
            ...record,
            commandLine:
              step === "install"
                ? { installedPath: "/opt/homebrew/bin/outer", onPath: true }
                : { onPath: false },
          }
          return publishRecord()
        }),
      resetData: Effect.void,
      signOut: Effect.void,
    }
    return service
  })
