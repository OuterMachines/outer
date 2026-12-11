import { COMMAND_OUTBOX_WAITS_FOR_AN_UPDATE } from "#outer/journal/command-outbox"
import type { TaskAway, TaskView } from "@outer/gate/contracts/task"
import {
  MEMBER_TURN_COMMAND,
  TASK_COMMAND_RELAY,
} from "@outer/gate/contracts/journal-command-kinds"
import { and, desc, eq, inArray, isNotNull, or } from "drizzle-orm"
import { Clock, Context, Effect, Option, Schema } from "effect"
import { leadComputerFor } from "#outer/lead/lead-level"
import {
  claimFailingOf,
  declaredEndWaitsUntil,
  refusedEndOf,
} from "#outer/task/core/addressed-command-kinds"
import { outerCommandOutbox } from "#outer/database/command-outbox-schema"
import { ComputerAsk } from "#outer/execution-host/computer-ask"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { PlacesChannels } from "#outer/execution-host/places-channel"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { computerReadiness } from "#outer/fleet/computer-readiness"
import {
  type PeerProtocolGap,
  peerProtocolGap,
} from "#outer/fleet/peer-protocol"
import {
  newerComputerHeadline,
  newerComputerStatement,
  newerPlaceStatement,
  newerPlaceWaitStatement,
  olderComputerHeadline,
  olderComputerStatement,
  olderPlaceStatement,
  olderPlaceWaitStatement,
  startingComputerHeadline,
  startingComputerStatement,
  startingPlaceStatement,
  startingPlaceWaitStatement,
  unreachedComputerHeadline,
  unreachedComputerMessage,
  unreachedComputerStatement,
  unreachedPlaceStatement,
  unreachedPlaceWaitStatement,
  updatingComputerHeadline,
  updatingComputerStatement,
  updatingOlderComputerStatement,
  updatingOlderPlaceStatement,
  updatingOlderPlaceWaitStatement,
  updatingPlaceStatement,
  updatingPlaceWaitStatement,
} from "#outer/computers/computer-wording"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { SpaceRepository } from "#outer/spaces/space-repository"
import {
  anyMemberAccessRevoked,
  memberAccessRevokedOf,
} from "#outer/spaces/member-refusal"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { accountSpaceIdOf } from "@outer/gate/contracts/space-rules"
import { accessRevokedSentence } from "#outer/journal/refusal-wording"
import { awayGivenUp } from "#outer/task/core/away-stop"
import { latestOwnAttempt } from "#outer/task/core/progress"

const CLAIM_FAILING_TOLD_MS = 10_000

const ENDED_TASK_STATUSES = new Set<TaskView["status"]>([
  "settled",
  "failed",
  "canceled",
])

const LIVE_ATTEMPT_STATUSES = new Set<TaskView["attempts"][number]["status"]>([
  "planned",
  "queued",
  "running",
])

const heldAwayStatement = (computer: string) =>
  `${computer} is away: this Task is held there, and it goes on once ${computer} is back.`

const protocolGapWith = (computerId: string) =>
  Effect.serviceOption(SqliteGatewayDatabase).pipe(
    Effect.map(
      Option.match({
        onNone: (): PeerProtocolGap => "none",
        onSome: (database) => peerProtocolGap(database, computerId),
      }),
    ),
  )

const HOLDER_WORDING = {
  older: olderComputerStatement,
  newer: newerComputerStatement,
  updating: updatingComputerStatement,
  updatingOlder: updatingOlderComputerStatement,
  starting: startingComputerStatement,
  unreached: unreachedComputerStatement,
}

const PLACE_WORDING = {
  older: olderPlaceStatement,
  newer: newerPlaceStatement,
  updating: updatingPlaceStatement,
  updatingOlder: updatingOlderPlaceStatement,
  starting: startingPlaceStatement,
  unreached: unreachedPlaceStatement,
}

const PLACE_WAIT_WORDING = {
  older: olderPlaceWaitStatement,
  newer: newerPlaceWaitStatement,
  updating: updatingPlaceWaitStatement,
  updatingOlder: updatingOlderPlaceWaitStatement,
  starting: startingPlaceWaitStatement,
  unreached: unreachedPlaceWaitStatement,
}

type AwayWording = typeof HOLDER_WORDING

const notReadyAway = (
  computerId: string,
  computer: string,
  wording: AwayWording,
) =>
  Effect.gen(function* () {
    const gap = yield* protocolGapWith(computerId)
    const older = gap === "paired-older"
    const readiness = yield* computerReadiness({ computerId, name: computer })
    if (older && Option.isNone(readiness))
      return Option.some<TaskAway>({
        computer,
        statement: wording.older(computer),
        headline: olderComputerHeadline(computer),
      })
    if (gap === "paired-newer" && Option.isNone(readiness))
      return Option.some<TaskAway>({
        computer,
        statement: wording.newer(computer),
        headline: newerComputerHeadline(),
      })
    return Option.flatMap(readiness, (ready): Option.Option<TaskAway> => {
      if (ready.state === "updating")
        return Option.some({
          computer,
          statement: older
            ? wording.updatingOlder(computer)
            : wording.updating(computer),
          headline: updatingComputerHeadline(computer),
          readiness: "updating",
        })
      if (ready.state === "starting")
        return Option.some({
          computer,
          statement: wording.starting(computer),
          headline: startingComputerHeadline(computer),
          readiness: "starting",
        })
      return Option.none()
    })
  })

const liveAttemptHost = (task: TaskView) => {
  const latest = task.attempts.at(-1)
  if (latest === undefined || !LIVE_ATTEMPT_STATUSES.has(latest.status))
    return undefined
  if (latest.place !== undefined) {
    const computerId =
      latest.placeHost?.computerId ?? latest.place.host?.computerId
    return computerId === undefined ? undefined : { computerId, calls: true }
  }
  if (latest.waiting?.reason !== "host") return undefined
  const listed = new Set(
    (task.place?.list ?? []).map((entry) => entry.host?.computerId),
  )
  const computerId = listed.size === 1 ? [...listed][0] : undefined
  return computerId === undefined ? undefined : { computerId, calls: false }
}

const revokedAway = (
  task: TaskView,
  pairs: ReadonlyArray<{
    readonly peer: { readonly computerId: string; readonly displayName: string }
  }>,
) =>
  Effect.gen(function* () {
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const spaceRepository = yield* Effect.serviceOption(SpaceRepository)
    if (
      Option.isNone(database) ||
      Option.isNone(spaceRepository) ||
      !anyMemberAccessRevoked(database.value)
    )
      return Option.none<TaskAway>()
    const owner = yield* spaceRepository.value.loadSpaceOwner(
      task.spaceRef.spaceId,
    )
    if (owner.kind !== "context_identity") return Option.none<TaskAway>()
    const mark = memberAccessRevokedOf(database.value, owner.contextIdentityId)
    if (mark === undefined) return Option.none<TaskAway>()
    const rules = yield* Effect.serviceOption(SpaceRulesStore)
    const ownerName = Option.isNone(rules)
      ? undefined
      : yield* rules.value
          .current(
            accountSpaceIdOf({ contextIdentityId: owner.contextIdentityId }),
          )
          .pipe(
            Effect.map((view) => view.file.person?.name ?? undefined),
            Effect.orElseSucceed(() => undefined),
          )
    return Option.some<TaskAway>({
      computer:
        pairs.find((pair) => pair.peer.computerId === mark.computerId)?.peer
          .displayName ?? mark.computerId,
      statement: accessRevokedSentence(ownerName),
      headline: "Access turned off",
    })
  }).pipe(Effect.orElseSucceed(() => Option.none<TaskAway>()))

export const awayHolderOf = (task: TaskView) =>
  Effect.gen(function* () {
    if (ENDED_TASK_STATUSES.has(task.status)) return Option.none<TaskAway>()
    const services = Option.all({
      computers: yield* Effect.serviceOption(ComputerAsk),
      availability: yield* Effect.serviceOption(ComputerAvailability),
      pairings: yield* Effect.serviceOption(OuterComputerPairingRepository),
    })
    if (Option.isNone(services)) return Option.none<TaskAway>()
    const { computers, availability, pairings } = services.value
    const pairs = yield* pairings.listPairedComputers({
      personId: task.identity.personId,
    })
    const pairFor = (computerId: string) =>
      pairs.find(
        (pair) =>
          pair.peer.computerId === computerId &&
          pair.status === "active" &&
          pair.revokedAt === null,
      ) ?? pairs.findLast((pair) => pair.peer.computerId === computerId)
    const latest = latestOwnAttempt(task)
    if (latest !== undefined && awayGivenUp(latest)) {
      const ranOn =
        latest.placeHost?.computerId ?? latest.place?.host?.computerId
      const named =
        ranOn === undefined ? undefined : pairFor(ranOn)?.peer.displayName
      return Option.some({
        computer: named ?? "Its computer",
        statement: `This turn waits for ${named ?? "the computer it ran on"}, which held it when it went away, and goes on when that computer is back. Send this Task a message to start it again sooner.`,
      })
    }
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const nameOf = (computerId: string) => pairFor(computerId)?.peer.displayName
    const endWaitsUntil = Option.isSome(database)
      ? declaredEndWaitsUntil(database.value, task.taskId)
      : undefined
    if (endWaitsUntil !== undefined) {
      const leadId = yield* leadComputerFor(task.spaceRef.spaceId)
      const lead = leadId === undefined ? undefined : nameOf(leadId)
      const minutes = Math.max(
        1,
        Math.ceil((endWaitsUntil - (yield* Clock.currentTimeMillis)) / 60_000),
      )
      return Option.some<TaskAway>({
        computer: lead ?? "Its lead",
        statement: `The Space no longer declares this Task, so it ends once this computer is level with ${lead ?? "its lead"} and holds the Space's newest rules, in ${minutes === 1 ? "a minute" : `${minutes} minutes`} at most.`,
      })
    }
    const failing = Option.isSome(database)
      ? claimFailingOf(database.value, task.taskId)
      : undefined
    if (
      failing !== undefined &&
      (yield* Clock.currentTimeMillis) - failing.since >= CLAIM_FAILING_TOLD_MS
    ) {
      const holderName =
        failing.holder === undefined ? undefined : nameOf(failing.holder)
      const holder =
        failing.holder === undefined
          ? undefined
          : (holderName ?? "the computer that holds it")
      const leadId = yield* leadComputerFor(task.spaceRef.spaceId)
      const lead =
        (leadId === undefined ? undefined : nameOf(leadId)) ?? "its lead"
      const from = holder === undefined ? "" : ` from ${holder}`
      return Option.some<TaskAway>({
        computer: failing.unreached
          ? lead === "its lead"
            ? "Its lead"
            : lead
          : (holder ?? "This computer"),
        statement: failing.unreached
          ? `What you sent waits on this computer: it cannot reach ${lead}, so it cannot take this Task over${from} yet. It goes on once it reaches ${lead} again; sending it again does not help.`
          : `What you sent waits on this computer: it could not take this Task over${from}. It tries again every few minutes, and at once when it reconnects to ${lead} or the Task moves to another computer. Sending it again here does not help${holderName === undefined ? "." : `; sending it on ${holderName}, which holds the Task, does.`}`,
      })
    }
    const revoked = yield* revokedAway(task, pairs)
    if (Option.isSome(revoked)) return revoked
    if (pairs.length === 0) return Option.none<TaskAway>()
    const feed = yield* Effect.serviceOption(PlacesChannels)
    const heardFrom = (computerId: string) =>
      Effect.gen(function* () {
        if (Option.isSome(feed) && (yield* feed.value.heard(computerId)))
          return { silent: false, unreached: false }
        return yield* Effect.all({
          silent: availability
            .reachable([computerId])
            .pipe(Effect.map((reachable) => !reachable.has(computerId))),
          unreached: availability
            .unreachedAmong([computerId])
            .pipe(Effect.map((unreached) => unreached.has(computerId))),
        })
      })
    const holder = yield* computers.elsewhere(task.taskId)
    if (Option.isNone(holder)) {
      const here = yield* availability.here
      const host = liveAttemptHost(task)
      const runner =
        host === undefined || host.computerId === here
          ? undefined
          : pairs.find(
              (pair) =>
                pair.peer.computerId === host.computerId &&
                pair.status === "active" &&
                pair.revokedAt === null,
            )
      if (host !== undefined && runner !== undefined) {
        const wording = host.calls ? PLACE_WORDING : PLACE_WAIT_WORDING
        const marked = (away: TaskAway): TaskAway =>
          host.calls ? { ...away, place: true } : away
        yield* availability.attend(task.taskId, runner.peer.computerId)
        const notReady = yield* notReadyAway(
          runner.peer.computerId,
          runner.peer.displayName,
          wording,
        )
        if (Option.isSome(notReady)) return Option.map(notReady, marked)
        const heard = yield* heardFrom(runner.peer.computerId)
        if (heard.silent || heard.unreached)
          return Option.some(
            marked({
              computer: runner.peer.displayName,
              statement: wording.unreached(runner.peer.displayName),
              headline: unreachedComputerHeadline(runner.peer.displayName),
              readiness: "unreachable",
            }),
          )
      }
      const asked = yield* computers.askWaitsOn(task)
      if (Option.isNone(asked)) return Option.none<TaskAway>()
      const paired = pairFor(asked.value)
      if (paired === undefined) return Option.none<TaskAway>()
      yield* availability.attend(task.taskId, asked.value)
      const computer = paired.peer.displayName
      const notReady = yield* notReadyAway(
        asked.value,
        computer,
        HOLDER_WORDING,
      )
      if (Option.isSome(notReady)) return notReady
      const heard = yield* heardFrom(asked.value)
      if (!heard.silent && !heard.unreached) return Option.none<TaskAway>()
      return Option.some({
        computer,
        statement: `${computer} is away: it holds this Task's tree, so what this Task asked waits for it, and goes on once ${computer} is back.`,
        headline: unreachedComputerHeadline(computer),
        readiness: "unreachable",
      })
    }
    const paired = pairFor(holder.value)
    if (paired === undefined) return Option.none<TaskAway>()
    const computer = paired.peer.displayName
    if (paired.status !== "active" || paired.revokedAt !== null)
      return Option.some({
        computer,
        statement: `${computer} was removed from your computers while it held this Task, so this computer cannot reach it and it does not go on here.`,
      })
    yield* availability.attend(task.taskId, holder.value)
    const notReady = yield* notReadyAway(holder.value, computer, HOLDER_WORDING)
    if (Option.isSome(notReady)) return notReady
    const heard = yield* heardFrom(holder.value)
    if (heard.silent)
      return Option.some({
        computer,
        statement: heldAwayStatement(computer),
        headline: unreachedComputerHeadline(computer),
        readiness: "unreachable",
      })
    return heard.unreached
      ? Option.some({
          computer,
          statement: HOLDER_WORDING.unreached(computer),
          headline: unreachedComputerHeadline(computer),
          readiness: "unreachable",
        })
      : Option.none<TaskAway>()
  })

const CONTROL_VERBS = {
  "task.settle": "Settle",
  "task.stop": "Stop",
  "task.cancel": "Cancel",
} as const

const decodeQueuedControl = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      command: Schema.Struct({
        kind: Schema.Literals(["task.settle", "task.stop", "task.cancel"]),
      }),
    }),
  ),
)

const queuedControlOf = (taskId: string) =>
  Effect.gen(function* () {
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    if (Option.isNone(database)) return Option.none<string>()
    const rows = yield* database.value.db
      .select({ payloadJson: outerCommandOutbox.payloadJson })
      .from(outerCommandOutbox)
      .where(
        and(
          eq(outerCommandOutbox.kind, TASK_COMMAND_RELAY),
          eq(outerCommandOutbox.target, taskId),
        ),
      )
      .orderBy(desc(outerCommandOutbox.createdAt))
      .all()
    return Option.firstSomeOf(
      rows.map((row) =>
        Option.map(
          decodeQueuedControl(row.payloadJson),
          (queued): string => CONTROL_VERBS[queued.command.kind],
        ),
      ),
    )
  }).pipe(Effect.orElseSucceed(() => Option.none<string>()))

const decodeMemberTurnTarget = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      turn: Schema.Struct({
        to: Schema.Struct({
          kind: Schema.Literal("task"),
          taskId: Schema.String,
        }),
      }),
    }),
  ),
)

type ParkedReasons = ReadonlyMap<string, ReadonlyArray<string>>

const ParkedCommandsRead = Context.Reference<Option.Option<ParkedReasons>>(
  "@outer/distro/ParkedCommandsRead",
  { defaultValue: () => Option.none() },
)

const parkedReasonsOf = (taskIds: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const reasons = new Map<string, Array<string>>()
    if (Option.isNone(database) || taskIds.length === 0)
      return reasons satisfies ParkedReasons
    const wanted = new Set(taskIds)
    const rows = yield* database.value.db
      .select({
        lastError: outerCommandOutbox.lastError,
        kind: outerCommandOutbox.kind,
        sourceTaskId: outerCommandOutbox.sourceTaskId,
        target: outerCommandOutbox.target,
        payloadJson: outerCommandOutbox.payloadJson,
      })
      .from(outerCommandOutbox)
      .where(
        and(
          or(
            inArray(outerCommandOutbox.sourceTaskId, taskIds),
            inArray(outerCommandOutbox.target, taskIds),
            eq(outerCommandOutbox.kind, MEMBER_TURN_COMMAND),
          ),
          eq(
            outerCommandOutbox.nextAttemptAt,
            COMMAND_OUTBOX_WAITS_FOR_AN_UPDATE,
          ),
          isNotNull(outerCommandOutbox.lastError),
        ),
      )
      .orderBy(desc(outerCommandOutbox.createdAt))
      .all()
    for (const row of rows) {
      if (row.lastError === null) continue
      const tasks =
        row.kind === MEMBER_TURN_COMMAND
          ? Option.match(decodeMemberTurnTarget(row.payloadJson), {
              onNone: () => [],
              onSome: (turn) => [turn.turn.to.taskId],
            })
          : [row.sourceTaskId, row.target]
      for (const taskId of new Set(tasks))
        if (taskId !== null && wanted.has(taskId))
          reasons.set(taskId, [...(reasons.get(taskId) ?? []), row.lastError])
    }
    return reasons satisfies ParkedReasons
  })

export const withParkedCommandsReadFor =
  (taskIds: ReadonlyArray<string>) =>
  <A, E, R>(read: Effect.Effect<A, E, R>) =>
    parkedReasonsOf(taskIds).pipe(
      Effect.orElseSucceed((): ParkedReasons => new Map()),
      Effect.flatMap((reasons) =>
        read.pipe(
          Effect.provideService(ParkedCommandsRead, Option.some(reasons)),
        ),
      ),
    )

export const withParkedCommands = (task: TaskView) =>
  Effect.gen(function* () {
    const known = yield* ParkedCommandsRead
    const reasons = Option.isSome(known)
      ? known.value
      : yield* parkedReasonsOf([task.taskId])
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const refusedEnd =
      Option.isSome(database) && !ENDED_TASK_STATUSES.has(task.status)
        ? refusedEndOf(database.value, task.taskId)
        : undefined
    const parked = [
      ...(reasons.get(task.taskId) ?? []),
      ...(refusedEnd === undefined ? [] : [refusedEnd]),
    ]
    if (parked.length === 0) return task
    return {
      ...task,
      waitingReasons: [...new Set([...parked, ...(task.waitingReasons ?? [])])],
    }
  }).pipe(Effect.orElseSucceed(() => task))

const awaitingControl = (away: TaskAway, verb: string): TaskAway => ({
  ...away,
  statement:
    away.readiness === "unreachable"
      ? `${unreachedComputerMessage(away.computer)} Your ${verb} waits for it and takes effect once it's back.`
      : `Your ${verb} waits for ${away.computer}. ${away.statement}`,
  headline: `${verb} waits for ${away.computer}`,
})

const placeAway = (away: TaskAway) => away.place === true

export const withAwayHolder = (task: TaskView) =>
  awayHolderOf(task).pipe(
    Effect.flatMap((found) =>
      Option.isNone(found)
        ? Effect.succeed(found)
        : placeAway(found.value)
          ? Effect.succeed(found)
          : Effect.map(queuedControlOf(task.taskId), (verb) =>
              Option.some(
                Option.match(verb, {
                  onNone: () => found.value,
                  onSome: (queued) => awaitingControl(found.value, queued),
                }),
              ),
            ),
    ),
    Effect.map((found): TaskView => {
      if (Option.isNone(found)) return task
      const away = found.value
      if (placeAway(away)) return { ...task, away }
      const latest = task.attempts.at(-1)
      return {
        ...task,
        away,
        waitingReasons: [
          away.statement,
          ...(task.waitingReasons ?? []).filter(
            (reason) => reason !== away.statement,
          ),
        ],
        attempts: task.attempts.map((attempt) =>
          attempt === latest &&
          LIVE_ATTEMPT_STATUSES.has(attempt.status) &&
          attempt.waiting === undefined
            ? {
                ...attempt,
                waiting: { reason: "host" as const, statement: away.statement },
              }
            : attempt,
        ),
      }
    }),
  )
