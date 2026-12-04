import type { GatewayJsonValue } from "@outer/gate/contracts/common"
import type {
  SpaceFolder,
  SpaceFolderError,
  SpaceFolderVersionRef,
} from "@outer/gate/contracts/space-folders"
import { ReleaseFolderReadViewsResponseSchema } from "@outer/services/folder-kind"
import { Clock, Duration, Effect, Schema, type Scope } from "effect"
import type { FolderKindProviderCall } from "#outer/folders/kind-registry"
import { NativeManagedProviderRefSchema } from "#outer/folders/native-managed-folder-provider"
import {
  makeViewReleases,
  type ProviderActivity,
  releasedFromNow,
  untilQuiet,
  SERVED_VIEW_GRACE,
  type ViewReleases,
  viewsReleased,
} from "#outer/folders/version-tree-collection"

const isNativeRef = Schema.is(NativeManagedProviderRefSchema)
const LOOK_AGAIN_AT_LEAST_MILLIS = 1000

export function makeProviderViewCollection(deps: {
  readonly callProvider: (
    call: FolderKindProviderCall,
  ) => Effect.Effect<GatewayJsonValue, SpaceFolderError>
  readonly custodyPath: (folder: SpaceFolder) => string
  readonly custodyGrant: (folder: SpaceFolder) => GatewayJsonValue
  readonly providerContext: (folder: SpaceFolder) => GatewayJsonValue
  readonly viewsInUse: Effect.Effect<ReadonlyArray<string>>
  readonly viewsReleased: ViewReleases
  readonly separator: string
  readonly background: Scope.Scope
}) {
  const activity = new Map<string, ProviderActivity>()
  const served = new Map<string, number>()
  const releasing = new Map<
    string,
    { again: boolean; readonly asked: ViewReleases }
  >()
  const graceMillis = Duration.toMillis(SERVED_VIEW_GRACE)

  const activityOf = (folderId: string) => {
    const known = activity.get(folderId)
    if (known !== undefined) return known
    const made: ProviderActivity = { running: 0, lastEnded: 0 }
    activity.set(folderId, made)
    return made
  }

  const using = <A, E, R>(
    folder: SpaceFolder,
    effect: Effect.Effect<A, E, R>,
  ) =>
    Effect.suspend(() => {
      const busy = activityOf(folder.folderId)
      busy.running += 1
      return effect.pipe(
        Effect.ensuring(
          Clock.currentTimeMillis.pipe(
            Effect.map((now) => {
              busy.running -= 1
              busy.lastEnded = now
            }),
          ),
        ),
      )
    })

  const releasePass = (folder: SpaceFolder) =>
    Effect.gen(function* () {
      yield* untilQuiet(activityOf(folder.folderId))
      const inside = `${deps.custodyPath(folder)}${deps.separator}`
      const now = yield* Clock.currentTimeMillis
      for (const [view, at] of served)
        if (now - at >= graceMillis) served.delete(view)
      const held = [
        ...new Set([...(yield* deps.viewsInUse), ...served.keys()]),
      ].filter((view) => view.startsWith(inside))
      const released = yield* deps
        .callProvider({
          kindId: folder.kindId,
          spaceId: folder.spaceId,
          operation: "releaseReadViews",
          payload: {
            context: deps.providerContext(folder),
            custody: deps.custodyGrant(folder),
            held,
          },
        })
        .pipe(
          Effect.flatMap(
            Schema.decodeUnknownEffect(ReleaseFolderReadViewsResponseSchema),
          ),
        )
      if (released.removed > 0)
        yield* Effect.logInfo(
          `Removed ${released.removed} versions of a folder shown on disk that no Task uses and that are not the newest.`,
          { folderId: folder.folderId },
        )
      if (released.held === 0) return { held: false } as const
      const shownLast = [...served]
        .filter(([view]) => view.startsWith(inside))
        .map(([, at]) => at + graceMillis - now)
      return shownLast.length === 0
        ? ({ held: true } as const)
        : ({
            held: true,
            lookAgainIn: Math.max(
              LOOK_AGAIN_AT_LEAST_MILLIS,
              Math.min(...shownLast),
            ),
          } as const)
    })

  const release = (folder: SpaceFolder) =>
    Effect.suspend(() => {
      const running = releasing.get(folder.folderId)
      if (running !== undefined) {
        running.again = true
        viewsReleased(running.asked)
        return Effect.void
      }
      const state = { again: false, asked: makeViewReleases() }
      releasing.set(folder.folderId, state)
      return Effect.gen(function* () {
        while (true) {
          state.again = false
          const inside = `${deps.custodyPath(folder)}${deps.separator}`
          const released = releasedFromNow(
            [state.asked, deps.viewsReleased],
            (path) => path.startsWith(inside),
          )
          const pass = yield* releasePass(folder)
          if (pass.lookAgainIn !== undefined)
            yield* Effect.raceFirst(
              Effect.sleep(Duration.millis(pass.lookAgainIn)),
              released,
            )
          else if (pass.held && !state.again) yield* released
          else if (!state.again) return
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logDebug(
            "Versions of a folder shown on disk were not released; the next version shown tries again.",
            { folderId: folder.folderId, cause },
          ),
        ),
        Effect.ensuring(Effect.sync(() => releasing.delete(folder.folderId))),
        Effect.forkIn(deps.background),
        Effect.asVoid,
      )
    })

  const shown = (
    folder: SpaceFolder,
    version: SpaceFolderVersionRef,
    view: string,
  ) =>
    Effect.gen(function* () {
      if (isNativeRef(version.providerRef)) return
      const known = served.has(view)
      served.set(view, yield* Clock.currentTimeMillis)
      if (!known) yield* release(folder)
    })

  return { using, shown }
}
