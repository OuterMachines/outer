import {
  type FleetFactJsonValue,
  FleetFactJsonValueSchema,
} from "@outer/gate/contracts/fleet-fact"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import {
  type EffectiveManagedPolicy,
  managedHarnessDenial,
  managedLocalFolderDenial,
  managedMcpServerDenial,
  managedWriteRefusals,
  withStoredManagedValues,
} from "@outer/gate/contracts/managed-policy"
import {
  AccountAgentsSchema,
  McpServerDefinitionSchema,
} from "@outer/gate/contracts/account-settings"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  ACCOUNT_COMPUTERS_PATH,
  ACCOUNT_GROUPS_PATH,
  ACCOUNT_MCP_SERVERS_PATH,
  ACCOUNT_SETTINGS_PATH,
  ACCOUNT_SPACES_PATH,
  ACCOUNT_FOLDERS_PATH,
  type AccountFileRefusal,
  type AccountSettingsChangeResult,
  type AccountSettingsFile,
  type AccountSettingsView,
  isAccountAuthorityPath,
} from "@outer/gate/contracts/account-settings"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import {
  SPACE_RULES_PATH,
  spaceRulesText,
} from "@outer/gate/contracts/space-rules"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Clock, Effect, Option, Schema } from "effect"
import { invalidateMcpRunPreflightCache } from "#outer/runtime/services/mcp-run-preflight"
import { reviseProjectionData } from "#outer/spaces/services/space-projection-invalidation"
import {
  AccountAuthority,
  type AccountAuthorityFiles,
  type AccountAuthorityRemoval,
  type AccountSpaceChange,
  type AccountComputerChange,
  authorityFileText,
  authorityRemovals,
} from "#outer/users/account-authority"
import { requestAccountAuthorityChange } from "#outer/users/account-authority-request"
import { undeclaredHarnessOptions } from "#outer/users/agent-harness-options"
import type { AccountFolderChange } from "#outer/users/account-folders"
import {
  type AccountChangeAuthor,
  type AccountFileChange,
  AccountSettingsError,
  changeAccountFiles,
  readAccountFiles,
} from "#outer/users/account-settings"

function authorityFiles(input: {
  readonly personId: string
  readonly owner: ContextIdentityRef
}) {
  return AccountAuthority.use((authority) => authority.files(input)).pipe(
    Effect.mapError(
      (cause) =>
        new AccountSettingsError({
          code: "storage_failed",
          message: cause.message,
          cause,
        }),
    ),
  )
}

function generatedFiles(
  generated: AccountAuthorityFiles,
): ReadonlyArray<AccountSettingsFile> {
  return [
    { path: ACCOUNT_COMPUTERS_PATH, value: generated.computers },
    { path: ACCOUNT_GROUPS_PATH, value: generated.groups },
    { path: ACCOUNT_SPACES_PATH, value: generated.spaces },
    { path: ACCOUNT_FOLDERS_PATH, value: generated.folders },
  ].map((file) => ({
    path: file.path,
    content: authorityFileText(file.value),
    generated: true,
    inForceVersionId: null,
  }))
}

export function accountFolderFiles(input: { readonly personId: string }) {
  return Effect.gen(function* () {
    const owner = personRef(input.personId)
    const read = yield* readAccountFiles(owner)
    const generated = yield* authorityFiles({
      personId: input.personId,
      owner,
    })
    return {
      space: read.space,
      version: read.version,
      files: [
        {
          path: SPACE_RULES_PATH,
          content: spaceRulesText(read.view.file),
          generated: false,
          inForceVersionId: read.version.ref.versionId,
        },
        ...read.files.flatMap((file) =>
          file.content === null
            ? []
            : [
                {
                  path: file.path,
                  content: file.content,
                  generated: false,
                  inForceVersionId: file.versionId,
                },
              ],
        ),
        ...generatedFiles(generated),
      ] satisfies ReadonlyArray<AccountSettingsFile>,
      refused: read.files.flatMap((file) =>
        file.refusal === null ? [] : [file.refusal],
      ),
    }
  })
}

export function accountSettingsView(input: { readonly personId: string }) {
  return Effect.gen(function* () {
    const folderPath = yield* accountFolderFiles(input)
    return {
      spaceId: folderPath.space.id,
      versionId: folderPath.version.ref.versionId,
      files: folderPath.files,
      refused: folderPath.refused,
    } satisfies AccountSettingsView
  })
}

const decodeMcpServersText = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      mcpServers: Schema.optional(
        Schema.Record(Schema.String, McpServerDefinitionSchema),
      ),
    }),
  ),
)

const decodePluginFolders = Schema.decodeUnknownOption(
  Schema.Struct({
    pluginFolders: Schema.optional(Schema.Array(Schema.Unknown)),
  }),
)

const decodeSettingsText = Schema.decodeUnknownOption(
  Schema.fromJsonString(FleetFactJsonValueSchema),
)

const decodeAgents = Schema.decodeUnknownOption(
  Schema.Struct({ agents: Schema.optional(AccountAgentsSchema) }),
)

function managedHarnessOptionRefusals(
  policy: EffectiveManagedPolicy,
  before: FleetFactJsonValue,
  after: FleetFactJsonValue,
) {
  const optionsIn = (value: FleetFactJsonValue) =>
    new Map(
      Object.entries(
        Option.getOrUndefined(decodeAgents(value))?.agents ?? {},
      ).flatMap(([agentId, agent]) =>
        agent.harnesses.map(
          (harness) =>
            [
              `${agentId}/${harness.processorId}`,
              { id: harness.processorId, options: harness.options ?? {} },
            ] as const,
        ),
      ),
    )
  const held = optionsIn(before)
  return [...optionsIn(after)].flatMap(([key, harness]) => {
    const denied = managedHarnessDenial(policy, harness.id)
    return denied !== undefined &&
      JSON.stringify(held.get(key)?.options ?? {}) !==
        JSON.stringify(harness.options)
      ? [denied]
      : []
  })
}

const pluginFoldersOf = (value: FleetFactJsonValue) =>
  Option.match(decodePluginFolders(value), {
    onNone: () => [],
    onSome: (settings) => settings.pluginFolders ?? [],
  })

function managedAccountFiles(input: {
  readonly owner: ContextIdentityRef
  readonly files: ReadonlyArray<AccountFileChange>
}) {
  return Effect.gen(function* () {
    const unchanged = {
      refused: new Array<AccountFileRefusal>(),
      files: input.files,
    }
    const managedFileOf = (path: string) =>
      path === ACCOUNT_SETTINGS_PATH
        ? ("settings.json" as const)
        : path === SPACE_RULES_PATH
          ? ("space.json" as const)
          : null
    if (
      input.files.every(
        (file) =>
          managedFileOf(file.path) === null &&
          file.path !== ACCOUNT_MCP_SERVERS_PATH,
      )
    )
      return unchanged
    const { policy } =
      yield* (yield* SpaceRulesStore).managedPolicies.forSpaceOwner(input.owner)
    if (policy === null) return unchanged
    const read = yield* readAccountFiles(input.owner)
    const storedOf = (path: string) =>
      decodeSettingsText(
        read.files.find((held) => held.path === path)?.content ?? "{}",
      ).pipe(Option.getOrElse(() => ({})))
    const refused = new Array<AccountFileRefusal>()
    for (const file of input.files) {
      if (file.path !== ACCOUNT_MCP_SERVERS_PATH || file.content === null)
        continue
      const servers = decodeMcpServersText(file.content)
      if (Option.isNone(servers)) continue
      const held = decodeMcpServersText(
        read.files.find((candidate) => candidate.path === file.path)?.content ??
          "{}",
      )
      for (const [serverId, server] of Object.entries(
        servers.value.mcpServers ?? {},
      )) {
        const before = Option.isSome(held)
          ? held.value.mcpServers?.[serverId]
          : undefined
        if (JSON.stringify(before) === JSON.stringify(server)) continue
        const message = managedMcpServerDenial(policy, {
          serverId,
          url: "url" in server ? server.url : undefined,
        })
        if (message !== undefined)
          refused.push({
            path: file.path,
            message,
            versionId: null,
            reason: "managed_policy",
          })
      }
    }
    const files = input.files.map((file) => {
      const managedFile = managedFileOf(file.path)
      if (managedFile === null || file.content === null) return file
      const parsed = decodeSettingsText(file.content)
      if (Option.isNone(parsed)) return file
      const before = storedOf(file.path)
      if (managedFile === "settings.json")
        for (const message of managedHarnessOptionRefusals(
          policy,
          before,
          parsed.value,
        ))
          refused.push({
            path: file.path,
            message,
            versionId: null,
            reason: "managed_policy",
          })
      const folderDenied =
        managedFile === "settings.json"
          ? managedLocalFolderDenial(policy)
          : undefined
      if (
        folderDenied !== undefined &&
        JSON.stringify(pluginFoldersOf(parsed.value)) !==
          JSON.stringify(pluginFoldersOf(before))
      )
        refused.push({
          path: file.path,
          message: folderDenied,
          versionId: null,
          reason: "managed_policy",
        })
      refused.push(
        ...managedWriteRefusals({
          file: managedFile,
          value: parsed.value,
          before,
          policy,
        }).map((refusal) => ({
          path: file.path,
          message: refusal.message,
          versionId: null,
          reason: "managed_policy" as const,
        })),
      )
      const kept =
        managedFile === "settings.json"
          ? withStoredManagedValues({
              file: managedFile,
              value: parsed.value,
              before,
              policy,
            })
          : null
      return kept === null
        ? file
        : { ...file, content: `${JSON.stringify(kept.tree, null, 2)}\n` }
    })
    return { refused, files }
  })
}

export function accountSettingsChange(input: {
  readonly personId: string
  readonly author: AccountChangeAuthor
  readonly files: ReadonlyArray<AccountFileChange>
  readonly baseVersionId?: string | undefined
}) {
  return Effect.gen(function* () {
    const owner = personRef(input.personId)
    const authorityEdits = input.files.filter((file) =>
      isAccountAuthorityPath(file.path),
    )
    const plain = input.files.filter(
      (file) => !isAccountAuthorityPath(file.path),
    )
    const refused: Array<AccountFileRefusal> = []
    const ignored: Array<AccountFileRefusal> = []
    const removals: Array<AccountAuthorityRemoval> = []
    const spaces: Array<AccountSpaceChange> = []
    const computers: Array<AccountComputerChange> = []
    const folders: Array<AccountFolderChange> = []
    if (authorityEdits.length > 0) {
      const generated = yield* authorityFiles({
        personId: input.personId,
        owner,
      })
      for (const file of authorityEdits) {
        if (!isAccountAuthorityPath(file.path)) continue
        const found = yield* authorityRemovals({
          generated,
          path: file.path,
          content: file.content,
        })
        refused.push(...found.refused)
        removals.push(...found.removals)
        spaces.push(...found.spaces)
        computers.push(...found.computers)
        folders.push(...found.folders)
        ignored.push(...found.ignored)
      }
    }
    const managedFiles = yield* managedAccountFiles({ owner, files: plain })
    refused.push(
      ...(yield* undeclaredHarnessOptions({
        personId: input.personId,
        files: plain,
      })),
      ...managedFiles.refused,
    )
    const requestIds: Array<string> = []
    let applied = refused.length === 0
    if (refused.length === 0 && plain.length > 0) {
      const changed = yield* changeAccountFiles({
        personId: input.personId,
        author: input.author,
        files: managedFiles.files,
        baseVersionId: input.baseVersionId,
      })
      refused.push(...changed.refused)
      if (changed.requestId !== null) requestIds.push(changed.requestId)
      applied = applied && changed.applied
      if (
        changed.applied &&
        plain.some(
          (file) =>
            file.path === ACCOUNT_MCP_SERVERS_PATH ||
            file.path === ACCOUNT_SETTINGS_PATH,
        )
      ) {
        yield* reviseProjectionData("account")
        yield* invalidateMcpRunPreflightCache({
          personId: input.personId,
        })
      }
    }
    if (
      refused.length === 0 &&
      removals.length + spaces.length + computers.length + folders.length > 0
    ) {
      if (input.author.kind === "attempt") {
        requestIds.push(
          yield* requestAccountAuthorityChange({
            attemptId: input.author.attemptId,
            taskId: input.author.taskId,
            owner,
            removals,
            spaces,
            computers,
            folders,
          }).pipe(
            Effect.mapError(
              (cause) =>
                new AccountSettingsError({
                  code: "not_authorized",
                  message:
                    cause instanceof Error
                      ? cause.message
                      : "The account change could not be asked of you.",
                  cause,
                }),
            ),
          ),
        )
        applied = false
      } else {
        const at = yield* Clock.currentTimeMillis
        yield* AccountAuthority.use((authority) =>
          authority
            .perform({
              personId: input.personId,
              owner,
              removals,
              key: canonicalJson({ removals, at }),
            })
            .pipe(
              Effect.andThen(
                authority.performComputers({
                  personId: input.personId,
                  owner,
                  computers,
                  key: canonicalJson({ computers, at }),
                }),
              ),
              Effect.andThen(
                authority.performSpaces({
                  owner,
                  spaces,
                }),
              ),
              Effect.andThen(authority.performFolders({ owner, folders })),
            ),
        ).pipe(
          Effect.mapError(
            (cause) =>
              new AccountSettingsError({
                code:
                  cause.reason === "space_name_taken"
                    ? "base_changed"
                    : "invalid",
                message: cause.message,
                cause,
              }),
          ),
        )
      }
    }
    return {
      applied: applied && refused.length === 0,
      requestIds,
      refused: [...refused, ...ignored],
      view: yield* accountSettingsView({
        personId: input.personId,
      }),
    } satisfies AccountSettingsChangeResult
  })
}
