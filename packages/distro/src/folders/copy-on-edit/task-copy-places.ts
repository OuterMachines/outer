import type { FolderLogicalMaterializationSet } from "@outer/gate/contracts/space-folders"
import { Context, Duration, Effect, Layer, Semaphore } from "effect"
import {
  type PlaceCopyChanges,
  type PlaceCopyListing,
  underAny,
} from "#outer/folders/copy-on-edit/place-copies"
import type {
  FolderBaseHostAsk,
  FolderBaseHostKept,
  FolderBaseImageAsk,
  FolderBaseImageSaved,
  FolderBaseOutputsKeep,
  FolderBaseOutputsOf,
} from "#outer/folders/folder-bases"
import { inLeftOut } from "#outer/folders/copy-on-edit/place-holds"

type Entry = FolderLogicalMaterializationSet[number]["entries"][number]

type TaskCopyPlaceKind = "copied_in" | "same_disk"

export type TaskCopyFold = {
  readonly folderId: string
  readonly taken: ReadonlyArray<string>
  readonly clashes: ReadonlyArray<string>
  readonly combined: ReadonlyArray<string>
  readonly version: number
}

type TaskCopyFolded = {
  readonly taken: PlaceCopyChanges
  readonly clashes: ReadonlyArray<string>
  readonly combined: ReadonlyArray<string>
  readonly version: number
  readonly undo: Effect.Effect<void>
}

export type TaskCopyCombine = (sides: {
  readonly path: string
  readonly base: Entry | undefined
  readonly ours: Entry
  readonly theirs: Entry
}) => Effect.Effect<Entry | null>

type Combining = {
  readonly path: string
  readonly base: Entry | undefined
  readonly ours: Entry
  readonly theirs: Entry
}

function combinable(
  base: Entry | undefined,
  ours: Entry | undefined,
  theirs: Entry,
): ours is Entry {
  return (
    ours?.kind === "file" &&
    theirs.kind === "file" &&
    (base === undefined || base.kind === "file")
  )
}

type TaskCopyDelivery = (input: {
  readonly folderId: string
  readonly entries: ReadonlyArray<Entry>
  readonly removed: ReadonlyArray<string>
  readonly held: PlaceCopyListing
}) => Effect.Effect<
  | { readonly kind: "applied" }
  | { readonly kind: "clash"; readonly paths: ReadonlyArray<string> },
  Error
>

type TaskCopyPull =
  | { readonly kind: "current" }
  | { readonly kind: "same_disk" }
  | { readonly kind: "unknown_place" }
  | {
      readonly kind: "pulled"
      readonly sent: ReadonlyArray<{
        readonly folderId: string
        readonly entries: number
        readonly removed: number
        readonly version: number
      }>
    }
  | {
      readonly kind: "clash"
      readonly paths: ReadonlyArray<string>
      readonly told: ReadonlyArray<string>
    }
  | { readonly kind: "undeliverable"; readonly paths: ReadonlyArray<string> }

export type TaskCopyRescan = (
  folderIds: ReadonlyArray<string>,
) => Effect.Effect<
  ReadonlyArray<{
    readonly folderId: string
    readonly listing: PlaceCopyListing
  }>,
  Error
>

type TaskCopySync =
  | { readonly kind: "same_disk" }
  | { readonly kind: "unknown_place" }
  | { readonly kind: "synced"; readonly folds: ReadonlyArray<TaskCopyFold> }

type TaskCopyPlaceCopy = {
  readonly folderId: string
  readonly given: PlaceCopyListing
  readonly whole?: PlaceCopyListing
  readonly leftOut?: ReadonlyArray<string>
}

type TaskCopyPlaceOpening = {
  readonly taskId: string
  readonly holderTaskId: string
  readonly placeId: string
  readonly kind: TaskCopyPlaceKind
  readonly copies: ReadonlyArray<TaskCopyPlaceCopy>
  readonly listing: (folderId: string) => PlaceCopyListing | undefined
  readonly sync?: Effect.Effect<ReadonlyArray<TaskCopyFold>, Error>
  readonly deliver?: TaskCopyDelivery
  readonly rescan?: TaskCopyRescan
  readonly hold?: (input: {
    readonly folderId: string
    readonly entries: ReadonlyArray<Entry>
    readonly removed: ReadonlyArray<string>
  }) => Effect.Effect<void, Error>
  readonly outputs?: TaskCopyOutputs
}

type TaskCopyOutputs = (input: {
  readonly folderId: string
  readonly keep: FolderBaseOutputsKeep
  readonly image?: FolderBaseImageAsk | undefined
  readonly host?: FolderBaseHostAsk | undefined
}) => Effect.Effect<boolean | FolderBaseImageSaved | FolderBaseHostKept, Error>

type Hub = {
  version: number
  listing: Map<string, Entry>
  disk: Map<string, Entry>
  readonly changedAt: Map<string, number>
}

const CONFIRM_REMOVED_AFTER = Duration.millis(100)
const RESCAN_TRIES = 3

type Place = Omit<TaskCopyPlaceOpening, "listing" | "sync" | "outputs"> & {
  listing: TaskCopyPlaceOpening["listing"]
  sync: TaskCopyPlaceOpening["sync"]
  outputs: TaskCopyPlaceOpening["outputs"]
  readonly versions: Map<string, number>
  readonly leftOut: Map<string, ReadonlyArray<string>>
  readonly token: object
  readonly removalsSent: Map<string, Set<string>>
  readonly reaching: Semaphore.Semaphore
  readonly untaken: Map<string, Entry | undefined>
  clashesTold: ReadonlyMap<string, string>
}

type PullPlan = {
  readonly held: Map<string, Entry>
  readonly entries: ReadonlyArray<Entry>
  readonly removed: ReadonlyArray<string>
  readonly version: number
  readonly wanted: ReadonlyMap<string, string>
}

function sameEntry(left: Entry | undefined, right: Entry | undefined) {
  if (left === undefined || right === undefined) return left === right
  if (left.kind !== right.kind) return false
  if (left.kind === "file" && right.kind === "file")
    return (
      left.contentDigest === right.contentDigest && left.mode === right.mode
    )
  if (left.kind === "symlink" && right.kind === "symlink")
    return left.target === right.target
  return true
}

function entryKey(entry: Entry | undefined) {
  if (entry === undefined) return "absent"
  if (entry.kind === "file")
    return `file:${entry.contentDigest}:${entry.mode.toString(8)}`
  if (entry.kind === "symlink") return `symlink:${entry.target}`
  return "directory"
}

function pathsInside(
  listing: ReadonlyMap<string, Entry>,
  folders: ReadonlyArray<string>,
) {
  const inside = new Map<string, Array<string>>()
  if (folders.length === 0) return inside
  const wanted = new Set(folders)
  for (const entryPath of listing.keys())
    for (
      let cut = entryPath.lastIndexOf("/");
      cut > 0;
      cut = entryPath.lastIndexOf("/", cut - 1)
    ) {
      const folder = entryPath.slice(0, cut)
      if (!wanted.has(folder)) continue
      const held = inside.get(folder) ?? []
      held.push(entryPath)
      inside.set(folder, held)
    }
  return inside
}

const ancestorsWithin = (folder: string) => (entryPath: string) => {
  const found: Array<string> = []
  for (
    let cut = entryPath.lastIndexOf("/");
    cut > folder.length;
    cut = entryPath.lastIndexOf("/", cut - 1)
  )
    found.push(entryPath.slice(0, cut))
  return found
}

const hubKey = (holderTaskId: string, folderId: string) =>
  `${holderTaskId}\u0000${folderId}`
const placeKey = (taskId: string, placeId: string) =>
  `${taskId}\u0000${placeId}`
const refusalKey = (folderId: string, entryPath: string) =>
  `${folderId}\u0000${entryPath}`

export const makeTaskCopyPlaces = Effect.gen(function* () {
  const gate = yield* Semaphore.make(1)
  const hubs = new Map<string, Hub>()
  const places = new Map<string, Place>()

  const hubOf = (holderTaskId: string, folderId: string) => {
    const key = hubKey(holderTaskId, folderId)
    const known = hubs.get(key)
    if (known !== undefined) return known
    const made: Hub = {
      version: 0,
      listing: new Map(),
      disk: new Map(),
      changedAt: new Map(),
    }
    hubs.set(key, made)
    return made
  }

  const record = (hub: Hub, changed: ReadonlyArray<string>) => {
    if (changed.length === 0) return
    hub.version += 1
    for (const entryPath of changed) hub.changedAt.set(entryPath, hub.version)
  }

  const sentRemovals = (
    place: Place,
    folderId: string,
    paths: ReadonlyArray<string>,
  ) => {
    const sent = place.removalsSent.get(folderId) ?? new Set<string>()
    for (const path of paths) sent.add(path)
    place.removalsSent.set(folderId, sent)
  }

  const unheldRemovals = (input: {
    readonly taskId: string
    readonly placeId: string
    readonly folderId: string
    readonly paths: ReadonlyArray<string>
  }) =>
    gate.withPermits(1)(
      Effect.sync(() => {
        const place = places.get(placeKey(input.taskId, input.placeId))
        const sent = place?.removalsSent.get(input.folderId)
        const expected: Array<string> = []
        const drifted: Array<string> = []
        for (const path of input.paths)
          if (sent?.delete(path) === true) expected.push(path)
          else drifted.push(path)
        return { expected, drifted }
      }),
    )

  const removeFrom = (
    listing: Map<string, Entry>,
    gone: ReadonlyArray<string>,
  ) => {
    const folders = new Set(
      gone.filter((entryPath) => {
        const held = listing.get(entryPath)
        return held === undefined || held.kind === "directory"
      }),
    )
    const removed = gone.filter((entryPath) => listing.delete(entryPath))
    if (folders.size === 0) return removed
    for (const entryPath of listing.keys())
      if (underAny(entryPath, folders)) {
        listing.delete(entryPath)
        removed.push(entryPath)
      }
    return removed
  }

  const seen = (hub: Hub, given: PlaceCopyListing) => {
    const changed: Array<string> = []
    for (const [entryPath, entry] of given)
      if (!sameEntry(hub.listing.get(entryPath), entry)) changed.push(entryPath)
    for (const entryPath of hub.listing.keys())
      if (!given.has(entryPath)) changed.push(entryPath)
    hub.listing = new Map(given)
    hub.disk = new Map(given)
    record(hub, changed)
  }

  const open = (opening: TaskCopyPlaceOpening) =>
    Effect.gen(function* () {
      const reaching = yield* Semaphore.make(1)
      return yield* gate.withPermits(1)(
        Effect.sync(() => {
          const versions = new Map<string, number>()
          const leftOut = new Map<string, ReadonlyArray<string>>()
          for (const copy of opening.copies) {
            const hub = hubOf(opening.holderTaskId, copy.folderId)
            seen(hub, copy.whole ?? copy.given)
            versions.set(copy.folderId, hub.version)
            leftOut.set(copy.folderId, copy.leftOut ?? [])
          }
          const place: Place = {
            ...opening,
            sync: opening.sync,
            outputs: opening.outputs,
            versions,
            leftOut,
            token: {},
            removalsSent: new Map(),
            reaching,
            untaken: new Map(),
            clashesTold: new Map(),
          }
          places.set(placeKey(opening.taskId, opening.placeId), place)
          return place.token
        }),
      )
    })

  const joined = (input: {
    readonly taskId: string
    readonly placeId: string
    readonly copies: ReadonlyArray<TaskCopyPlaceCopy>
    readonly listing: TaskCopyPlaceOpening["listing"]
    readonly sync: NonNullable<TaskCopyPlaceOpening["sync"]>
    readonly outputs?: TaskCopyOutputs
  }) =>
    gate.withPermits(1)(
      Effect.sync(() => {
        const place = places.get(placeKey(input.taskId, input.placeId))
        if (place === undefined) return
        const outputs = input.outputs
        const before = place.outputs
        if (outputs !== undefined)
          place.outputs =
            before === undefined
              ? outputs
              : (asked) =>
                  outputs(asked).pipe(
                    Effect.flatMap((found) =>
                      found === false ? before(asked) : Effect.succeed(found),
                    ),
                  )
        for (const copy of input.copies) {
          const hub = hubOf(place.holderTaskId, copy.folderId)
          seen(hub, copy.whole ?? copy.given)
          place.versions.set(copy.folderId, hub.version)
          place.leftOut.set(copy.folderId, copy.leftOut ?? [])
        }
        const earlier = place.sync
        place.listing = input.listing
        place.sync =
          earlier === undefined
            ? input.sync
            : Effect.zipWith(earlier, input.sync, (before, added) => [
                ...before,
                ...added,
              ])
      }),
    )

  const widened = (input: {
    readonly taskId: string
    readonly placeId: string
    readonly folderId: string
    readonly leftOut: ReadonlyArray<string>
  }) =>
    gate.withPermits(1)(
      Effect.sync(() => {
        const place = places.get(placeKey(input.taskId, input.placeId))
        const before = place?.leftOut.get(input.folderId)
        if (place === undefined || before === undefined) return
        place.leftOut.set(input.folderId, input.leftOut)
        const hub = hubOf(place.holderTaskId, input.folderId)
        record(
          hub,
          [...hub.listing.keys()].filter(
            (entryPath) =>
              inLeftOut(before, entryPath) &&
              !inLeftOut(input.leftOut, entryPath),
          ),
        )
      }),
    )

  const close = (input: {
    readonly taskId: string
    readonly placeId: string
    readonly token: object
  }) =>
    gate.withPermits(1)(
      Effect.sync(() => {
        const key = placeKey(input.taskId, input.placeId)
        const place = places.get(key)
        if (place?.token !== input.token) return
        places.delete(key)
        if (
          [...places.values()].some(
            (other) => other.holderTaskId === place.holderTaskId,
          )
        )
          return
        for (const hub of hubs.keys())
          if (hub.startsWith(`${place.holderTaskId}\u0000`)) hubs.delete(hub)
      }),
    )

  const fold = (input: {
    readonly taskId: string
    readonly placeId: string
    readonly folderId: string
    readonly held: PlaceCopyListing
    readonly changes: PlaceCopyChanges
    readonly combine?: TaskCopyCombine
  }): Effect.Effect<TaskCopyFolded> =>
    Effect.gen(function* () {
      const first = yield* gate.withPermits(1)(
        Effect.sync(() => {
          const place = places.get(placeKey(input.taskId, input.placeId))
          if (place === undefined) return null
          const hub = hubOf(place.holderTaskId, input.folderId)
          const current = place.versions.get(input.folderId) === hub.version
          const removed: Array<string> = []
          const changed: Array<Entry> = []
          const clashes: Array<string> = []
          const combining: Array<Combining> = []
          const touched: Array<string> = []
          const before = new Map<string, Entry | undefined>()
          const keep = (path: string) => {
            if (!before.has(path)) before.set(path, hub.listing.get(path))
          }
          const set = new Map<string, Entry | undefined>()
          const insideRemoved = pathsInside(
            hub.listing,
            input.changes.removed.filter(
              (gone) => hub.listing.get(gone)?.kind === "directory",
            ),
          )
          const drop = (path: string) => {
            keep(path)
            hub.listing.delete(path)
            touched.push(path)
            set.set(path, undefined)
          }
          for (const gone of input.changes.removed) {
            const base = input.held.get(gone)
            const there = hub.listing.get(gone)
            if (there === undefined) continue
            if (!sameEntry(there, base)) {
              clashes.push(gone)
              continue
            }
            const inside = (insideRemoved.get(gone) ?? []).filter((path) =>
              hub.listing.has(path),
            )
            const changedInside = inside.filter(
              (path) => !sameEntry(hub.listing.get(path), input.held.get(path)),
            )
            if (changedInside.length === 0) {
              removed.push(gone)
              drop(gone)
              for (const path of inside) drop(path)
              continue
            }
            clashes.push(...changedInside)
            const holding = new Set([
              ...changedInside,
              ...changedInside.flatMap(ancestorsWithin(gone)),
            ])
            const removable = new Set(
              inside.filter((path) => !holding.has(path)),
            )
            for (const path of removable) {
              const parent = path.slice(0, path.lastIndexOf("/"))
              if (!removable.has(parent)) removed.push(path)
              drop(path)
            }
          }
          for (const entry of input.changes.changed) {
            const base = input.held.get(entry.path)
            const there = hub.listing.get(entry.path)
            if (sameEntry(there, entry)) continue
            if (sameEntry(there, base)) {
              changed.push(entry)
              keep(entry.path)
              hub.listing.set(entry.path, entry)
              set.set(entry.path, entry)
              touched.push(entry.path)
            } else if (
              input.combine !== undefined &&
              combinable(base, there, entry)
            )
              combining.push({
                path: entry.path,
                base,
                ours: there,
                theirs: entry,
              })
            else clashes.push(entry.path)
          }
          record(hub, touched)
          if (current) place.versions.set(input.folderId, hub.version)
          return {
            place,
            hub,
            removed,
            changed,
            clashes,
            combining,
            before,
            set,
            keep,
          }
        }),
      )
      if (first === null)
        return {
          taken: input.changes,
          clashes: [],
          combined: [],
          version: 0,
          undo: Effect.void,
        }
      const { place, hub, before, set, keep } = first
      const merged = yield* Effect.forEach(first.combining, (sides) =>
        (input.combine === undefined
          ? Effect.succeed(null)
          : input.combine(sides)
        ).pipe(Effect.map((entry) => ({ sides, entry }))),
      )
      return yield* gate.withPermits(1)(
        Effect.sync((): TaskCopyFolded => {
          const clashes = [...first.clashes]
          const changed = [...first.changed]
          const combined: Array<string> = []
          for (const { sides, entry } of merged) {
            if (
              entry === null ||
              !sameEntry(hub.listing.get(sides.path), sides.ours)
            ) {
              clashes.push(sides.path)
              continue
            }
            keep(sides.path)
            hub.listing.set(sides.path, entry)
            set.set(sides.path, entry)
            changed.push(entry)
            combined.push(sides.path)
          }
          record(hub, combined)
          for (const path of clashes)
            place.untaken.set(
              refusalKey(input.folderId, path),
              input.changes.changed.find((entry) => entry.path === path),
            )
          if (clashes.length > 0)
            place.clashesTold = new Map([
              ...place.clashesTold,
              ...clashes.map(
                (path) =>
                  [
                    refusalKey(input.folderId, path),
                    entryKey(hub.listing.get(path)),
                  ] as const,
              ),
            ])
          return {
            taken: { removed: first.removed, changed },
            clashes: [...new Set(clashes)].sort(),
            combined: combined.sort(),
            version: hub.version,
            undo: gate.withPermits(1)(
              Effect.sync(() => {
                const restored: Array<string> = []
                const underFile = (path: string) => {
                  for (
                    let cut = path.lastIndexOf("/");
                    cut > 0;
                    cut = path.lastIndexOf("/", cut - 1)
                  ) {
                    const above = hub.listing.get(path.slice(0, cut))
                    if (above !== undefined && above.kind !== "directory")
                      return true
                  }
                  return false
                }
                for (const [path, was] of before) {
                  if (!sameEntry(hub.listing.get(path), set.get(path))) continue
                  if (was !== undefined && underFile(path)) continue
                  if (was === undefined) hub.listing.delete(path)
                  else hub.listing.set(path, was)
                  restored.push(path)
                }
                record(hub, restored)
              }),
            ),
          }
        }),
      )
    })

  const planPull = (
    key: string,
    place: Place,
    folderId: string,
    refused: ReadonlySet<string>,
  ) =>
    gate.withPermits(1)(
      Effect.sync((): PullPlan | null => {
        if (places.get(key) !== place) return null
        const hub = hubOf(place.holderTaskId, folderId)
        const version = place.versions.get(folderId) ?? 0
        if (version === hub.version) return null
        const held = place.listing(folderId)
        if (held === undefined) return null
        const holdingRefused = new Set(
          [...refused].flatMap(ancestorsWithin("")),
        )
        const entries: Array<Entry> = []
        const removed: Array<string> = []
        const wanted = new Map<string, string>()
        const leftOut = place.leftOut.get(folderId) ?? []
        for (const [entryPath, changedAt] of hub.changedAt) {
          if (changedAt <= version || refused.has(entryPath)) continue
          if (inLeftOut(leftOut, entryPath)) continue
          const there = hub.listing.get(entryPath)
          if (sameEntry(there, held.get(entryPath))) continue
          if (there?.kind !== "directory" && holdingRefused.has(entryPath))
            continue
          wanted.set(entryPath, entryKey(there))
          if (there === undefined) removed.push(entryPath)
          else entries.push(there)
        }
        if (entries.length === 0 && removed.length === 0) {
          if (refused.size === 0) place.versions.set(folderId, hub.version)
          return null
        }
        removed.sort((left, right) => right.length - left.length)
        entries.sort((left, right) =>
          left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
        )
        return { held, entries, removed, version: hub.version, wanted }
      }),
    )

  const pull = (input: {
    readonly taskId: string
    readonly placeId: string
    readonly deliver?: TaskCopyDelivery
  }): Effect.Effect<TaskCopyPull, Error> =>
    Effect.gen(function* () {
      const key = placeKey(input.taskId, input.placeId)
      const place = places.get(key)
      if (place === undefined) return { kind: "unknown_place" as const }
      if (place.kind === "same_disk") return { kind: "same_disk" as const }
      const deliver = input.deliver ?? place.deliver
      return yield* place.reaching.withPermits(1)(
        Effect.gen(function* () {
          const sent: Array<{
            readonly folderId: string
            readonly entries: number
            readonly removed: number
            readonly version: number
          }> = []
          const refusedNow = new Map<string, string>()
          const clashes: Array<string> = []
          for (const folderId of place.versions.keys()) {
            const refused = new Set<string>()
            for (;;) {
              const plan = yield* planPull(key, place, folderId, refused)
              if (plan === null) break
              if (deliver === undefined)
                return {
                  kind: "undeliverable" as const,
                  paths: [
                    ...plan.removed,
                    ...plan.entries.map((entry) => entry.path),
                  ].sort(),
                }
              const delivered = yield* deliver({
                folderId,
                entries: plan.entries,
                removed: plan.removed,
                held: plan.held,
              })
              if (delivered.kind === "clash") {
                const named =
                  delivered.paths.length > 0
                    ? delivered.paths
                    : [...plan.wanted.keys()]
                for (const path of named) {
                  refused.add(path)
                  clashes.push(path)
                  refusedNow.set(
                    refusalKey(folderId, path),
                    plan.wanted.get(path) ?? "unplanned",
                  )
                }
                if (named.some((path) => plan.wanted.has(path))) continue
                break
              }
              yield* gate.withPermits(1)(
                Effect.sync(() => {
                  if (places.get(key) !== place) return
                  sentRemovals(
                    place,
                    folderId,
                    removeFrom(plan.held, plan.removed),
                  )
                  for (const entry of plan.entries)
                    plan.held.set(entry.path, entry)
                  if (
                    refused.size === 0 &&
                    (place.versions.get(folderId) ?? 0) < plan.version
                  )
                    place.versions.set(folderId, plan.version)
                }),
              )
              sent.push({
                folderId,
                entries: plan.entries.length,
                removed: plan.removed.length,
                version: plan.version,
              })
              break
            }
          }
          const told = yield* gate.withPermits(1)(
            Effect.sync(() => {
              const before = place.clashesTold
              if (places.get(key) === place) place.clashesTold = refusedNow
              return [...refusedNow]
                .filter(([path, wanted]) => before.get(path) !== wanted)
                .map(([path]) => path.slice(path.indexOf("\u0000") + 1))
            }),
          )
          if (clashes.length > 0)
            return {
              kind: "clash" as const,
              paths: [...new Set(clashes)].sort(),
              told: [...new Set(told)].sort(),
            }
          return sent.length === 0
            ? { kind: "current" as const }
            : { kind: "pulled" as const, sent }
        }),
      )
    })

  const diskChanges = (
    disk: ReadonlyMap<string, Entry>,
    listing: PlaceCopyListing,
  ) => {
    const changed: Array<Entry> = []
    for (const entry of listing.values())
      if (!sameEntry(disk.get(entry.path), entry)) changed.push(entry)
    const removed = [...disk.keys()].filter((path) => !listing.has(path))
    return { changed, removed }
  }

  const rescanned = (
    holderTaskId: string,
    rescan: TaskCopyRescan,
    folderIds: ReadonlyArray<string>,
  ) =>
    Effect.gen(function* () {
      const taken: Array<string> = []
      const clashes: Array<string> = []
      for (let tries = 0; tries < RESCAN_TRIES; tries += 1) {
        const versions = new Map(
          folderIds.map((folderId) => [
            folderId,
            hubOf(holderTaskId, folderId).version,
          ]),
        )
        const first = yield* rescan(folderIds)
        const removing = first.some(
          (copy) =>
            diskChanges(hubOf(holderTaskId, copy.folderId).disk, copy.listing)
              .removed.length > 0,
        )
        const looked = removing
          ? yield* Effect.sleep(CONFIRM_REMOVED_AFTER).pipe(
              Effect.andThen(rescan(folderIds)),
            )
          : first
        const settled = yield* gate.withPermits(1)(
          Effect.sync(() => {
            if (
              [...versions].some(
                ([folderId, version]) =>
                  hubOf(holderTaskId, folderId).version !== version,
              )
            )
              return false
            for (const copy of looked) {
              const hub = hubOf(holderTaskId, copy.folderId)
              const confirmed = new Set(
                first
                  .find((earlier) => earlier.folderId === copy.folderId)
                  ?.listing.keys() ?? [],
              )
              const { changed, removed } = diskChanges(hub.disk, copy.listing)
              const kept = new Map<string, Entry | undefined>()
              const dropping = new Set<string>()
              for (const gone of removed) {
                if (confirmed.has(gone)) {
                  kept.set(gone, hub.disk.get(gone))
                  continue
                }
                const base = hub.disk.get(gone)
                const there = hub.listing.get(gone)
                if (there === undefined || underAny(gone, dropping)) continue
                if (sameEntry(there, base)) {
                  dropping.add(gone)
                  taken.push(gone)
                } else {
                  clashes.push(gone)
                  kept.set(gone, base)
                }
              }
              const touched = removeFrom(hub.listing, [...dropping])
              for (const entry of changed) {
                const base = hub.disk.get(entry.path)
                const there = hub.listing.get(entry.path)
                if (sameEntry(there, entry)) continue
                if (sameEntry(there, base)) {
                  hub.listing.set(entry.path, entry)
                  touched.push(entry.path)
                  taken.push(entry.path)
                } else {
                  clashes.push(entry.path)
                  kept.set(entry.path, base)
                }
              }
              const disk = new Map(copy.listing)
              for (const [path, base] of kept)
                if (base === undefined) disk.delete(path)
                else disk.set(path, base)
              hub.disk = disk
              record(hub, touched)
            }
            return true
          }),
        )
        if (settled) break
      }
      return { taken: taken.sort(), clashes: clashes.sort() }
    })

  const afterSameDiskCommand = (input: { readonly holderTaskId: string }) =>
    Effect.gen(function* () {
      const held = [...places.values()].filter(
        (place) => place.holderTaskId === input.holderTaskId,
      )
      const folderIds = [
        ...new Set(
          held.flatMap((place) =>
            place.kind === "copied_in" ? [...place.versions.keys()] : [],
          ),
        ),
      ]
      const onDisk = held.find(
        (place) => place.kind === "same_disk" && place.rescan !== undefined,
      )
      return folderIds.length === 0 || onDisk?.rescan === undefined
        ? { taken: [], clashes: [] }
        : yield* rescanned(input.holderTaskId, onDisk.rescan, folderIds)
    })

  const changedOnDisk = (input: {
    readonly holderTaskId: string
    readonly rescan: TaskCopyRescan
  }) =>
    Effect.gen(function* () {
      const folderIds = [
        ...new Set(
          [...places.values()].flatMap((place) =>
            place.holderTaskId === input.holderTaskId &&
            place.kind === "copied_in"
              ? [...place.versions.keys()]
              : [],
          ),
        ),
      ]
      return folderIds.length === 0
        ? { taken: [], clashes: [] }
        : yield* rescanned(input.holderTaskId, input.rescan, folderIds)
    })

  const writeThrough = <E>(input: {
    readonly taskId: string
    readonly placeId: string
    readonly folderId: string
    readonly entry: Entry | null
    readonly path: string
    readonly reach: Effect.Effect<void, E>
    readonly persist: Effect.Effect<void, E>
  }) =>
    Effect.gen(function* () {
      const key = placeKey(input.taskId, input.placeId)
      const place = places.get(key)
      if (place === undefined) return { kind: "unknown_place" as const }
      return yield* place.reaching.withPermits(1)(
        Effect.gen(function* () {
          const wanted = input.entry ?? undefined
          const looked = yield* gate.withPermits(1)(
            Effect.sync(() => {
              const hub = hubOf(place.holderTaskId, input.folderId)
              const base = place.listing(input.folderId)?.get(input.path)
              const there = hub.listing.get(input.path)
              return {
                there,
                clash:
                  place.kind === "copied_in" &&
                  !sameEntry(there, base) &&
                  !sameEntry(there, wanted),
              }
            }),
          )
          if (looked.clash)
            return { kind: "clash" as const, paths: [input.path] }
          yield* input.reach
          return yield* gate.withPermits(1)(
            Effect.gen(function* () {
              const hub = hubOf(place.holderTaskId, input.folderId)
              if (
                places.get(key) !== place ||
                !sameEntry(hub.listing.get(input.path), looked.there)
              )
                return { kind: "superseded" as const, paths: [input.path] }
              yield* input.persist
              const held = place.listing(input.folderId)
              const current = place.versions.get(input.folderId) === hub.version
              if (input.entry === null) removeFrom(hub.disk, [input.path])
              else hub.disk.set(input.path, input.entry)
              const touched =
                input.entry === null
                  ? removeFrom(hub.listing, [input.path])
                  : (hub.listing.set(input.path, input.entry), [input.path])
              record(hub, touched)
              if (held !== undefined) {
                if (input.entry === null)
                  sentRemovals(
                    place,
                    input.folderId,
                    removeFrom(held, [input.path]),
                  )
                else held.set(input.path, input.entry)
              }
              if (current) place.versions.set(input.folderId, hub.version)
              return { kind: "written" as const, version: hub.version }
            }),
          )
        }),
      )
    })

  const pulledIntoCopy = (input: {
    readonly holderTaskId: string
    readonly folderId: string
    readonly paths: ReadonlyArray<string>
    readonly listing: Effect.Effect<PlaceCopyListing | undefined, Error>
  }) =>
    Effect.gen(function* () {
      if (
        input.paths.length === 0 ||
        !hubs.has(hubKey(input.holderTaskId, input.folderId))
      )
        return
      const listing = yield* input.listing
      if (listing === undefined) return
      yield* gate.withPermits(1)(
        Effect.sync(() => {
          const hub = hubs.get(hubKey(input.holderTaskId, input.folderId))
          if (hub === undefined) return
          const gone = input.paths.filter((pulled) => !listing.has(pulled))
          removeFrom(hub.disk, gone)
          const touched = removeFrom(hub.listing, gone)
          for (const pulled of input.paths) {
            const entry = listing.get(pulled)
            if (entry === undefined) continue
            hub.disk.set(pulled, entry)
            if (!sameEntry(hub.listing.get(pulled), entry)) {
              hub.listing.set(pulled, entry)
              touched.push(pulled)
            }
          }
          record(hub, touched)
        }),
      )
    })

  const edited = <E>(input: {
    readonly holderTaskId: string
    readonly folderId: string
    readonly entry: Entry | null
    readonly path: string
    readonly persist: Effect.Effect<void, E>
  }) =>
    gate.withPermits(1)(
      Effect.gen(function* () {
        yield* input.persist
        const hub = hubs.get(hubKey(input.holderTaskId, input.folderId))
        if (hub === undefined) return
        if (input.entry === null) {
          removeFrom(hub.disk, [input.path])
          record(hub, removeFrom(hub.listing, [input.path]))
          return
        }
        hub.disk.set(input.path, input.entry)
        hub.listing.set(input.path, input.entry)
        record(hub, [input.path])
      }),
    )

  const landed = (input: {
    readonly holderTaskId: string
    readonly folderId: string
    readonly changes: PlaceCopyChanges
  }) =>
    gate.withPermits(1)(
      Effect.sync(() => {
        const hub = hubs.get(hubKey(input.holderTaskId, input.folderId))
        if (hub === undefined) return
        removeFrom(hub.disk, input.changes.removed)
        for (const entry of input.changes.changed)
          hub.disk.set(entry.path, entry)
      }),
    )

  const heldBy = (holderTaskId: string) =>
    Effect.sync(() =>
      [...places.values()]
        .filter((place) => place.holderTaskId === holderTaskId)
        .map((place) => ({
          taskId: place.taskId,
          placeId: place.placeId,
          kind: place.kind,
        })),
    )

  const sync = (input: {
    readonly taskId: string
    readonly placeId: string
  }): Effect.Effect<TaskCopySync, Error> =>
    Effect.gen(function* () {
      const place = places.get(placeKey(input.taskId, input.placeId))
      if (place === undefined) return { kind: "unknown_place" as const }
      if (place.kind === "same_disk") return { kind: "same_disk" as const }
      if (place.sync === undefined) return { kind: "unknown_place" as const }
      return {
        kind: "synced" as const,
        folds: yield* place.reaching.withPermits(1)(place.sync),
      }
    })

  const outputsOf: FolderBaseOutputsOf = (input) =>
    Effect.gen(function* () {
      for (const place of places.values()) {
        const outputs = place.outputs
        if (
          place.taskId !== input.taskId ||
          place.kind !== "copied_in" ||
          outputs === undefined
        )
          continue
        const found = yield* place.reaching.withPermits(1)(
          outputs({
            folderId: input.folderId,
            keep: input.keep,
            image: input.image,
            host: input.host,
          }),
        )
        if (found !== false) return found
      }
      return false
    })

  const unresolvedIn = (holderTaskId: string) =>
    gate.withPermits(1)(
      Effect.sync(() =>
        [...places.values()].flatMap((place) =>
          place.holderTaskId !== holderTaskId || place.kind !== "copied_in"
            ? []
            : [...place.clashesTold].flatMap(([key, told]) => {
                const cut = key.indexOf("\u0000")
                const folderId = key.slice(0, cut)
                const path = key.slice(cut + 1)
                const there = hubs
                  .get(hubKey(holderTaskId, folderId))
                  ?.listing.get(path)
                return entryKey(there) === told &&
                  !sameEntry(place.listing(folderId)?.get(path), there)
                  ? [{ placeId: place.placeId, folderId, path }]
                  : []
              }),
        ),
      ),
    )

  const droppedIn = (input: {
    readonly holderTaskId: string
    readonly folderId: string
    readonly names: (path: string) => boolean
  }) =>
    Effect.forEach(
      [...places.values()].filter(
        (place) =>
          place.holderTaskId === input.holderTaskId &&
          place.kind === "copied_in",
      ),
      (place) =>
        Effect.gen(function* () {
          const untaken = [...place.untaken].flatMap(([key, entry]) => {
            const cut = key.indexOf("\u0000")
            const path = key.slice(cut + 1)
            return key.slice(0, cut) === input.folderId && input.names(path)
              ? [{ key, path, entry }]
              : []
          })
          const held = place.listing(input.folderId)
          if (untaken.length === 0 || held === undefined) return
          yield* (
            place.hold?.({
              folderId: input.folderId,
              entries: untaken.flatMap(({ entry }) => entry ?? []),
              removed: untaken.flatMap(({ entry, path }) =>
                entry === undefined ? [path] : [],
              ),
            }) ?? Effect.void
          )
          yield* gate.withPermits(1)(
            Effect.sync(() => {
              const told = new Map(place.clashesTold)
              for (const { key, path, entry } of untaken) {
                if (entry === undefined) held.delete(path)
                else held.set(path, entry)
                place.untaken.delete(key)
                told.delete(key)
              }
              place.clashesTold = told
            }),
          )
          yield* pull({ taskId: place.taskId, placeId: place.placeId })
        }),
      { discard: true },
    )

  const placesOf = (taskId: string) =>
    Effect.sync(() =>
      [...places.values()]
        .filter((place) => place.taskId === taskId)
        .map((place) => ({
          placeId: place.placeId,
          kind: place.kind,
        })),
    )

  let namer:
    | ((taskId: string, placeId: string) => Effect.Effect<string>)
    | undefined

  const nameWith = (
    name: (taskId: string, placeId: string) => Effect.Effect<string>,
  ) =>
    Effect.sync(() => {
      namer = name
    })

  const nameOf = (taskId: string, placeId: string) =>
    namer === undefined ? Effect.succeed(placeId) : namer(taskId, placeId)

  const version = (input: {
    readonly holderTaskId: string
    readonly folderId: string
  }) =>
    Effect.sync(
      () => hubs.get(hubKey(input.holderTaskId, input.folderId))?.version,
    )

  return {
    open,
    joined,
    widened,
    close,
    fold,
    pull,
    afterSameDiskCommand,
    pulledIntoCopy,
    changedOnDisk,
    writeThrough,
    edited,
    landed,
    unheldRemovals,
    sync,
    outputsOf,
    placesOf,
    unresolvedIn,
    droppedIn,
    heldBy,
    nameWith,
    nameOf,
    version,
  }
})

export type TaskCopyPlacesApi = Effect.Success<typeof makeTaskCopyPlaces>

export class TaskCopyPlaces extends Context.Service<
  TaskCopyPlaces,
  TaskCopyPlacesApi
>()("@outer/distro/TaskCopyPlaces") {}

export const taskCopyPlacesLayer = Layer.effect(
  TaskCopyPlaces,
  makeTaskCopyPlaces,
)
