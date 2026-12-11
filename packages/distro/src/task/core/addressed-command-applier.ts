import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, sql } from "drizzle-orm"
import { Cause, Clock, Duration, Effect, Option, PubSub, Result } from "effect"
import * as Crypto from "@outer/utils/crypto"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { JournalCommandReceiver } from "#outer/fleet/journal-command-relay"
import type { JournalEntry } from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal"
import { LeadConnections } from "#outer/lead/lead-connections"
import { outerRecords, recordTakesEffect } from "#outer/lead/records-schema"
import { TaskHolders } from "#outer/lead/task-holders"
import { readTaskSpaceId } from "#outer/roots/root-space"
import { spaceOwnerPrincipalOf } from "#outer/roots/tenancy-owner-repository"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import { readSpaceIdentity } from "#outer/spaces/space-identity"
import {
  addressedCommandsHub,
  isPersonsOwnTurn,
  isPersonsStop,
  isRelayedTurn,
  noteClaimFailing,
  refusedResultOf,
  relayedPersonOf,
  STOPPED_BEFORE_TAKEN,
  validApplied,
  signalAddressed,
  taskCommandAddressedKind,
  taskCommandAppliedKind,
  withAddressedTaskLock,
} from "#outer/task/core/addressed-command-kinds"
import {
  type AddressedCommand,
  appliedCommandEntry,
  commandEntries,
  decodeAddressed,
} from "#outer/task/core/addressed-commands"
import { commitTaskEntry } from "#outer/task/persistence/task-stream"
import { TaskQueryService } from "#outer/task/queries/service"

const RETRY_FIRST = Duration.seconds(1)
const RETRY_MOST = Duration.seconds(30)

const TURN_RETRY_MS = 10_000
const CLAIM_RETRIES = 12
const CLAIM_RETRY_SLOW = Duration.minutes(5)

const retryAfter = (tries: number) =>
  Duration.min(Duration.times(RETRY_FIRST, 2 ** Math.min(tries, 5)), RETRY_MOST)

export const startAddressedCommands = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const holders = yield* TaskHolders
  const journal = yield* Journal
  const receiver = yield* JournalCommandReceiver
  const queries = yield* TaskQueryService
  const local = yield* LocalComputerIdentity
  const services = yield* Effect.context<
    Crypto.Crypto | SqliteGatewayDatabase
  >()
  const arrived = yield* PubSub.subscribe(yield* addressedCommandsHub(database))
  const appliedHere = yield* PubSub.subscribe(
    yield* addressedCommandsHub(database, "applied"),
  )
  const claimed = yield* PubSub.subscribe(holders.claimed)
  const levelled = yield* (yield* LeadConnections).levelled
  const waitingTasks = new Set<string>()
  const applying = new Set<string>()
  const again = new Set<string>()
  const scope = yield* Effect.scope
  const retries = new Map<string, number>()
  const firstFailedAt = new Map<string, Map<string, number>>()
  const retrying = new Set<string>()
  const answered = new Set<string>()
  const placeOf = (taskId: string) =>
    Effect.gen(function* () {
      const place = yield* readTaskSpaceId({ taskId })
      if (place === undefined) return undefined
      const space = yield* readSpaceIdentity(database, place.spaceId)
      if (space === undefined) return undefined
      return { spaceId: place.spaceId, owner: spaceOwnerPrincipalOf(space) }
    })
  const commandOf = (
    entry: JournalEntry,
    taskId: string,
    place: NonNullable<Effect.Success<ReturnType<typeof placeOf>>>,
  ) =>
    Option.map(
      decodeAddressed(entry.value),
      (value): AddressedCommand => ({
        entry,
        taskId,
        spaceId: place.spaceId,
        spaceOwner: place.owner,
        commandId: value.commandId,
        kind: value.kind,
        sentBy: value.sentBy,
        saw: value.saw,
        payload: value.payload,
      }),
    )
  const retryLater = (taskId: string, slow = false): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (retrying.has(taskId)) return
      retrying.add(taskId)
      const tries = retries.get(taskId) ?? 0
      retries.set(taskId, tries + 1)
      yield* Effect.sleep(slow ? CLAIM_RETRY_SLOW : retryAfter(tries)).pipe(
        Effect.andThen(
          Effect.sync(() => {
            retrying.delete(taskId)
          }),
        ),
        Effect.andThen(applyFor(taskId)),
        Effect.forkIn(scope),
      )
    })
  const applyFor = (taskId: string): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (applying.has(taskId)) {
        again.add(taskId)
        return Effect.void
      }
      applying.add(taskId)
      return applyOnce(taskId).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            applying.delete(taskId)
          }),
        ),
        Effect.andThen(
          Effect.suspend(() =>
            again.delete(taskId) ? applyFor(taskId) : Effect.void,
          ),
        ),
      )
    })
  const applyOnce = (taskId: string): Effect.Effect<void> =>
    Effect.gen(function* () {
      const place = yield* placeOf(taskId)
      if (place === undefined) return
      const { addressed, applied } = yield* commandEntries({
        spaceId: place.spaceId,
        taskId,
      })
      const waiting = addressed.flatMap((entry) =>
        Option.match(commandOf(entry, taskId, place), {
          onNone: () => [],
          onSome: (command) =>
            applied.has(command.commandId) ? [] : [command],
        }),
      )
      if (waiting.length === 0) {
        waitingTasks.delete(taskId)
        retries.delete(taskId)
        firstFailedAt.delete(taskId)
        yield* noteClaimFailing(database, taskId, undefined)
        return
      }
      const failedSince = firstFailedAt.get(taskId) ?? new Map<string, number>()
      firstFailedAt.set(taskId, failedSince)
      for (const commandId of failedSince.keys())
        if (!waiting.some((command) => command.commandId === commandId))
          failedSince.delete(commandId)
      waitingTasks.add(taskId)
      const task = yield* queries.getTask(taskId)
      if (Option.isNone(task)) return
      const held = yield* holders
        .claim({ owner: place.owner, taskId })
        .pipe(Effect.result)
      if (Result.isFailure(held)) {
        const here = (yield* local.current()).computerId
        if (held.failure.code !== "held_elsewhere") {
          if (
            waiting.some(
              (command) =>
                command.sentBy === "person" &&
                command.entry.writtenBy.computer.computerId === here,
            )
          ) {
            const holder = Option.getOrUndefined(
              yield* holders
                .holder({ owner: place.owner, taskId })
                .pipe(Effect.orElseSucceed(() => Option.none())),
            )?.computer
            yield* noteClaimFailing(database, taskId, {
              since: yield* Clock.currentTimeMillis,
              holder: holder === here ? undefined : holder,
              unreached: held.failure.unreached === true,
            })
          }
          const tries = retries.get(taskId) ?? 0
          if (tries === CLAIM_RETRIES)
            yield* Effect.logWarning(
              "This computer could not take a Task to apply the commands addressed to it, so it now tries every 5 minutes, and at once when it is level with its lead again or the Task's holder changes; the person is told that the commands wait.",
              {
                code: "addressed_claim_given_up",
                taskId,
                reason: held.failure.code,
                message: held.failure.message,
              },
            )
          yield* retryLater(taskId, tries >= CLAIM_RETRIES)
          return
        }
        yield* noteClaimFailing(database, taskId, undefined)
        if (
          waiting.some(
            (command) => command.entry.writtenBy.computer.computerId === here,
          )
        )
          yield* signalAddressed(database, "waiting", taskId)
        return
      }
      yield* noteClaimFailing(database, taskId, undefined)
      const recordApplied = (
        command: AddressedCommand,
        result: Parameters<typeof validApplied>[0]["result"],
      ) =>
        Effect.gen(function* () {
          const checked = yield* validApplied({
            kind: command.kind,
            result,
          }).pipe(Effect.result)
          yield* commitTaskEntry({
            journal,
            place: { owner: place.owner, spaceId: place.spaceId },
            taskId,
            author: {
              kind: "runtime",
              personId: task.value.identity.personId,
            },
            kind: taskCommandAppliedKind,
            value: {
              commandId: command.commandId,
              addressedEntryId: command.entry.entryId,
              kind: command.kind,
              result: Result.isSuccess(checked)
                ? result
                : refusedResultOf(
                    command.kind,
                    "This computer applied it, but its answer did not have the form this command's answer takes.",
                  ),
            },
            content: [],
            idempotencyKey: [command.commandId, "applied"],
          })
          failedSince.delete(command.commandId)
          yield* Effect.logInfo(
            "This computer applied a command addressed to a Task it holds.",
            {
              code: "addressed_command_applied",
              taskId,
              commandId: command.commandId,
              kind: command.kind,
            },
          )
        })
      const now = yield* Clock.currentTimeMillis
      const senderOf = (command: AddressedCommand) =>
        isRelayedTurn(command)
          ? JSON.stringify([
              command.entry.writtenBy.computer.computerId,
              command.sentBy,
              relayedPersonOf(command) ?? null,
              "turn",
            ])
          : command.commandId
      const locked = <A, E, R>(
        command: AddressedCommand,
        body: Effect.Effect<A, E, R>,
      ) =>
        withAddressedTaskLock(
          database,
          taskId,
          Effect.gen(function* () {
            const decided = yield* appliedCommandEntry({
              spaceId: place.spaceId,
              taskId,
              commandId: command.commandId,
            })
            if (decided !== undefined) return Option.none<A>()
            return Option.some(yield* body)
          }),
        )
      const applyLocked = (command: AddressedCommand) =>
        locked(
          command,
          Effect.gen(function* () {
            const tried = yield* receiver
              .applyAddressed(command)
              .pipe(Effect.result)
            if (Result.isSuccess(tried))
              yield* recordApplied(command, tried.success)
            return tried
          }),
        )
      const refuseLocked = (command: AddressedCommand, message: string) =>
        locked(
          command,
          recordApplied(command, refusedResultOf(command.kind, message)),
        )
      const stopped = yield* Effect.gen(function* () {
        let left = false
        const refusedByStop = new Set<string>()
        const heldByStop = new Set<string>()
        for (const stop of waiting.filter(isPersonsStop)) {
          const seen = new Set(stop.saw?.turns ?? [])
          const tried = yield* applyLocked(stop)
          if (Option.isSome(tried) && Result.isFailure(tried.value)) {
            left = true
            const since = failedSince.get(stop.commandId) ?? now
            failedSince.set(stop.commandId, since)
            if (now - since < TURN_RETRY_MS) {
              for (const turn of seen) heldByStop.add(turn)
              continue
            }
          }
          for (const earlier of waiting)
            if (
              seen.has(earlier.commandId) &&
              isPersonsOwnTurn(earlier) &&
              relayedPersonOf(earlier) === relayedPersonOf(stop) &&
              !refusedByStop.has(earlier.commandId)
            ) {
              refusedByStop.add(earlier.commandId)
              yield* refuseLocked(earlier, STOPPED_BEFORE_TAKEN)
            }
        }
        const heldBack = new Set<string>()
        for (const command of waiting) {
          if (isPersonsStop(command) || refusedByStop.has(command.commandId))
            continue
          if (heldByStop.has(command.commandId)) continue
          const sender = senderOf(command)
          if (heldBack.has(sender)) {
            left = true
            continue
          }
          const tried = yield* applyLocked(command)
          if (Option.isNone(tried) || Result.isSuccess(tried.value)) continue
          const since = failedSince.get(command.commandId) ?? now
          failedSince.set(command.commandId, since)
          const failing = now - since
          if (
            isRelayedTurn(command) &&
            command.sentBy === "person" &&
            failing >= TURN_RETRY_MS
          ) {
            yield* refuseLocked(
              command,
              `This computer could not take it for ${TURN_RETRY_MS / 1_000} s: ${tried.value.failure.message}`,
            )
            continue
          }
          left = true
          if (failing < TURN_RETRY_MS) heldBack.add(sender)
        }
        return left
      })
      if (stopped) {
        yield* Effect.logInfo(
          "A command addressed to a Task this computer holds cannot be applied yet; it is tried again shortly.",
          { code: "addressed_command_waits", taskId },
        )
        yield* retryLater(taskId)
        return
      }
      waitingTasks.delete(taskId)
      retries.delete(taskId)
      firstFailedAt.delete(taskId)
    }).pipe(
      Effect.provide(services),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "A command addressed to a Task could not be applied yet; it is tried again shortly.",
              { taskId, cause },
            ).pipe(Effect.andThen(retryLater(taskId))),
      ),
    )
  const answerHere = (taskId: string) =>
    Effect.gen(function* () {
      const place = yield* placeOf(taskId)
      if (place === undefined) return
      const here = (yield* local.current()).computerId
      const { addressed, applied } = yield* commandEntries({
        spaceId: place.spaceId,
        taskId,
      })
      for (const entry of addressed) {
        if (entry.writtenBy.computer.computerId !== here) continue
        const command = commandOf(entry, taskId, place)
        if (Option.isNone(command)) continue
        const decided = applied.get(command.value.commandId)
        if (decided === undefined || answered.has(command.value.commandId))
          continue
        answered.add(command.value.commandId)
        yield* receiver.afterApplied(command.value, decided.result)
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "What a Task's holder decided for a command asked on this computer could not be shown here.",
              { taskId, cause },
            ),
      ),
    )
  yield* PubSub.take(arrived).pipe(
    Effect.flatMap((taskId) => applyFor(taskId).pipe(Effect.forkIn(scope))),
    Effect.forever,
    Effect.forkScoped,
  )
  yield* PubSub.take(levelled).pipe(
    Effect.flatMap(() =>
      Effect.forEach(
        [...waitingTasks],
        (taskId) => {
          retries.delete(taskId)
          return applyFor(taskId).pipe(Effect.forkIn(scope))
        },
        { discard: true },
      ),
    ),
    Effect.forever,
    Effect.forkScoped,
  )
  yield* PubSub.take(appliedHere).pipe(
    Effect.flatMap(answerHere),
    Effect.forever,
    Effect.forkScoped,
  )
  yield* PubSub.take(claimed).pipe(
    Effect.flatMap((taskId) =>
      waitingTasks.has(taskId)
        ? applyFor(taskId).pipe(Effect.forkIn(scope))
        : Effect.void,
    ),
    Effect.forever,
    Effect.forkScoped,
  )
  const addressedVersions = taskCommandAddressedKind.recordSchemaVersions
  yield* database.db
    .select({ taskId: outerRecords.recordRef })
    .from(outerRecords)
    .where(
      and(
        eq(outerRecords.recordFamily, "conversation"),
        inArray(outerRecords.recordSchemaVersion, [
          ...addressedVersions,
          ...taskCommandAppliedKind.recordSchemaVersions,
        ]),
        recordTakesEffect,
      ),
    )
    .groupBy(outerRecords.recordRef)
    .having(
      sql`sum(case when ${inArray(outerRecords.recordSchemaVersion, addressedVersions)} then 1 else -1 end) > 0`,
    )
    .all()
    .pipe(
      Effect.flatMap((rows) =>
        Effect.forEach(rows, (row) => applyFor(row.taskId), {
          concurrency: 8,
          discard: true,
        }),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "The commands addressed to Tasks before this computer started could not be read; each is applied at its Task's next change.",
              { cause },
            ),
      ),
      afterGatewayStarted,
      Effect.forkScoped,
    )
})
