import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import {
  RUNTIME_EVENT_SPACE_STARTUP,
  type SpaceStartupStatus,
} from "@outer/gate/contracts/runtime-rpc"
import {
  ProviderCredentialCatalog,
  type ProviderCredentialCatalogApi,
} from "#outer/credentials/provider-credential-catalog"
import { createRuntimeEvent } from "#outer/runtime/events"
import { taskExecutorDeclares } from "@outer/gate/contracts/task-execution"
import { SpaceFolderSpaceIdSchema } from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  Cause,
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  PubSub,
  Queue,
  Schema,
  Stream,
} from "effect"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import {
  executionAttempts,
  executionInputs,
} from "#outer/execution-core/schema"
import { TaskPlacePreparation } from "#outer/place/preparation"
import {
  nextTurnRunsHere,
  seatedElsewhere,
} from "#outer/execution-host/warm-seat"
import {
  HostSourceEvents,
  SPACE_STARTED_SOURCE,
} from "#outer/ingress/host-sources"
import {
  folderServices,
  newestFoldersHere,
} from "#outer/task/invocation/newest-folders-here"
import { openMemberAccessChanges } from "#outer/spaces/space-member-access"
import { spaceStanding } from "#outer/spaces/space-standing"
import type { DeclaredRoot } from "#outer/spaces/declared-root"
import { defaultRootFor } from "#outer/spaces/default-root"
import { SpaceConverge } from "#outer/spaces/space-converge-service"
import { openFolderHeadHub } from "#outer/folders/folder-head-changes"
import { LeadConnections } from "#outer/lead/lead-connections"
import { spaceStillArriving } from "#outer/spaces/space-syncing"
import { TaskQueryService } from "#outer/task/queries/service"
import { OuterUsersRepository } from "#outer/users/repository"
import { openUserSetupChangeHub } from "#outer/users/user-setup-journal"
import { UserSetupRepository } from "#outer/users/user-setup-repository"
import { and, eq, isNull, notInArray, or } from "drizzle-orm"

type SpaceStartupBlockReason =
  | "setup"
  | "model_account"
  | "default_root"
  | "syncing"

const WAITING_ON_ROOTS: ReadonlySet<SpaceStartupBlockReason> = new Set([
  "default_root",
  "syncing",
])

type SpaceVisit = {
  readonly personId: string
  readonly spaceId: string
}

type SpaceStartupState =
  | {
      readonly state: "blocked"
      readonly personId: string
      readonly reason: SpaceStartupBlockReason
      readonly accountPersonId?: string
    }
  | { readonly state: "starting" }
  | { readonly state: "ready"; readonly people: Set<string> }

type SpaceStartupRequest = SpaceVisit & {
  readonly arrival: boolean
  readonly unanswered?: true
}

const rootOrWait = (
  visit: SpaceVisit,
  credentials: ProviderCredentialCatalogApi,
) =>
  Effect.gen(function* () {
    const setup = yield* (yield* UserSetupRepository).get(visit.personId)
    if (setup.status === "pending") return { reason: "setup" as const }
    const selection = { spaceId: visit.spaceId, viewer: visit.personId }
    let root = yield* defaultRootFor(selection)
    if (Option.isNone(root)) {
      yield* (yield* SpaceConverge).converge(visit.spaceId)
      root = yield* defaultRootFor(selection)
    }
    if (Option.isNone(root))
      return {
        reason: (yield* spaceStillArriving(visit.spaceId))
          ? ("syncing" as const)
          : ("default_root" as const),
      }
    const accountPersonId = yield* credentials.connectionPerson({
      spaceId: root.value.identity.spaceId,
      actingPersonId: root.value.identity.personId,
    })
    const accounts = yield* (yield* OuterUsersRepository).listProviderAuth(
      accountPersonId,
    )
    return accounts.some((account) => account.connected)
      ? root.value
      : { reason: "model_account" as const, accountPersonId }
  })

export const conversationFolderBound = (spaceId: string, root: DeclaredRoot) =>
  Effect.gen(function* () {
    const services = yield* folderServices
    const queries = yield* Effect.serviceOption(TaskQueryService)
    if (
      Option.isNone(services) ||
      Option.isNone(queries) ||
      taskExecutorDeclares(root.executor).runsWithoutModel
    )
      return
    const owner = yield* queries.value.getTaskOwnerBinding(root.taskId)
    if (!owner) return
    const folders = services.value.folders
    const folderPath = yield* folders.spaceFolder(
      Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(spaceId),
    )
    if (folderPath !== null)
      yield* newestFoldersHere(services.value, {
        taskId: root.taskId,
        folder: folderPath,
      })
    yield* folders.bindSpaceFolder(owner.ownerPrincipal, root.taskId)
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning(
            "A Space's conversation folder could not be bound before its place was prepared; its first turn binds it.",
            {
              code: "conversation_folder_unbound",
              spaceId,
              taskId: root.taskId,
              cause: Cause.pretty(cause),
            },
          ),
    ),
  )

const preparedHere = (visit: SpaceVisit, root: DeclaredRoot) =>
  Effect.gen(function* () {
    const taskId = root.taskId
    const preparation = yield* Effect.serviceOption(TaskPlacePreparation)
    yield* conversationFolderBound(visit.spaceId, root)
    const place = Option.isNone(preparation)
      ? null
      : yield* preparation.value.ensure(taskId, "prewarm")
    yield* place === null
      ? Effect.logWarning(
          "A Space started with nothing prepared for its conversation; its first turn prepares what it needs.",
          { code: "space_startup_unprepared", spaceId: visit.spaceId, taskId },
        )
      : place.ready.pipe(
          Effect.andThen(
            Option.match(preparation, {
              onNone: () => Effect.void,
              onSome: (held) => held.openSessionAhead(taskId),
            }),
          ),
        )
  })

const prepared = (visit: SpaceVisit, root: DeclaredRoot) =>
  Effect.gen(function* () {
    const preparation = yield* Effect.serviceOption(TaskPlacePreparation)
    const turnsHere =
      Option.isNone(preparation) ||
      (yield* nextTurnRunsHere({
        taskId: root.taskId,
        spaceId: visit.spaceId,
      }))
    yield* turnsHere
      ? preparedHere(visit, root)
      : Effect.logInfo(
          "A Space started here prepares nothing for its conversation, because the conversation's next turn runs on another computer.",
          {
            code: "space_startup_seated_elsewhere",
            spaceId: visit.spaceId,
            taskId: root.taskId,
          },
        )
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning(
            "A Space started though its conversation's place could not be prepared; its first turn prepares what it needs.",
            {
              code: "space_startup_preparation_failed",
              spaceId: visit.spaceId,
              taskId: root.taskId,
              cause: Cause.pretty(cause),
            },
          ),
    ),
  )

const FAILED_ATTEMPT_OUTCOMES = [
  "failed",
  "could-not-start",
  "crashed",
] as const

const conversationTookATurn = (rootId: string) =>
  Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const taken = yield* db
      .select({ attemptId: executionAttempts.attemptId })
      .from(executionAttempts)
      .where(
        and(
          eq(executionAttempts.taskId, rootId),
          or(
            isNull(executionAttempts.outcome),
            notInArray(executionAttempts.outcome, [...FAILED_ATTEMPT_OUTCOMES]),
          ),
        ),
      )
      .limit(1)
      .get()
    if (taken !== undefined) return true
    const waiting = yield* db
      .select({ ref: executionInputs.ref })
      .from(executionInputs)
      .where(
        and(
          eq(executionInputs.taskId, rootId),
          eq(executionInputs.state, "queued"),
        ),
      )
      .limit(1)
      .get()
    return waiting !== undefined
  })

const knowsWhereTurnsRun = (spaceId: string, rootId: string) =>
  nextTurnRunsHere({ taskId: rootId, spaceId }).pipe(
    Effect.flatMap((here) =>
      here
        ? Effect.succeed(true)
        : seatedElsewhere(rootId).pipe(Effect.orElseSucceed(() => false)),
    ),
  )

const announced = (visit: SpaceVisit, rootId: string) =>
  Effect.gen(function* () {
    const startup = `${visit.spaceId}:${yield* Clock.currentTimeMillis}`
    const known = yield* knowsWhereTurnsRun(visit.spaceId, rootId)
    yield* withSqliteTransaction(
      (yield* HostSourceEvents).publish({
        source: SPACE_STARTED_SOURCE,
        personId: visit.personId,
        happening: startup,
        subject: visit.spaceId,
        payload: (known
          ? conversationTookATurn(rootId).pipe(Effect.map((taken) => !taken))
          : Effect.succeed(false)
        ).pipe(
          Effect.map((first) => ({
            spaceId: visit.spaceId,
            rootId,
            startup,
            first,
          })),
        ),
      }),
      yield* SqliteGatewayDatabase,
    )
  })

const makeSpaceStartup = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const credentials = yield* ProviderCredentialCatalog
  const states = new Map<string, SpaceStartupState>()
  const people = new Map<string, Set<string>>()
  const joins = new Map<
    string,
    Map<string, Exclude<SpaceStartupState, { state: "ready" }>>
  >()
  const eventBus = yield* GatewayEventBus
  const forgetPersonInSpace = (spaceId: string, personId: string) => {
    const watchers = people.get(spaceId)
    if (watchers !== undefined) {
      watchers.delete(personId)
      if (watchers.size === 0) people.delete(spaceId)
    }
    const pendingJoins = joins.get(spaceId)
    if (pendingJoins !== undefined) {
      pendingJoins.delete(personId)
      if (pendingJoins.size === 0) joins.delete(spaceId)
    }
    const current = states.get(spaceId)
    if (current?.state === "ready") {
      current.people.delete(personId)
    }
  }
  const status = (
    spaceId: string,
    personId: string,
  ): SpaceStartupStatus | undefined => {
    const current = states.get(spaceId)
    const personal =
      current?.state === "ready" && !current.people.has(personId)
        ? (joins.get(spaceId)?.get(personId) ?? current)
        : current
    return personal?.state === "blocked"
      ? { state: "blocked", reason: personal.reason }
      : personal === undefined
        ? undefined
        : { state: personal.state }
  }
  const publish = (visit: SpaceVisit, startup: SpaceStartupStatus) =>
    eventBus.publishTransient === undefined
      ? Effect.void
      : eventBus
          .publishTransient(
            createRuntimeEvent({
              ...visit,
              type: RUNTIME_EVENT_SPACE_STARTUP,
              source: "space-startup",
              properties: { spaceId: visit.spaceId, ...startup },
            }),
          )
          .pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning(
                    "A Space startup state could not be published.",
                    { spaceId: visit.spaceId, cause },
                  ),
            ),
          )
  const changed = (spaceId: string, next: SpaceStartupState | undefined) =>
    Effect.gen(function* () {
      const before = states.get(spaceId)
      if (next === undefined) states.delete(spaceId)
      else states.set(spaceId, next)
      if (
        next === undefined ||
        (before?.state === next.state &&
          (before.state !== "blocked" ||
            (next.state === "blocked" && before.reason === next.reason)))
      )
        return
      if (next.state === "blocked")
        yield* Effect.logInfo("A Space's startup is blocked.", {
          code: "space_startup_blocked",
          spaceId,
          reason: next.reason,
        })
      yield* Effect.forEach(
        [...(people.get(spaceId) ?? [])],
        (personId) =>
          Effect.gen(function* () {
            const standing = yield* spaceStanding(database, {
              spaceId,
              contextIdentityId: personId,
            }).pipe(Effect.orElseSucceed(() => undefined))
            if (standing === undefined) {
              forgetPersonInSpace(spaceId, personId)
              return
            }
            const startup = status(spaceId, personId)
            if (startup !== undefined) {
              yield* publish({ spaceId, personId }, startup)
            }
          }),
        { discard: true },
      )
    })
  const roots = new Set<string>()
  const requests = yield* Queue.unbounded<SpaceStartupRequest>()
  const surviving =
    (visit: SpaceVisit, forget: Effect.Effect<void>) =>
    <A, E, R>(startup: Effect.Effect<A, E, R>) =>
      startup.pipe(
        Effect.catchCause((cause) =>
          forget.pipe(
            Effect.andThen(
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.logError(
                    "A Space's startup died; its next visit starts it again.",
                    {
                      code: "space_startup_died",
                      spaceId: visit.spaceId,
                      cause: Cause.pretty(cause),
                    },
                  ),
            ),
          ),
        ),
      )
  const start = (visit: SpaceVisit) =>
    Effect.gen(function* () {
      const found = yield* rootOrWait(visit, credentials)
      if ("reason" in found) {
        yield* changed(visit.spaceId, {
          state: "blocked",
          personId: visit.personId,
          ...found,
        })
      } else {
        yield* prepared(visit, found)
        yield* announced(visit, found.taskId)
        roots.add(found.taskId)
        yield* changed(visit.spaceId, {
          state: "ready",
          people: new Set([visit.personId]),
        })
      }
    }).pipe(surviving(visit, changed(visit.spaceId, undefined)))
  const join = (visit: SpaceVisit, readyPeople: Set<string>) =>
    Effect.gen(function* () {
      const personal =
        joins.get(visit.spaceId) ??
        new Map<string, Exclude<SpaceStartupState, { state: "ready" }>>()
      joins.set(visit.spaceId, personal)
      personal.set(visit.personId, { state: "starting" })
      yield* publish(visit, { state: "starting" })
      const found = yield* rootOrWait(visit, credentials)
      if ("reason" in found) {
        personal.set(visit.personId, {
          state: "blocked",
          personId: visit.personId,
          ...found,
        })
        yield* publish(visit, { state: "blocked", reason: found.reason })
      } else {
        yield* prepared(visit, found)
        roots.add(found.taskId)
        readyPeople.add(visit.personId)
        personal.delete(visit.personId)
        yield* publish(visit, { state: "ready" })
      }
    }).pipe(
      surviving(
        visit,
        Effect.sync(() => {
          joins.get(visit.spaceId)?.delete(visit.personId)
        }),
      ),
    )
  const announcedAgain = (visit: SpaceVisit) =>
    Effect.gen(function* () {
      const root = yield* defaultRootFor({
        spaceId: visit.spaceId,
        viewer: visit.personId,
      })
      if (
        Option.isNone(root) ||
        (yield* conversationTookATurn(root.value.taskId))
      )
        return
      yield* announced(visit, root.value.taskId)
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning(
              "A started Space whose conversation never took a turn could not announce its first start again; its next start does.",
              {
                code: "space_startup_reannounce_failed",
                spaceId: visit.spaceId,
                cause: Cause.pretty(cause),
              },
            ),
      ),
    )
  const settled = (request: SpaceStartupRequest) => {
    const current = states.get(request.spaceId)
    return (
      current !== undefined &&
      (request.arrival ||
        current.state === "starting" ||
        (current.state === "ready" && current.people.has(request.personId)))
    )
  }
  const take = (request: SpaceStartupRequest) =>
    Effect.gen(function* () {
      const watchers = people.get(request.spaceId) ?? new Set<string>()
      watchers.add(request.personId)
      people.set(request.spaceId, watchers)
      const current = states.get(request.spaceId)
      if (request.unanswered) {
        if (current?.state === "ready" && current.people.has(request.personId))
          yield* Effect.forkScoped(announcedAgain(request))
        return
      }
      if (settled(request)) return
      if (current?.state === "ready") {
        if (
          joins.get(request.spaceId)?.get(request.personId)?.state ===
          "starting"
        )
          return
        yield* Effect.forkScoped(join(request, current.people))
      } else {
        yield* changed(request.spaceId, { state: "starting" })
        yield* Effect.forkScoped(start(request))
      }
    })
  const ask = (request: SpaceStartupRequest) =>
    Effect.asVoid(Queue.offer(requests, request))
  const blockedBy = (
    reasons: ReadonlySet<SpaceStartupBlockReason>,
    spaceId: string | undefined,
  ) =>
    Effect.gen(function* () {
      const spaces =
        spaceId === undefined
          ? new Set([...states.keys(), ...joins.keys()])
          : [spaceId]
      for (const space of spaces)
        for (const state of [
          ...(joins.get(space)?.values() ?? []),
          states.get(space),
        ])
          if (state?.state === "blocked" && reasons.has(state.reason))
            yield* Queue.offer(requests, {
              spaceId: space,
              personId: state.personId,
              arrival: false,
            })
    })
  return {
    visited: (visit: SpaceVisit) => ask({ ...visit, arrival: false }),
    arrived: (visit: SpaceVisit) => ask({ ...visit, arrival: true }),
    conditionsChanged: (personId: string) =>
      Effect.gen(function* () {
        for (const [spaceId, personal] of joins)
          for (const state of personal.values())
            if (
              state.state === "blocked" &&
              (state.personId === personId ||
                state.accountPersonId === personId)
            )
              yield* Queue.offer(requests, {
                spaceId,
                personId: state.personId,
                arrival: false,
              })
        for (const [spaceId, state] of states) {
          if (state.state === "ready" && state.people.has(personId))
            yield* Queue.offer(requests, {
              spaceId,
              personId,
              arrival: false,
              unanswered: true,
            })
          if (state.state !== "blocked") continue
          const visit = { personId: state.personId, spaceId }
          if (state.personId === personId || state.accountPersonId === personId)
            yield* Queue.offer(requests, { ...visit, arrival: false })
        }
      }),
    forgetPerson: (spaceId: string, personId: string) =>
      Effect.sync(() => {
        forgetPersonInSpace(spaceId, personId)
      }),
    rootsDeclared: (spaceId: string) => blockedBy(WAITING_ON_ROOTS, spaceId),
    syncChanged: (spaceId?: string) => blockedBy(WAITING_ON_ROOTS, spaceId),
    status,
    subscriptionStatus: (visit: SpaceVisit): SpaceStartupStatus => {
      const current = states.get(visit.spaceId)
      return {
        state:
          current?.state === "ready" && current.people.has(visit.personId)
            ? "ready"
            : "starting",
      }
    },
    roots,
    run: Stream.fromQueue(requests).pipe(
      Stream.runForEach((request) =>
        take(request).pipe(
          Effect.catchCause((cause) => {
            return changed(request.spaceId, undefined).pipe(
              Effect.andThen(
                Cause.hasInterruptsOnly(cause)
                  ? Effect.failCause(cause)
                  : Effect.logError(
                      "A Space startup request died before its startup began; the next request is taken.",
                      {
                        code: "space_startup_request_died",
                        spaceId: request.spaceId,
                        cause: Cause.pretty(cause),
                      },
                    ),
              ),
            )
          }),
        ),
      ),
    ),
  }
})

export class SpaceStartup extends Context.Service<
  SpaceStartup,
  Effect.Success<typeof makeSpaceStartup>
>()("@outer/distro/SpaceStartup") {}

export const spaceStartupLayer = Layer.effect(SpaceStartup, makeSpaceStartup)

export const startSpaceStartup = Effect.gen(function* () {
  const startup = yield* SpaceStartup
  yield* Effect.forkScoped(startup.run)
  const connections = yield* Effect.serviceOption(LeadConnections)
  if (Option.isSome(connections)) {
    yield* PubSub.take(yield* connections.value.levelled).pipe(
      Effect.andThen(startup.syncChanged()),
      Effect.forever,
      Effect.forkScoped,
    )
    yield* PubSub.take(yield* connections.value.standings).pipe(
      Effect.andThen(startup.syncChanged()),
      Effect.forever,
      Effect.forkScoped,
    )
  }
  yield* Stream.fromPubSub(
    yield* openFolderHeadHub(yield* SqliteGatewayDatabase),
  ).pipe(
    Stream.runForEach((change) => startup.syncChanged(change.spaceId)),
    Effect.forkScoped,
  )
  yield* Stream.fromPubSub(
    yield* openUserSetupChangeHub(yield* SqliteGatewayDatabase),
  ).pipe(Stream.runForEach(startup.conditionsChanged), Effect.forkScoped)
  yield* Stream.fromPubSub(
    yield* openMemberAccessChanges(yield* SqliteGatewayDatabase),
  ).pipe(
    Stream.runForEach((change) =>
      change.paused
        ? startup.forgetPerson(change.spaceId, change.memberId)
        : Effect.void,
    ),
    Effect.forkScoped,
  )
})

const withSpaceStartup = <A>(
  absent: A,
  use: (startup: SpaceStartup["Service"]) => Effect.Effect<A>,
) =>
  Effect.serviceOption(SpaceStartup).pipe(
    Effect.flatMap(
      Option.match({ onNone: () => Effect.succeed(absent), onSome: use }),
    ),
  )

export const spaceVisited = (visit: SpaceVisit) =>
  withSpaceStartup(undefined, (startup) => startup.visited(visit))

export const spaceStartupSubscriptionStatus = (visit: SpaceVisit) =>
  withSpaceStartup<SpaceStartupStatus>({ state: "starting" }, (startup) =>
    Effect.sync(() => startup.subscriptionStatus(visit)),
  )

export const workArrivedInSpace = (visit: SpaceVisit) =>
  withSpaceStartup(undefined, (startup) => startup.arrived(visit))

export const spaceStartupConditionsChanged = (personId: string) =>
  withSpaceStartup(undefined, (startup) => startup.conditionsChanged(personId))

export const spaceRootsDeclared = (spaceId: string) =>
  withSpaceStartup(undefined, (startup) => startup.rootsDeclared(spaceId))

export const startedSpaceRoots = withSpaceStartup<ReadonlySet<string>>(
  new Set(),
  (startup) => Effect.succeed(startup.roots),
)
