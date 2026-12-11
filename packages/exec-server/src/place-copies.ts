import { FolderWorkspaceIdSchema } from "@outer/gate/contracts/space-folders"
import {
  placeError,
  placeErrorFromVisor,
  PlaceError,
  type PlaceCopies,
  type PlaceCopyAt,
  type PlaceCopyDisk,
  type PlaceCopyDiskUsed,
  type PlaceCopyEntry,
} from "@outer/services/place"
import { VisorError } from "@outermachines/visor/shared/errors"
import type { FolderContentStore } from "@outer/services/folder-content"
import { nodeStreamingHashLayer } from "@outer/services/streaming-hash"
import {
  type Context,
  Effect,
  type FileSystem,
  type Path,
  Schema,
} from "effect"
import { captureExecLogicalWorkspace } from "#exec-server/workspace-capture"
import { execTaskWorkspaceId } from "#exec-server/workspace-materialization"
import type { makeExecWorkspaceTransfer } from "@outermachines/visor/agent/workspace-transfer"
import type * as Crypto from "@outer/utils/crypto"

type PlaceCopyHeldDisk = {
  readonly slot: number
  readonly serial: string
  readonly folderKey: string
  readonly want: PlaceCopyDisk["want"]
  readonly used: PlaceCopyDiskUsed
}

type PlaceCopyWorkspace = {
  readonly execWorkspaceId: string
  readonly logicalTarget: string
  readonly at?: PlaceCopyAt | undefined
  readonly requestedDisk?: PlaceCopyDisk | undefined
  readonly disk?: PlaceCopyHeldDisk
  readonly entries: Map<string, PlaceCopyEntry>
}

function applyCopyChanges(
  base: ReadonlyMap<string, PlaceCopyEntry>,
  changes: {
    readonly entries: ReadonlyArray<PlaceCopyEntry>
    readonly removed: ReadonlyArray<string>
  },
) {
  const next = new Map(base)
  for (const removedPath of changes.removed) {
    next.delete(removedPath)
    const prefix = `${removedPath}/`
    for (const candidate of next.keys())
      if (candidate.startsWith(prefix)) next.delete(candidate)
  }
  for (const entry of changes.entries) next.set(entry.path, entry)
  return next
}

function replaceEntries(
  target: Map<string, PlaceCopyEntry>,
  next: ReadonlyMap<string, PlaceCopyEntry>,
) {
  target.clear()
  for (const [entryPath, entry] of next) target.set(entryPath, entry)
}

export type ExecFolderDisks = {
  readonly attach: (input: {
    readonly folderKey: string
    readonly want: PlaceCopyDisk["want"]
    readonly letGo: (serial: string) => Effect.Effect<boolean>
  }) => Effect.Effect<
    {
      readonly slot: number
      readonly serial: string
      readonly image: {
        readonly imageId: string
        readonly label: string
      } | null
    } | null,
    PlaceError
  >
  readonly release: (slot: number) => Effect.Effect<void>
  readonly forget: (slot: number) => Effect.Effect<void>
  readonly save: (input: {
    readonly slot: number
    readonly folderKey: string
    readonly label: string
  }) => Effect.Effect<
    { readonly imageId: string; readonly allocatedBytes: number } | null,
    PlaceError
  >
}

const DISK_FOLDER = ".visor-disk"

const DISK_KEPT = [DISK_FOLDER, "lost+found"]

const keptByDisk = (path: string) =>
  DISK_KEPT.some((kept) => path === kept || path.startsWith(`${kept}/`))

const holdsDiskFolder = (entries: ReadonlyArray<{ readonly path: string }>) =>
  entries.some(
    (entry) =>
      entry.path === DISK_FOLDER || entry.path.startsWith(`${DISK_FOLDER}/`),
  )

export const placeContentsStore = (spaceId: string) =>
  `outer.place-contents.v1:${spaceId}`

const placeCopyFailure = (cause: unknown) =>
  cause instanceof PlaceError || cause instanceof VisorError
    ? placeErrorFromVisor(cause)
    : placeError({
        code: "validation_failed",
        message: cause instanceof Error ? cause.message : String(cause),
        cause,
      })

export const makeExecPlaceCopies = (input: {
  readonly transfer: Effect.Success<
    ReturnType<typeof makeExecWorkspaceTransfer>
  >
  readonly taskId: string
  readonly spaceId: string
  readonly processId: string
  readonly content: Pick<FolderContentStore, "readChunk">
  readonly gate: {
    readonly withPermits: (
      permits: number,
    ) => <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  }
  readonly services: Context.Context<
    FileSystem.FileSystem | Path.Path | Crypto.Crypto
  >
  readonly taskFolderAt: (folder: string) => string | undefined
  readonly folderDisks?: ExecFolderDisks | undefined
}): PlaceCopies & { readonly letDisksGo: Effect.Effect<void> } => {
  const held = new Map<string, PlaceCopyWorkspace>()
  const folderDisks = input.folderDisks
  const letGo = (workspaceId: string, serial: string) =>
    input.transfer.letDiskGo(workspaceId, serial).pipe(
      Effect.as(true),
      Effect.catch((cause) =>
        Effect.logWarning(
          "A folder disk is still in use in its VM, so its slot is not emptied; a later copy empties it once nothing in the VM uses it.",
          { code: "folder_disk_slot_held", reason: cause.message },
        ).pipe(Effect.as(false)),
      ),
    )
  const letDiskGo = (
    disk: PlaceCopyHeldDisk,
    workspaceId: string,
    discarding: boolean,
  ) =>
    Effect.gen(function* () {
      if (folderDisks === undefined) return
      if (discarding)
        yield* input.transfer.discard(workspaceId).pipe(Effect.ignore)
      if (yield* letGo(workspaceId, disk.serial))
        yield* folderDisks.release(disk.slot)
      else yield* folderDisks.forget(disk.slot)
    })
  const attachDisk = (
    copy: {
      readonly key: string
      readonly disk?: PlaceCopyDisk | undefined
      readonly entries: ReadonlyArray<{ readonly path: string }>
    },
    workspaceId: string,
  ) =>
    Effect.gen(function* () {
      const disk = copy.disk
      if (
        disk === undefined ||
        folderDisks === undefined ||
        holdsDiskFolder(copy.entries)
      )
        return null
      const kept = held.get(copy.key)
      if (kept?.disk !== undefined) {
        held.delete(copy.key)
        yield* letDiskGo(kept.disk, kept.execWorkspaceId, true)
      }
      const attached = yield* folderDisks
        .attach({
          folderKey: disk.folderKey,
          want: disk.want,
          letGo: (serial) => letGo(workspaceId, serial),
        })
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              "A Task's copy of a Folder was laid out file by file: its folder disk could not be attached.",
              { code: "folder_image_unavailable", reason: cause.message },
            ).pipe(Effect.as(null)),
          ),
        )
      if (attached === null) return null
      return {
        slot: attached.slot,
        serial: attached.serial,
        folderKey: disk.folderKey,
        want: disk.want,
        used: {
          imageId: attached.image?.imageId ?? null,
          label: attached.image?.label ?? null,
        },
      } satisfies PlaceCopyHeldDisk
    })
  let opened = 0
  const copyOf = (key: string): Effect.Effect<PlaceCopyWorkspace, Error> =>
    Effect.suspend(() => {
      const found = held.get(key)
      return found === undefined
        ? Effect.fail(
            new Error(
              "This place holds no copy of that folder, so it cannot take its changes.",
            ),
          )
        : Effect.succeed(found)
    })
  const placedWithin = (
    at: { readonly folder: string; readonly name: string } | undefined,
  ) => {
    if (at === undefined) return Effect.succeed(undefined)
    const workspaceId = input.taskFolderAt(at.folder)
    return workspaceId === undefined
      ? Effect.fail(
          new Error(
            `${at.folder} is not a Task folder this place made, so the copy of ${at.name} was not put in it.`,
          ),
        )
      : Effect.succeed({ workspaceId, name: at.name })
  }
  const openCopy = (copy: Parameters<PlaceCopies["open"]>[0]) =>
    Effect.gen(function* () {
      const within = yield* placedWithin(copy.at)
      const place = yield* execTaskWorkspaceId({
        taskId: input.taskId,
        target: copy.logicalTarget,
        session: copy.key,
      })
      opened += 1
      const session = `${input.processId}:place:${String(opened)}`
      const fresh = yield* execTaskWorkspaceId({
        taskId: input.taskId,
        target: copy.logicalTarget,
        session,
      })
      const again = yield* execTaskWorkspaceId({
        taskId: input.taskId,
        target: copy.logicalTarget,
        session: `${session}:whole`,
      })
      const earlier = held.get(copy.key)
      if (
        earlier !== undefined &&
        copy.disk?.want === "fresh" &&
        folderDisks !== undefined
      ) {
        held.delete(copy.key)
        if (earlier.disk === undefined)
          yield* input.transfer
            .discard(earlier.execWorkspaceId)
            .pipe(Effect.ignore)
        else yield* letDiskGo(earlier.disk, earlier.execWorkspaceId, true)
        yield* Effect.logInfo(
          "A prewarm run after a failed one starts its Folder's copy on a new disk instead of the one the failed run used.",
          { code: "folder_image_fresh_again" },
        )
      }
      const found = held.get(copy.key)
      const reusing =
        found !== undefined && input.transfer.holds(found.execWorkspaceId)
          ? found
          : undefined
      const disk = reusing === undefined ? yield* attachDisk(copy, fresh) : null
      let heldDisk = disk
      const materialize = (withDisk: typeof disk) =>
        input.transfer.materializeKeyed(place, fresh, copy.entries, {
          content: input.content.readChunk,
          store: { name: placeContentsStore(input.spaceId), again },
          within,
          ...(withDisk === null
            ? {}
            : {
                disk: {
                  serial: withDisk.serial,
                  fresh: withDisk.used.imageId === null,
                },
              }),
        })
      const placed = yield* (
        disk === null
          ? materialize(null)
          : materialize(disk).pipe(
              Effect.catch((cause) =>
                Effect.logWarning(
                  "A Task's copy of a Folder could not start from its folder disk, so it is laid out file by file.",
                  { code: "folder_image_unavailable", reason: cause.message },
                ).pipe(
                  Effect.andThen(
                    Effect.suspend(() => {
                      const releasing = heldDisk
                      heldDisk = null
                      return releasing === null
                        ? Effect.void
                        : letDiskGo(releasing, fresh, true)
                    }),
                  ),
                  Effect.andThen(materialize(null)),
                ),
              ),
            )
      ).pipe(
        Effect.onError(() =>
          Effect.gen(function* () {
            if (heldDisk !== null) {
              const releasing = heldDisk
              heldDisk = null
              yield* letDiskGo(releasing, fresh, true)
            }
            const stale = held.get(copy.key)
            if (
              stale !== undefined &&
              !input.transfer.holds(stale.execWorkspaceId)
            )
              held.delete(copy.key)
          }),
        ),
      )
      const attachedDisk = placed.onDisk ? heldDisk : null
      if (heldDisk !== null && attachedDisk === null) {
        const releasing = heldDisk
        heldDisk = null
        yield* letDiskGo(releasing, placed.workspaceId, false)
      }
      if (reusing?.disk !== undefined && !placed.reused) {
        yield* Effect.logInfo(
          "A place's copy of a Folder on a disk of its own clashed with the Task's changes and was made again file by file; its disk was let go.",
          { code: "folder_image_copy_replaced" },
        )
        yield* letDiskGo(reusing.disk, reusing.execWorkspaceId, true)
      }
      const keptDisk =
        attachedDisk !== null
          ? attachedDisk
          : reusing?.disk !== undefined && placed.reused
            ? reusing.disk
            : undefined
      heldDisk = null
      held.set(copy.key, {
        execWorkspaceId: placed.workspaceId,
        logicalTarget: copy.logicalTarget,
        at: copy.at,
        requestedDisk: copy.disk,
        entries: new Map(copy.entries.map((entry) => [entry.path, entry])),
        ...(keptDisk === undefined ? {} : { disk: keptDisk }),
      })
      const used =
        attachedDisk !== null
          ? attachedDisk.used
          : placed.reused
            ? reusing?.disk?.used
            : undefined
      if (attachedDisk !== null)
        yield* Effect.logInfo(
          "A Task's copy of a Folder started from its folder disk; only the files its commit changes were written.",
          {
            code: "folder_image_attached",
            imageId: attachedDisk.used.imageId,
            fresh: attachedDisk.used.imageId === null,
            held: placed.imageHeld,
            written: copy.entries.length - placed.imageHeld,
          },
        )
      return {
        root: placed.root,
        reused: placed.reused,
        ...(used === undefined ? {} : { disk: used }),
      }
    })
  return {
    laysOutIn: (folder: string) => input.taskFolderAt(folder) !== undefined,
    open: (copy) =>
      openCopy(copy).pipe(
        input.gate.withPermits(1),
        Effect.provide(input.services),
        Effect.mapError(placeCopyFailure),
      ),
    diskOf: (key) => held.get(key)?.disk?.used,
    letDisksGo: Effect.gen(function* () {
      for (const [key, copy] of held)
        if (copy.disk !== undefined) {
          held.delete(key)
          yield* letDiskGo(copy.disk, copy.execWorkspaceId, true)
        }
    }).pipe(input.gate.withPermits(1)),
    surveyOutputs: (key) =>
      copyOf(key).pipe(
        Effect.flatMap((found) => input.transfer.survey(found.execWorkspaceId)),
        Effect.mapError(placeCopyFailure),
      ),
    saveDisk: (key, saving) =>
      Effect.gen(function* () {
        const found = yield* copyOf(key)
        const disk = found.disk
        if (disk === undefined || folderDisks === undefined) return null
        if (disk.want === "image" || disk.folderKey !== saving.folderKey)
          return yield* Effect.fail(
            placeError({
              code: "validation_failed",
              message:
                "Only a prewarm's copy of a Folder is saved as its disk image, and only under the Folder and place its disk was opened for.",
            }),
          )
        yield* input.transfer.seal(found.execWorkspaceId, saving.drop)
        return yield* folderDisks
          .save({
            slot: disk.slot,
            folderKey: saving.folderKey,
            label: saving.label,
          })
          .pipe(
            Effect.ensuring(
              input.transfer.thaw(found.execWorkspaceId).pipe(Effect.ignore),
            ),
          )
      }).pipe(input.gate.withPermits(1), Effect.mapError(placeCopyFailure)),
    update: (key, changes) =>
      copyOf(key).pipe(
        Effect.flatMap((found) => {
          const kept =
            found.disk === undefined
              ? []
              : [
                  ...changes.entries.map((entry) => entry.path),
                  ...changes.removed,
                ].filter(keptByDisk)
          if (kept.length > 0)
            return Effect.logInfo(
              "A change names a folder a copy's disk keeps for itself, so it stays out of the place's copy.",
              { code: "folder_image_kept_path", paths: kept.slice(0, 20) },
            ).pipe(Effect.as({ kind: "clash" as const, paths: kept }))
          const sendUpdate = (target: PlaceCopyWorkspace) =>
            input.transfer
              .update(target.execWorkspaceId, changes, {
                content: input.content.readChunk,
              })
              .pipe(
                Effect.map((updated) => {
                  if (updated.kind === "applied") {
                    replaceEntries(
                      target.entries,
                      applyCopyChanges(target.entries, changes),
                    )
                    return { kind: "applied" as const }
                  }
                  return { kind: "clash" as const, paths: updated.paths }
                }),
              )
          if (input.transfer.holds(found.execWorkspaceId))
            return sendUpdate(found)
          if (found.at === undefined) return sendUpdate(found)
          return Effect.gen(function* () {
            const current = yield* copyOf(key)
            if (input.transfer.holds(current.execWorkspaceId))
              return yield* sendUpdate(current)
            if (current.at === undefined) return yield* sendUpdate(current)
            const nextEntries = applyCopyChanges(current.entries, changes)
            yield* Effect.logWarning(
              "A place's guest copy was no longer held by its transfer, so it is materialized again with the Task's current files.",
              {
                code: "place_copy_reopened_on_update",
                workspaceId: current.execWorkspaceId,
              },
            )
            yield* openCopy({
              key,
              logicalTarget: current.logicalTarget,
              entries: [...nextEntries.values()],
              at: current.at,
              disk: current.requestedDisk,
            })
            return { kind: "applied" as const }
          }).pipe(input.gate.withPermits(1), Effect.provide(input.services))
        }),
        Effect.mapError(placeCopyFailure),
      ),
    hold: (key, changes) =>
      copyOf(key).pipe(
        Effect.flatMap((found) =>
          Effect.gen(function* () {
            if (input.transfer.holds(found.execWorkspaceId)) {
              const heldNow = yield* input.transfer.hold(
                found.execWorkspaceId,
                changes,
              )
              if (heldNow) {
                replaceEntries(
                  found.entries,
                  applyCopyChanges(found.entries, changes),
                )
                return
              }
            }
            if (found.at !== undefined) {
              replaceEntries(
                found.entries,
                applyCopyChanges(found.entries, changes),
              )
              yield* Effect.logInfo(
                "A place's guest copy was no longer held by its transfer while recording held changes; the changes are kept for its next sync.",
                {
                  code: "place_copy_held_while_untracked",
                  workspaceId: found.execWorkspaceId,
                },
              )
              return
            }
            yield* Effect.fail(
              new Error(
                "This place's copy of the folder is no longer one this Gateway follows.",
              ),
            )
          }),
        ),
        Effect.mapError(placeCopyFailure),
      ),
    capture: (key, since) =>
      Effect.gen(function* () {
        const found = yield* copyOf(key)
        const captured = yield* captureExecLogicalWorkspace({
          transfer: input.transfer,
          execWorkspaceId: found.execWorkspaceId,
          workspaceId: yield* Schema.decodeUnknownEffect(
            FolderWorkspaceIdSchema,
          )(key),
          logicalTarget: found.logicalTarget,
          since,
        })
        if (held.get(key) === found) {
          const capturedEntries = captured.materializations[0]?.entries ?? []
          const changes = "changes" in captured ? captured.changes : undefined
          if (changes === undefined)
            replaceEntries(
              found.entries,
              new Map(capturedEntries.map((entry) => [entry.path, entry])),
            )
          else
            replaceEntries(
              found.entries,
              applyCopyChanges(found.entries, {
                entries: capturedEntries,
                removed: changes.removed,
              }),
            )
        }
        return captured
      }).pipe(
        Effect.provide(nodeStreamingHashLayer),
        Effect.provide(input.services),
        Effect.mapError(placeCopyFailure),
      ),
    read: (request) =>
      copyOf(request.key).pipe(
        Effect.flatMap((found) =>
          input.transfer.read(found.execWorkspaceId, {
            path: request.path,
            contentDigest: request.contentDigest,
            offset: request.offset,
          }),
        ),
        Effect.provide(input.services),
        Effect.mapError(placeCopyFailure),
      ),
  }
}
