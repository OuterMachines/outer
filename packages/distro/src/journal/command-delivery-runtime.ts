import {
  REQUEST_ANSWER_COMMAND,
  REQUEST_TASK_ANSWER_COMMAND,
  CONVERSATION_REACT_COMMAND,
  TASK_COMMAND_RELAY,
  MEMBER_TURN_COMMAND,
  MEMBER_DELIVERED_COMMAND,
  SEAT_HANDOFF_COMMAND,
  SPACE_RULES_CHANGE_COMMAND,
  TASK_ASK_COMMAND,
  TASK_RUN_COMMAND,
  FOLDER_MERGE_COMMAND,
  COPY_MERGE_COMMAND,
} from "@outer/gate/contracts/journal-command-kinds"
import { deliverFolderMerges } from "#outer/folders/folder-merge-forward"
import { deliverCopyMerges } from "#outer/folders/copy-merge-relay"
import { Layer, Ref } from "effect"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  commandsEnqueued,
  OutboxKindsThisPass,
  queuedOutboxKinds,
} from "#outer/journal/command-outbox"
import {
  CommandDeliveryDriver,
  FleetRequiredDriverError,
  logRequiredDriverStop,
  roundGoesOn,
} from "#outer/fleet/required-driver"
import { Clock, Effect, Option, Stream } from "effect"
import { NO_DUE_TIME, roundsOnTableWrites } from "#outer/database/table-writes"
import { commandsWaitingForSeatChanges } from "#outer/fleet/seat-wait-waker"
import { deliverDelegatedTask } from "#outer/spaces/subtree/delegated-task-delivery"
import { deliverTaskReturns } from "#outer/task/core/return-delivery"
import { deliverWindowEntries } from "#outer/fleet/task-late-decisions"
import { TASK_WINDOW_ENTRIES_COMMAND } from "#outer/task/persistence/task-stream"
import { CHANNEL_SEND_COMMAND } from "#outer/conversation/conversation-kinds"
import { CHANNEL_CARD_COMMAND } from "#outer/task/core/channel-card-command"
import { deliverChannelCards } from "#outer/task/composition/channel-cards"
import { deliverChannelSends } from "#outer/task/composition/message-send"
import { deliverRequestAnswers } from "#outer/task/core/request-answer-relay"
import { deliverRequestTaskAnswers } from "#outer/task/core/request-task-answer-relay"
import { deliverConversationReactions } from "#outer/conversation/conversation-reaction-relay"
import { deliverTaskCommands } from "#outer/roots/task-command-relay"
import { deliverMemberTurns } from "#outer/task/ingress/member-turn"
import { deliverMemberDelivered } from "#outer/task/ingress/member-delivered"
import { deliverSpaceRulesChanges } from "#outer/spaces/space-rules-forward"
import {
  SPACE_RESUME_COMMAND,
  SPACE_TREE_JOINS_COMMAND,
} from "#outer/spaces/space-mount-stream"
import { deliverSpaceTreeJoins } from "#outer/spaces/designations"
import { deliverSpaceResumes } from "#outer/spaces/space-resume"
import { SPACE_ERASE_COMMAND } from "#outer/spaces/space-deleted-stream"
import { deliverSpaceErasures } from "#outer/spaces/space-erase"
import { deliverSeatHandoffs } from "#outer/fleet/seat-handoff"
import { deliverTaskRuns } from "#outer/execution-host/computer-ask"
import { deliverTaskAsks } from "#outer/task/core/task-ask"
import { openTaskAsksQueued } from "#outer/task/core/task-ask-relay"
import { PersonAccountCustody } from "#outer/plugins/person-account-custody"
import { openAccountCustodyDue } from "#outer/plugins/account-changes"
import { deliverPlaceProvisions } from "#outer/execution-host/place-provision-command"
import { deliverSpaceWarms } from "#outer/execution-host/space-warm-command"
import {
  PLACE_PROVISION_COMMAND,
  SPACE_WARM_COMMAND,
  TASK_SOURCE_EVENT_COMMAND,
} from "@outer/gate/contracts/journal-command"
import { deliverSourceEvents } from "#outer/task/triggers/source-event-forward"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import { withoutExchangeOnUpdateProbation } from "#outer/gateway/update-probation"
import { retireRetiredCommands } from "#outer/journal/retired-commands"

const makeCommandDeliveryDriver = Effect.gen(function* () {
  const running = yield* Ref.make<"starting" | "running" | "stopped">(
    "starting",
  )
  return {
    check: Ref.get(running).pipe(
      Effect.flatMap((phase) =>
        phase !== "stopped"
          ? Effect.void
          : Effect.fail(
              new FleetRequiredDriverError({
                code: "required_driver_stopped",
                driver: "journal.command-delivery",
              }),
            ),
      ),
    ),
    start: <A, E, R>(run: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        if ((yield* Ref.getAndSet(running, "running")) === "running") return
        yield* run.pipe(
          Effect.onExit((exit) =>
            Ref.set(running, "stopped").pipe(
              Effect.andThen(
                logRequiredDriverStop("journal.command-delivery", exit),
              ),
            ),
          ),
          Effect.forkScoped,
        )
      }),
  }
})

export const commandDeliveryDriverLayer = Layer.effect(
  CommandDeliveryDriver,
  makeCommandDeliveryDriver,
)

function attempt<E, R>(kind: string, deliver: Effect.Effect<number, E, R>) {
  return deliver.pipe(
    Effect.catchCause((cause) =>
      roundGoesOn(cause, (failure) =>
        Effect.logWarning("Command delivery remains pending", {
          kind,
          cause: failure,
        }).pipe(Effect.as(0)),
      ),
    ),
  )
}

const sealPersonAccounts = Effect.serviceOption(PersonAccountCustody).pipe(
  Effect.flatMap((custody) =>
    Option.isSome(custody) ? custody.value.converge() : Effect.succeed(0),
  ),
)

class ConsultedOutboxKinds extends Map<string, string> {
  private readonly asked = new Set<string>()

  override get(kind: string) {
    this.asked.add(kind)
    return super.get(kind)
  }

  override has(kind: string) {
    this.asked.add(kind)
    return super.has(kind)
  }

  deliveredEarliest() {
    return [...this.asked].flatMap((kind) => {
      const earliest = super.get(kind)
      return earliest === undefined ? [] : [earliest]
    })
  }

  undelivered() {
    return [...this.keys()].filter((kind) => !this.asked.has(kind))
  }
}

const undeliveredKindsLogged = new Set<string>()

const logUndeliveredKinds = (kinds: ReadonlyArray<string>) => {
  const fresh = kinds.filter((kind) => !undeliveredKindsLogged.has(kind))
  for (const kind of fresh) undeliveredKindsLogged.add(kind)
  return fresh.length === 0
    ? Effect.void
    : Effect.logInfo(
        "Queued commands that no delivery took up no longer make delivery rounds run each second; they wait for the next change or the idle round.",
        { kinds: fresh },
      )
}

function reconcileCommandDelivery() {
  return Effect.gen(function* () {
    const queued = yield* queuedOutboxKinds(yield* SqliteGatewayDatabase).pipe(
      Effect.catchCause((cause) =>
        roundGoesOn(cause, (failure) =>
          Effect.logWarning(
            "The command outbox's queued kinds could not be read; each delivery reads its own.",
            { cause: failure },
          ).pipe(Effect.as(null)),
        ),
      ),
    )
    const deliveries = [
      attempt("task.delegate", deliverDelegatedTask()),
      attempt("task.return", deliverTaskReturns()),
      attempt(REQUEST_ANSWER_COMMAND, deliverRequestAnswers()),
      attempt(REQUEST_TASK_ANSWER_COMMAND, deliverRequestTaskAnswers()),
      attempt(CONVERSATION_REACT_COMMAND, deliverConversationReactions()),
      attempt(TASK_COMMAND_RELAY, deliverTaskCommands()),
      attempt(MEMBER_TURN_COMMAND, deliverMemberTurns()),
      attempt(MEMBER_DELIVERED_COMMAND, deliverMemberDelivered()),
      attempt(SEAT_HANDOFF_COMMAND, deliverSeatHandoffs()),
      attempt(TASK_RUN_COMMAND, deliverTaskRuns()),
      attempt(TASK_ASK_COMMAND, deliverTaskAsks()),
      attempt(SPACE_RULES_CHANGE_COMMAND, deliverSpaceRulesChanges()),
      attempt(FOLDER_MERGE_COMMAND, deliverFolderMerges()),
      attempt(COPY_MERGE_COMMAND, deliverCopyMerges()),
      attempt("plugin.account", sealPersonAccounts),
      attempt(PLACE_PROVISION_COMMAND, deliverPlaceProvisions()),
      attempt(SPACE_WARM_COMMAND, deliverSpaceWarms()),
      attempt(TASK_SOURCE_EVENT_COMMAND, deliverSourceEvents()),
      attempt(CHANNEL_SEND_COMMAND, deliverChannelSends()),
      attempt(CHANNEL_CARD_COMMAND, deliverChannelCards()),
      attempt(SPACE_RESUME_COMMAND, deliverSpaceResumes()),
      attempt(SPACE_TREE_JOINS_COMMAND, deliverSpaceTreeJoins()),
      attempt(SPACE_ERASE_COMMAND, deliverSpaceErasures()),
      attempt(TASK_WINDOW_ENTRIES_COMMAND, deliverWindowEntries()),
    ]
    const consulted = queued === null ? null : new ConsultedOutboxKinds(queued)
    const delivered = yield* Effect.all(deliveries, {
      concurrency: "unbounded",
    }).pipe(
      Effect.provideService(OutboxKindsThisPass, consulted),
      Effect.map((counts) => counts.reduce((total, count) => total + count, 0)),
    )
    if (consulted !== null) yield* logUndeliveredKinds(consulted.undelivered())
    const now = yield* Clock.currentTimeMillis
    const dueAt =
      consulted === null
        ? now
        : Math.min(
            NO_DUE_TIME,
            ...consulted.deliveredEarliest().map((earliest) => {
              const at = Date.parse(earliest)
              return Number.isFinite(at) ? at : now
            }),
          )
    return { delivered, dueAt }
  })
}

const COMMAND_DELIVERY_SPACING_MILLIS = 1_000
const COMMAND_ARRIVAL_SPACING_MILLIS = 100
const COMMAND_DELIVERY_IDLE_MILLIS = 300_000
const COMMAND_DELIVERY_TABLES = [
  "outer_command_outbox",
  "outer_tasks",
  "outer_paired_computers",
  "outer_plugin_accounts",
  "outer_plugin_account_removals",
]

export function startCommandDelivery() {
  return Effect.gen(function* () {
    const driver = yield* CommandDeliveryDriver
    const database = yield* SqliteGatewayDatabase
    const asksQueued = yield* openTaskAsksQueued(database)
    const accountCustodyDue = yield* openAccountCustodyDue(database)
    const seatWaits = yield* commandsWaitingForSeatChanges(database)
    yield* driver.start(
      retireRetiredCommands()
        .pipe(
          Effect.catchCause((cause) =>
            roundGoesOn(cause, (failure) =>
              Effect.logWarning(
                "Queued commands of kinds this build no longer delivers could not be retired; they stay queued and are retired at the next start.",
                { cause: failure },
              ),
            ),
          ),
          Effect.andThen(
            Effect.all(
              [
                roundsOnTableWrites({
                  database,
                  tables: COMMAND_DELIVERY_TABLES,
                  round: reconcileCommandDelivery().pipe(
                    Effect.map(({ dueAt }) => dueAt),
                  ),
                  spacingMillis: COMMAND_DELIVERY_SPACING_MILLIS,
                  idleMillis: COMMAND_DELIVERY_IDLE_MILLIS,
                  arrivals: {
                    signal: commandsEnqueued(database),
                    spacingMillis: COMMAND_ARRIVAL_SPACING_MILLIS,
                  },
                }),
                roundsOnTableWrites({
                  database,
                  tables: ["outer_command_outbox"],
                  round: seatWaits.onOutboxWrites.pipe(
                    Effect.catchCause((cause) =>
                      roundGoesOn(cause, (failure) =>
                        Effect.logWarning(
                          "Whether any command waits for its Task's seat records to change could not be read; the next change reads it again.",
                          { cause: failure },
                        ).pipe(Effect.as(NO_DUE_TIME)),
                      ),
                    ),
                  ),
                  spacingMillis: COMMAND_DELIVERY_SPACING_MILLIS,
                }),
                roundsOnTableWrites({
                  database,
                  tables: ["outer_fleet_facts"],
                  round: seatWaits.onFactWrites.pipe(
                    Effect.catchCause((cause) =>
                      roundGoesOn(cause, (failure) =>
                        Effect.logWarning(
                          "The commands waiting for their Task's seat records to change could not be checked; the next change checks them again.",
                          { cause: failure },
                        ).pipe(Effect.as(NO_DUE_TIME)),
                      ),
                    ),
                  ),
                  spacingMillis: COMMAND_DELIVERY_SPACING_MILLIS,
                }),
                Stream.fromPubSub(asksQueued).pipe(
                  Stream.runForEach((commandId) =>
                    attempt(TASK_ASK_COMMAND, deliverTaskAsks(commandId)),
                  ),
                ),
                Stream.fromPubSub(accountCustodyDue).pipe(
                  Stream.runForEach(() =>
                    attempt("plugin.account", sealPersonAccounts),
                  ),
                ),
              ],
              { concurrency: "unbounded" },
            ),
          ),
        )
        .pipe(
          withoutExchangeOnUpdateProbation("Journal command delivery"),
          afterGatewayStarted,
        ),
    )
  })
}
