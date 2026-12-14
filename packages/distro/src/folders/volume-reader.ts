import { selectedBytes } from "#outer/folders/committed-ranges"
import { publishedRevision, volumeIndex } from "#outer/folders/volume-index"
import { chunkCount } from "@outermachines/volume"
import {
  askVolumeProvider,
  scopedVolumePiece,
} from "#outer/folders/volume-provider"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import type {
  FolderCallScope,
  LibraryFolderRef,
  ResolvedFolderFile,
} from "@outer/gate/contracts/space-resources"
import {
  VOLUME_PROVIDER,
  type VolumeCatalog,
} from "@outer/gate/contracts/volume"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect } from "effect"
import * as Base64 from "effect/encoding/Base64"
import type { BoundRead, CommittedReader } from "#outer/folders/committed-files"
import { volumePage, validVolumePath } from "#outer/folders/volume"
import {
  volumeLocations,
  readFolderSource,
  volumeSources,
  volumeSnapshot,
  volumeDisk,
  receivedVolumePiece,
  remoteVolumeHeader,
  volumeHash,
  resolveVolumeFile,
  inaccessible,
  invalid,
  mismatch,
  staleVolume,
  waitForVolume,
} from "#outer/folders/volume-storage"

export function boundVolumeReader(access: BoundRead<never>) {
  return Effect.gen(function* () {
    const { actor, binding } = access
    const { resource } = binding
    if (
      actor.kind !== "context_identity" ||
      resource.kind !== "folder" ||
      resource.providerId !== VOLUME_PROVIDER ||
      !ownerPrincipalRefsEqual(actor, resource.owner)
    )
      return yield* Effect.fail(inaccessible)
    const scope: FolderCallScope = access.scope ?? {
      kind: "desktop",
      principal: actor,
      resource,
      grantRevision: binding.grantRevision,
      operationId: yield* volumeHash(canonicalJson(binding)).pipe(
        Effect.mapError(() => waitForVolume),
      ),
    }
    if (
      !ownerPrincipalRefsEqual(actor, scope.principal) ||
      (scope.kind === "task" &&
        canonicalJson(binding) !== canonicalJson(scope.binding))
    )
      return yield* Effect.fail(inaccessible)
    const action = access.action ?? "read"
    const current = Effect.gen(function* () {
      const granted = yield* access.authorize()
      if (canonicalJson(granted) !== canonicalJson(resource))
        return yield* Effect.fail(inaccessible)
      const state = yield* volumeSnapshot(actor, resource.id).pipe(
        Effect.mapError(() => waitForVolume),
      )
      const { catalog, version, here } = state
      if (
        !catalog ||
        !version ||
        canonicalJson(catalog.resource) !== canonicalJson(resource)
      )
        return yield* Effect.fail(inaccessible)
      return { catalog, version, here }
    })
    const initial = yield* current
    const check = (caller: FolderCallScope, target: LibraryFolderRef) =>
      Effect.gen(function* () {
        if (
          canonicalJson(caller) !== canonicalJson(scope) ||
          canonicalJson(target) !== canonicalJson(resource)
        )
          return yield* Effect.fail(mismatch)
        const snapshot = yield* current
        if (
          snapshot.catalog.writer !== initial.catalog.writer ||
          snapshot.catalog.generation !== initial.catalog.generation
        )
          return yield* Effect.fail(staleVolume)
        return snapshot
      })
    const entryOf = (catalog: VolumeCatalog, pin: ResolvedFolderFile) =>
      Effect.gen(function* () {
        const revision = pin.file.revision
        if (revision.mode !== "volume" || !validVolumePath(pin.file.path))
          return yield* Effect.fail(mismatch)
        const entry = yield* publishedRevision(
          actor,
          catalog,
          revision.revision,
        )
        if (
          !entry ||
          canonicalJson(resolveVolumeFile(catalog, entry)) !==
            canonicalJson(pin)
        )
          return yield* Effect.fail(staleVolume)
        return entry
      })
    const start = (caller: FolderCallScope, pin: ResolvedFolderFile) =>
      Effect.gen(function* () {
        if (action !== "read") return yield* Effect.fail(inaccessible)
        const { catalog, here } = yield* check(caller, pin.file.folder)
        const entry = yield* entryOf(catalog, pin)
        const sources = volumeSources(catalog)
        const disk = sources.includes(here)
          ? yield* volumeDisk(actor, resource.id).pipe(
              Effect.mapError(() => waitForVolume),
            )
          : undefined
        const pull = (index: number | null) =>
          Effect.gen(function* () {
            const alias = access.alias
            if (!alias) return yield* Effect.fail(waitForVolume)
            const reply = yield* readFolderSource(
              actor,
              sources.filter((id) => id !== here),
              (source) =>
                Effect.gen(function* () {
                  const value = yield* scopedVolumePiece(
                    catalog,
                    here,
                    binding,
                    alias,
                    pin,
                    index,
                    source,
                    scope.kind === "task" ? scope : undefined,
                  )
                  if (scope.kind === "task") {
                    if (!access.taskPiece)
                      return yield* Effect.fail(waitForVolume)
                    return yield* access.taskPiece(value)
                  }
                  return yield* askVolumeProvider(actor, source, value)
                }),
            )
            yield* check(caller, pin.file.folder)
            return reply
          })
        const manifest = disk
          ? yield* disk
              .manifest(entry)
              .pipe(Effect.mapError(() => waitForVolume))
          : yield* remoteVolumeHeader(
              entry,
              Effect.gen(function* () {
                const reply = yield* pull(null)
                if (reply.kind !== "manifest")
                  return yield* Effect.fail(mismatch)
                return reply.manifest
              }),
            )
        const chunk = (index: number) =>
          Effect.gen(function* () {
            if (disk)
              return yield* disk
                .verified(entry, manifest, index)
                .pipe(Effect.mapError(() => waitForVolume))
            const piece = yield* pull(index)
            if (piece.kind !== "piece" || piece.index !== index)
              return yield* Effect.fail(mismatch)
            return yield* receivedVolumePiece(manifest, index, piece)
          })
        return { manifest, chunk }
      })
    const ranges = (pin: ResolvedFolderFile, index?: number) =>
      Effect.gen(function* () {
        const { chunk, manifest } = yield* start(scope, pin)
        if (index === undefined) {
          yield* check(scope, pin.file.folder)
          return { manifest }
        }
        if (
          !Number.isSafeInteger(index) ||
          index < 0 ||
          index >= chunkCount(manifest)
        )
          return yield* Effect.fail(invalid)
        const { data, proof } = yield* chunk(index)
        yield* check(scope, pin.file.folder)
        return {
          index,
          dataBase64: Base64.encode(data),
          ...(proof ? { proof } : {}),
        }
      })
    const context = yield* Effect.context<
      | Effect.Services<typeof current>
      | Effect.Services<ReturnType<typeof ranges>>
      | Effect.Services<ReturnType<typeof volumePage>>
    >()
    const provider: CommittedReader = {
      mode: "volume",
      describe: (caller, target) =>
        Effect.gen(function* () {
          const { catalog, version } = yield* check(caller, target)
          return {
            schemaVersion: "outer.resource-descriptor.v1" as const,
            ref: resource,
            revision: version,
            displayName: catalog.displayName,
            capabilities: ["list", "publish", "read", "stage"],
            permittedActions: [action],
            locations: volumeLocations(catalog),
          }
        }).pipe(Effect.provide(context)),
      list: (caller, request) =>
        Effect.gen(function* () {
          if (action !== "list") return yield* Effect.fail(inaccessible)
          const { catalog, version } = yield* check(caller, request.folder)
          const cursorRevision = canonicalJson([version, scope])
          const result = yield* volumePage(
            actor,
            catalog,
            { ...request, protocol: 1, action: "list" },
            cursorRevision,
          ).pipe(Effect.mapError(() => staleVolume))
          if ((yield* check(caller, request.folder)).version !== version)
            return yield* Effect.fail(staleVolume)
          return result
        }).pipe(Effect.provide(context)),
      resolve: (caller, target) =>
        Effect.gen(function* () {
          if (action !== "read" || !validVolumePath(target.path))
            return yield* Effect.fail(inaccessible)
          const { catalog, version } = yield* check(caller, target.folder)
          const entry = yield* (yield* volumeIndex(actor, catalog)).resolve(
            target.path,
          )
          if (!entry) return yield* Effect.fail(inaccessible)
          if ((yield* check(caller, target.folder)).version !== version)
            return yield* Effect.fail(staleVolume)
          return resolveVolumeFile(catalog, entry)
        }).pipe(Effect.provide(context)),
      read: (caller, pin, range) =>
        Effect.gen(function* () {
          const { chunk } = yield* start(caller, pin)
          const bytes = yield* selectedBytes(pin.bytes, range, (index) =>
            chunk(index).pipe(Effect.map((piece) => piece.data)),
          )
          const { catalog } = yield* check(caller, pin.file.folder)
          yield* entryOf(catalog, pin)
          return bytes
        }).pipe(Effect.provide(context)),
    }
    return { provider, scope, resource, ranges }
  })
}
