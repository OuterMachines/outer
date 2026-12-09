import type { AccountPluginSetting } from "@outer/gate/contracts/plugin-folders"
import { isAccountSpace } from "@outer/gate/contracts/space-rules"
import type { SpacePluginPin } from "@outer/gate/contracts/space-rules"
import { Effect, Schema, type Types } from "effect"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  SpaceFolderIdSchema,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  pluginInstallRows,
  recordPluginInstall,
} from "#outer/plugins/plugin-install-list"
import {
  changeSpacePins,
  collectUnpinnedPluginFolder,
} from "#outer/plugins/plugin-folders"
import { updateAccountSettings } from "#outer/users/account-settings"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { spaceAdministrator } from "#outer/spaces/space-standing"

const decodeFolderId = Schema.decodeUnknownSync(SpaceFolderIdSchema)
const decodeVersionId = Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)

type GatewayPerson = {
  readonly personId: string
  readonly admin: boolean
}

const isOlderLine = (line: SpacePluginPin) =>
  line.folder !== undefined ||
  line.version !== undefined ||
  line.checksum !== undefined ||
  line.setupComputers !== undefined

const taskEdited = (line: SpacePluginPin) =>
  Effect.gen(function* () {
    if (line.folder === undefined || line.version === undefined) return false
    const folders = yield* SpaceFolderRepository
    const folderId = decodeFolderId(line.folder)
    const owner = yield* folders.ownerForFolder(folderId)
    const version = yield* folders.getVersion(
      owner,
      decodeVersionId(line.version),
    )
    return version.producerTaskRef !== null
  }).pipe(Effect.orElseSucceed(() => false))

const currentLine = (line: SpacePluginPin) =>
  Effect.gen(function* () {
    const edited = yield* taskEdited(line)
    const {
      folder,
      version,
      checksum,
      setupComputers: _setupComputers,
      ...rest
    } = line
    const next: Types.Mutable<SpacePluginPin> = { ...rest }
    if (
      edited &&
      folder !== undefined &&
      version !== undefined &&
      checksum !== undefined
    )
      next.edited = { folder, version, checksum }
    return next
  })

const recordInstallsFromAccount = (input: {
  readonly personId: string
  readonly lines: ReadonlyArray<SpacePluginPin>
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const installs = yield* pluginInstallRows(database)
    const computer = yield* (yield* LocalComputerIdentity).current()
    for (const line of input.lines) {
      if (installs.has(line.id)) continue
      yield* recordPluginInstall({
        personId: input.personId,
        change: {
          pluginId: line.id,
          installed: true,
          wantedChecksum: null,
          decidedOn: computer.computerId,
        },
      })
    }
  })

const moveAccountSettings = (input: {
  readonly personId: string
  readonly lines: ReadonlyArray<SpacePluginPin>
}) =>
  updateAccountSettings({
    personId: input.personId,
    change: (settings) => {
      const plugins = { ...settings.plugins }
      for (const line of input.lines) {
        const { computers, setupComputers, grants, options, providers } = line
        const setting: Types.Mutable<AccountPluginSetting> = {}
        if ((computers?.length ?? 0) > 0) setting.computers = computers
        if (setupComputers !== undefined)
          setting.setupComputers = setupComputers
        if (Object.keys(grants ?? {}).length > 0) setting.grants = grants
        if (options !== undefined) setting.options = options
        if (providers !== undefined) setting.providers = providers
        if (Object.keys(setting).length > 0 && plugins[line.id] === undefined)
          plugins[line.id] = setting
      }
      return Object.keys(plugins).length === 0
        ? settings
        : { ...settings, plugins }
    },
  })

const clearOlderCopies = (
  lines: ReadonlyArray<SpacePluginPin>,
  spaceId: string,
) =>
  Effect.forEach(
    lines.filter((line) => line.folder !== undefined),
    (line) =>
      collectUnpinnedPluginFolder({
        folderId: line.folder ?? "",
        leftSpaceId: spaceId,
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("plugin.older_copy_not_collected", {
            pluginId: line.id,
            spaceId,
            cause: String(cause),
          }),
        ),
      ),
    { discard: true },
  )

export function moveOlderLines(input: {
  readonly people: ReadonlyArray<GatewayPerson>
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rules = yield* SpaceRulesStore
    const spaces = yield* database.db
      .select({
        id: outerUserSpaces.id,
        slug: outerUserSpaces.slug,
        ownerPrincipalKind: outerUserSpaces.ownerPrincipalKind,
        ownerPrincipalId: outerUserSpaces.ownerPrincipalId,
      })
      .from(outerUserSpaces)
      .all()
    let waiting = false
    for (const space of spaces) {
      const moved = yield* Effect.gen(function* () {
        const view = yield* rules.current(space.id)
        const lines = view.file.plugins
        if (isAccountSpace(space)) {
          if (lines.length === 0) return true
          if (space.ownerPrincipalKind !== "context_identity") return true
          const person = input.people.find(
            (candidate) => candidate.personId === space.ownerPrincipalId,
          )
          if (person === undefined) return true
          if (person.admin)
            yield* recordInstallsFromAccount({
              personId: person.personId,
              lines,
            })
          yield* moveAccountSettings({ personId: person.personId, lines })
          yield* changeSpacePins({
            personId: person.personId,
            spaceId: space.id,
            changes: lines.map((line) => ({
              kind: "unpin" as const,
              pluginId: line.id,
            })),
          })
          yield* clearOlderCopies(lines, space.id)
          return true
        }
        const older = lines.filter(isOlderLine)
        if (older.length === 0) return true
        const personId = yield* spaceAdministrator(database, {
          kind: space.ownerPrincipalKind,
          id: space.ownerPrincipalId,
        })
        if (personId === undefined) return true
        const changes = yield* Effect.forEach(older, (line) =>
          currentLine(line).pipe(
            Effect.map((pin) => ({ kind: "pin" as const, pin })),
          ),
        )
        yield* changeSpacePins({ personId, spaceId: space.id, changes })
        yield* Effect.forEach(
          older.filter((line) =>
            changes.some(
              (change) =>
                change.pin.id === line.id && change.pin.edited === undefined,
            ),
          ),
          (line) =>
            collectUnpinnedPluginFolder({
              folderId: line.folder ?? "",
              leftSpaceId: space.id,
            }).pipe(
              Effect.catch((cause) =>
                Effect.logWarning("plugin.older_copy_not_collected", {
                  pluginId: line.id,
                  spaceId: space.id,
                  cause: String(cause),
                }),
              ),
            ),
          { discard: true },
        )
        return true
      }).pipe(
        Effect.catch((cause) =>
          Effect.logInfo("plugin.older_lines_wait", {
            spaceId: space.id,
            cause: String(cause),
          }).pipe(Effect.as(false)),
        ),
      )
      if (!moved) waiting = true
    }
    return waiting
  }).pipe(Effect.orElseSucceed(() => true))
}
