import { AccountSettingsSchema } from "@outer/gate/contracts/account-settings"
import {
  managesSettingsFile,
  overlayManagedSettings,
} from "@outer/gate/contracts/managed-policy"
import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import { personRef } from "@outer/gate/contracts/context-identity"
import type {
  AccountFileRefusal,
  AccountSettings,
} from "@outer/gate/contracts/account-settings"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import {
  ACCOUNT_SPACE_SLUG,
  decodeSpaceRules,
  SPACE_INSTRUCTIONS_PATH,
  SPACE_RULES_PATH,
  type SpaceRules,
} from "@outer/gate/contracts/space-rules"
import {
  SpaceFolderIdSchema,
  type SpaceFolderVersion,
} from "@outer/gate/contracts/space-folders"
import { Clock, Effect, Layer, Option, Schema, Stream } from "effect"
import {
  type AccountFile,
  accountFileRefusal,
  accountFiles,
  accountMcpServersFile,
  AccountSettingsError,
  AccountSettingsReader,
  accountSettingsFile,
} from "#outer/users/account-files"
import { SpaceSecrets } from "#outer/credentials/space-secrets"
import { releaseMcpOAuthSessions } from "#outer/mcp/oauth-store"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { manifestAddressOf } from "#outer/folders/space-folder-files"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { holdHostOwnerAccountSettingsReader } from "#outer/plugins/host-owner-account"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  SpaceRulesCommitError,
  SpaceRulesService,
} from "#outer/spaces/services/space-rules-service"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { SpaceRulesError } from "#outer/spaces/space-rules-read"

const storageFailure = (message: string) => (cause: unknown) =>
  cause instanceof AccountSettingsError
    ? cause
    : new AccountSettingsError({ code: "storage_failed", message, cause })

export function accountSpaceOf(owner: ContextIdentityRef) {
  return Effect.gen(function* () {
    const space = yield* (yield* OuterSpacesRepository)
      .getUserSpace(owner, ACCOUNT_SPACE_SLUG)
      .pipe(Effect.mapError(storageFailure("The account Space is unreadable.")))
    if (space === null)
      return yield* new AccountSettingsError({
        code: "not_found",
        message: "This person has no account Space on this computer yet.",
      })
    return space
  })
}

const decodeFolderId = Schema.decodeUnknownEffect(SpaceFolderIdSchema)

function accountHead(owner: ContextIdentityRef) {
  return Effect.gen(function* () {
    const space = yield* accountSpaceOf(owner)
    const view = yield* (yield* SpaceRulesStore)
      .current(space.id)
      .pipe(Effect.mapError(storageFailure("The account Space is unreadable.")))
    const version = yield* (yield* SpaceFolderRepository)
      .head(
        owner,
        yield* decodeFolderId(view.revision.folderId).pipe(
          Effect.mapError(
            storageFailure("The account Space's folder id is invalid."),
          ),
        ),
      )
      .pipe(
        Effect.mapError(
          storageFailure("The account Space's current version is unreadable."),
        ),
      )
    return { space, view, version }
  })
}

export function accountStoredRevision(owner: ContextIdentityRef) {
  return accountHead(owner).pipe(
    Effect.map(
      ({ view, version }) => `${version.ref.versionId}:${view.revision.digest}`,
    ),
  )
}

type InForce<A> = {
  readonly value: A
  readonly content: string | null
  readonly versionId: string | null
  readonly refusal: AccountFileRefusal | null
  readonly behind: boolean
}

function inForceFrom<A>(input: {
  readonly owner: ContextIdentityRef
  readonly spaceId: string
  readonly head: SpaceFolderVersion
  readonly file: AccountFile<A>
}) {
  return Effect.gen(function* () {
    const repository = yield* SpaceFolderRepository
    const runtime = yield* SpaceFolderRuntimeService
    let version = input.head
    let refusal: AccountFileRefusal | null = null
    let behind = false
    let found: InForce<A> | null = null
    const earlier = (current: SpaceFolderVersion) =>
      current.parentVersionRef === null
        ? Effect.succeed(null)
        : repository
            .getVersion(input.owner, current.parentVersionRef.versionId)
            .pipe(
              Effect.mapError(
                storageFailure(
                  `An earlier version of ${input.file.path} could not be read.`,
                ),
              ),
            )
    while (found === null) {
      const address = manifestAddressOf(version)
      const held = yield* Effect.gen(function* () {
        if (Option.isSome(address))
          yield* runtime.ensureManifestContent({
            spaceId: input.spaceId,
            folderId: version.ref.folderId,
            manifestAddress: address.value,
            preferPairId: null,
          })
        return yield* runtime.spaceFolderFile({
          version,
          path: input.file.path,
        })
      }).pipe(Effect.result)
      if (held._tag === "Failure") {
        behind = true
        yield* Effect.logInfo(
          "An account settings version is not on this computer yet; the newest version held here stays in force.",
          { path: input.file.path, versionId: version.ref.versionId },
        )
        const parent = yield* earlier(version)
        if (parent === null) {
          found = {
            value: input.file.empty,
            content: null,
            versionId: null,
            refusal,
            behind,
          }
          break
        }
        version = parent
        continue
      }
      const file = held.success
      if (file === null) {
        found = {
          value: input.file.empty,
          content: null,
          versionId: version.ref.versionId,
          refusal,
          behind,
        }
        break
      }
      const decoded = yield* input.file.decode(file.content).pipe(Effect.result)
      if (decoded._tag === "Success") {
        found = {
          value: decoded.success,
          content: file.content,
          versionId: version.ref.versionId,
          refusal,
          behind,
        }
        break
      }
      refusal ??= {
        path: input.file.path,
        message: decoded.failure,
        versionId: version.ref.versionId,
      }
      const parent = yield* earlier(version)
      if (parent === null) {
        found = {
          value: input.file.empty,
          content: null,
          versionId: null,
          refusal,
          behind,
        }
        break
      }
      version = parent
    }
    return found
  })
}

export function readAccountFile<A>(input: {
  readonly owner: ContextIdentityRef
  readonly file: AccountFile<A>
}) {
  return accountHead(input.owner).pipe(
    Effect.flatMap((head) =>
      inForceFrom({
        owner: input.owner,
        spaceId: head.space.id,
        head: head.version,
        file: input.file,
      }),
    ),
  )
}

export function accountSettingsOf(owner: ContextIdentityRef) {
  return readAccountFile({ owner, file: accountSettingsFile }).pipe(
    Effect.map((found) => found.value),
  )
}

export function accountSpaceNotHereYet(cause: AccountSettingsError) {
  return (
    cause.code === "not_found" ||
    (cause.cause instanceof SpaceRulesError &&
      cause.cause.code === "rules_missing")
  )
}

export function accountSettingsForPerson(personId: string) {
  return accountSettingsOf(personRef(personId)).pipe(
    Effect.map((settings): AccountSettings | null => settings),
    Effect.catchIf(accountSpaceNotHereYet, () => Effect.succeed(null)),
  )
}

export function readAccountFiles(owner: ContextIdentityRef) {
  return Effect.gen(function* () {
    const head = yield* accountHead(owner)
    const files = yield* Effect.forEach(accountFiles, (file) =>
      inForceFrom({
        owner,
        spaceId: head.space.id,
        head: head.version,
        file,
      }).pipe(Effect.map((found) => ({ path: file.path, ...found }))),
    )
    return { space: head.space, view: head.view, version: head.version, files }
  })
}

export type AccountFileChange = {
  readonly path: string
  readonly content: string | null
}

type AskedAccountFileChange = AccountFileChange & {
  readonly before?: string | null
}

export type AccountChangeAuthor =
  | { readonly kind: "person" }
  | {
      readonly kind: "attempt"
      readonly attemptId: string
      readonly taskId: string
    }

const decodeSettingsText = Schema.decodeUnknownOption(
  Schema.fromJsonString(AccountSettingsSchema),
)

const pluginChoicesOf = (content: string | null | undefined) => {
  const settings: AccountSettings =
    typeof content === "string"
      ? Option.getOrElse(decodeSettingsText(content), () => ({}))
      : {}
  return JSON.stringify(
    Object.entries(settings.plugins ?? {})
      .flatMap(([id, setting]) =>
        setting.grants === undefined && setting.setupComputers === undefined
          ? []
          : [[id, setting.grants ?? null, setting.setupComputers ?? null]],
      )
      .toSorted((left, right) =>
        JSON.stringify(left).localeCompare(JSON.stringify(right)),
      ),
  )
}

const pluginChoicesChanged = (
  before: string | null | undefined,
  after: string | null | undefined,
) => pluginChoicesOf(before) !== pluginChoicesOf(after)

export function changeAccountFiles(input: {
  readonly personId: string
  readonly author: AccountChangeAuthor
  readonly files: ReadonlyArray<AccountFileChange>
  readonly baseVersionId?: string | undefined
}) {
  return Effect.gen(function* () {
    const owner = personRef(input.personId)
    const { space, view, version } = yield* accountHead(owner)
    if (
      input.baseVersionId !== undefined &&
      input.baseVersionId !== version.ref.versionId
    )
      return yield* new AccountSettingsError({
        code: "base_changed",
        message:
          "The account settings changed after they were read; read them again and repeat the change.",
      })
    const refused: Array<AccountFileRefusal> = []
    for (const file of input.files) {
      const message = yield* accountFileRefusal(file)
      if (message !== undefined)
        refused.push({ path: file.path, message, versionId: null })
    }
    if (refused.length > 0)
      return { applied: false, requestId: null, refused, spaceId: space.id }
    const runtime = yield* SpaceFolderRuntimeService
    const asked: ReadonlyArray<AskedAccountFileChange> =
      input.author.kind === "person"
        ? input.files
        : yield* Effect.forEach(input.files, (file) =>
            runtime.spaceFolderFile({ version, path: file.path }).pipe(
              Effect.map((held) => ({
                ...file,
                before: held?.content ?? null,
              })),
              Effect.mapError(
                storageFailure(
                  `${file.path} could not be read in the account settings this change is built on.`,
                ),
              ),
            ),
          )
    if (input.author.kind !== "person") {
      const settingsFile = asked.find(
        (file) => file.path === accountSettingsFile.path,
      )
      if (
        settingsFile !== undefined &&
        pluginChoicesChanged(settingsFile.before, settingsFile.content)
      )
        return {
          applied: false,
          requestId: null,
          refused: [
            {
              path: settingsFile.path,
              message:
                "What a person granted a plugin and which of their computers set it up are for the person to choose on the plugin's page, so no approval was requested.",
              versionId: null,
            },
          ],
          spaceId: space.id,
        }
    }
    const rulesFile = asked.find((file) => file.path === SPACE_RULES_PATH)
    const rules: SpaceRules =
      rulesFile?.content === undefined || rulesFile.content === null
        ? view.file
        : yield* decodeSpaceRules(rulesFile.content).pipe(
            Effect.mapError(
              (cause) =>
                new AccountSettingsError({
                  code: "invalid",
                  message: cause.message,
                }),
            ),
          )
    const instructions = asked.find(
      (file) => file.path === SPACE_INSTRUCTIONS_PATH,
    )
    const committed = yield* (yield* SpaceRulesService)
      .commit({
        personId: input.personId,
        spaceId: space.id,
        rules,
        ...(instructions === undefined
          ? {}
          : {
              instructions: instructions.content,
              ...(instructions.before === undefined
                ? {}
                : { instructionsBefore: instructions.before }),
            }),
        author:
          input.author.kind === "person"
            ? { kind: "person" }
            : { kind: "attempt", attemptId: input.author.attemptId },
        base: { digest: view.revision.digest },
        files: asked.filter(
          (file) =>
            file.path !== SPACE_RULES_PATH &&
            file.path !== SPACE_INSTRUCTIONS_PATH,
        ),
        skipAmbientDiagnostics: true,
        refreshRuntime: input.files.some(
          (file) =>
            file.path === SPACE_RULES_PATH ||
            file.path === SPACE_INSTRUCTIONS_PATH ||
            file.path === accountMcpServersFile.path,
        ),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new AccountSettingsError({
              code:
                cause.code === "base_changed"
                  ? "base_changed"
                  : cause.code === "not_authorized" ||
                      cause.code === "place_owner_required" ||
                      cause.code === "managed_policy"
                    ? "not_authorized"
                    : cause.code === "rules_invalid" ||
                        cause.code === "secret_in_rules"
                      ? "invalid"
                      : "storage_failed",
              message: cause.message,
              cause,
            }),
        ),
      )
    const errors = committed.diagnostics.filter(
      (diagnostic) => diagnostic.severity === "error",
    )
    return {
      applied: committed.applied,
      requestId: committed.requestId,
      refused: errors.map(
        (diagnostic): AccountFileRefusal => ({
          path: diagnostic.path ?? SPACE_RULES_PATH,
          message: diagnostic.message,
          versionId: null,
        }),
      ),
      spaceId: space.id,
    }
  })
}

export function resetAccountSettings(personId: string) {
  return Effect.gen(function* () {
    const owner = personRef(personId)
    const read = yield* readAccountFiles(owner)
    const secrets = yield* Effect.serviceOption(SpaceSecrets)
    if (Option.isSome(secrets))
      yield* releaseMcpOAuthSessions({
        secrets: secrets.value,
        spaceId: read.space.id,
      }).pipe(
        Effect.catchTag("SpaceSecretRefused", (refusal) =>
          Effect.logWarning(
            "The deleted person's MCP sign-ins were not released from custody.",
            { personId, code: refusal.code },
          ),
        ),
      )
    const held = read.files.filter((file) => file.content !== null)
    if (held.length === 0) return
    yield* changeAccountFiles({
      personId,
      author: { kind: "person" },
      files: held.map((file) => ({ path: file.path, content: null })),
    })
  }).pipe(
    Effect.catchIf(
      (cause) =>
        cause.code === "not_found" ||
        cause.code === "not_authorized" ||
        (cause.cause instanceof SpaceRulesCommitError &&
          (cause.cause.code === "seat_unavailable" ||
            cause.cause.code === "storage_failed")),
      (cause) =>
        cause.cause instanceof SpaceRulesCommitError
          ? Effect.logWarning(
              "The deleted person's account settings were not reset.",
              { personId, code: cause.cause.code },
            )
          : Effect.void,
    ),
  )
}

function accountSettingsText(settings: AccountSettings) {
  return `${JSON.stringify(settings, null, 2)}\n`
}

const SETTINGS_ARRIVAL_WAIT_MILLIS = 30_000
const SETTINGS_ARRIVAL_RECHECK = "5 seconds"

function settingsHeldAtHead(owner: ContextIdentityRef) {
  return Effect.gen(function* () {
    const runtime = yield* SpaceFolderRuntimeService
    const until =
      (yield* Clock.currentTimeMillis) + SETTINGS_ARRIVAL_WAIT_MILLIS
    for (;;) {
      const head = yield* accountHead(owner)
      const current = yield* inForceFrom({
        owner,
        spaceId: head.space.id,
        head: head.version,
        file: accountSettingsFile,
      })
      if (!current.behind) return { head, current }
      if ((yield* Clock.currentTimeMillis) >= until)
        return yield* new AccountSettingsError({
          code: "storage_failed",
          message:
            "Your newest account settings have not reached this computer yet, so this change was not saved over them; try again in a moment.",
        })
      yield* runtime.custodyArrivals.pipe(
        Stream.take(1),
        Stream.runDrain,
        Effect.timeoutOption(SETTINGS_ARRIVAL_RECHECK),
      )
    }
  })
}

export function updateAccountSettings(input: {
  readonly personId: string
  readonly change: (settings: AccountSettings) => AccountSettings
}) {
  return Effect.gen(function* () {
    const owner = personRef(input.personId)
    const result = yield* Effect.gen(function* () {
      const { head, current } = yield* settingsHeldAtHead(owner)
      return yield* changeAccountFiles({
        personId: input.personId,
        author: { kind: "person" },
        files: [
          {
            path: accountSettingsFile.path,
            content: accountSettingsText(input.change(current.value)),
          },
        ],
        baseVersionId: head.version.ref.versionId,
      })
    }).pipe(
      Effect.retry({
        while: (cause) => cause.code === "base_changed",
        times: 8,
      }),
    )
    if (!result.applied)
      return yield* new AccountSettingsError({
        code: "invalid",
        message:
          result.refused.map((refusal) => refusal.message).join(" ") ||
          "The account settings change was not applied.",
      })
    return yield* accountSettingsOf(owner)
  })
}

export { AccountSettingsError }

const decodeManagedSettings = Schema.decodeUnknownEffect(AccountSettingsSchema)

export const accountSettingsReaderLayer = Layer.effect(
  AccountSettingsReader,
  Effect.gen(function* () {
    const context =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof accountSettingsForPerson>>
      >()
    const managed = yield* Effect.serviceOption(ManagedPolicy)
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const settingsFor = (personId: string) =>
      accountSettingsForPerson(personId).pipe(
        Effect.provide(context),
        Effect.flatMap((settings) =>
          Option.isNone(managed)
            ? Effect.succeed(settings)
            : managed.value.forSpaceOwner(personRef(personId)).pipe(
                Effect.flatMap(({ policy }) =>
                  policy === null ||
                  !managesSettingsFile(policy, "settings.json")
                    ? Effect.succeed(settings)
                    : decodeManagedSettings(
                        overlayManagedSettings({
                          file: "settings.json",
                          value: settings ?? {},
                          policy,
                        }),
                      ).pipe(
                        Effect.catch(() =>
                          decodeManagedSettings(
                            overlayManagedSettings({
                              file: "settings.json",
                              value: {},
                              policy,
                            }),
                          ),
                        ),
                        Effect.orDie,
                      ),
                ),
              ),
        ),
      )
    if (Option.isSome(database))
      yield* holdHostOwnerAccountSettingsReader(database.value, (personId) =>
        settingsFor(personId).pipe(
          Effect.map((settings) => {
            if (settings?.plugins === undefined) return null
            const plugins = Object.fromEntries(
              Object.entries(settings.plugins).flatMap(([pluginId, entry]) => {
                const options = Schema.decodeUnknownOption(
                  Schema.Record(Schema.String, Schema.Json),
                )(entry.options)
                return Option.isSome(options)
                  ? [[pluginId, { options: options.value }]]
                  : []
              }),
            )
            return { plugins }
          }),
          Effect.orElseSucceed(() => null),
        ),
      )
    return AccountSettingsReader.of({
      settingsFor,
    })
  }),
)
