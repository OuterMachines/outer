import { activeRoomReader } from "#outer/spaces/shared-rooms/room-binding"
import { getSharedSpaceRoomMember } from "#outer/spaces/shared-rooms/room-stream"
import {
  personRef,
  type ContextIdentityRef,
} from "@outer/gate/contracts/context-identity"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { SpaceIdSchema } from "@outer/gate/contracts/folder-space"
import {
  SpaceFolderSpaceIdSchema,
  type SpaceFolderId,
} from "@outer/gate/contracts/space-folders"
import type { PeerWireType } from "@outer/gate/contracts/peer-wire"
import type {
  LibraryResourceGrant,
  LibraryFolderRef,
  LibraryResourceDescriptor,
  BoundFolder,
  SpaceResourceView,
} from "@outer/gate/contracts/space-resources"
import { VOLUME_PROVIDER } from "@outer/gate/contracts/volume"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  resourceRevision,
  checkTaskSeatHere,
} from "#outer/spaces/resource-seat"
export { resourceRevision } from "#outer/spaces/resource-seat"
import { and, asc, eq, inArray } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { outerLocalAuthContextBindings } from "#outer/database/context-identity-schema"
import { outerSpaceFolderRestrictions } from "#outer/database/space-folder-schema"
import { SpaceFolderRepository } from "#outer/folders/repository"
import {
  volumeLocations,
  volumeManagementSnapshot,
  volumeSnapshot,
} from "#outer/folders/volume-storage"
import { LeadConnections } from "#outer/lead/lead-connections"
import { LeadMembers } from "#outer/lead/lead-members"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { activeSpaceMembers, spaceStanding } from "#outer/spaces/space-standing"
import { keptAccess } from "#outer/spaces/space-member-access"
import { boundFolders } from "#outer/spaces/bound-folders"
import { hiddenResource, resourceFailure } from "#outer/spaces/resource-failure"
import {
  askResourceReader,
  checkResourceReaders,
} from "#outer/spaces/resource-readers"

export { hiddenResource, resourceFailure } from "#outer/spaces/resource-failure"

const unavailable = () =>
  resourceFailure("unavailable", "Current resource authority is unavailable.")
const versioned = ["list", "merge", "read", "stage"] as const
const volume = ["list", "publish", "read", "stage"] as const
const readOnly = ["list", "read"] as const
type Descriptor = {
  readonly mode: "volume" | "versioned"
  readonly displayName: string
  readonly locations: LibraryResourceDescriptor["locations"]
}
type Authorized = {
  readonly folder: Descriptor
  readonly resource: LibraryFolderRef
  readonly grant: LibraryResourceGrant
}

export const spaceGrantSource = (
  spaceId: string,
  resource: LibraryFolderRef,
) => ({
  kind: "provider" as const,
  grantId: resourceRevision({
    domain: "outer.space-member-folder-grant.v1",
    spaceId,
    resource,
  }),
})

function ownerGrant(
  actor: ContextIdentityRef,
  resource: LibraryFolderRef,
  folder: Descriptor,
  revision: string,
): Authorized {
  return {
    folder,
    resource,
    grant: {
      schemaVersion: "outer.resource-grant.v1",
      resource,
      revision,
      source: { kind: "owner" },
      subject: actor,
      scope: { kind: "owner_scope" },
      state: "active",
      actions: folder.mode === "volume" ? volume : versioned,
    },
  }
}

export function folderGrant(
  actor: ContextIdentityRef,
  folderId: SpaceFolderId,
) {
  return Effect.gen(function* () {
    if (folderId.startsWith("volume:")) {
      const { catalog } = yield* volumeSnapshot(actor, folderId).pipe(
        Effect.mapError(() => hiddenResource()),
      )
      if (!catalog || catalog.resource.providerId !== VOLUME_PROVIDER)
        return yield* Effect.fail(hiddenResource())
      return ownerGrant(
        actor,
        catalog.resource,
        {
          mode: "volume",
          displayName: catalog.displayName,
          locations: volumeLocations(catalog),
        },
        resourceRevision({
          resource: catalog.resource,
          registrationSource: catalog.registrationSource,
        }),
      )
    }
    const folders = yield* SpaceFolderRepository
    const folder = yield* folders
      .get(actor, folderId)
      .pipe(
        Effect.mapError((error) =>
          error.code === "provider_unavailable"
            ? unavailable()
            : hiddenResource(),
        ),
      )
    const owner = yield* folders
      .ownerForFolder(folderId)
      .pipe(Effect.mapError(unavailable))
    if (
      !ownerPrincipalRefsEqual(actor, owner) ||
      folder.status !== "active" ||
      folder.role !== null
    )
      return yield* Effect.fail(hiddenResource())
    yield* folders
      .assertNotRestricted(actor, folderId)
      .pipe(
        Effect.mapError((error) =>
          error.code === "folder_restricted" ? hiddenResource() : unavailable(),
        ),
      )
    if (
      folder.family !== "materializable_file_tree" ||
      folder.authority?.kind === "remote"
    )
      return yield* Effect.fail(
        resourceFailure(
          "unsupported",
          "Choose a Versioned file tree with managed custody or a Volume.",
        ),
      )
    const resource: LibraryFolderRef = {
      schemaVersion: "outer.resource-ref.v1",
      owner,
      kind: "folder",
      providerId: folder.kindId,
      id: folderId,
    }
    const restrictions = yield* (yield* SqliteGatewayDatabase).db
      .select({
        id: outerSpaceFolderRestrictions.restrictionId,
        status: outerSpaceFolderRestrictions.status,
      })
      .from(outerSpaceFolderRestrictions)
      .where(eq(outerSpaceFolderRestrictions.folderId, folderId))
      .orderBy(asc(outerSpaceFolderRestrictions.restrictionId))
      .all()
      .pipe(Effect.mapError(unavailable))
    const revision = resourceRevision({
      resource,
      generation: folder.generation,
      restrictions,
      authority: folder.authority ?? null,
    })
    return ownerGrant(
      actor,
      resource,
      {
        mode: "versioned",
        displayName: folder.displayName,
        locations:
          folder.authority?.kind === "computer"
            ? [{ computerId: folder.authority.computerId, role: "host" }]
            : [],
      },
      revision,
    )
  })
}

export function projectBinding(
  binding: BoundFolder,
  folder: Descriptor,
  grant: LibraryResourceGrant,
): SpaceResourceView["bindings"][number] {
  const resource = binding.resource
  const permittedActions = binding.actions.filter((action) =>
    grant.actions.includes(action),
  )
  return {
    alias: binding.alias,
    mode: folder.mode,
    ceiling: binding.ceiling,
    shareWithMembers: binding.source.kind === "provider",
    actions: permittedActions,
    stamp: {
      resource,
      spaceId: binding.spaceId,
      bindingRevision: binding.revision,
      grantRevision: grant.revision,
    },
    descriptor: {
      schemaVersion: "outer.resource-descriptor.v1",
      ref: resource,
      displayName: folder.displayName,
      capabilities: folder.mode === "volume" ? volume : versioned,
      permittedActions,
      locations: folder.locations,
      revision: resourceRevision({
        grant: grant.revision,
        name: folder.displayName,
        actions: permittedActions,
        locations: folder.locations,
      }),
    },
  }
}

function checkMembers(owner: ContextIdentityRef, spaceId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const members = yield* activeSpaceMembers(database, spaceId).pipe(
      Effect.mapError(unavailable),
    )
    const others = members.filter(
      (m) =>
        m.principalId !== owner.contextIdentityId ||
        m.principalKind !== "context_identity",
    )
    if (!others.length) return yield* Effect.void
    const local = yield* database.db
      .select({ id: outerLocalAuthContextBindings.contextIdentityId })
      .from(outerLocalAuthContextBindings)
      .where(
        and(
          eq(outerLocalAuthContextBindings.status, "active"),
          inArray(
            outerLocalAuthContextBindings.contextIdentityId,
            others.map((m) => m.principalId),
          ),
        ),
      )
      .all()
      .pipe(Effect.mapError(unavailable))
    const pairings = yield* OuterComputerPairingRepository
    for (const member of others) {
      if (member.principalKind === "context_identity") {
        const room = yield* getSharedSpaceRoomMember(database, {
          spaceId,
          personId: member.principalId,
        }).pipe(Effect.mapError(unavailable))
        if (room?.status === "active") continue
      }
      if (
        member.principalKind !== "context_identity" ||
        !local.some(({ id }) => id === member.principalId) ||
        (yield* pairings
          .listActivePairedComputers({ personId: member.principalId })
          .pipe(Effect.mapError(unavailable))).length
      )
        return yield* Effect.fail(
          resourceFailure(
            "unsupported",
            "A member’s computer cannot verify these bindings. Keep shared Folder access on the owner’s Gateway until all readers can enforce it.",
          ),
        )
    }
    return yield* Effect.void
  })
}

export function resourceState(actor: ContextIdentityRef, id: string) {
  return Effect.gen(function* () {
    const current = yield* (yield* SpaceRulesStore)
      .current(id)
      .pipe(
        Effect.mapError((error) =>
          error.code === "space_missing" || error.code === "rules_missing"
            ? hiddenResource()
            : unavailable(),
        ),
      )
    if (!ownerPrincipalRefsEqual(actor, current.owner))
      return yield* Effect.fail(hiddenResource())
    yield* checkResourceReaders(actor, id, current.revision)
    yield* checkMembers(actor, id)
    const spaceId = yield* Schema.decodeUnknownEffect(SpaceIdSchema)(id).pipe(
      Effect.mapError(hiddenResource),
    )
    const bindings = yield* boundFolders(current.file, id).pipe(
      Effect.mapError(() =>
        resourceFailure(
          "unsupported",
          "Update Outer to read the Space’s bindings.",
        ),
      ),
    )
    const legacy = yield* (yield* SpaceFolderRepository)
      .listAttached(
        actor,
        Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(id),
      )
      .pipe(Effect.mapError(unavailable))
    const visible: SpaceResourceView["bindings"][number][] = []
    for (const binding of bindings) {
      const authorized = yield* folderGrant(actor, binding.resource.id).pipe(
        Effect.catchIf(
          (error) => error.code === "not_found",
          () => Effect.succeed(null),
        ),
      )
      if (
        authorized === null ||
        canonicalJson(authorized.resource) !==
          canonicalJson(binding.resource) ||
        authorized.folder.mode !== binding.mode
      )
        continue
      if (
        binding.source.kind === "provider" &&
        binding.source.grantId !==
          spaceGrantSource(id, authorized.resource).grantId
      )
        continue
      visible.push(projectBinding(binding, authorized.folder, authorized.grant))
    }
    const view: SpaceResourceView = {
      schemaVersion: "outer.resource-view.v1",
      spaceId,
      revision: current.revision.versionId,
      bindings: visible,
      mayManage: true,
    }
    return { current, bindings, legacy, view }
  })
}

function memberView(
  actor: ContextIdentityRef,
  id: string,
  membership: { readonly membershipId: string; readonly revision: number },
) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const approved = yield* keptAccess(database, {
      spaceId: id,
      memberId: actor.contextIdentityId,
    }).pipe(Effect.mapError(unavailable))
    if (approved?.paused) return yield* Effect.fail(hiddenResource())
    const { owner } = yield* (yield* SpaceRulesStore)
      .current(id)
      .pipe(Effect.mapError(hiddenResource))
    if (owner.kind !== "context_identity")
      return yield* Effect.fail(hiddenResource())
    const room = yield* activeRoomReader(actor, id, owner.contextIdentityId)
    const { view } = yield* resourceState(owner, id)
    const folders = yield* SpaceFolderRepository
    const visible: SpaceResourceView["bindings"][number][] = []
    for (const item of view.bindings) {
      const { resource } = item.stamp
      if (
        !item.shareWithMembers ||
        item.mode !== "versioned" ||
        resource.kind !== "folder" ||
        item.ceiling !== "read_only"
      )
        continue
      if (
        !(yield* folders
          .assertNotRestricted(actor, resource.id)
          .pipe(Effect.isSuccess))
      )
        continue
      const grantRevision = resourceRevision({
        grant: item.stamp.grantRevision,
        actor,
        membership,
        access: approved?.revision ?? 0,
        ...(room ? { room } : {}),
      })
      const actions = readOnly.filter((action) => item.actions.includes(action))
      visible.push({
        ...item,
        actions,
        descriptor: {
          ...item.descriptor,
          locations: [],
          capabilities: actions,
          permittedActions: actions,
          revision: resourceRevision({
            grantRevision,
            actions,
            name: item.descriptor.displayName,
          }),
        },
        stamp: { ...item.stamp, grantRevision },
      })
    }
    return { ...view, bindings: visible, mayManage: false }
  })
}

export function resourceView(actor: ContextIdentityRef, id: string) {
  return Effect.gen(function* () {
    const standing = yield* spaceStanding(yield* SqliteGatewayDatabase, {
      spaceId: id,
      contextIdentityId: actor.contextIdentityId,
    }).pipe(Effect.mapError(unavailable))
    if (standing?.kind === "member")
      return yield* memberView(actor, id, standing)
    if (standing?.kind !== "owner") return yield* Effect.fail(hiddenResource())
    const connections = yield* Effect.serviceOption(LeadConnections)
    if (Option.isNone(connections)) return yield* Effect.fail(unavailable())
    if (yield* connections.value.leads(actor))
      return (yield* resourceState(actor, id)).view
    const lead = yield* connections.value.followsNow(actor)
    if (!lead) return yield* Effect.fail(unavailable())
    const spaceId = yield* Schema.decodeUnknownEffect(SpaceIdSchema)(id).pipe(
      Effect.mapError(hiddenResource),
    )
    const reply = yield* askResourceReader(actor, lead, {
      protocol: 1,
      kind: "view",
      spaceId,
    })
    if (
      reply.kind !== "view" ||
      reply.view.spaceId !== id ||
      lead !== (yield* connections.value.followsNow(actor))
    )
      return yield* Effect.fail(unavailable())
    return { ...reply.view, mayManage: false }
  })
}

export function answerResourceReader(
  personId: string,
  peer: string,
  request: PeerWireType<"resource-bindings.request">,
) {
  return Effect.gen(function* () {
    const actor = personRef(personId)
    const members = yield* LeadMembers
    if (Option.isNone(yield* members.keyOf({ owner: actor, computer: peer })))
      return yield* Effect.fail(hiddenResource())
    if (request.kind === "support")
      return { kind: "supported", protocol: 1 } as const
    if (request.kind === "task") {
      yield* checkTaskSeatHere(actor, request)
      return { kind: "confirmed", protocol: 1 } as const
    }
    const { view } = yield* resourceState(actor, request.spaceId)
    return { kind: "view", protocol: 1, view } as const
  }).pipe(Effect.catch((error) => Effect.succeed(error)))
}

export function taskResourceGuide(actor: ContextIdentityRef, spaceId: string) {
  return Effect.gen(function* () {
    const view = yield* resourceView(actor, spaceId)
    return {
      revision: view.revision,
      bindings: view.bindings.flatMap(
        ({ alias, stamp, actions, mode, ceiling }) =>
          mode && ceiling ? [{ alias, stamp, actions, mode, ceiling }] : [],
      ),
    }
  })
}

export function retainedBindings(
  actor: ContextIdentityRef,
  bindings: readonly BoundFolder[],
  visible: readonly Pick<SpaceResourceView["bindings"][number], "stamp">[],
) {
  return Effect.gen(function* () {
    const active = new Set(visible.map(({ stamp }) => stamp.resource.id))
    const retained: BoundFolder[] = []
    for (const binding of bindings) {
      const { resource } = binding
      if (
        binding.mode === "volume" &&
        ownerPrincipalRefsEqual(actor, resource.owner) &&
        !active.has(resource.id)
      ) {
        const revoked = yield* volumeManagementSnapshot(
          actor,
          resource.id,
          "currentIfConnected",
        ).pipe(
          Effect.map(
            ({ catalog }) =>
              catalog?.management?.action === "revoke" &&
              canonicalJson(catalog.resource) === canonicalJson(resource),
          ),
          Effect.orElseSucceed(() => false),
        )
        if (revoked) continue
      }
      retained.push(binding)
    }
    return retained
  })
}

export function verifyAgentChildResourceAuthority(input: {
  readonly actor: ContextIdentityRef
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const { actor, spaceId } = input
    const database = yield* SqliteGatewayDatabase
    const membership = yield* spaceStanding(database, {
      spaceId,
      contextIdentityId: actor.contextIdentityId,
    }).pipe(Effect.mapError(unavailable))
    if (!membership) return yield* Effect.fail(hiddenResource())
    if (membership.kind === "member") {
      const approved = yield* keptAccess(database, {
        spaceId,
        memberId: actor.contextIdentityId,
      }).pipe(Effect.mapError(unavailable))
      if (approved?.paused) return yield* Effect.fail(hiddenResource())
    }
    const current = yield* (yield* SpaceRulesStore)
      .current(spaceId)
      .pipe(Effect.mapError(unavailable))
    const revision = current.revision.versionId
    const bindings = yield* boundFolders(current.file, spaceId).pipe(
      Effect.mapError(() =>
        resourceFailure(
          "unsupported",
          "Update Outer to check this Task’s Space permissions.",
        ),
      ),
    )
    const restricted = bindings.length > 0
    if (restricted && !ownerPrincipalRefsEqual(actor, current.owner))
      return yield* Effect.fail(
        resourceFailure(
          "unsupported",
          "A member’s Folder grants cannot be delegated to another computer.",
        ),
      )
    const guide = restricted ? yield* taskResourceGuide(actor, spaceId) : null
    const retained =
      guide && guide.bindings.length !== bindings.length
        ? yield* retainedBindings(actor, bindings, guide.bindings)
        : bindings
    if (
      guide &&
      (guide.revision !== revision || guide.bindings.length !== retained.length)
    )
      return yield* Effect.fail(
        resourceFailure(
          "stale_revision",
          "The Space or its Folder grants changed before placement. Refresh the Task.",
        ),
      )
    const digest = resourceRevision({
      domain: "outer.child-resource-authority.v1",
      actor,
      spaceId,
      revision,
      beneath: current.beneath?.versionId ?? null,
      membership,
      bindings: guide?.bindings ?? [],
    })
    const accessDigest = resourceRevision({
      domain: "outer.child-resource-access.v1",
      actor,
      spaceId,
      owner: current.owner,
      membership,
      folders: current.rules.folders ?? [],
      bindings: guide?.bindings ?? [],
    })
    return { revision, restricted, digest, accessDigest }
  })
}
