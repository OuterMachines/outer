import {
  PASSWORD_ONE_TIME_CODE_FIELD,
  PasswordFieldNameSchema,
  PasswordMethodSchema,
  PasswordPathPrefixSchema,
  PasswordSiteSchema,
  PasswordUsernameSchema,
  passwordApprovalOf,
  passwordScopeOf,
  passwordSiteIsLocal,
  passwordSiteIsLocalSuffix,
  passwordSiteIsLoopback,
  type PasswordEntry,
  type PasswordKind,
  type PasswordSourceStatus,
} from "@outer/gate/contracts/passwords"
import type {
  RuntimePasswordSourceEntry,
  RuntimePasswordSourceSaveInput,
  RuntimePasswordSourceStatusResult,
} from "@outer/services/password-source"
import { Clock, Effect, Option, Redacted, Schema, type Types } from "effect"
import { parse } from "tldts"
import { oneTimeCode, oneTimeCodeSetup } from "#outer/passwords/one-time-code"
import { PasswordRefused } from "#outer/passwords/vault-service"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import {
  listActiveGatewayPluginRuntimeSourcesForUser,
  pluginScopeForSpace,
} from "#outer/plugins/plugin-sources"
import {
  type GatewayPluginArtifactRuntimeSource,
  metadataString,
  sourceProviderCapabilities,
} from "#outer/plugins/runtime-source-schema"
import { PluginArtifactHost } from "#outer/runtime/services/plugin-runtime/artifact-host"
import { artifactPasswordSourceRuntime } from "#outer/runtime/services/plugin-runtime/artifact-service-proxies"
import { PluginRuntimeLogger } from "#outer/runtime/services/plugin-runtime/plugin-runtime-logger"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"

export type ExternalPasswordSourceHandle = {
  readonly sourceId: string
  readonly pluginId: string
  readonly passwordSourceId: string
  readonly displayName: string
  readonly writableDeclared: boolean
  readonly source: GatewayPluginArtifactRuntimeSource
}

export type ExternalHeldPassword = {
  readonly handle: ExternalPasswordSourceHandle
  readonly externalId: string
  readonly entry: PasswordEntry
}

export type ExternalSourceSnapshot = {
  readonly handle: ExternalPasswordSourceHandle
  readonly status: PasswordSourceStatus
  readonly writable: boolean
  readonly vault?: string
  readonly reason?: string
  readonly passwords: ReadonlyArray<ExternalHeldPassword>
}

const isOwnSite = (site: string) => {
  if (
    !Schema.is(PasswordSiteSchema)(site) ||
    passwordSiteIsLoopback(site) ||
    passwordSiteIsLocalSuffix(site)
  )
    return false
  const parsed = parse(site, { allowPrivateDomains: true })
  if (
    passwordSiteIsLocal(site) &&
    parsed.isIcann !== true &&
    parsed.isPrivate !== true
  )
    return true
  if (parsed.isIp === true) return false
  return parsed.domain !== null
}

const normalizeFields = (
  fields: ReadonlyArray<string> | undefined,
): ReadonlyArray<string> | undefined => {
  if (fields === undefined || fields.length === 0) return undefined
  const valid = [
    ...new Set(
      fields
        .map((name) => name.trim().toLowerCase())
        .filter((name) => Schema.is(PasswordFieldNameSchema)(name)),
    ),
  ].toSorted()
  return valid.length === 0 ? undefined : valid
}

const normalizePaths = (
  paths: ReadonlyArray<string> | undefined,
): ReadonlyArray<string> | undefined => {
  if (paths === undefined || paths.length === 0) return undefined
  const valid = paths.filter((path) =>
    Schema.is(PasswordPathPrefixSchema)(path),
  )
  return valid.length === 0 ? undefined : valid
}

const normalizeMethods = (
  methods: ReadonlyArray<string> | undefined,
): ReadonlyArray<string> | undefined => {
  if (methods === undefined || methods.length === 0) return undefined
  const valid = methods
    .map((method) => method.trim().toUpperCase())
    .filter((method) => Schema.is(PasswordMethodSchema)(method))
  return valid.length === 0 ? undefined : valid
}

const toHeldPassword = (
  handle: ExternalPasswordSourceHandle,
  raw: RuntimePasswordSourceEntry,
): ExternalHeldPassword | null => {
  const site = raw.site.trim().toLowerCase()
  const username = raw.username.trim()
  if (
    raw.externalId.trim().length === 0 ||
    !isOwnSite(site) ||
    !Schema.is(PasswordUsernameSchema)(username)
  )
    return null
  const fields = normalizeFields(raw.fields)
  const paths = normalizePaths(raw.paths)
  const methods = normalizeMethods(raw.methods)
  const vault = raw.vault?.trim()
  const entry: Types.Mutable<PasswordEntry> = {
    site,
    username,
    kind: raw.kind,
    holder: "external",
    ...passwordScopeOf({ paths, methods }),
    ...passwordApprovalOf(raw),
    sourceId: handle.sourceId,
    sourceDisplayName: handle.displayName,
  }
  if (fields !== undefined) entry.fields = fields
  if (vault !== undefined && vault.length > 0) entry.sourceVault = vault
  return {
    handle,
    externalId: raw.externalId,
    entry,
  }
}

export function discoverExternalPasswordSources(input: {
  readonly personId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const loaded = yield* Effect.serviceOption(LoadedPlugins)
    const artifactHost = yield* Effect.serviceOption(PluginArtifactHost)
    const runtimeLogger = yield* Effect.serviceOption(PluginRuntimeLogger)
    const empty: ReadonlyArray<ExternalPasswordSourceHandle> = []
    if (
      Option.isNone(loaded) ||
      Option.isNone(artifactHost) ||
      Option.isNone(runtimeLogger)
    )
      return empty
    const scope = yield* pluginScopeForSpace({
      spaceId: input.spaceId,
      personId: input.personId,
    })
    const emptySources: ReadonlyArray<GatewayPluginArtifactRuntimeSource> = []
    const active = yield* listActiveGatewayPluginRuntimeSourcesForUser(
      input.personId,
      { scope },
    ).pipe(Effect.orElseSucceed(() => emptySources))
    const handles: Array<ExternalPasswordSourceHandle> = []
    for (const source of active) {
      const capabilities = sourceProviderCapabilities(source, "password_source")
      for (const capability of capabilities) {
        const passwordSourceId =
          metadataString(capability.passwordSourceId) ??
          metadataString(capability.id)
        if (!passwordSourceId) continue
        const displayName =
          metadataString(capability.displayName) ?? source.pluginId
        handles.push({
          sourceId: `${source.pluginId}:${passwordSourceId}`,
          pluginId: source.pluginId,
          passwordSourceId,
          displayName,
          writableDeclared: capability.writable === true,
          source,
        })
      }
    }
    return handles
  })
}

export function inspectExternalPasswordSource(input: {
  readonly handle: ExternalPasswordSourceHandle
  readonly personId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const runtime = yield* artifactPasswordSourceRuntime({
      source: input.handle.source,
      personId: input.personId,
      spaceId: input.spaceId,
      passwordSourceId: input.handle.passwordSourceId,
    })
    const status = yield* Effect.tryPromise({
      try: () => runtime.status({ spaceId: input.spaceId }),
      catch: (cause) => cause,
    }).pipe(
      Effect.orElseSucceed(
        (cause): RuntimePasswordSourceStatusResult => ({
          status: "unavailable",
          writable: false,
          reason: messageFromUnknown(cause),
        }),
      ),
    )
    if (status.status !== "ready") {
      const snapshot: Types.Mutable<ExternalSourceSnapshot> = {
        handle: input.handle,
        status: status.status,
        writable: false,
        passwords: [],
      }
      if (status.vault !== undefined) snapshot.vault = status.vault
      if (status.reason !== undefined) snapshot.reason = status.reason
      return snapshot
    }
    const listed = yield* Effect.tryPromise({
      try: () => runtime.list({ spaceId: input.spaceId }),
      catch: (cause) => cause,
    }).pipe(
      Effect.map((result) => ({ ok: true as const, result })),
      Effect.orElseSucceed((cause) => ({
        ok: false as const,
        reason: messageFromUnknown(cause),
      })),
    )
    if (!listed.ok) {
      const snapshot: Types.Mutable<ExternalSourceSnapshot> = {
        handle: input.handle,
        status: "unavailable",
        writable: false,
        reason: listed.reason,
        passwords: [],
      }
      if (status.vault !== undefined) snapshot.vault = status.vault
      return snapshot
    }
    const passwords = listed.result.entries
      .map((entry) => toHeldPassword(input.handle, entry))
      .filter((entry): entry is ExternalHeldPassword => entry !== null)
    const snapshot: Types.Mutable<ExternalSourceSnapshot> = {
      handle: input.handle,
      status: "ready",
      writable: status.writable && input.handle.writableDeclared,
      passwords,
    }
    if (status.vault !== undefined) snapshot.vault = status.vault
    if (status.reason !== undefined) snapshot.reason = status.reason
    return snapshot
  }).pipe(
    Effect.orElseSucceed(
      (cause): ExternalSourceSnapshot => ({
        handle: input.handle,
        status: "unavailable",
        writable: false,
        reason: messageFromUnknown(cause),
        passwords: [],
      }),
    ),
  )
}

export function openExternalPassword(input: {
  readonly held: ExternalHeldPassword
  readonly personId: string
  readonly spaceId: string
  readonly wantedFields: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const runtime = yield* artifactPasswordSourceRuntime({
      source: input.held.handle.source,
      personId: input.personId,
      spaceId: input.spaceId,
      passwordSourceId: input.held.handle.passwordSourceId,
    }).pipe(
      Effect.mapError(
        () =>
          new PasswordRefused({
            code: "source_unavailable",
            message: `${input.held.handle.displayName} is not reachable right now, so the password was not opened.`,
          }),
      ),
    )
    const openInput =
      input.wantedFields.length === 0
        ? { externalId: input.held.externalId, spaceId: input.spaceId }
        : {
            externalId: input.held.externalId,
            fields: [...input.wantedFields],
            spaceId: input.spaceId,
          }
    const opened = yield* Effect.tryPromise({
      try: () => runtime.open(openInput),
      catch: (cause) => cause,
    }).pipe(
      Effect.mapError((cause) => {
        const message = messageFromUnknown(cause)
        const locked =
          /not\s+(?:currently\s+)?signed\s+in|locked|sign.?in|authenticate|biometric|touch.?id/iu.test(
            message,
          )
        return new PasswordRefused({
          code: locked ? "source_locked" : "source_unavailable",
          message: locked
            ? `${input.held.handle.displayName} is locked; unlock it and try again.`
            : `${input.held.handle.displayName} could not open this password: ${message}`,
        })
      }),
    )
    const at = yield* Clock.currentTimeMillis
    const storedFields = opened.fields ?? {}
    const resolvedEntries: Array<readonly [string, string]> = []
    for (const name of input.wantedFields) {
      if (name === PASSWORD_ONE_TIME_CODE_FIELD) {
        if (opened.oneTimeCode !== undefined && opened.oneTimeCode.length > 0) {
          resolvedEntries.push([name, opened.oneTimeCode])
          continue
        }
        const seed = storedFields[name]
        if (seed !== undefined) {
          const setup = oneTimeCodeSetup(seed)
          if (Option.isSome(setup))
            resolvedEntries.push([name, oneTimeCode(setup.value, at)])
        }
        continue
      }
      const value = storedFields[name]
      if (value !== undefined) resolvedEntries.push([name, value])
    }
    const resolvedFields: Readonly<Record<string, string>> =
      Object.fromEntries(resolvedEntries)
    return {
      secret: Redacted.make(opened.secret),
      fields: Redacted.make(resolvedFields),
    }
  })
}

export function saveExternalPassword(input: {
  readonly handle: ExternalPasswordSourceHandle
  readonly personId: string
  readonly spaceId: string
  readonly site: string
  readonly username: string
  readonly kind: PasswordKind
  readonly secret: Redacted.Redacted
  readonly fields: Redacted.Redacted<Readonly<Record<string, string>>>
  readonly vault?: string | undefined
}) {
  return Effect.gen(function* () {
    const runtime = yield* artifactPasswordSourceRuntime({
      source: input.handle.source,
      personId: input.personId,
      spaceId: input.spaceId,
      passwordSourceId: input.handle.passwordSourceId,
    }).pipe(
      Effect.mapError(
        () =>
          new PasswordRefused({
            code: "source_unavailable",
            message: `${input.handle.displayName} is not reachable right now, so nothing was saved.`,
          }),
      ),
    )
    if (runtime.save === undefined || !input.handle.writableDeclared)
      return yield* new PasswordRefused({
        code: "invalid_request",
        message: `${input.handle.displayName} is read-only and cannot save passwords.`,
      })
    const fieldValues = Redacted.value(input.fields)
    const saveInput: Types.Mutable<RuntimePasswordSourceSaveInput> = {
      site: input.site,
      username: input.username,
      kind: input.kind,
      secret: Redacted.value(input.secret),
      spaceId: input.spaceId,
    }
    if (Object.keys(fieldValues).length > 0) saveInput.fields = fieldValues
    if (input.vault !== undefined) saveInput.vault = input.vault
    const saveFn = runtime.save
    const saved = yield* Effect.tryPromise({
      try: () => saveFn(saveInput),
      catch: (cause) => cause,
    }).pipe(
      Effect.mapError((cause) => {
        const message = messageFromUnknown(cause)
        const locked =
          /not\s+(?:currently\s+)?signed\s+in|locked|sign.?in|authenticate|biometric|touch.?id/iu.test(
            message,
          )
        return new PasswordRefused({
          code: locked ? "source_locked" : "source_unavailable",
          message: locked
            ? `${input.handle.displayName} is locked; unlock it before saving.`
            : `${input.handle.displayName} could not save the password: ${message}`,
        })
      }),
    )
    const fields = normalizeFields(saved.fields)
    const vault = saved.vault?.trim()
    const entry: Types.Mutable<PasswordEntry> = {
      site: saved.site.trim().toLowerCase(),
      username: saved.username.trim(),
      kind: saved.kind,
      holder: "external",
      sourceId: input.handle.sourceId,
      sourceDisplayName: input.handle.displayName,
    }
    if (fields !== undefined) entry.fields = fields
    if (vault !== undefined && vault.length > 0) entry.sourceVault = vault
    return entry
  })
}
