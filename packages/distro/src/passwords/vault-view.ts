import { SpaceProjectionService } from "@outer/gate"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  type PasswordEntry,
  type PasswordRemoveCommand,
  type PasswordRemoveResult,
  type PasswordSaveCommand,
  type PasswordTokenSaveCommand,
  passwordApprovalOf,
  passwordScopeOf,
  type VaultPlace,
  type VaultView,
} from "@outer/gate/contracts/passwords"
import { isAccountSpace } from "@outer/gate/contracts/space-rules"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option, Redacted, type Types } from "effect"
import { KEYCHAIN_NOT_REACHABLE } from "#outer/passwords/vault"
import { PasswordRefused, PasswordVault } from "#outer/passwords/vault-service"
import { accountSpaceOf } from "#outer/plugins/account-space"
import { invalidateMcpRunPreflightCache } from "#outer/runtime/services/mcp-run-preflight"
import { personMainMount } from "#outer/spaces/main-mount"
import { spaceOperationContextForPerson } from "#outer/spaces/operation-context"

type ReachableSpace = {
  readonly id: string
  readonly kind: "account" | "space"
  readonly owned: boolean
}

const unreadable = () =>
  new PasswordRefused({
    code: "unavailable",
    message: "Your Spaces could not be read on this computer.",
  })

const reachableSpaces = (personId: string) =>
  Effect.gen(function* () {
    const owner = personRef(personId)
    const account = yield* accountSpaceOf(owner).pipe(
      Effect.orElseSucceed(() => null),
    )
    const listed = yield* (yield* SpaceProjectionService)
      .list(spaceOperationContextForPerson(personId))
      .pipe(Effect.mapError(unreadable))
    const spaces: ReadonlyArray<ReachableSpace> = listed.spaces
      .filter((space) => space.id !== account?.id && !isAccountSpace(space))
      .map((space) => ({
        id: space.id,
        kind: "space",
        owned:
          space.ownerPrincipal.kind === "context_identity" &&
          space.ownerPrincipal.contextIdentityId === owner.contextIdentityId,
      }))
    return account === null
      ? spaces
      : [{ id: account.id, kind: "account" as const, owned: true }, ...spaces]
  })

const placeView = (input: {
  readonly base: Omit<VaultPlace, "available" | "passwords">
  readonly passwords: Effect.Effect<ReadonlyArray<PasswordEntry>, unknown>
}) =>
  input.passwords.pipe(
    Effect.map(
      (passwords): VaultPlace => ({
        ...input.base,
        available: true,
        passwords,
      }),
    ),
    Effect.orElseSucceed(
      (): VaultPlace => ({
        ...input.base,
        available: false,
        passwords: [],
      }),
    ),
  )

export function vaultView(personId: string) {
  return Effect.gen(function* () {
    const vault = yield* PasswordVault
    const database = yield* SqliteGatewayDatabase
    const owner = personRef(personId)
    const spaces = yield* reachableSpaces(personId)
    const fromSpaces = yield* Effect.forEach(
      spaces,
      (space) =>
        vault.places(space.id).pipe(
          Effect.option,
          Effect.flatMap((reached) =>
            placeView({
              base: {
                spaceId: space.id,
                kind: space.kind,
                owned: space.owned,
                shared: Option.isSome(reached) && !reached.value.personal,
              },
              passwords: Option.isSome(reached)
                ? vault.entries(reached.value.space)
                : Effect.fail("custody_unavailable"),
            }),
          ),
        ),
      { concurrency: 4 },
    )
    const main = yield* personMainMount(database.db, owner.contextIdentityId)
    const keychain =
      main === undefined
        ? null
        : yield* vault.places(main.spaceId).pipe(
            Effect.map((reached) => reached.keychain),
            Effect.orElseSucceed(() => null),
          )
    const keychainPlace =
      keychain === null ||
      keychain.owner.kind !== "context_identity" ||
      keychain.owner.contextIdentityId !== owner.contextIdentityId
        ? []
        : [
            yield* placeView({
              base: {
                spaceId: keychain.spaceId,
                kind: "keychain",
                owned: true,
                shared: false,
              },
              passwords: vault.entries(keychain),
            }),
          ]
    const account = fromSpaces.filter((place) => place.kind === "account")
    const others = fromSpaces.filter((place) => place.kind !== "account")
    const externalPlaces: Array<VaultPlace> = []
    for (const space of spaces) {
      if (space.kind === "account") continue
      const snapshots = yield* vault.externalSnapshots({
        personId,
        spaceId: space.id,
      })
      for (const snapshot of snapshots) {
        const externalPlace: Types.Mutable<VaultPlace> = {
          spaceId: space.id,
          kind: "external",
          owned: space.owned,
          shared: false,
          available: snapshot.status === "ready",
          passwords: snapshot.passwords.map((password) => password.entry),
          sourceId: snapshot.handle.sourceId,
          sourceDisplayName: snapshot.handle.displayName,
          sourceStatus: snapshot.status,
          writable: snapshot.writable,
        }
        if (snapshot.vault !== undefined)
          externalPlace.sourceVault = snapshot.vault
        if (snapshot.reason !== undefined)
          externalPlace.sourceReason = snapshot.reason
        externalPlaces.push(externalPlace)
      }
    }
    return {
      places: [...account, ...keychainPlace, ...others, ...externalPlaces],
    } satisfies VaultView
  })
}

const requireReachable = (input: {
  readonly personId: string
  readonly spaceId: string
  readonly holder: PasswordSaveCommand["holder"]
}) =>
  Effect.gen(function* () {
    const spaces = yield* reachableSpaces(input.personId)
    if (!spaces.some((space) => space.id === input.spaceId))
      return yield* new PasswordRefused({
        code: "not_addressee",
        message: "A password is saved in a Space you belong to.",
      })
    const keychain =
      input.holder === "keychain"
        ? (yield* (yield* PasswordVault).places(input.spaceId)).keychain
        : undefined
    if (
      keychain === null ||
      (keychain !== undefined &&
        (keychain.owner.kind !== "context_identity" ||
          keychain.owner.contextIdentityId !==
            personRef(input.personId).contextIdentityId))
    )
      return yield* new PasswordRefused({
        code: "keychain_not_reachable",
        message: KEYCHAIN_NOT_REACHABLE,
      })
    return input.spaceId
  })

export function savePassword(input: {
  readonly personId: string
  readonly command: PasswordSaveCommand
}) {
  return Effect.gen(function* () {
    yield* requireReachable({ personId: input.personId, ...input.command })
    return yield* (yield* PasswordVault).save({
      spaceId: input.command.spaceId,
      holder: input.command.holder,
      site: input.command.site,
      username: input.command.username,
      kind: input.command.kind,
      scope: passwordScopeOf(input.command),
      secret: Redacted.make(input.command.password),
      fields: Redacted.make(input.command.fieldValues ?? {}),
      name: input.command.name,
      ...passwordApprovalOf(input.command),
      sourceId: input.command.sourceId,
      personId: input.personId,
    })
  }).pipe(
    Effect.tap(() =>
      invalidateMcpRunPreflightCache({ personId: input.personId }),
    ),
  )
}

export function saveAccountToken(input: {
  readonly personId: string
  readonly command: PasswordTokenSaveCommand
}) {
  return Effect.gen(function* () {
    const account = yield* accountSpaceOf(personRef(input.personId)).pipe(
      Effect.mapError(unreadable),
    )
    if (account === null) return yield* unreadable()
    return yield* (yield* PasswordVault).save({
      spaceId: account.id,
      holder: "keychain",
      site: input.command.site,
      username: input.command.name,
      kind: "token",
      scope: {},
      secret: Redacted.make(input.command.password),
      fields: Redacted.make({}),
      name: input.command.name,
    })
  }).pipe(
    Effect.tap(() =>
      invalidateMcpRunPreflightCache({ personId: input.personId }),
    ),
  )
}

export function removePassword(input: {
  readonly personId: string
  readonly command: PasswordRemoveCommand
}) {
  return Effect.gen(function* () {
    yield* requireReachable({ personId: input.personId, ...input.command })
    const removed = yield* (yield* PasswordVault).remove(input.command)
    yield* invalidateMcpRunPreflightCache({ personId: input.personId })
    return { removed } satisfies PasswordRemoveResult
  })
}
