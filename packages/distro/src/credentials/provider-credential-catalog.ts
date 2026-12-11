import type {
  AccountAgent,
  AccountAgentHarness,
  AccountSettings,
} from "@outer/gate/contracts/account-settings"
import type { ExecutionProviderAuthProfile } from "@outer/gate/contracts/execution-credentials"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { Context, Data, Effect, Layer } from "effect"
import { currentCollectiveMembers } from "#outer/collectives/collective-standing"
import { executionProviderAuthProfiles } from "#outer/credentials/provider-auth-projection"
import { outerServerSettings } from "#outer/database/identity-auth-schema"
import { accountInPlaceOf } from "#outer/plugins/replaced-accounts"
import { spaceOwnerOf, spaceStanding } from "#outer/spaces/space-standing"
import { isSharedSpaceRoomMember } from "#outer/spaces/shared-rooms/room-stream"
import {
  remoteRoomBridgedAccountSettings,
  remoteRoomBridgedProfile,
} from "#outer/spaces/shared-rooms/room-member-bridge"
import { AccountSettingsReader } from "#outer/users/account-files"
import {
  chooseProviderAccountAcrossFamilies,
  type HarnessSelections,
  withHarnessSelections,
} from "#outer/users/provider-account-choice"
import type { ProviderAuthPinnedConnection } from "#outer/users/provider-auth-repository"
import { OuterUsersRepository } from "#outer/users/repository"

type ProviderCredentialCatalogErrorReason =
  | "unavailable"
  | "chosen_unavailable"
  | "storage_failed"

export class ProviderCredentialCatalogError extends Data.TaggedError(
  "ProviderCredentialCatalogError",
)<{
  readonly reason: ProviderCredentialCatalogErrorReason
  readonly message: string
}> {}

export type ProviderCredentialConnection = {
  readonly connectionId: string
  readonly profile: ExecutionProviderAuthProfile
  readonly selected: boolean
}

export type ChosenProviderConnection = ProviderAuthPinnedConnection & {
  readonly chosenFor: {
    readonly processorId: string
    readonly agentId?: string | undefined
  }
}

export type ProviderCredentialCatalogApi = {
  readonly get: (input: {
    readonly personId: string
    readonly providerId: string
    readonly connectionId?: string
    readonly spaceId?: string | undefined
  }) => Effect.Effect<
    ExecutionProviderAuthProfile,
    ProviderCredentialCatalogError
  >
  readonly resolve: (input: {
    readonly personId: string
    readonly providerId: string
    readonly processorId: string
    readonly agentId?: string | undefined
    readonly spaceId?: string | undefined
  }) => Effect.Effect<
    ProviderCredentialConnection,
    ProviderCredentialCatalogError
  >
  readonly resolverFor: (input: {
    readonly personId: string
    readonly processorId: string
    readonly agentId?: string | undefined
    readonly spaceId?: string | undefined
  }) => Effect.Effect<
    ProviderConnectionResolver,
    ProviderCredentialCatalogError
  >
  readonly agentHarness: (input: {
    readonly personId: string
    readonly processorId: string
    readonly agentId?: string | undefined
    readonly spaceId?: string | undefined
  }) => Effect.Effect<
    AccountAgentHarness | undefined,
    ProviderCredentialCatalogError
  >
  readonly agent: (input: {
    readonly personId: string
    readonly agentId?: string | undefined
    readonly spaceId?: string | undefined
  }) => Effect.Effect<AccountAgent | undefined, ProviderCredentialCatalogError>
  readonly requireReconnect: (input: {
    readonly personId: string
    readonly connectionId: string
    readonly credentialVersionId: string | undefined
  }) => Effect.Effect<boolean, ProviderCredentialCatalogError>
  readonly connectionPerson: (
    input: ModelConnectionSubject,
  ) => Effect.Effect<string, ProviderCredentialCatalogError>
}

export type ProviderConnectionResolver = (
  providerId: string,
) => Effect.Effect<ProviderCredentialConnection, ProviderCredentialCatalogError>

export type ModelConnectionSubject = {
  readonly spaceId: string
  readonly actingPersonId: string
}

export class ProviderCredentialCatalog extends Context.Service<
  ProviderCredentialCatalog,
  ProviderCredentialCatalogApi
>()("@outer/distro/ProviderCredentialCatalog") {}

const unavailable = () =>
  new ProviderCredentialCatalogError({
    reason: "unavailable",
    message: "The requested provider credential reference is unavailable.",
  })

const chosenUnavailable = (input: {
  readonly providerId: string
  readonly accountId: string
  readonly label: string | undefined
}) =>
  new ProviderCredentialCatalogError({
    reason: "chosen_unavailable",
    message: `The login chosen for this agent, ${input.label ?? `account …${input.accountId.slice(-4)}`}, cannot sign in to ${input.providerId} on this computer, so this Task does not run on another account in its place.`,
  })

const storageFailed = () =>
  new ProviderCredentialCatalogError({
    reason: "storage_failed",
    message:
      "Provider credential custody could not be read or projected safely.",
  })

function agentHarnessAccounts(
  settings: AccountSettings | null,
  agentId: string,
  processorId: string,
): HarnessSelections {
  const harness = settings?.agents?.[agentId]?.harnesses.find(
    (entry) => entry.processorId === processorId,
  )
  if (harness === undefined) return {}
  return Object.fromEntries(
    Object.entries(harness.accounts ?? {}).flatMap(([family, accountId]) =>
      accountId === null ? [] : [[family, { [processorId]: accountId }]],
    ),
  )
}

function agentHarnessSkippedFamilies(
  settings: AccountSettings | null,
  agentId: string,
  processorId: string,
): ReadonlySet<string> {
  const harness = settings?.agents?.[agentId]?.harnesses.find(
    (entry) => entry.processorId === processorId,
  )
  return new Set(
    Object.entries(harness?.accounts ?? {}).flatMap(([family, accountId]) =>
      accountId === null ? [family] : [],
    ),
  )
}

function selectionsInPlace(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly personId: string
  readonly selections: HarnessSelections
  readonly held: ReadonlySet<string>
}): HarnessSelections {
  return Object.fromEntries(
    Object.entries(input.selections).map(([family, byProcessor]) => [
      family,
      Object.fromEntries(
        Object.entries(byProcessor).map(([processorId, accountId]) => [
          processorId,
          accountInPlaceOf({ ...input, accountId }),
        ]),
      ),
    ]),
  )
}

export function collectiveConnectionPerson(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly collectiveContextId: string
    readonly actingPersonId: string
  },
) {
  return Effect.gen(function* () {
    const computerOwner = (yield* database.db
      .select({ personId: outerServerSettings.hostOwnerPersonId })
      .from(outerServerSettings)
      .get())?.personId
    if (
      computerOwner === undefined ||
      computerOwner === null ||
      computerOwner === input.actingPersonId
    )
      return input.actingPersonId
    const members = new Set(
      (yield* currentCollectiveMembers(
        database,
        input.collectiveContextId,
      )).map((member) => member.contextIdentityId),
    )
    return members.has(input.actingPersonId) && members.has(computerOwner)
      ? computerOwner
      : input.actingPersonId
  })
}

export const providerCredentialCatalogLayer = Layer.effect(
  ProviderCredentialCatalog,
  Effect.gen(function* () {
    const users = yield* OuterUsersRepository
    const settings = yield* AccountSettingsReader
    const database = yield* SqliteGatewayDatabase
    const connectionPerson = (input: ModelConnectionSubject) =>
      Effect.gen(function* () {
        const owner = yield* spaceOwnerOf(database, input.spaceId)
        if (owner === undefined) return input.actingPersonId
        if (owner.kind === "collective")
          return yield* collectiveConnectionPerson(database, {
            collectiveContextId: owner.id,
            actingPersonId: input.actingPersonId,
          })
        if (
          owner.kind !== "context_identity" ||
          owner.id === input.actingPersonId
        )
          return input.actingPersonId
        const standing = yield* spaceStanding(database, {
          spaceId: input.spaceId,
          contextIdentityId: input.actingPersonId,
        })
        if (standing?.kind !== "member") return input.actingPersonId
        // Amp's split (Ruling 34): in a cross-person shared Space room, the
        // Space's own agent runs under the owner (actingPersonId === owner.id),
        // while work started for a guest runs under that guest's own accounts.
        if (
          yield* isSharedSpaceRoomMember(database, {
            spaceId: input.spaceId,
            personId: input.actingPersonId,
          })
        )
          return input.actingPersonId
        return owner.id
      }).pipe(
        Effect.mapError(storageFailed),
        Effect.catchDefect(() => Effect.fail(storageFailed())),
      )
    const read = (input: {
      readonly personId: string
      readonly providerId: string
      readonly connectionId?: string | undefined
      readonly spaceId?: string | undefined
    }) =>
      users
        .listProviderAuth(
          input.personId,
          input.connectionId === undefined
            ? undefined
            : {
                providerId: input.providerId,
                connectionId: input.connectionId,
              },
        )
        .pipe(
          Effect.map((records) =>
            executionProviderAuthProfiles(
              records,
              new Set([input.providerId]),
            ).find((profile) => profile.providerId === input.providerId),
          ),
          Effect.catchDefect(() => Effect.fail(storageFailed())),
          Effect.flatMap((profile) => {
            if (profile?.connected && profile.credentialRef) {
              return Effect.succeed(profile)
            }
            const bridged = remoteRoomBridgedProfile(
              input.personId,
              input.providerId,
              input.spaceId,
            )
            return bridged !== undefined
              ? Effect.succeed(bridged)
              : Effect.fail(unavailable())
          }),
        )
    const selectionsFor = (input: {
      readonly personId: string
      readonly processorId: string
      readonly agentId?: string | undefined
    }) => {
      const agentId = input.agentId
      return agentId === undefined
        ? Effect.succeed<HarnessSelections>({})
        : settings
            .settingsFor(input.personId)
            .pipe(
              Effect.map((found) =>
                agentHarnessAccounts(found, agentId, input.processorId),
              ),
            )
    }
    const skippedFor = (input: {
      readonly personId: string
      readonly processorId: string
      readonly agentId?: string | undefined
    }) => {
      const agentId = input.agentId
      return agentId === undefined
        ? Effect.succeed<ReadonlySet<string>>(new Set())
        : settings
            .settingsFor(input.personId)
            .pipe(
              Effect.map((found) =>
                agentHarnessSkippedFamilies(found, agentId, input.processorId),
              ),
            )
    }
    const resolverFor = (input: {
      readonly personId: string
      readonly processorId: string
      readonly agentId?: string | undefined
      readonly spaceId?: string | undefined
    }) =>
      Effect.all([
        users.listProviderAuthAccounts(input.personId),
        selectionsFor(input).pipe(Effect.mapError(storageFailed)),
        skippedFor(input).pipe(Effect.mapError(storageFailed)),
      ]).pipe(
        Effect.catchDefect(() => Effect.fail(storageFailed())),
        Effect.map(
          ([
            accounts,
            chosenSelections,
            skipped,
          ]): ProviderConnectionResolver => {
            const selections = selectionsInPlace({
              database,
              personId: input.personId,
              selections: chosenSelections,
              held: new Set(accounts.map((account) => account.accountId)),
            })
            const eligible = accounts.filter(
              (account) => !skipped.has(account.accountProviderId),
            )
            return (providerId) => {
              const chosen = [
                ...new Set(
                  eligible
                    .filter((account) => account.providerId === providerId)
                    .map((account) => account.accountProviderId),
                ),
              ]
                .map((family) => selections[family]?.[input.processorId])
                .find((accountId) => accountId !== undefined)
              if (
                chosen !== undefined &&
                !eligible.some(
                  (account) =>
                    account.accountId === chosen &&
                    account.providerId === providerId &&
                    account.connected,
                )
              )
                return Effect.fail(
                  chosenUnavailable({
                    providerId,
                    accountId: chosen,
                    label: eligible.find(
                      (account) => account.accountId === chosen,
                    )?.label,
                  }),
                )
              const choice = chooseProviderAccountAcrossFamilies(
                withHarnessSelections(eligible, selections),
                providerId,
                input.processorId,
              )
              if (choice === undefined) {
                const bridged = remoteRoomBridgedProfile(
                  input.personId,
                  providerId,
                  input.spaceId,
                )
                if (bridged !== undefined && bridged.credentialRef !== null) {
                  return Effect.succeed({
                    connectionId: bridged.credentialRef.credentialRefId,
                    profile: bridged,
                    selected: true,
                  })
                }
                return Effect.fail(unavailable())
              }
              return read({
                personId: input.personId,
                providerId,
                connectionId: choice.connection.connectionId,
                spaceId: input.spaceId,
              }).pipe(
                Effect.map((profile) => ({
                  connectionId: choice.connection.connectionId,
                  profile,
                  selected: choice.selected,
                })),
              )
            }
          },
        ),
      )
    const resolve = (input: {
      readonly personId: string
      readonly providerId: string
      readonly processorId: string
      readonly agentId?: string | undefined
      readonly spaceId?: string | undefined
    }) =>
      resolverFor(input).pipe(
        Effect.flatMap((resolveProvider) => resolveProvider(input.providerId)),
      )
    const agent = (input: {
      readonly personId: string
      readonly agentId?: string | undefined
      readonly spaceId?: string | undefined
    }) => {
      const agentId = input.agentId
      return agentId === undefined
        ? Effect.succeed(undefined)
        : settings.settingsFor(input.personId).pipe(
            Effect.map(
              (found) =>
                found?.agents?.[agentId] ??
                remoteRoomBridgedAccountSettings(input.personId, input.spaceId)
                  ?.agents?.[agentId],
            ),
            Effect.mapError(storageFailed),
          )
    }
    const agentHarness = (input: {
      readonly personId: string
      readonly processorId: string
      readonly agentId?: string | undefined
      readonly spaceId?: string | undefined
    }) =>
      agent(input).pipe(
        Effect.map((found) =>
          found?.harnesses.find(
            (entry) => entry.processorId === input.processorId,
          ),
        ),
      )
    return ProviderCredentialCatalog.of({
      get: read,
      resolve,
      resolverFor,
      agentHarness,
      agent,
      requireReconnect: (input) =>
        users
          .requireProviderAuthReconnect(input)
          .pipe(Effect.catchDefect(() => Effect.fail(storageFailed()))),
      connectionPerson,
    })
  }),
)
