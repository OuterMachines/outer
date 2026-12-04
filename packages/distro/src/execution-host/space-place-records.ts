import { personRef } from "@outer/gate/contracts/context-identity"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { isAccountSpace } from "@outer/gate/contracts/space-rules"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Data, Effect, Result } from "effect"
import { NO_DUE_TIME, roundsOnTableWrites } from "#outer/database/table-writes"
import {
  SpacePlaceAttachments,
  withInitialSpacePlaces,
} from "#outer/execution-host/space-place-attachments"
import { setSpaceOwnPlace } from "#outer/execution-host/space-own-places"
import { publishComputerPlaces } from "#outer/execution-host/computer-places"
import { publishComputerVmPlaces } from "#outer/execution-host/computer-vm-places"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import {
  SpaceRulesCommitError,
  SpaceRulesService,
} from "#outer/spaces/services/space-rules-service"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { OuterUsersRepository } from "#outer/users/repository"
import { survivingARound } from "#outer/effect/surviving-round"

export class SpacePlaceRecordError extends Data.TaggedError(
  "SpacePlaceRecordError",
)<{
  readonly spaceId: string
  readonly message: string
  readonly cause?: unknown
}> {}

const nothingPending: ReadonlyArray<SpacePlaceRecordError> = []

export function recordKnownSpacePlaces(personId: string) {
  return Effect.gen(function* () {
    const person = personRef(personId)
    const attachments = yield* SpacePlaceAttachments
    const store = yield* SpaceRulesStore
    const database = yield* SqliteGatewayDatabase
    const recordSpace = (space: {
      readonly id: string
      readonly slug: string
    }) =>
      Effect.gen(function* () {
        const current = yield* attachments.forSpace(space.id)
        if (
          current.places !== null ||
          !ownerPrincipalRefsEqual(current.owner, person)
        )
          return false
        const view = yield* store.current(space.id)
        const initial = yield* withInitialSpacePlaces(view.file, person)
        for (const own of initial.own)
          if (own.ownedBy !== null)
            yield* setSpaceOwnPlace({
              database,
              spaceId: space.id,
              person: { personId, ownedBy: own.ownedBy },
              placeId: own.placeId,
              computer: own.computer,
              attached: true,
            })
        if (initial.rules.places !== undefined) {
          const committed = yield* (yield* SpaceRulesService).commit({
            personId: personId,
            spaceId: space.id,
            rules: initial.rules,
            author: { kind: "person" },
            base: { digest: view.revision.digest },
            skipAmbientDiagnostics: true,
            refreshRuntime: false,
          })
          if (!committed.applied)
            return yield* new SpacePlaceRecordError({
              spaceId: space.id,
              message: `The places of Space ${space.slug} were refused: ${committed.diagnostics
                .filter((diagnostic) => diagnostic.severity === "error")
                .map((diagnostic) => diagnostic.message)
                .join(" ")}`,
            })
        }
        return true
      }).pipe(
        Effect.retry({
          times: 3,
          while: (error) =>
            error instanceof SpaceRulesCommitError &&
            error.code === "base_changed",
        }),
      )
    const spaces = yield* (yield* OuterSpacesRepository).listUserSpaces(person)
    const outcomes = yield* Effect.forEach(
      spaces.filter((space) => !isAccountSpace(space)),
      (space) =>
        recordSpace(space).pipe(
          Effect.mapError((cause) =>
            cause instanceof SpacePlaceRecordError
              ? cause
              : new SpacePlaceRecordError({
                  spaceId: space.id,
                  message: `The places of Space ${space.slug} could not be recorded yet.`,
                  cause,
                }),
          ),
          Effect.result,
        ),
    )
    const pending = outcomes
      .filter(Result.isFailure)
      .map((outcome) => outcome.failure)
    if (pending.length > 0)
      yield* Effect.logWarning(
        "Some Spaces' places are not recorded yet; the next pass records them.",
        {
          personId,
          pending: pending.map((error) => ({
            spaceId: error.spaceId,
            error: error.message,
            cause: error.cause,
          })),
        },
      )
    return pending
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        "The Spaces whose places need recording could not be listed yet; the next pass lists them again.",
        { personId, cause },
      ).pipe(Effect.as(nothingPending)),
    ),
  )
}

const recordActiveUsersSpacePlaces = Effect.gen(function* () {
  yield* publishComputerPlaces.pipe(
    Effect.andThen(publishComputerVmPlaces),
    Effect.catch((error) =>
      Effect.logWarning(
        "This computer's places could not be stated on its person's stream yet; the next reconcile states them.",
        { error },
      ),
    ),
  )
  yield* (yield* SpacePlaceAttachments).provisioning.publish
  for (const personId of yield* (yield* OuterUsersRepository).listActivePersons())
    yield* recordKnownSpacePlaces(personId)
})

export function recordKnownSpacePlacesOnRegistration(input: {
  readonly placesRegistered: number
}) {
  if (input.placesRegistered === 0) return Effect.void
  return recordActiveUsersSpacePlaces.pipe(
    Effect.forkDetach({ startImmediately: false }),
    Effect.asVoid,
  )
}

const SPACE_PLACE_RECORDS_SPACING_MILLIS = 30_000
const SPACE_PLACE_RECORDS_IDLE_MILLIS = 300_000
const SPACE_PLACE_RECORDS_TABLES = [
  "outer_users",
  "outer_user_spaces",
  "outer_space_mounts",
  "outer_paired_computers",
]

export const startSpacePlaceRecordLoop = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  yield* roundsOnTableWrites({
    database,
    tables: SPACE_PLACE_RECORDS_TABLES,
    round: recordActiveUsersSpacePlaces.pipe(
      Effect.catch((error) =>
        Effect.logWarning(
          "The people whose Spaces need places recorded could not be listed yet.",
          { error },
        ),
      ),
      survivingARound(
        "space_place_records_pass_died",
        "A pass recording Spaces' places died; the next pass runs within five minutes.",
      ),
      Effect.as(NO_DUE_TIME),
    ),
    spacingMillis: SPACE_PLACE_RECORDS_SPACING_MILLIS,
    idleMillis: SPACE_PLACE_RECORDS_IDLE_MILLIS,
  }).pipe(Effect.forkScoped)
})
