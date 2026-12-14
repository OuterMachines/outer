import { publishedRevision } from "#outer/folders/volume-index"
import {
  personRef,
  type ContextIdentityRef,
} from "@outer/gate/contracts/context-identity"
import {
  FOLDER_KIND_PROVIDER_PROTOCOL_ID,
  VOLUME_FOLDER_PROVIDER_PROTOCOL_VERSION as version,
} from "@outer/gate/contracts/folder-kind-provider"
import {
  PAGED_VOLUME_SERVICE,
  leadComputerServicesKey,
  LeadComputerServicesValueSchema,
} from "@outer/gate/contracts/lead-computer-services"
import type {
  FolderCallScope,
  LibraryFolderRef,
  ResolvedFolderFile,
  ResourceBindingStamp,
  SpaceResourceFailure,
} from "@outer/gate/contracts/space-resources"
import {
  VolumeProviderRequestSchema,
  VolumeProviderReplySchema,
  VOLUME_PROVIDER,
  VOLUME_CHUNK_BYTES,
  type VolumeCatalog,
  type VolumeBoundRequest,
  type VolumePieceReplySchema,
  VolumeBoundRequestSchema,
  type VolumeProviderRequest,
  type VolumeProviderReply,
} from "@outer/gate/contracts/volume"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Duration, Effect, Equal, Option, Schema } from "effect"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { askComputerService } from "#outer/fleet/computer-services"
import {
  volumeSnapshot,
  volumeRange,
  volumeSources,
  volumeDisk,
  volumeHash,
  inaccessible,
  mismatch,
  waitForVolume,
  resolveVolumeFile,
  staleVolume,
} from "#outer/folders/volume-storage"
import { prepareVolumeSwitch } from "#outer/folders/volume-switch"
import { LeadClients } from "#outer/lead/lead-client"
import { LeadConnections } from "#outer/lead/lead-connections"
import { LeadMembers } from "#outer/lead/lead-members"
import { resourceAccess } from "#outer/spaces/resource-access"

const upgrade: SpaceResourceFailure = {
  _tag: "SpaceResourceFailure",
  code: "unsupported",
  next: "stop",
  message:
    "Update this computer and its storage peers before registering or relocating a Volume.",
}
const strict = { onExcessProperty: "error" } as const
export function askVolumeProvider(
  actor: ContextIdentityRef,
  computerId: string,
  value: VolumeProviderRequest,
) {
  return Effect.gen(function* () {
    const result = yield* askComputerService({
      personId: actor.contextIdentityId,
      computerId,
      computerName: computerId,
      service: PAGED_VOLUME_SERVICE,
      name: "volume-provider.request",
      value,
      lane: value.kind === "bound" ? "bulk" : "calls",
      changes: value.kind === "switch",
      within: Duration.seconds(value.kind === "support" ? 8 : 30),
      what: "Checking the active Volume provider",
      cannot: "confirm Volume access on another computer",
    }).pipe(Effect.mapError((error) => (error.older ? upgrade : waitForVolume)))
    const reply = yield* Schema.decodeUnknownEffect(
      VolumeProviderReplySchema,
      strict,
    )(result).pipe(Effect.mapError(() => mismatch))
    if (reply.kind === "refused") return yield* Effect.fail(reply.error)
    if (reply.kind === "unavailable") return yield* Effect.fail(waitForVolume)
    return reply
  })
}

export function checkVolumeReaders(actor: ContextIdentityRef) {
  return Effect.gen(function* () {
    const clients = yield* LeadClients
    const here = yield* clients.computer.pipe(
      Effect.mapError(() => waitForVolume),
    )
    const lead = clients.of(actor)
    const paired = yield* (yield* OuterComputerPairingRepository)
      .listActivePairedComputers({ personId: actor.contextIdentityId })
      .pipe(Effect.mapError(() => waitForVolume))
    const present = yield* (yield* LeadConnections).present(actor)
    const peers = new Set([
      ...paired.map(({ peer }) => peer.computerId),
      ...present.map(({ computer }) => computer),
    ])
    const coordinator = yield* lead.lead
    if (coordinator) peers.add(coordinator)
    peers.delete(here)
    if (!peers.size) return yield* Effect.void
    const keys = Array.from(peers, leadComputerServicesKey)
    const answer = yield* lead
      .read({ keys })
      .pipe(Effect.mapError(() => waitForVolume))
    if (answer.outcome !== "read") return yield* Effect.fail(waitForVolume)
    for (const key of keys) {
      const held = Schema.decodeUnknownOption(LeadComputerServicesValueSchema)(
        answer.objects.find((object) => object.key === key)?.value,
      )
      if (
        Option.isNone(held) ||
        !held.value.services.includes(PAGED_VOLUME_SERVICE)
      )
        return yield* Effect.fail(upgrade)
    }
    for (const peer of peers) {
      if (
        peer !== coordinator &&
        !present.some((item) => item.computer === peer)
      )
        continue
      const support = yield* askVolumeProvider(actor, peer, {
        kind: "support",
        version,
      })
      if (
        support.kind !== "supported" ||
        support.providerId !== VOLUME_PROVIDER ||
        support.version !== version
      )
        return yield* Effect.fail(upgrade)
    }
    return yield* Effect.void
  })
}

type TaskScope = Extract<FolderCallScope, { kind: "task" }>
export function scopedVolumePiece(
  catalog: VolumeCatalog,
  destination: string,
  binding: ResourceBindingStamp,
  alias: string,
  pin: ResolvedFolderFile,
  index: number | null,
  source: string,
  task?: TaskScope,
) {
  return Effect.gen(function* () {
    const { resource, generation } = catalog
    if (
      source === destination ||
      !volumeSources(catalog).some((id) => id === source) ||
      canonicalJson(pin.file.folder) !== canonicalJson(resource) ||
      canonicalJson(binding.resource) !== canonicalJson(resource) ||
      pin.integrity.kind !== "verified_ranges" ||
      pin.integrity.chunkBytes !== VOLUME_CHUNK_BYTES
    )
      return yield* Effect.fail(mismatch)
    const operationId = yield* volumeHash(canonicalJson(binding))
    const scope = task ?? {
      kind: "desktop" as const,
      principal: resource.owner,
      grantRevision: binding.grantRevision,
      operationId,
      resource,
    }
    const range = volumeRange(pin.bytes, index)
    if (!range) return yield* Effect.fail(mismatch)
    const transferId = yield* volumeHash(
      canonicalJson([
        task
          ? ["outer.task-volume-piece.v1", task]
          : "outer.scoped-volume-piece.v1",
        binding,
        alias,
        source,
        destination,
        generation,
        pin,
        index,
      ]),
    )
    return yield* Schema.decodeUnknownEffect(
      VolumeBoundRequestSchema,
      strict,
    )({
      kind: "bound",
      version,
      alias,
      binding,
      index,
      generation,
      transfer: {
        schemaVersion: "outer.folder-transfer.v1",
        transferId,
        scope,
        source,
        destination,
        object: pin,
        range,
        traffic: "bulk",
      },
    })
  }).pipe(Effect.mapError(() => mismatch))
}

export function boundVolumePiece(
  actor: ContextIdentityRef,
  peer: string,
  call: VolumeBoundRequest,
  task?: {
    readonly scope: TaskScope
    readonly authorize: Effect.Effect<LibraryFolderRef, SpaceResourceFailure>
  },
) {
  return Effect.gen(function* () {
    const { alias, binding, index, transfer } = call
    if (
      task
        ? canonicalJson(task.scope) !== canonicalJson(transfer.scope)
        : transfer.scope.kind !== "desktop"
    )
      return yield* Effect.fail(mismatch)
    const authorize =
      task?.authorize ??
      resourceAccess.authorize({
        actor,
        binding,
        alias,
        action: "read",
        admission: { kind: "person_read" },
      })
    const folder = yield* authorize
    const { catalog, here } = yield* volumeSnapshot(actor, folder.id).pipe(
      Effect.mapError(() => waitForVolume),
    )
    if (
      !catalog ||
      !volumeSources(catalog).includes(here) ||
      catalog.generation !== call.generation
    )
      return yield* Effect.fail(staleVolume)
    const pin = transfer.object
    if (!("file" in pin) || pin.file.revision.mode !== "volume")
      return yield* Effect.fail(mismatch)
    const revision = pin.file.revision.revision
    const expected = yield* scopedVolumePiece(
      catalog,
      peer,
      binding,
      alias,
      pin,
      index,
      here,
      task?.scope,
    )
    if (canonicalJson(expected) !== canonicalJson(call))
      return yield* Effect.fail(mismatch)
    const entry = yield* publishedRevision(actor, catalog, revision)
    if (
      !entry ||
      canonicalJson(resolveVolumeFile(catalog, entry)) !== canonicalJson(pin)
    )
      return yield* Effect.fail(mismatch)
    const disk = yield* volumeDisk(actor, folder.id).pipe(
      Effect.mapError(() => waitForVolume),
    )
    const manifest = yield* disk
      .manifest(entry)
      .pipe(Effect.mapError(() => waitForVolume))
    const result: typeof VolumePieceReplySchema.Type =
      index === null
        ? { kind: "manifest", manifest }
        : yield* disk.reply(entry, manifest, index)
    yield* authorize
    const current = yield* volumeSnapshot(actor, folder.id).pipe(
      Effect.mapError(() => waitForVolume),
    )
    if (
      !current.catalog ||
      !volumeSources(current.catalog).includes(here) ||
      current.catalog.generation !== call.generation
    )
      return yield* Effect.fail(staleVolume)
    return result
  })
}

export function answerVolumeProvider(
  personId: string,
  peer: string,
  value: VolumeProviderRequest,
) {
  return Effect.gen(function* () {
    const actor = personRef(personId)
    const membership = (yield* LeadMembers).keyOf({
      owner: actor,
      computer: peer,
    })
    const before = yield* membership
    if (Option.isNone(before)) return yield* Effect.fail(inaccessible)
    const call = yield* Schema.decodeUnknownEffect(
      VolumeProviderRequestSchema,
      strict,
    )(value).pipe(Effect.mapError(() => mismatch))
    if (call.kind === "support")
      return {
        kind: "supported",
        protocol: FOLDER_KIND_PROVIDER_PROTOCOL_ID,
        version,
        family: "volume",
        providerId: VOLUME_PROVIDER,
      } satisfies VolumeProviderReply
    const result =
      call.kind === "switch"
        ? yield* prepareVolumeSwitch(actor, peer, call)
        : yield* boundVolumePiece(actor, peer, call)
    if (!Equal.equals(before, yield* membership))
      return yield* Effect.fail(inaccessible)
    return result
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed({ kind: "refused", error } as const),
    ),
  )
}
