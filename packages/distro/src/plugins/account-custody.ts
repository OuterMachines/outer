import {
  decodeSecretStoreRef,
  RuntimeSecretStoreService,
  SecretStoreRefSchema,
} from "@outer/services/secret-store"
import { Effect, Option, Redacted, Schema } from "effect"
import { durableIdentityBase64Url } from "#outer/crypto/hash"

const COMPUTER_CUSTODY_SCOPE = "plugin-account"

const isSecretStoreRef = Schema.is(SecretStoreRefSchema)

export function computerSecretRef(input: {
  readonly personId: string
  readonly accountId: string
}) {
  return Effect.gen(function* () {
    const owner = yield* durableIdentityBase64Url(
      "outer.plugin-account.owner.v1",
      [input.personId],
    )
    const account = yield* durableIdentityBase64Url(
      "outer.plugin-account.secret.v1",
      [input.accountId],
    )
    return decodeSecretStoreRef(
      `${COMPUTER_CUSTODY_SCOPE}:${owner}/account:${account}`,
    )
  })
}

export function keepOnComputer(input: {
  readonly personId: string
  readonly accountId: string
  readonly secret: Redacted.Redacted
}) {
  return Effect.gen(function* () {
    const ref = yield* computerSecretRef(input)
    yield* (yield* RuntimeSecretStoreService)
      .set({ ref, value: Redacted.value(input.secret) })
      .pipe(Effect.orDie)
    return ref
  }).pipe(Effect.orDie)
}

export function readOnComputer(secretName: string) {
  return Effect.gen(function* () {
    if (!isSecretStoreRef(secretName)) return Option.none<Redacted.Redacted>()
    const held = yield* (yield* RuntimeSecretStoreService)
      .get({ ref: secretName })
      .pipe(Effect.orElseSucceed(() => null))
    return held === null
      ? Option.none<Redacted.Redacted>()
      : Option.some(Redacted.make(held.value))
  })
}

export function secretMissingOnComputer(row: {
  readonly custody: string
  readonly secretName: string
}) {
  return row.custody === "computer" && isSecretStoreRef(row.secretName)
    ? Effect.flatMap(RuntimeSecretStoreService, (store) =>
        store.get({ ref: row.secretName }).pipe(
          Effect.map((held) => held === null),
          Effect.orElseSucceed(() => false),
        ),
      )
    : Effect.succeed(false)
}

export function unreadableHere(input: {
  readonly type: string | null
  readonly label?: string
}) {
  const what =
    input.type === "api_key"
      ? "key"
      : input.type === "token"
        ? "token"
        : "sign-in"
  const named =
    input.label === undefined ? `this ${what}` : `the ${what} ${input.label}`
  const again =
    input.type === "api_key"
      ? "Paste a new key."
      : input.type === "token"
        ? "Paste a new token."
        : "Sign in again."
  return `This computer can't read ${named}. ${again}`
}

export function forgetOnComputer(secretName: string) {
  return Effect.gen(function* () {
    if (!isSecretStoreRef(secretName)) return
    yield* (yield* RuntimeSecretStoreService)
      .remove({ ref: secretName })
      .pipe(Effect.ignore)
  })
}
