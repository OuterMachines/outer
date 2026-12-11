import { personRef } from "@outer/gate/contracts/context-identity"
import {
  isSecretRef,
  SecretNameSchema,
} from "@outer/gate/contracts/account-settings"
import type {
  GatewayJsonObject,
  GatewayJsonValue,
  GatewayRecord,
} from "@outer/gate/contracts/common"
import { PasswordSiteSchema } from "@outer/gate/contracts/passwords"
import type { UserPluginSettingsResult } from "@outer/gate/contracts/user-plugins"
import { Data, Effect, Option, Predicate, Redacted, Schema } from "effect"
import { PasswordRefused, PasswordVault } from "#outer/passwords/vault-service"
import { accountSpaceOf } from "#outer/plugins/account-space"
import type { LoadedPlugin } from "#outer/plugins/loaded-plugins-service"
import { changePersonPluginSetting } from "#outer/plugins/person-plugin-settings"
import { changeSpacePins } from "#outer/plugins/plugin-folders"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { spaceOwnerLabel } from "#outer/users/person-label"

export class PluginSettingsRefused extends Data.TaggedError(
  "PluginSettingsRefused",
)<{
  readonly code: "not_installed" | "not_owner" | "no_settings" | "invalid"
  readonly message: string
}> {}

const SettingsPlaceSchema = Schema.Literals(["space", "account"])
type PluginSettingsPlace = Schema.Schema.Type<typeof SettingsPlaceSchema>

const SettingsFieldSchema = Schema.Struct({
  type: Schema.String,
  scope: Schema.optional(SettingsPlaceSchema),
  key: Schema.String,
  label: Schema.String,
  hidden: Schema.optional(Schema.Boolean),
  sensitive: Schema.optional(Schema.Boolean),
  site: Schema.optional(PasswordSiteSchema),
  options: Schema.optional(
    Schema.Array(Schema.Struct({ label: Schema.String, value: Schema.String })),
  ),
  fields: Schema.optional(Schema.Array(Schema.Unknown)),
  of: Schema.optional(Schema.Struct({ fields: Schema.Array(Schema.Unknown) })),
})
type SettingsField = Schema.Schema.Type<typeof SettingsFieldSchema>

const UserSettingsFormSchema = Schema.Struct({
  userSettingsForm: Schema.Struct({
    fields: Schema.Array(Schema.Unknown),
  }),
})

const refuse = (code: PluginSettingsRefused["code"], message: string) =>
  Effect.fail(new PluginSettingsRefused({ code, message }))

const vaultRefusal = (cause: unknown) =>
  new PluginSettingsRefused({
    code: "invalid",
    message:
      cause instanceof PasswordRefused
        ? cause.message
        : "The Passwords vault could not be reached, so the setting was not saved.",
  })

export function pluginUserSettingsForm(plugin: LoadedPlugin) {
  return Option.map(
    Schema.decodeUnknownOption(UserSettingsFormSchema)(
      plugin.artifact.contributions.contributes.settings,
    ),
    (settings) => settings.userSettingsForm,
  )
}

const decodedSettingsFields = (
  fields: ReadonlyArray<unknown>,
): ReadonlyArray<SettingsField> =>
  fields.flatMap((field) =>
    Option.match(Schema.decodeUnknownOption(SettingsFieldSchema)(field), {
      onNone: () => [],
      onSome: (decoded) => [decoded],
    }),
  )

const declaredSettingsFields = (plugin: LoadedPlugin) =>
  Option.match(pluginUserSettingsForm(plugin), {
    onNone: (): ReadonlyArray<SettingsField> => [],
    onSome: (form) => decodedSettingsFields(form.fields),
  })

const keptIn = (
  field: Pick<SettingsField, "scope">,
  place: PluginSettingsPlace,
) => field.scope === undefined || field.scope === place

export const pluginSettingsFields = (
  plugin: LoadedPlugin,
  place: PluginSettingsPlace,
) =>
  declaredSettingsFields(plugin).filter(
    (field) => field.hidden !== true && keptIn(field, place),
  )

export function pluginSettingsFormFor(
  plugin: LoadedPlugin,
  place: PluginSettingsPlace,
) {
  return Option.map(pluginUserSettingsForm(plugin), (form) => ({
    ...form,
    fields: form.fields.filter((raw) =>
      Option.match(Schema.decodeUnknownOption(SettingsFieldSchema)(raw), {
        onNone: () => false,
        onSome: (field) => keptIn(field, place),
      }),
    ),
  }))
}

const secretNameFor = (pluginId: string, key: string) =>
  Schema.decodeUnknownSync(SecretNameSchema)(
    `plugin-setting.${pluginId}.${key}`
      .replaceAll(/[^A-Za-z0-9._-]/gu, "-")
      .slice(0, 128),
  )

function objectValue(
  fields: ReadonlyArray<SettingsField>,
  value: unknown,
): Option.Option<GatewayJsonValue> {
  if (!Predicate.isObject(value)) return Option.none()
  const next: Record<string, GatewayJsonValue> = {}
  for (const [key, entry] of Object.entries(value)) {
    const field = fields.find((candidate) => candidate.key === key)
    if (field === undefined || field.sensitive === true) return Option.none()
    const plain = plainValue(field, entry)
    if (Option.isNone(plain)) return Option.none()
    next[key] = plain.value
  }
  return Option.some(next)
}

function plainValue(
  field: SettingsField,
  value: unknown,
): Option.Option<GatewayJsonValue> {
  switch (field.type) {
    case "switch":
      return Predicate.isBoolean(value) ? Option.some(value) : Option.none()
    case "number":
      return Predicate.isNumber(value) && Number.isFinite(value)
        ? Option.some(value)
        : Option.none()
    case "select":
      return Predicate.isString(value) &&
        (field.options ?? []).some((option) => option.value === value)
        ? Option.some(value)
        : Option.none()
    case "text":
    case "textarea":
    case "datetime_local":
    case "path":
    case "schedule":
      return Predicate.isString(value) ? Option.some(value) : Option.none()
    case "string_array":
      return Array.isArray(value) && value.every(Predicate.isString)
        ? Option.some([...value])
        : Option.none()
    case "places":
      return Array.isArray(value) &&
        value.every(
          (entry) => Predicate.isString(entry) && entry.trim().length > 0,
        ) &&
        new Set(value).size === value.length
        ? Option.some([...value])
        : Option.none()
    case "object":
      return objectValue(decodedSettingsFields(field.fields ?? []), value)
    case "array": {
      if (!Array.isArray(value)) return Option.none()
      const itemFields = decodedSettingsFields(field.of?.fields ?? [])
      return Option.all(value.map((item) => objectValue(itemFields, item)))
    }
    default:
      return Option.none()
  }
}

export function spaceOfViewer(personId: string, space: string) {
  return Effect.gen(function* () {
    const spaces = yield* OuterSpacesRepository
    const viewer = personRef(personId)
    const owned = yield* spaces
      .getUserSpace(viewer, space)
      .pipe(Effect.orElseSucceed(() => null))
    if (owned !== null)
      return Option.some({ id: owned.id, slug: owned.slug, owned: true })
    const joined = (yield* spaces
      .listJoinedSpaces(viewer)
      .pipe(Effect.orElseSucceed(() => []))).find(
      (candidate) => candidate.slug === space || candidate.id === space,
    )
    return joined === undefined
      ? Option.none()
      : Option.some({ id: joined.id, slug: joined.slug, owned: false })
  })
}

function settingsSpace(input: {
  readonly personId: string
  readonly space: string | undefined
}) {
  return Effect.gen(function* () {
    if (input.space === undefined) {
      const account = yield* accountSpaceOf(personRef(input.personId))
      if (account === null)
        return yield* refuse("not_installed", "You have no account Space yet.")
      return { spaceId: account.id, account: true }
    }
    const space = yield* spaceOfViewer(input.personId, input.space)
    if (Option.isNone(space))
      return yield* refuse(
        "not_installed",
        `A plugin's settings are kept in a Space you own; ${input.space} is not one.`,
      )
    if (!space.value.owned)
      return yield* refuse(
        "not_owner",
        `Only ${(yield* spaceOwnerLabel(space.value.id)).name}, who owns ${space.value.slug}, changes the settings of its plugins.`,
      )
    return { spaceId: space.value.id, account: false }
  })
}

export function savePluginUserSettings(input: {
  readonly personId: string
  readonly plugin: LoadedPlugin
  readonly values: GatewayJsonObject
  readonly space?: string
}) {
  return Effect.gen(function* () {
    const target = yield* settingsSpace({
      personId: input.personId,
      space: input.space,
    })
    const view = yield* (yield* SpaceRulesStore).current(target.spaceId)
    const pin = target.account
      ? input.plugin.places.some(
          (place) => place.account && place.person === input.personId,
        )
        ? {
            id: input.plugin.pluginId,
            options:
              input.plugin.places.find(
                (place) => place.account && place.person === input.personId,
              )?.options ?? undefined,
          }
        : undefined
      : view.file.plugins.find(
          (candidate) => candidate.id === input.plugin.pluginId,
        )
    if (pin === undefined)
      return yield* refuse(
        "not_installed",
        target.account
          ? `${input.plugin.artifact.manifest.displayName} is not installed for you, so it has no settings of yours.`
          : `${input.plugin.artifact.manifest.displayName} is not turned on in that Space, so it has no settings there.`,
      )
    const fields = declaredSettingsFields(input.plugin)
    if (fields.length === 0)
      return yield* refuse(
        "no_settings",
        `${input.plugin.artifact.manifest.displayName} has no settings to change.`,
      )
    const vault = yield* PasswordVault
    const holder = target.account ? "keychain" : "space"
    const next: GatewayRecord = { ...pin.options }
    for (const [key, value] of Object.entries(input.values)) {
      const field = fields.find((candidate) => candidate.key === key)
      if (field === undefined)
        return yield* refuse(
          "invalid",
          `${input.plugin.artifact.manifest.displayName} has no setting ${key}.`,
        )
      if (!keptIn(field, target.account ? "account" : "space"))
        return yield* refuse(
          "invalid",
          field.scope === "space"
            ? `${field.label} is kept for each Space, so it is saved for the Space it is for, on that Space's plugin settings.`
            : `${field.label} is kept for your account and works in every Space, so it is saved on the plugin's page, not for one Space.`,
        )
      if (field.sensitive === true) {
        if (!Predicate.isString(value))
          return yield* refuse("invalid", `${field.label} takes text.`)
        if (field.site === undefined)
          return yield* refuse(
            "invalid",
            `${field.label} names no site, so it cannot be kept in the Passwords vault.`,
          )
        const name = secretNameFor(input.plugin.pluginId, key)
        const kept = {
          spaceId: target.spaceId,
          holder,
          site: field.site,
          username: name,
        } as const
        if (value.length === 0) {
          if (isSecretRef(next[key]))
            yield* vault.remove(kept).pipe(Effect.mapError(vaultRefusal))
          delete next[key]
          continue
        }
        yield* vault
          .save({
            ...kept,
            kind: "token",
            scope: {},
            secret: Redacted.make(value),
            fields: Redacted.make({}),
            name,
          })
          .pipe(Effect.mapError(vaultRefusal))
        next[key] = { secret: name }
        continue
      }
      const plain = plainValue(field, value)
      if (Option.isNone(plain))
        return yield* refuse(
          "invalid",
          `${field.label} does not take that value.`,
        )
      next[key] = plain.value
    }
    if (target.account)
      yield* changePersonPluginSetting({
        personId: input.personId,
        pluginId: input.plugin.pluginId,
        change: (setting) => {
          const merged: GatewayRecord = { ...setting.options }
          for (const key of Object.keys(input.values)) {
            if (key in next) merged[key] = next[key]
            else delete merged[key]
          }
          return { ...setting, options: merged }
        },
      })
    else
      yield* changeSpacePins({
        personId: input.personId,
        spaceId: target.spaceId,
        changes: [{ kind: "pin", pin: { ...pin, options: next } }],
      })
    return {
      pluginId: input.plugin.pluginId,
      settings: next,
    } satisfies UserPluginSettingsResult
  })
}
