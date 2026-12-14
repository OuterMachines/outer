import { DesktopSettings } from "@main/services/desktop-settings"
import { gatewayTraceSettings } from "@outer/process-environment/host"
import {
  StoredDeveloperSettingsSchema,
  appSettingsUnavailable,
  type AppSettingsGeneralPatch,
  type AppSettingsRecord,
} from "@outer/client/desktop-shell-contract"
import { app, safeStorage } from "electron"
import { Effect, Option, Schema } from "effect"

type DeveloperSettings = NonNullable<AppSettingsRecord["developer"]>
type DeveloperPatch = NonNullable<AppSettingsGeneralPatch["developer"]>
type Stored = typeof StoredDeveloperSettingsSchema.Type

const read = (): Stored =>
  Option.getOrElse(
    Schema.decodeUnknownOption(StoredDeveloperSettingsSchema)(
      DesktopSettings.getDeveloper(),
    ),
    () => ({
      enabled: false,
      exportTraces: false,
      protocol: "http/protobuf" as const,
      endpoint: "",
      revision: "",
    }),
  )

function environmentManaged() {
  return (
    process.env.OUTER_TRACE_ENVIRONMENT === "true" ||
    !!process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() ||
    !!process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim() ||
    process.env.OTEL_SDK_DISABLED?.trim().toLowerCase() === "true" ||
    process.env.OTEL_TRACES_EXPORTER?.trim() === "none"
  )
}

export function readDeveloperSettings(): DeveloperSettings {
  const { encryptedToken, ...settings } = read()
  return {
    ...settings,
    hasToken: encryptedToken !== undefined,
    host: environmentManaged()
      ? "environment"
      : app.isPackaged
        ? "desktop"
        : "workspace",
  }
}

const Credential = Schema.fromJsonString(
  Schema.Struct({
    endpoint: Schema.String,
    token: Schema.String,
  }),
)

export function saveDeveloperSettings(input: DeveloperPatch) {
  return Effect.gen(function* () {
    const current = yield* Effect.try(read)
    if (environmentManaged() || current.revision !== input.revision) {
      return yield* Effect.fail(appSettingsUnavailable())
    }
    const { bearerToken, ...configuration } = input
    let encryptedToken =
      current.endpoint === input.endpoint && bearerToken === undefined
        ? current.encryptedToken
        : undefined
    if (bearerToken) {
      if (
        !app.isPackaged ||
        !input.endpoint ||
        !(yield* Effect.tryPromise(() =>
          safeStorage.isAsyncEncryptionAvailable(),
        )) ||
        (process.platform === "linux" &&
          safeStorage.getSelectedStorageBackend() === "basic_text")
      ) {
        return yield* Effect.fail(appSettingsUnavailable())
      }
      const secret = yield* Schema.encodeEffect(Credential)({
        endpoint: input.endpoint,
        token: bearerToken,
      })
      const encrypted = yield* Effect.tryPromise(() =>
        safeStorage.encryptStringAsync(secret),
      )
      encryptedToken = Buffer.from(encrypted).toString("base64")
    }
    const saved: Stored = {
      ...configuration,
      revision: crypto.randomUUID(),
      ...(encryptedToken ? { encryptedToken } : {}),
    }
    yield* Effect.try(() => DesktopSettings.setDeveloper(saved))
    return app.isPackaged && (current.exportTraces || saved.exportTraces)
  })
}

export const desktopTraceEnvironment = Effect.gen(function* () {
  if (environmentManaged()) return gatewayTraceSettings(process.env)
  const settings = yield* Effect.try(read)
  if (!settings.enabled || !settings.exportTraces) return {}
  const env = {
    OUTER_TRACE_SCOPE: settings.traceScope ?? "agents",
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: settings.endpoint,
    OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: settings.protocol,
  }
  if (settings.encryptedToken) {
    const bytes = Buffer.from(settings.encryptedToken, "base64")
    const decrypted = yield* Effect.tryPromise(() =>
      safeStorage.decryptStringAsync(bytes),
    )
    const credential = yield* Schema.decodeUnknownEffect(Credential)(
      decrypted.result,
    )
    if (credential.endpoint !== settings.endpoint) return {}
    return {
      ...env,
      OTEL_EXPORTER_OTLP_TRACES_HEADERS:
        "Authorization=Bearer%20" + encodeURIComponent(credential.token),
    }
  }
  return env
}).pipe(Effect.orElseSucceed(() => ({})))
