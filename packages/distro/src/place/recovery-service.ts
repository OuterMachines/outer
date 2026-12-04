import { diskIsFull } from "#outer/database/disk-full"
import {
  Clock,
  Context,
  Data,
  Duration,
  Effect,
  Layer,
  Option,
  Semaphore,
  Stream,
} from "effect"
import {
  type TaskPlaceRecord,
  TaskPlaceRepository,
  type TaskPlaceRepositoryApi,
} from "#outer/place/repository"
import {
  PlaceRegistry,
  type RegisteredPlace,
} from "#outer/execution-host/registry"
import { PlaceHostBroker } from "#outer/execution-host/host-broker-service"
import { survivingARound } from "#outer/effect/surviving-round"
import { canonicalJson } from "@outer/utils/canonical-json"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { taskEnded } from "#outer/local-places/keeper"
import { holdsOfPlaceVm } from "#outer/execution-host/place-vms"
import { taskOfPlaceSlot } from "#outer/place/place-slot"

export class PlaceRecoveryError extends Data.TaggedError("PlaceRecoveryError")<{
  readonly placeId: string
  readonly message: string
  readonly cause?: unknown
}> {}

type PlaceRecoveryServiceApi = {
  readonly loseCopiedInAttempt: (input: {
    readonly taskId: string
    readonly attemptId: string
  }) => Effect.Effect<boolean, PlaceRecoveryError>
  readonly finishReleases: (
    taskId: string,
  ) => Effect.Effect<void, PlaceRecoveryError>
  readonly recoverStartup: () => Effect.Effect<void, PlaceRecoveryError>
}

export class PlaceRecoveryService extends Context.Service<
  PlaceRecoveryService,
  PlaceRecoveryServiceApi
>()("@outer/distro/PlaceRecoveryService") {}

function recoveryError(placeId: string, message: string, cause?: unknown) {
  return new PlaceRecoveryError({
    placeId,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

type Disposition = "resume" | "release" | "return" | "forget"

const RETURN_WINDOW = Duration.minutes(16)
const RETURN_POLL = Duration.seconds(2)

function recoverPlaceRecord(input: {
  readonly record: TaskPlaceRecord
  readonly disposition: Disposition
  readonly registrations: ReadonlyArray<RegisteredPlace>
  readonly repository: TaskPlaceRepositoryApi
  readonly hostEnvironment?: PlaceHostBroker["Service"]["place"]
}) {
  const { record, repository } = input
  return Effect.gen(function* () {
    if (input.disposition === "forget") {
      yield* repository.beginRelease({ binding: record.binding }).pipe(
        Effect.flatMap(() =>
          repository.completeRelease({ binding: record.binding }),
        ),
        Effect.mapError((cause) =>
          recoveryError(record.binding.placeId, cause.message, cause),
        ),
      )
      return "recovered" as const
    }
    if (input.disposition === "release")
      yield* repository
        .beginRelease({ binding: record.binding })
        .pipe(
          Effect.mapError((cause) =>
            recoveryError(record.binding.placeId, cause.message, cause),
          ),
        )
    if (record.preparation !== undefined) {
      const preparation = record.preparation
      let owning: RegisteredPlace | undefined
      if (record.recoveryHandle !== null) {
        for (const registration of input.registrations) {
          const report = yield* registration.provider.capabilities.pipe(
            Effect.option,
          )
          if (
            Option.isSome(report) &&
            report.value.provider.providerId ===
              preparation.provider.providerId &&
            canonicalJson(report.value.provider.locus) ===
              canonicalJson(preparation.provider.locus) &&
            report.value.profiles.some(
              (profile) => profile.profileId === preparation.profileId,
            )
          ) {
            owning = registration
            break
          }
        }
        if (owning === undefined) return "provider_unavailable" as const
        if (
          owning.provider.releasePrepared === undefined &&
          input.hostEnvironment === undefined
        )
          return yield* recoveryError(
            record.binding.placeId,
            "Prepared place recovery has no registered cleanup authority.",
          )
      }
      if (
        input.disposition === "return" &&
        owning?.provider.releasePrepared === undefined &&
        record.recoveryHandle !== null &&
        input.hostEnvironment !== undefined
      ) {
        const answer = yield* input.hostEnvironment
          .release({
            preparation,
            recoveryHandle: record.recoveryHandle,
            returnsToTask: true,
          })
          .pipe(
            Effect.mapError((cause) =>
              recoveryError(record.binding.placeId, cause.message, cause),
            ),
          )
        if (answer !== null) return "returned" as const
        yield* repository.beginRelease({ binding: record.binding }).pipe(
          Effect.flatMap(() =>
            repository.completeRelease({ binding: record.binding }),
          ),
          Effect.mapError((cause) =>
            recoveryError(record.binding.placeId, cause.message, cause),
          ),
        )
        return "recovered" as const
      }
      yield* repository
        .beginRelease({ binding: record.binding })
        .pipe(
          Effect.mapError((cause) =>
            recoveryError(record.binding.placeId, cause.message, cause),
          ),
        )
      if (owning?.provider.releasePrepared !== undefined)
        yield* owning.provider
          .releasePrepared({
            preparation,
            recoveryHandle: record.recoveryHandle,
          })
          .pipe(
            Effect.mapError((cause) =>
              recoveryError(record.binding.placeId, cause.message, cause),
            ),
          )
      else if (
        record.recoveryHandle !== null &&
        input.hostEnvironment !== undefined
      )
        yield* input.hostEnvironment
          .release({ preparation, recoveryHandle: record.recoveryHandle })
          .pipe(
            Effect.mapError((cause) =>
              recoveryError(record.binding.placeId, cause.message, cause),
            ),
          )
      yield* repository
        .completeRelease({ binding: record.binding })
        .pipe(
          Effect.mapError((cause) =>
            recoveryError(record.binding.placeId, cause.message, cause),
          ),
        )
      return "recovered" as const
    }
    if (record.activeAttemptId === null)
      return yield* Effect.fail(
        recoveryError(
          record.binding.placeId,
          "Recoverable place has no exact persisted Attempt.",
        ),
      )
    if (input.disposition === "resume" && record.state === "active")
      return "recovered" as const
    yield* repository.beginRelease({ binding: record.binding }).pipe(
      Effect.flatMap(() =>
        repository.completeRelease({ binding: record.binding }),
      ),
      Effect.mapError((cause) =>
        recoveryError(
          record.binding.placeId,
          "A place that never launched could not be released.",
          cause,
        ),
      ),
    )
    return "recovered" as const
  })
}

export const placeRecoveryServiceLayer = Layer.effect(
  PlaceRecoveryService,
  Effect.gen(function* () {
    const repository = yield* TaskPlaceRepository
    const registry = yield* PlaceRegistry
    const broker = yield* Effect.serviceOption(PlaceHostBroker)
    const serial = yield* Semaphore.make(1)
    const database = yield* SqliteGatewayDatabase
    const ended = (slot: string) =>
      Effect.gen(function* () {
        const owner = taskOfPlaceSlot(slot)
        const vm = owner?.placeId.split(":").at(-1)
        const holders =
          vm === undefined || !vm.startsWith("vm-")
            ? []
            : (yield* holdsOfPlaceVm(database, vm).pipe(
                Effect.orElseSucceed(() => []),
              )).map((hold) => hold.taskId)
        for (const taskId of [owner?.taskId ?? slot, ...holders])
          if (!(yield* taskEnded(database, taskId))) return false
        return true
      })
    const scope = yield* Effect.scope
    const pending = new Map<string, Disposition>()
    const disposition = (record: TaskPlaceRecord) =>
      record.binding.workspaceIsolationOwner === "folder_owned" &&
      record.state === "active"
        ? ("resume" as const)
        : ("release" as const)
    const startupDisposition = (record: TaskPlaceRecord) =>
      Effect.gen(function* () {
        if (
          record.preparation === undefined ||
          record.recoveryHandle === null ||
          (record.state !== "active" && record.state !== "ready")
        )
          return disposition(record)
        return (yield* ended(record.binding.taskId))
          ? ("release" as const)
          : ("return" as const)
      })
    const recoverOne = (placeId: string, recoveryDisposition: Disposition) =>
      serial.withPermits(1)(
        Effect.gen(function* () {
          pending.set(placeId, recoveryDisposition)
          const record = yield* repository
            .get(placeId)
            .pipe(
              Effect.mapError((cause) =>
                recoveryError(placeId, cause.message, cause),
              ),
            )
          if (record === null || record.state === "released") {
            pending.delete(placeId)
            return
          }
          const registrations = yield* registry.list
          const recovered = yield* recoverPlaceRecord({
            record,
            disposition: recoveryDisposition,
            registrations,
            repository,
            hostEnvironment: Option.getOrUndefined(broker)?.place,
          })
          if (recovered === "provider_unavailable") return
          pending.delete(placeId)
          if (recovered === "returned")
            yield* releaseOnceReturnEnds(record).pipe(Effect.forkIn(scope))
          for (const registration of registrations) {
            const capabilities = yield* registration.provider.capabilities.pipe(
              Effect.option,
            )
            if (
              Option.isSome(capabilities) &&
              capabilities.value.provider.providerId ===
                record.binding.providerId
            ) {
              yield* registry
                .reported(registration.registrationId)
                .pipe(
                  Effect.mapError((cause) =>
                    recoveryError(placeId, cause.message, cause),
                  ),
                )
              break
            }
          }
        }),
      )
    const releaseOnceReturnEnds = (
      record: TaskPlaceRecord,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const until =
          (yield* Clock.currentTimeMillis) + Duration.toMillis(RETURN_WINDOW)
        while (
          !(yield* ended(record.binding.taskId)) &&
          (yield* Clock.currentTimeMillis) < until
        )
          yield* Effect.sleep(RETURN_POLL)
        yield* recoverOne(
          record.binding.placeId,
          (yield* ended(record.binding.taskId)) ? "release" : "forget",
        ).pipe(Effect.catch(remainPending))
      })
    const remainPending = (cause: PlaceRecoveryError) =>
      Effect.logWarning("place cleanup remains pending.", {
        placeId: cause.placeId,
        cause,
      })
    yield* registry.changes.pipe(
      Stream.runForEach(() =>
        Effect.forEach(
          [...pending],
          ([placeId, recoveryDisposition]) =>
            recoverOne(placeId, recoveryDisposition).pipe(
              Effect.catch(remainPending),
              survivingARound(
                "place_recovery_died",
                "Recovering a place died; it is tried again when a provider next registers.",
                { placeId },
              ),
            ),
          { concurrency: 1, discard: true },
        ),
      ),
      Effect.forkScoped,
    )
    return PlaceRecoveryService.of({
      loseCopiedInAttempt: (input) =>
        Effect.gen(function* () {
          const record = yield* repository
            .getForAttempt(input)
            .pipe(
              Effect.mapError((cause) =>
                recoveryError(input.attemptId, cause.message, cause),
              ),
            )
          if (record?.binding.workspaceIsolationOwner !== "place_owned")
            return false
          yield* recoverOne(record.binding.placeId, "release").pipe(
            Effect.catch(remainPending),
          )
          return true
        }),
      finishReleases: (taskId) =>
        repository.listRecoverable(taskId).pipe(
          Effect.mapError((cause) =>
            recoveryError(taskId, cause.message, cause),
          ),
          Effect.flatMap((records) =>
            Effect.forEach(
              records.filter(
                (record) =>
                  record.state === "releasing" ||
                  record.state === "recovery_pending",
              ),
              (record) =>
                recoverOne(record.binding.placeId, "release").pipe(
                  Effect.catch((cause) =>
                    diskIsFull(cause)
                      ? Effect.fail(cause)
                      : remainPending(cause),
                  ),
                ),
              { discard: true },
            ),
          ),
        ),
      recoverStartup: () =>
        Effect.gen(function* () {
          const records = yield* repository
            .listRecoverable()
            .pipe(
              Effect.mapError((cause) =>
                recoveryError(
                  "unknown",
                  "Recoverable places could not be loaded.",
                  cause,
                ),
              ),
            )
          for (const record of records)
            yield* recoverOne(
              record.binding.placeId,
              yield* startupDisposition(record),
            ).pipe(Effect.catch(remainPending))
        }),
    })
  }),
)
