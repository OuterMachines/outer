import type { PluginAccountKind } from "@outer/gate/contracts/account-settings"
import type { UserPluginAccountsChangeInput } from "@outer/gate/contracts/user-plugins"
import { Data, Effect, Redacted } from "effect"
import type { GatewayProviderAuthCredential } from "#outer/gateway/http/types"
import {
  type LoadedPlugin,
  LoadedPlugins,
} from "#outer/plugins/loaded-plugins-service"
import { modelAccountRows } from "#outer/plugins/model-accounts"
import {
  changePluginAccounts,
  keepImportedAccount,
  loginProviderOf,
  removePluginAccount,
} from "#outer/plugins/plugin-accounts"
import { providerAuthAccountLabel } from "#outer/users/provider-auth-account-identity"

export class ModelLoginUnavailable extends Data.TaggedError(
  "ModelLoginUnavailable",
)<{
  readonly message: string
}> {}

type ModelLoginKind = {
  readonly plugin: LoadedPlugin
  readonly kind: PluginAccountKind
}

const signsIn = (kind: PluginAccountKind) =>
  kind.type === "oauth" || kind.type === "device_code"

function modelLoginKinds(personId: string) {
  return Effect.gen(function* () {
    const plugins = (yield* (yield* LoadedPlugins).accountPinsFor({
      person: personId,
    })).filter((pin): pin is LoadedPlugin => "artifact" in pin)
    return plugins.flatMap((plugin) =>
      (plugin.artifact.contributions.contributes.accounts?.kinds ?? []).flatMap(
        (kind): ReadonlyArray<ModelLoginKind> =>
          kind.providerId === undefined ? [] : [{ plugin, kind }],
      ),
    )
  })
}

function modelLoginKind(input: {
  readonly personId: string
  readonly providerId: string
  readonly accepts: (kind: PluginAccountKind) => boolean
  readonly missing: string
}) {
  return Effect.gen(function* () {
    const found = (yield* modelLoginKinds(input.personId)).find(
      ({ kind }) =>
        loginProviderOf(kind) === input.providerId && input.accepts(kind),
    )
    if (found === undefined)
      return yield* new ModelLoginUnavailable({ message: input.missing })
    return found
  })
}

function change(
  personId: string,
  login: ModelLoginKind,
  accountChange: UserPluginAccountsChangeInput,
) {
  return changePluginAccounts({
    personId,
    plugin: login.plugin,
    change: accountChange,
  }).pipe(Effect.map((changed) => changed.signIn))
}

export function connectModelLogin(input: {
  readonly personId: string
  readonly pluginOwnerPersonId?: string | undefined
  readonly providerId: string
  readonly type: "api_key" | "token"
  readonly secret: Redacted.Redacted
  readonly label?: string | undefined
}) {
  return Effect.gen(function* () {
    const login = yield* modelLoginKind({
      personId: input.pluginOwnerPersonId ?? input.personId,
      providerId: input.providerId,
      accepts: (kind) => kind.type === input.type,
      missing: `No plugin you use signs in to ${input.providerId} with ${input.type === "api_key" ? "an API key" : "a token"}.`,
    })
    yield* change(input.personId, login, {
      action: "add",
      kindId: login.kind.id,
      secret: Redacted.value(input.secret),
      ...(input.label !== undefined ? { label: input.label } : {}),
    })
  })
}

export function startModelSignIn(input: {
  readonly personId: string
  readonly providerId: string
}) {
  return Effect.gen(function* () {
    const login = yield* modelLoginKind({
      ...input,
      accepts: signsIn,
      missing: `No plugin you use signs in to ${input.providerId} on its own page.`,
    })
    return yield* change(input.personId, login, {
      action: "sign_in",
      kindId: login.kind.id,
    })
  })
}

export function answerModelSignIn(input: {
  readonly personId: string
  readonly providerId: string
  readonly loginId: string
  readonly value?: string | undefined
  readonly cancel: boolean
}) {
  return Effect.gen(function* () {
    const login = yield* modelLoginKind({
      ...input,
      accepts: signsIn,
      missing: `No plugin you use signs in to ${input.providerId} on its own page.`,
    })
    if (input.cancel)
      return yield* change(input.personId, login, {
        action: "sign_in_cancel",
        loginId: input.loginId,
      })
    const answer: UserPluginAccountsChangeInput =
      input.value === undefined
        ? { action: "sign_in_continue", loginId: input.loginId }
        : {
            action: "sign_in_continue",
            loginId: input.loginId,
            value: input.value,
          }
    return yield* change(input.personId, login, answer)
  })
}

export function importModelLogin(input: {
  readonly personId: string
  readonly providerId: string
  readonly importSource: string
  readonly credential: GatewayProviderAuthCredential
}) {
  return Effect.gen(function* () {
    const credential = input.credential
    const login = yield* modelLoginKind({
      personId: input.personId,
      providerId: input.providerId,
      accepts: (kind) =>
        credential.type === "api_key"
          ? kind.type === "api_key"
          : kind.type !== "api_key",
      missing: `No plugin you use keeps ${input.providerId} sign-ins.`,
    })
    const identity =
      credential.type === "api_key"
        ? `${login.kind.label} …${credential.key.slice(-4)}`
        : (providerAuthAccountLabel(credential) ??
          credential.accountId?.trim() ??
          `${login.kind.label} from ${input.importSource}`)
    return yield* keepImportedAccount({
      personId: input.personId,
      plugin: login.plugin,
      kind: login.kind,
      identity,
      secret: Redacted.make(JSON.stringify(credential)),
      importSource: input.importSource,
    })
  })
}

export function removeModelLogins(input: {
  readonly personId: string
  readonly providerId: string
  readonly accountId?: string | undefined
}) {
  return Effect.gen(function* () {
    const rows = (yield* modelAccountRows(input.personId)).filter(
      (row) =>
        row.providerId === input.providerId &&
        (input.accountId === undefined || row.accountId === input.accountId),
    )
    for (const row of rows) yield* removePluginAccount(row)
    return rows.length
  })
}
