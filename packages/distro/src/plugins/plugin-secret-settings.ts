import { isSecretRef } from "@outer/gate/contracts/account-settings"
import type { SpacePluginPin } from "@outer/gate/contracts/space-rules"
import type { GatewayRecord } from "@outer/gate/contracts/common"
import { Effect, Option, Redacted, Schema } from "effect"
import { openNamedSecret } from "#outer/passwords/vault-service"
import type { PluginArtifact } from "#outer/plugins/artifact-schemas"

const SettingsFormSchema = Schema.Struct({
  user: Schema.Struct({
    form: Schema.Struct({
      fields: Schema.Array(
        Schema.Struct({
          key: Schema.optional(Schema.String),
          sensitive: Schema.optional(Schema.Boolean),
        }),
      ),
    }),
  }),
})

export const decodeSettingsForm = Schema.decodeUnknownOption(SettingsFormSchema)

export function sensitiveKeys(
  form: Option.Option<Schema.Schema.Type<typeof SettingsFormSchema>>,
) {
  const fields = Option.match(form, {
    onNone: () => [],
    onSome: (settings) => settings.user.form.fields,
  })
  return new Set(
    fields.flatMap((field) =>
      field.sensitive === true && field.key !== undefined ? [field.key] : [],
    ),
  )
}

export function secretSettingKeys(artifact: PluginArtifact) {
  return sensitiveKeys(
    decodeSettingsForm(artifact.contributions.contributes.settings),
  )
}

export function pinSecretRefusals(input: {
  readonly pins: ReadonlyArray<SpacePluginPin>
  readonly secretKeysOf: (pin: SpacePluginPin) => ReadonlySet<string>
}) {
  return input.pins.flatMap((pin) => {
    const options = pin.options ?? {}
    return [...input.secretKeysOf(pin)].flatMap((key) => {
      const value = options[key]
      return value === undefined || value === null || isSecretRef(value)
        ? []
        : [
            `The ${pin.id} setting ${key} is secret: save it as a token in the Passwords vault and name it here as {"secret": "<name>"} instead of writing it in space.json.`,
          ]
    })
  })
}

export function hasSecretRefs(settings: GatewayRecord | null) {
  return settings !== null && Object.values(settings).some(isSecretRef)
}

export function resolvedPluginSettings(input: {
  readonly pluginId: string
  readonly spaceId: string
  readonly settings: GatewayRecord
}) {
  return Effect.gen(function* () {
    const resolved: GatewayRecord = {}
    for (const [key, value] of Object.entries(input.settings)) {
      if (!isSecretRef(value)) {
        resolved[key] = value
        continue
      }
      const opened = yield* openNamedSecret({
        spaceId: input.spaceId,
        name: value.secret,
        use: (_entry, secret) => Effect.succeed(Redacted.value(secret)),
      }).pipe(
        Effect.map(Option.some),
        Effect.catchTag("PasswordRefused", (refusal) =>
          Effect.logWarning(
            "A plugin setting names a token the Passwords vault could not open; the plugin sees it unset.",
            {
              pluginId: input.pluginId,
              setting: key,
              reason: refusal.message,
            },
          ).pipe(Effect.as(Option.none<string>())),
        ),
      )
      if (Option.isSome(opened)) resolved[key] = opened.value
    }
    return resolved
  })
}
