import { Journal } from "#outer/journal/journal"
import {
  computerLeadSettingsKind,
  computerWebhooksKind,
  COMPUTERS_SUBJECT,
} from "#outer/computers/computer-journal"
import {
  configureComputerWebhooks,
  observedWebhooks,
} from "#outer/fleet/computer-webhooks"
import { InfrastructureHostProvider } from "@outer/fleet-computer-provider"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { GatewayRequestAuth } from "@outer/gate"
import {
  ACCOUNT_COMPUTERS_PATH,
  ACCOUNT_GROUPS_PATH,
  ACCOUNT_SPACES_PATH,
  ACCOUNT_FOLDERS_PATH,
  type AccountAuthorityPath,
  type AccountComputers,
  AccountComputersSchema,
  type AccountFileRefusal,
  type AccountGroups,
  AccountGroupsSchema,
  type AccountSpaces,
  AccountSpacesSchema,
} from "@outer/gate/contracts/account-settings"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { ComputerPairingService } from "@outer/gate/contracts/computer-pairing"
import { SpaceCommandService } from "@outer/gate/contracts/spaces"
import { canonicalJson } from "@outer/utils/canonical-json"
import { inArray } from "drizzle-orm"
import { Context, Effect, Layer, Option, Schema, type Types } from "effect"
import { CollectiveCommands } from "#outer/collectives/collective-commands"
import { sha256Hex } from "#outer/crypto/hash"
import { PersonMembers } from "#outer/fleet/person-members"
import {
  type FleetComputers,
  FleetMembership,
} from "#outer/computers/fleet-membership"
import { ComputerAway } from "#outer/lead/computer-away"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import {
  heldMountParent,
  mountHeldSpaceUnder,
} from "#outer/spaces/designations"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { createSpaceSlug } from "#outer/spaces/services/space-command-service"
import { SpaceMountRepository } from "#outer/spaces/space-mount-repository"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  AccountFoldersSchema,
  type AccountFolders,
} from "@outer/gate/contracts/account-folders"
import {
  AccountFolderChangeSchema,
  type AccountFolderChange,
  accountFolderChanges,
  makeAccountFolders,
} from "#outer/users/account-folders"

import { readComputerPlaces } from "#outer/execution-host/computer-places"
import {
  computerSystemOf,
  GatewayMachineProbe,
} from "#outer/vm-place/machine-facts"
import * as Crypto from "@outer/utils/crypto"

export const AccountAuthorityRemovalSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("computer"),
    computerId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("group"),
    collectiveId: Schema.String,
  }),
])
export type AccountAuthorityRemoval = Schema.Schema.Type<
  typeof AccountAuthorityRemovalSchema
>

const MountRevision = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)

export const AccountSpaceChangeSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("create"),
    name: Schema.String,
    slug: Schema.String,
    under: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("mount"),
    spaceId: Schema.String,
    under: Schema.String,
    mountId: Schema.String,
    mountRevision: MountRevision,
  }),
  Schema.Struct({
    kind: Schema.Literal("unmount"),
    spaceId: Schema.String,
    owned: Schema.Boolean,
    mountId: Schema.String,
    mountRevision: MountRevision,
  }),
])
export type AccountSpaceChange = Schema.Schema.Type<
  typeof AccountSpaceChangeSchema
>

export const ACCOUNT_AUTHORITY_CHANGE_PAYLOAD_KEY = "accountAuthorityChange"

export const AccountComputerChangeSchema = Schema.Struct({
  computerId: Schema.String,
  enabled: Schema.optional(Schema.Boolean),
  leadKeepsFiles: Schema.optional(Schema.Boolean),
  leadHistoryRevisions: Schema.optional(
    Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  ),
})
export type AccountComputerChange = Schema.Schema.Type<
  typeof AccountComputerChangeSchema
>

export const AccountAuthorityChangeSchema = Schema.Struct({
  removals: Schema.Array(AccountAuthorityRemovalSchema),
  computers: Schema.optional(Schema.Array(AccountComputerChangeSchema)),
  spaces: Schema.optional(Schema.Array(AccountSpaceChangeSchema)),
  folders: Schema.optional(Schema.Array(AccountFolderChangeSchema)),
})

export type AccountAuthorityFiles = {
  readonly computers: AccountComputers
  readonly groups: AccountGroups
  readonly spaces: AccountSpaces
  readonly folders: AccountFolders
  readonly ownedSpaceSlugs: ReadonlyArray<string>
  readonly mountParents: ReadonlyArray<string>
}

type MutableAccountComputerChange = Types.Mutable<
  Schema.Schema.Type<typeof AccountComputerChangeSchema>
>

type MutableComputerLeadSettingsInput = {
  computerId: string
  leadKeepsFiles?: boolean
  leadHistoryRevisions?: number | null
  revision: string
}

type MutableComputerLeadProjection = {
  leadKeepsFiles?: boolean
  leadHistoryRevisions?: number
}

export function authorityFileText(
  value: AccountComputers | AccountGroups | AccountSpaces | AccountFolders,
) {
  return `${JSON.stringify(JSON.parse(canonicalJson(value)), null, 2)}\n`
}

const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
)

function decodedEdit<
  S extends Schema.Top & { readonly DecodingServices: never },
>(path: string, schema: S, content: string) {
  return decodeJson(content).pipe(
    Effect.flatMap((value) =>
      Schema.decodeUnknownEffect(schema)(value, { onExcessProperty: "error" }),
    ),
    Effect.mapError(
      (cause): AccountFileRefusal => ({
        path,
        message: cause.message,
        versionId: null,
      }),
    ),
  )
}

function refusedLine(path: string, message: string): AccountFileRefusal {
  return { path, message, versionId: null }
}

function editedKeptLines<Line>(input: {
  readonly path: string
  readonly edited: ReadonlyArray<Line>
  readonly generated: ReadonlyArray<Line>
  readonly key: (line: Line) => string
}) {
  const generated = new Map(
    input.generated.map((line) => [input.key(line), canonicalJson(line)]),
  )
  return input.edited.flatMap((line) => {
    const held = generated.get(input.key(line))
    return held === undefined || held === canonicalJson(line)
      ? []
      : [
          refusedLine(
            input.path,
            `The line ${input.key(line)} is generated from the signed records and cannot be edited; only removing it asks for a change.`,
          ),
        ]
  })
}

function spaceChanges(input: {
  readonly generated: AccountAuthorityFiles
  readonly edited: AccountSpaces
}) {
  const path = ACCOUNT_SPACES_PATH
  const refused: Array<AccountFileRefusal> = []
  const spaces: Array<AccountSpaceChange> = []
  const held = new Map(
    input.generated.spaces.spaces.flatMap((line) =>
      line.spaceId === undefined ? [] : [[line.spaceId, line] as const],
    ),
  )
  const taken = new Set(input.generated.ownedSpaceSlugs)
  const parents = new Set(input.generated.mountParents)
  const kept = new Set<string>()
  const readFromCurrentMounts =
    input.edited.mountSet !== undefined &&
    input.edited.mountSet === input.generated.spaces.mountSet
  for (const line of input.edited.spaces) {
    if (line.spaceId === undefined) {
      if (
        line.owned !== undefined ||
        line.mountId !== undefined ||
        line.mountRevision !== undefined
      )
        refused.push(
          refusedLine(
            path,
            `The new line ${line.name} carries only a name and mountedUnder; the rest is generated.`,
          ),
        )
      else if (line.mountedUnder === null || !parents.has(line.mountedUnder))
        refused.push(
          refusedLine(
            path,
            `The new Space ${line.name} is mounted under Main or one of your bots, named by its spaceId in mountedUnder.`,
          ),
        )
      else {
        const slug = createSpaceSlug({ displayName: line.name }, taken)
        taken.add(slug)
        spaces.push({
          kind: "create",
          name: line.name,
          slug,
          under: line.mountedUnder,
        })
      }
      continue
    }
    const current = held.get(line.spaceId)
    if (current === undefined) {
      refused.push(
        refusedLine(
          path,
          `The Space ${line.spaceId} is not mounted for you now. A line never restores an archived Space or joins a shared one: a new Space is a line with no spaceId, and membership stays its owner's to decide.`,
        ),
      )
      continue
    }
    if (kept.has(line.spaceId)) {
      refused.push(
        refusedLine(path, `The Space ${line.spaceId} is listed twice.`),
      )
      continue
    }
    kept.add(line.spaceId)
    if (
      line.name !== current.name ||
      line.owned !== current.owned ||
      line.mountId !== current.mountId ||
      line.mountRevision !== current.mountRevision
    )
      refused.push(
        refusedLine(
          path,
          `The line ${line.spaceId} does not match the current file: its mount changed since this version was read, or a generated field was edited. Read spaces.json again; only mountedUnder can be changed.`,
        ),
      )
    else if (line.mountedUnder !== current.mountedUnder) {
      if (current.mountedUnder === null)
        refused.push(
          refusedLine(
            path,
            "Main is the top of your Spaces and does not move.",
          ),
        )
      else if (
        line.mountedUnder === null ||
        line.mountedUnder === line.spaceId ||
        !parents.has(line.mountedUnder)
      )
        refused.push(
          refusedLine(
            path,
            `The Space ${line.spaceId} mounts under Main or one of your bots, named by its spaceId in mountedUnder.`,
          ),
        )
      else if (
        current.mountId !== undefined &&
        current.mountRevision !== undefined
      )
        spaces.push({
          kind: "mount",
          spaceId: line.spaceId,
          under: line.mountedUnder,
          mountId: current.mountId,
          mountRevision: current.mountRevision,
        })
    }
  }
  const ignored = readFromCurrentMounts
    ? []
    : [...held].flatMap(([spaceId, line]) =>
        kept.has(spaceId)
          ? []
          : [
              refusedLine(
                path,
                `The line for the Space ${line.name} (${spaceId}) is missing, but this copy of spaces.json was read before your Spaces last changed, so the Space stays mounted and the rest of the edit was taken. To unmount it, read spaces.json again and remove its line there.`,
              ),
            ],
      )
  if (readFromCurrentMounts)
    for (const [spaceId, line] of held)
      if (!kept.has(spaceId)) {
        if (line.mountedUnder === null)
          refused.push(
            refusedLine(
              path,
              "Main is the top of your Spaces and is never removed.",
            ),
          )
        else if (line.mountId !== undefined && line.mountRevision !== undefined)
          spaces.push({
            kind: "unmount",
            spaceId,
            owned: line.owned === true,
            mountId: line.mountId,
            mountRevision: line.mountRevision,
          })
      }
  const order = spaceChangeOrderRefusal({
    parentOf: new Map(
      [...held].map(([spaceId, line]) => [spaceId, line.mountedUnder]),
    ),
    spaces,
  })
  if (order !== null) refused.push(refusedLine(path, order))
  return { refused, spaces, ignored }
}

function spaceChangeOrderRefusal(input: {
  readonly parentOf: ReadonlyMap<string, string | null>
  readonly spaces: ReadonlyArray<AccountSpaceChange>
}) {
  const proposed = new Map(input.parentOf)
  const removed = new Set<string>()
  for (const change of input.spaces) {
    if (change.kind === "mount") proposed.set(change.spaceId, change.under)
    if (change.kind === "unmount") removed.add(change.spaceId)
  }
  for (const change of input.spaces) {
    if (change.kind === "unmount") continue
    if (removed.has(change.under))
      return `The Space ${change.under} is removed in the same edit, so nothing mounts under it.`
    if (change.kind === "create") continue
    const above = new Set<string>()
    let at: string | null | undefined = change.under
    while (at !== null && at !== undefined && !above.has(at)) {
      if (at === change.spaceId)
        return `The Space ${change.spaceId} cannot mount under ${change.under}, which is mounted beneath it.`
      above.add(at)
      at = proposed.get(at)
    }
  }
  return null
}

function spaceChangesInOrder(input: {
  readonly parentOf: ReadonlyMap<string, string | null>
  readonly spaces: ReadonlyArray<AccountSpaceChange>
}): ReadonlyArray<AccountSpaceChange> {
  const proposed = new Map(input.parentOf)
  for (const change of input.spaces)
    if (change.kind === "mount") proposed.set(change.spaceId, change.under)
  const depthOf = (spaceId: string) => {
    const above = new Set<string>([spaceId])
    let at = proposed.get(spaceId)
    while (at !== null && at !== undefined && !above.has(at)) {
      above.add(at)
      at = proposed.get(at)
    }
    return above.size
  }
  const creates = input.spaces.filter((change) => change.kind === "create")
  const mounts = input.spaces
    .filter((change) => change.kind === "mount")
    .toSorted((left, right) => depthOf(left.spaceId) - depthOf(right.spaceId))
  const unmounts = input.spaces
    .filter((change) => change.kind === "unmount")
    .toSorted((left, right) => depthOf(right.spaceId) - depthOf(left.spaceId))
  return [...creates, ...mounts, ...unmounts]
}

export function authorityRemovals(input: {
  readonly generated: AccountAuthorityFiles
  readonly path: AccountAuthorityPath
  readonly content: string | null
}) {
  return Effect.gen(function* () {
    const refused: Array<AccountFileRefusal> = []
    const removals: Array<AccountAuthorityRemoval> = []
    const spaces: Array<AccountSpaceChange> = []
    const computers: Array<AccountComputerChange> = []
    const folders: Array<AccountFolderChange> = []
    const ignored: Array<AccountFileRefusal> = []
    if (input.content === null)
      return {
        removals,
        spaces,
        computers,
        folders,
        ignored,
        refused: [
          refusedLine(
            input.path,
            "A generated file is never deleted; remove its lines instead.",
          ),
        ],
      }
    if (input.path === ACCOUNT_COMPUTERS_PATH) {
      const edited = yield* decodedEdit(
        input.path,
        AccountComputersSchema,
        input.content,
      )
      refused.push(
        ...editedKeptLines({
          path: input.path,
          edited: edited.computers.map((line) => {
            const {
              webhooks,
              leadKeepsFiles: _leadKeepsFiles,
              leadHistoryRevisions: _leadHistoryRevisions,
              ...identity
            } = line
            const original = input.generated.computers.computers.find(
              (candidate) => candidate.computerId === line.computerId,
            )
            const observed =
              webhooks === undefined
                ? (original?.webhooks ?? { enabled: false })
                : { ...webhooks, enabled: original?.webhooks?.enabled ?? false }
            return {
              ...identity,
              ...(observed === undefined ? {} : { webhooks: observed }),
            }
          }),
          generated: input.generated.computers.computers.map((line) => {
            const {
              leadKeepsFiles: _leadKeepsFiles,
              leadHistoryRevisions: _leadHistoryRevisions,
              ...rest
            } = line
            return {
              ...rest,
              webhooks: line.webhooks ?? { enabled: false },
            }
          }),
          key: (line) => line.computerId,
        }),
      )
      for (const line of edited.computers) {
        const original = input.generated.computers.computers.find(
          (candidate) => candidate.computerId === line.computerId,
        )
        if (original === undefined) continue
        const webhooksChanged =
          line.webhooks !== undefined &&
          line.webhooks.enabled !== (original.webhooks?.enabled ?? false)
        if (webhooksChanged && !original.hosted)
          refused.push(
            refusedLine(
              input.path,
              `The computer ${line.computerId} was not made by an infrastructure plugin, so it has no public webhook route to turn on.`,
            ),
          )
        const nextKeepsFiles = line.leadKeepsFiles ?? true
        const prevKeepsFiles = original.leadKeepsFiles ?? true
        const keepsFilesChanged = nextKeepsFiles !== prevKeepsFiles
        const nextHistory = line.leadHistoryRevisions ?? null
        const prevHistory = original.leadHistoryRevisions ?? null
        const historyChanged = nextHistory !== prevHistory
        if (
          (webhooksChanged && original.hosted) ||
          keepsFilesChanged ||
          historyChanged
        ) {
          const entry: MutableAccountComputerChange = {
            computerId: line.computerId,
          }
          if (webhooksChanged && original.hosted && line.webhooks !== undefined)
            entry.enabled = line.webhooks.enabled
          if (keepsFilesChanged) entry.leadKeepsFiles = nextKeepsFiles
          if (historyChanged) entry.leadHistoryRevisions = nextHistory
          computers.push(entry)
        }
      }
      const kept = new Set(edited.computers.map((line) => line.computerId))
      const known = new Set(
        input.generated.computers.computers.map((line) => line.computerId),
      )
      for (const line of edited.computers)
        if (!known.has(line.computerId))
          refused.push(
            refusedLine(
              input.path,
              `The computer ${line.computerId} cannot be added by editing a file; a computer joins only by pairing.`,
            ),
          )
      for (const line of input.generated.computers.computers)
        if (!kept.has(line.computerId)) {
          if (line.thisComputer)
            refused.push(
              refusedLine(
                input.path,
                "This computer cannot remove itself from its own account settings; remove it from another of your computers.",
              ),
            )
          else removals.push({ kind: "computer", computerId: line.computerId })
        }
    }
    if (input.path === ACCOUNT_GROUPS_PATH) {
      const edited = yield* decodedEdit(
        input.path,
        AccountGroupsSchema,
        input.content,
      )
      refused.push(
        ...editedKeptLines({
          path: input.path,
          edited: edited.groups,
          generated: input.generated.groups.groups,
          key: (line) => line.collectiveId,
        }),
      )
      const kept = new Set(edited.groups.map((line) => line.collectiveId))
      const known = new Set(
        input.generated.groups.groups.map((line) => line.collectiveId),
      )
      for (const line of edited.groups)
        if (!known.has(line.collectiveId))
          refused.push(
            refusedLine(
              input.path,
              `The group ${line.collectiveId} cannot be joined by editing a file; a person joins a group only by its invite.`,
            ),
          )
      for (const line of input.generated.groups.groups)
        if (!kept.has(line.collectiveId))
          removals.push({ kind: "group", collectiveId: line.collectiveId })
    }
    if (input.path === ACCOUNT_SPACES_PATH) {
      const found = spaceChanges({
        generated: input.generated,
        edited: yield* decodedEdit(
          input.path,
          AccountSpacesSchema,
          input.content,
        ),
      })
      refused.push(...found.refused)
      spaces.push(...found.spaces)
      ignored.push(...found.ignored)
    }
    if (input.path === ACCOUNT_FOLDERS_PATH) {
      const found = accountFolderChanges({
        generated: input.generated.folders,
        edited: yield* decodedEdit(
          input.path,
          AccountFoldersSchema,
          input.content,
        ),
      })
      refused.push(...found.refused)
      folders.push(...found.folders)
    }
    return { removals, spaces, computers, folders, refused, ignored }
  }).pipe(
    Effect.catch((refusal: AccountFileRefusal) =>
      Effect.succeed({
        removals: [],
        spaces: [],
        computers: [],
        folders: [],
        ignored: [],
        refused: [refusal],
      }),
    ),
  )
}

export class AccountAuthorityRefused extends Schema.TaggedError<AccountAuthorityRefused>()(
  "AccountAuthorityRefused",
  {
    message: Schema.String,
    reason: Schema.optional(Schema.Literals(["space_name_taken"])),
  },
) {}

const makeAccountAuthority = Effect.gen(function* () {
  const journal = yield* Journal
  const infrastructure = yield* Effect.serviceOption(InfrastructureHostProvider)
  const withInfrastructure = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Option.isSome(infrastructure)
      ? effect.pipe(
          Effect.provideService(
            InfrastructureHostProvider,
            infrastructure.value,
          ),
          Effect.provideService(Journal, journal),
        )
      : effect.pipe(Effect.provideService(Journal, journal))
  const membership = yield* FleetMembership
  const away = yield* ComputerAway
  const local = yield* LocalComputerIdentity
  const pairing = yield* ComputerPairingService
  const collectives = yield* CollectiveCommands
  const spaces = yield* OuterSpacesRepository
  const mounts = yield* SpaceMountRepository
  const database = yield* SqliteGatewayDatabase
  const crypto = yield* Crypto.Crypto
  const machine = yield* GatewayMachineProbe
  const spaceCommands = yield* SpaceCommandService
  const folders = yield* makeAccountFolders
  const members = yield* PersonMembers

  const reachableMembers = (
    personId: string,
    self: string,
    fleet: FleetComputers,
  ) =>
    Effect.gen(function* () {
      const ids = new Set(
        [...fleet.members.values()].map((peer) => peer.identity.computerId),
      )
      const online = new Set([self])
      for (const id of ids)
        if (id !== self && (yield* away.judged(id, personId)).heard)
          online.add(id)
      return online
    })

  const reachableComputerIds = (input: {
    readonly personId: string
    readonly owner: ContextIdentityRef
  }) =>
    Effect.gen(function* () {
      const self = yield* local.current()
      const fleet = yield* membership.computers(input)
      return [
        ...(yield* reachableMembers(input.personId, self.computerId, fleet)),
      ].toSorted(compareCanonicalText)
    })

  const computers = (input: {
    readonly personId: string
    readonly owner: ContextIdentityRef
  }) =>
    Effect.gen(function* () {
      const self = yield* local.current()
      const fleet = yield* membership.computers({
        personId: input.personId,
        owner: input.owner,
      })
      const systems = new Map(
        (yield* readComputerPlaces({
          database,
          person: input.owner,
        })).map((computer) => [computer.computerId, computer.system] as const),
      )
      systems.set(self.computerId, computerSystemOf(yield* machine.observe))
      const standings = yield* members.view(input.owner).pipe(
        Effect.map((view) => view.standings),
        Effect.orElseSucceed(() => []),
      )
      const reachable = yield* reachableMembers(
        input.personId,
        self.computerId,
        fleet,
      )
      const webhooksOf = (computerId: string) => {
        const enabled = fleet.webhooks.get(computerId) ?? false
        const observed = observedWebhooks(database, computerId)
        return observed?.enabled === enabled
          ? observed
          : {
              enabled,
              status: enabled ? ("pending" as const) : ("disabled" as const),
            }
      }
      const leadSettingsOf = (computerId: string) => {
        const policy = fleet.leadPolicies.get(computerId)
        const keepsFiles = policy?.keepsFiles
        const history = policy?.historyRevisions
        const settings: MutableComputerLeadProjection = {}
        if (keepsFiles === false) settings.leadKeepsFiles = false
        if (history !== undefined && history !== null)
          settings.leadHistoryRevisions = history
        return settings
      }
      const lines = new Map<string, AccountComputers["computers"][number]>()
      for (const [key, peer] of fleet.members)
        if (!lines.has(peer.identity.computerId))
          lines.set(peer.identity.computerId, {
            computerId: peer.identity.computerId,
            name: peer.identity.displayName,
            ...systems.get(peer.identity.computerId),
            addedAt: fleet.addedAt.get(key) ?? "",
            hosted: fleet.hosted.has(peer.identity.computerId),
            reachable: reachable.has(peer.identity.computerId),
            thisComputer: peer.identity.computerId === self.computerId,
            ...leadSettingsOf(peer.identity.computerId),
            webhooks: webhooksOf(peer.identity.computerId),
          })
      if (!lines.has(self.computerId) && !fleet.departed.has(self.computerId))
        lines.set(self.computerId, {
          computerId: self.computerId,
          name: (yield* local.named()).name,
          ...systems.get(self.computerId),
          addedAt:
            standings.find(
              (standing) =>
                standing.member.kind === "computer" &&
                standing.member.computerId === self.computerId,
            )?.since ?? "",
          hosted: false,
          reachable: true,
          thisComputer: true,
          ...leadSettingsOf(self.computerId),
          webhooks: webhooksOf(self.computerId),
        })
      return {
        computers: [...lines.values()].toSorted((left, right) =>
          compareCanonicalText(left.computerId, right.computerId),
        ),
        members: standings
          .map((standing) => ({
            keyId: standing.key.keyId,
            member: standing.member,
            name: standing.name,
            vouchedBy: standing.vouchedBy,
            since: standing.since,
            until: standing.until,
          }))
          .toSorted(
            (left, right) =>
              compareCanonicalText(left.since, right.since) ||
              compareCanonicalText(left.keyId, right.keyId),
          ),
      } satisfies AccountComputers
    })

  const groups = (personId: string) =>
    collectives.snapshot({ personId }).pipe(
      Effect.map(
        (snapshot): AccountGroups => ({
          groups: snapshot.collectives
            .flatMap((view) => {
              const mine = view.members.find(
                (member) =>
                  member.memberContext.contextIdentityId ===
                    snapshot.currentContextIdentityId &&
                  member.status === "joined",
              )
              return mine === undefined
                ? []
                : [
                    {
                      collectiveId: view.collective.collectiveContextId,
                      name: view.display.displayName,
                      admin: mine.admin,
                    },
                  ]
            })
            .toSorted((left, right) =>
              compareCanonicalText(left.collectiveId, right.collectiveId),
            ),
        }),
      ),
    )

  const spaceLines = (owner: ContextIdentityRef) =>
    Effect.gen(function* () {
      const tree = yield* mounts.listViewerMountStructure(owner)
      const spaceOfMount = new Map(
        tree.map((record) => [
          record.mount.mountRef.mountId,
          record.mount.spaceRef.spaceId,
        ]),
      )
      const rows =
        tree.length === 0
          ? []
          : yield* database.db
              .select({
                id: outerUserSpaces.id,
                displayName: outerUserSpaces.displayName,
                ownerKind: outerUserSpaces.ownerPrincipalKind,
                ownerId: outerUserSpaces.ownerPrincipalId,
              })
              .from(outerUserSpaces)
              .where(
                inArray(
                  outerUserSpaces.id,
                  tree.map((record) => record.mount.spaceRef.spaceId),
                ),
              )
              .all()
      const held = new Map(rows.map((row) => [row.id, row]))
      const mountSet = yield* sha256Hex([
        "account-spaces-mount-set.v1\0",
        canonicalJson(
          tree
            .map((record) => [
              record.mount.mountRef.mountId,
              record.mount.mountRef.revision,
            ])
            .toSorted(([left], [right]) =>
              compareCanonicalText(String(left), String(right)),
            ),
        ),
      ]).pipe(Effect.provideService(Crypto.Crypto, crypto))
      return {
        mountSet,
        mountParents: tree.flatMap((record) =>
          record.mount.parentMountRef === null ||
          record.presentation.bot !== undefined
            ? [record.mount.spaceRef.spaceId]
            : [],
        ),
        spaces: tree
          .flatMap((record) => {
            const space = held.get(record.mount.spaceRef.spaceId)
            return space === undefined
              ? []
              : [
                  {
                    spaceId: space.id,
                    name: space.displayName,
                    owned:
                      space.ownerKind === "context_identity" &&
                      space.ownerId === owner.contextIdentityId,
                    mountedUnder:
                      record.mount.parentMountRef === null
                        ? null
                        : (spaceOfMount.get(
                            record.mount.parentMountRef.mountId,
                          ) ?? null),
                    mountId: record.mount.mountRef.mountId,
                    mountRevision: record.mount.mountRef.revision,
                  },
                ]
          })
          .toSorted((left, right) =>
            compareCanonicalText(left.spaceId, right.spaceId),
          ),
      } satisfies AccountSpaces & Pick<AccountAuthorityFiles, "mountParents">
    })

  const files = (input: {
    readonly personId: string
    readonly owner: ContextIdentityRef
  }) =>
    Effect.gen(function* () {
      const {
        mountParents,
        mountSet,
        spaces: lines,
      } = yield* spaceLines(input.owner)
      return {
        computers: yield* computers(input),
        groups: yield* groups(input.personId),
        spaces: { mountSet, spaces: lines },
        folders: yield* folders.files(input.owner),
        mountParents,
        ownedSpaceSlugs: (yield* spaces.listUserSpaces(input.owner)).map(
          (space) => space.slug,
        ),
      } satisfies AccountAuthorityFiles
    }).pipe(
      Effect.mapError(
        (cause) =>
          new AccountAuthorityRefused({
            message: `The account's computers, groups and Spaces could not be read: ${cause.message}`,
          }),
      ),
    )

  const commandId = (removal: AccountAuthorityRemoval, key: string) =>
    sha256Hex([canonicalJson({ removal, key })]).pipe(
      Effect.provideService(Crypto.Crypto, crypto),
      Effect.map((digest) => `account-settings:${digest}`),
    )

  const stillPresent = (
    current: AccountAuthorityFiles,
    removal: AccountAuthorityRemoval,
  ) => {
    switch (removal.kind) {
      case "computer":
        return current.computers.computers.some(
          (line) => line.computerId === removal.computerId,
        )
      case "group":
        return current.groups.groups.some(
          (line) => line.collectiveId === removal.collectiveId,
        )
    }
    return removal satisfies never
  }

  const perform = (input: {
    readonly personId: string
    readonly owner: ContextIdentityRef
    readonly removals: ReadonlyArray<AccountAuthorityRemoval>
    readonly key: string
  }) =>
    Effect.gen(function* () {
      const current = yield* files(input)
      return input.removals.filter((removal) => stillPresent(current, removal))
    }).pipe(
      Effect.flatMap((pending) => {
        const carriedOut: Array<string> = []
        return Effect.forEach(
          pending,
          (removal) =>
            Effect.gen(function* () {
              switch (removal.kind) {
                case "computer": {
                  const removed = yield* pairing
                    .remove({ computerId: removal.computerId })
                    .pipe(
                      Effect.provideService(
                        GatewayRequestAuth,
                        GatewayRequestAuth.of({
                          auth: {
                            personId: input.personId,
                            tokenId: null,
                            authPrincipal: "user_access_token",
                            tokenPrefix: "account-settings",
                          },
                        }),
                      ),
                    )
                  if (!removed.removed)
                    return yield* new AccountAuthorityRefused({
                      message: `The computer ${removal.computerId} could not be removed: no computer of yours knows it.`,
                    })
                  return yield* Effect.void
                }
                case "group":
                  yield* collectives.leave({
                    personId: input.personId,
                    collective: {
                      kind: "collective",
                      collectiveContextId: removal.collectiveId,
                    },
                    commandId: yield* commandId(removal, input.key),
                  })
                  return yield* Effect.void
              }
              return removal satisfies never
            }).pipe(
              Effect.tap(() =>
                Effect.sync(() => carriedOut.push(removalLabel(removal))),
              ),
              Effect.mapError((cause) =>
                cause instanceof AccountAuthorityRefused
                  ? cause
                  : new AccountAuthorityRefused({
                      message: `The change could not be carried out: ${
                        cause instanceof Error ? cause.message : String(cause)
                      }`,
                    }),
              ),
            ),
          { discard: true },
        ).pipe(
          Effect.mapError((cause) =>
            carriedOut.length === 0
              ? cause
              : new AccountAuthorityRefused({
                  message: `${cause.message} Already carried out before it stopped: ${carriedOut.join(", ")}.`,
                }),
          ),
        )
      }),
    )

  const carryOutSpaceChange = (input: {
    readonly owner: ContextIdentityRef
    readonly change: AccountSpaceChange
  }) =>
    Effect.gen(function* () {
      const change = input.change
      const under = (
        spaceId: string,
        expected?: { readonly mountId: string; readonly revision: number },
      ) =>
        mountHeldSpaceUnder({
          person: input.owner,
          spaceId,
          parentSpaceId: parentOf(change),
          ...(expected === undefined ? {} : { expected }),
        }).pipe(
          Effect.provideService(SpaceMountRepository, mounts),
          Effect.provideService(SqliteGatewayDatabase, database),
        )
      switch (change.kind) {
        case "create": {
          yield* heldMountParent({
            person: input.owner,
            parentSpaceId: change.under,
          }).pipe(Effect.provideService(SpaceMountRepository, mounts))
          if ((yield* spaces.getUserSpace(input.owner, change.slug)) !== null)
            return yield* nameTaken(change)
          const created = yield* spaceCommands.create(
            { actingPrincipal: input.owner },
            {
              displayName: change.name,
              slug: change.slug,
              ...(change.under === null ? {} : { parentSpaceId: change.under }),
            },
          )
          if (created.space === null)
            return yield* new AccountAuthorityRefused({
              message: `The Space ${change.name} was not created.`,
            })
          return yield* Effect.void
        }
        case "mount":
          return yield* under(change.spaceId, {
            mountId: change.mountId,
            revision: change.mountRevision,
          })
        case "unmount": {
          const mounted = (yield* mounts.listViewerMountStructure(
            input.owner,
          )).find((record) => record.mount.spaceRef.spaceId === change.spaceId)
          if (mounted === undefined) return yield* Effect.void
          if (
            mounted.mount.mountRef.mountId !== change.mountId ||
            mounted.mount.mountRef.revision !== change.mountRevision
          )
            return yield* new AccountAuthorityRefused({
              message: `The Space ${change.spaceId} was mounted again or moved after this was asked, so it stays where it is; read spaces.json again.`,
            })
          yield* mounts.unmountFromViewer({
            viewer: input.owner,
            spaceId: change.spaceId,
          })
          return yield* Effect.void
        }
      }
      return change satisfies never
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof AccountAuthorityRefused
          ? cause
          : new AccountAuthorityRefused({
              message: `${spaceChangeLabel(input.change)} could not be carried out: ${
                cause instanceof Error ? cause.message : String(cause)
              }`,
            }),
      ),
    )

  const checkSpaceChanges = (input: {
    readonly owner: ContextIdentityRef
    readonly spaces: ReadonlyArray<AccountSpaceChange>
  }) =>
    Effect.gen(function* () {
      const tree = yield* mounts.listViewerMountStructure(input.owner)
      const spaceOfMount = new Map(
        tree.map((record) => [
          record.mount.mountRef.mountId,
          record.mount.spaceRef.spaceId,
        ]),
      )
      const mounted = new Map<string, (typeof tree)[number]>(
        tree.map((record) => [record.mount.spaceRef.spaceId, record]),
      )
      const parentSpaceOf = new Map<string, string | null>(
        tree.map((record) => [
          record.mount.spaceRef.spaceId,
          record.mount.parentMountRef === null
            ? null
            : (spaceOfMount.get(record.mount.parentMountRef.mountId) ?? null),
        ]),
      )
      const named = new Set<string>()
      for (const change of input.spaces) {
        const label = spaceChangeLabel(change)
        if (change.kind !== "unmount") {
          const parent = mounted.get(change.under)
          if (
            parent === undefined ||
            (parent.mount.parentMountRef !== null &&
              parent.presentation.bot === undefined)
          )
            return yield* new AccountAuthorityRefused({
              message: `${label} could not be carried out: a Space mounts under Main or under another of the person's bots.`,
            })
        }
        if (change.kind === "create") {
          if (
            named.has(change.slug) ||
            (yield* spaces.getUserSpace(input.owner, change.slug)) !== null
          )
            return yield* nameTaken(change)
          named.add(change.slug)
          continue
        }
        const record = mounted.get(change.spaceId)
        if (record === undefined) {
          if (change.kind === "unmount") continue
          return yield* new AccountAuthorityRefused({
            message: `${label} could not be carried out: the Space is no longer mounted for the person.`,
          })
        }
        if (record.mount.parentMountRef === null)
          return yield* new AccountAuthorityRefused({
            message: `${label} could not be carried out: Main is the top of the person's Spaces and neither moves nor is removed.`,
          })
        if (
          record.mount.mountRef.mountId !== change.mountId ||
          (record.mount.mountRef.revision !== change.mountRevision &&
            (change.kind === "unmount" ||
              parentSpaceOf.get(change.spaceId) !== change.under))
        )
          return yield* new AccountAuthorityRefused({
            message: `The Space ${change.spaceId} was mounted again or moved after this was asked, so it stays where it is; read spaces.json again.`,
          })
      }
      const order = spaceChangeOrderRefusal({
        parentOf: parentSpaceOf,
        spaces: input.spaces,
      })
      if (order !== null)
        return yield* new AccountAuthorityRefused({ message: order })
      return spaceChangesInOrder({
        parentOf: parentSpaceOf,
        spaces: input.spaces,
      })
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof AccountAuthorityRefused
          ? cause
          : new AccountAuthorityRefused({
              message: `The Space changes could not be checked: ${cause.message}`,
            }),
      ),
    )

  const performSpaces = (input: {
    readonly owner: ContextIdentityRef
    readonly spaces: ReadonlyArray<AccountSpaceChange>
  }) =>
    input.spaces.length === 0
      ? Effect.void
      : checkSpaceChanges(input).pipe(
          Effect.flatMap((ordered) =>
            Effect.forEach(
              ordered,
              (change) =>
                carryOutSpaceChange({
                  owner: input.owner,
                  change,
                }),
              { discard: true },
            ),
          ),
        )

  const performComputers = (input: {
    readonly personId: string
    readonly owner: ContextIdentityRef
    readonly computers: ReadonlyArray<AccountComputerChange>
    readonly key: string
  }) =>
    Effect.gen(function* () {
      const current = yield* files(input)
      for (const change of input.computers) {
        const computer = current.computers.computers.find(
          (line) => line.computerId === change.computerId,
        )
        if (computer === undefined)
          return yield* new AccountAuthorityRefused({
            message: `The computer ${change.computerId} is not one of your computers.`,
          })
        if (change.enabled !== undefined) {
          if (!computer.hosted)
            return yield* new AccountAuthorityRefused({
              message:
                "Public webhook exposure is offered only on one of your computers an infrastructure plugin made.",
            })
          const value = yield* computerWebhooksKind.encode({
            computerId: change.computerId,
            enabled: change.enabled,
            revision: input.key,
          })
          yield* journal.commit({
            owner: input.owner,
            kind: computerWebhooksKind.kind,
            subject: COMPUTERS_SUBJECT,
            idempotencyKey: `${input.key}:webhooks:${change.computerId}`,
            input: value,
            author: { kind: "person", personId: input.personId },
            decide: Effect.succeed([
              {
                kind: computerWebhooksKind,
                value,
                changes: [],
                causes: [],
                content: [],
              },
            ]),
          })
          yield* withInfrastructure(
            configureComputerWebhooks({
              computerId: change.computerId,
              enabled: change.enabled,
              personId: input.personId,
              requestId: input.key,
            }),
          ).pipe(Effect.catch(() => Effect.void))
        }
        if (
          change.leadKeepsFiles !== undefined ||
          change.leadHistoryRevisions !== undefined
        ) {
          const payload: MutableComputerLeadSettingsInput = {
            computerId: change.computerId,
            revision: input.key,
          }
          if (change.leadKeepsFiles !== undefined)
            payload.leadKeepsFiles = change.leadKeepsFiles
          if (change.leadHistoryRevisions !== undefined)
            payload.leadHistoryRevisions = change.leadHistoryRevisions
          const value = yield* computerLeadSettingsKind.encode(payload)
          yield* journal.commit({
            owner: input.owner,
            kind: computerLeadSettingsKind.kind,
            subject: COMPUTERS_SUBJECT,
            idempotencyKey: `${input.key}:lead-settings:${change.computerId}`,
            input: value,
            author: { kind: "person", personId: input.personId },
            decide: Effect.succeed([
              {
                kind: computerLeadSettingsKind,
                value,
                changes: [],
                causes: [],
                content: [],
              },
            ]),
          })
        }
      }
      return yield* Effect.void
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof AccountAuthorityRefused
          ? cause
          : new AccountAuthorityRefused({
              message: "The computer's webhook setting could not be recorded.",
            }),
      ),
    )

  const performFolders = (input: {
    readonly owner: ContextIdentityRef
    readonly folders: ReadonlyArray<AccountFolderChange>
  }) =>
    folders
      .perform(input)
      .pipe(
        Effect.mapError(
          (cause) => new AccountAuthorityRefused({ message: cause.message }),
        ),
      )

  return {
    files,
    reachableComputerIds,
    perform,
    performSpaces,
    performComputers,
    performFolders,
  }
})

export class AccountAuthority extends Context.Service<
  AccountAuthority,
  Effect.Success<typeof makeAccountAuthority>
>()("@outer/distro/AccountAuthority") {}

export const accountAuthorityLayer = Layer.effect(
  AccountAuthority,
  makeAccountAuthority,
)

function nameTaken(change: { readonly name: string; readonly slug: string }) {
  return new AccountAuthorityRefused({
    reason: "space_name_taken",
    message: `The Space ${change.name} was not created: you already have a Space at ${change.slug}, made or kept since this was asked. A new line never mounts a Space that exists and never brings back an archived one; read spaces.json again.`,
  })
}

function parentOf(change: AccountSpaceChange) {
  return change.kind === "unmount" ? null : change.under
}

function spaceChangeLabel(change: AccountSpaceChange) {
  switch (change.kind) {
    case "create":
      return `Creating the Space ${change.name} under ${change.under}`
    case "mount":
      return `Mounting the Space ${change.spaceId} under ${change.under}`
    case "unmount":
      return change.owned
        ? `Unmounting and archiving the Space ${change.spaceId}`
        : `Unmounting the Space ${change.spaceId}`
  }
  return change satisfies never
}

function removalLabel(removal: AccountAuthorityRemoval) {
  switch (removal.kind) {
    case "computer":
      return `removed the computer ${removal.computerId}`
    case "group":
      return `left the group ${removal.collectiveId}`
  }
  return removal satisfies never
}
