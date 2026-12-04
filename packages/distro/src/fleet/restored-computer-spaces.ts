import { placeKey } from "@outer/gate/contracts/place"
import type {
  SpaceRulesPlaceRef,
  SpaceRulesPlaces,
} from "@outer/gate/contracts/space-rules"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { SubstrateLeaseService } from "@outer/gate/substrate"
import { Cause, Effect, FileSystem, Option, Path } from "effect"
import { outerContextIdentities } from "#outer/database/context-identity-schema"
import {
  readReplacedComputer,
  SUBSTRATE_REPLACED_COMPUTER_FILENAME,
} from "#outer/database/substrate-restore-admission"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { SpaceRulesService } from "#outer/spaces/services/space-rules-service"

const SPACES_MOVED_AGAIN_AFTER = "5 seconds"

type PlaceMove = {
  readonly from: ReadonlySet<string>
  readonly to: string | null
  readonly existingWins: boolean
}

function moves(
  move: PlaceMove,
  entry: { readonly placeId: string; readonly computer?: string },
) {
  return entry.computer !== undefined && move.from.has(entry.computer)
}

function movedRefs(
  refs: ReadonlyArray<SpaceRulesPlaceRef> | undefined,
  move: PlaceMove,
) {
  if (refs === undefined) return undefined
  const seen = new Set<string>()
  const to = move.to
  return refs.flatMap((ref) => {
    if (moves(move, ref) && to === null) return []
    const moved =
      moves(move, ref) && to !== null ? { ...ref, computer: to } : ref
    const key = placeKey(moved.placeId, moved.computer)
    if (seen.has(key)) return []
    seen.add(key)
    return [moved]
  })
}

function movedPlaces(
  places: SpaceRulesPlaces,
  move: PlaceMove,
): SpaceRulesPlaces {
  const attached = new Map<string, SpaceRulesPlaces["attached"][number]>()
  const to = move.to
  const moved =
    to === null
      ? []
      : places.attached
          .filter((entry) => moves(move, entry))
          .map((entry) => ({ ...entry, computer: to }))
  const kept = places.attached.filter((entry) => !moves(move, entry))
  for (const entry of move.existingWins
    ? [...kept, ...moved]
    : [...moved, ...kept]) {
    const key = placeKey(entry.placeId, entry.computer)
    if (!attached.has(key)) attached.set(key, entry)
  }
  return {
    attached: [...attached.entries()]
      .toSorted(([left], [right]) => (left < right ? -1 : 1))
      .map(([, entry]) => entry),
    agents: movedRefs(places.agents, move),
    programs: movedRefs(places.programs, move),
  }
}

function listed(places: SpaceRulesPlaces) {
  return [
    ...places.attached,
    ...(places.agents ?? []),
    ...(places.programs ?? []),
  ]
}

export function placesListedOn(
  places: SpaceRulesPlaces | undefined,
  computerId: string,
) {
  return (
    places !== undefined &&
    listed(places).some((entry) => entry.computer === computerId)
  )
}

const moveSpacePlaces = <E, R>(input: {
  readonly people?: ReadonlyArray<string>
  readonly plan: (
    places: SpaceRulesPlaces,
  ) => Effect.Effect<PlaceMove | null, E, R>
  readonly reason: string
  readonly refused: string
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const spaces = yield* OuterSpacesRepository
    const store = yield* SpaceRulesStore
    const rules = yield* SpaceRulesService
    const people =
      input.people ??
      (yield* database.db
        .select({ contextIdentityId: outerContextIdentities.contextIdentityId })
        .from(outerContextIdentities)
        .all()).map((row) => row.contextIdentityId)
    let listedThere = 0
    let waiting = 0
    for (const contextIdentityId of people) {
      const owned = yield* spaces.listUserSpaces({
        kind: "context_identity",
        contextIdentityId,
      })
      for (const space of owned) {
        if (space.ownerPrincipal.kind !== "context_identity") continue
        const current = yield* store.current(space.id)
        const places = current.file.places
        if (places === undefined) continue
        const move = yield* input.plan(places)
        if (
          move === null ||
          !listed(places).some((entry) => moves(move, entry))
        )
          continue
        listedThere += 1
        const moved = yield* rules
          .commit({
            personId: space.ownerPrincipal.contextIdentityId,
            spaceId: space.id,
            rules: {
              ...current.file,
              places: movedPlaces(places, move),
            },
            author: { kind: "system", reason: input.reason },
            base: { digest: current.revision.digest },
          })
          .pipe(
            Effect.map((committed) => committed.applied),
            Effect.catchCause((cause) =>
              Effect.logInfo(input.refused, {
                spaceId: space.id,
                cause: Cause.pretty(cause),
              }).pipe(Effect.as(false)),
            ),
          )
        if (!moved) waiting += 1
      }
    }
    return { listed: listedThere, waiting }
  })

const moveSpacesOnce = (replaced: string) =>
  Effect.gen(function* () {
    const here = (yield* (yield* LocalComputerIdentity).current()).computerId
    return yield* moveSpacePlaces({
      plan: () =>
        Effect.succeed({
          from: new Set([replaced]),
          to: here,
          existingWins: false,
        }),
      reason: "computer.restored",
      refused:
        "A Space's places stay on the computer this one replaced until its seat can be taken",
    })
  })

const REMOVED_DROP_TRIES = 12

export const dropRemovedComputerFromSpaces = (removed: {
  readonly personId: string
  readonly computerId: string
}) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < REMOVED_DROP_TRIES; attempt += 1) {
      const { waiting } = yield* moveSpacePlaces({
        people: [removed.personId],
        plan: () =>
          Effect.succeed({
            from: new Set([removed.computerId]),
            to: null,
            existingWins: true,
          }),
        reason: "computer.removed",
        refused:
          "A Space still lists a removed computer's places; the next try takes them out",
      })
      if (waiting === 0) return
      yield* Effect.sleep(SPACES_MOVED_AGAIN_AFTER)
    }
  })

export const moveSpacesOffReplacedComputer = Effect.gen(function* () {
  const lease = yield* SubstrateLeaseService
  const fileSystem = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  for (;;) {
    const replaced = yield* readReplacedComputer(lease.hold.substrateRoot)
    if (Option.isNone(replaced)) return
    const { listed: stillListed } = yield* moveSpacesOnce(replaced.value)
    if (stillListed === 0) {
      yield* fileSystem.remove(
        path.join(
          lease.hold.substrateRoot,
          SUBSTRATE_REPLACED_COMPUTER_FILENAME,
        ),
      )
      yield* Effect.logInfo(
        "Every Space's places moved off the computer this one replaced",
        { replaced: replaced.value },
      )
      return
    }
    yield* Effect.sleep(SPACES_MOVED_AGAIN_AFTER)
  }
})
