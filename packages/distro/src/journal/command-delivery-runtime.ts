import {
  MEMBER_TURN_COMMAND,
  MEMBER_DELIVERED_COMMAND,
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
import { deliverDelegatedTask } from "#outer/spaces/subtree/delegated-task-delivery"
import { deliverTaskReturns } from "#outer/task/core/return-delivery"
import { CHANNEL_SEND_COMMAND } from "#outer/conversation/conversation-kinds"
import { CHANNEL_CARD_COMMAND } from "#outer/task/core/channel-card-command"
import { deliverChannelCards } from "#outer/task/composition/channel-cards"
import { deliverChannelSends } from "#outer/task/composition/message-send"
import { deliverMemberTurns } from "#outer/task/ingress/member-turn"
import { deliverMemberDelivered } from "#outer/task/ingress/member-delivered"
import {
  SPACE_RESUME_COMMAND,
  SPACE_TREE_JOINS_COMMAND,
} from "#outer/spaces/space-mount-stream"
import { deliverSpaceTreeJoins } from "#outer/spaces/designations"
import { deliverSpaceResumes } from "#outer/spaces/space-resume"
import { SPACE_ERASE_COMMAND } from "#outer/spaces/space-deleted-stream"
import { deliverSpaceErasures } from "#outer/spaces/space-erase"
import {
  COLLECTIVE_SPACE_MOUNTS_COMMAND,
  deliverCollectiveSpaceMounts,
} from "#outer/collectives/collective-space-mounts"
import {
  deliverSpaceRulesSyncs,
  SPACE_RULES_SYNC_COMMAND,
} from "#outer/spaces/space-rules-object"
import { PersonAccountCustody } from "#outer/plugins/person-account-custody"
import { FleetSpaceCredentialAuthority } from "#outer/fleet/space-credential-authority"
import { openAccountCustodyDue } from "#outer/plugins/account-changes"
import { answerLendAsks } from "#outer/plugins/account-lend"
import { deliverPlaceProvisions } from "#outer/execution-host/place-provision-command"
import { deliverSpaceWarms } from "#outer/execution-host/space-warm-command"
import {
  PLACE_PROVISION_COMMAND,
  SPACE_WARM_COMMAND,
} from "@outer/gate/contracts/journal-command"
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

const resealSpaceCredentials = Effect.serviceOption(
  FleetSpaceCredentialAuthority,
).pipe(
  Effect.flatMap((custody) =>
    Option.isSome(custody) ? custody.value.reseal() : Effect.succeed(0),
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
      attempt(MEMBER_TURN_COMMAND, deliverMemberTurns()),
      attempt(MEMBER_DELIVERED_COMMAND, deliverMemberDelivered()),
      attempt(FOLDER_MERGE_COMMAND, deliverFolderMerges()),
      attempt(COPY_MERGE_COMMAND, deliverCopyMerges()),
      attempt(PLACE_PROVISION_COMMAND, deliverPlaceProvisions()),
      attempt(SPACE_WARM_COMMAND, deliverSpaceWarms()),
      attempt(CHANNEL_SEND_COMMAND, deliverChannelSends()),
      attempt(CHANNEL_CARD_COMMAND, deliverChannelCards()),
      attempt(SPACE_RESUME_COMMAND, deliverSpaceResumes()),
      attempt(SPACE_TREE_JOINS_COMMAND, deliverSpaceTreeJoins()),
      attempt(SPACE_ERASE_COMMAND, deliverSpaceErasures()),
      attempt(SPACE_RULES_SYNC_COMMAND, deliverSpaceRulesSyncs()),
      attempt(COLLECTIVE_SPACE_MOUNTS_COMMAND, deliverCollectiveSpaceMounts()),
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
  "outer_user_spaces",
]
const ACCOUNT_CUSTODY_TABLES = [
  "outer_paired_computers",
  "outer_plugin_accounts",
  "outer_plugin_account_removals",
  "outer_user_spaces",
  "outer_fleet_space_credentials",
]

const reconcileAccountCustodyAndCredentials = Effect.gen(function* () {
  yield* attempt("plugin.account", sealPersonAccounts)
  yield* attempt("space.credential", resealSpaceCredentials)
  return NO_DUE_TIME
})

export function startCommandDelivery() {
  return Effect.gen(function* () {
    const driver = yield* CommandDeliveryDriver
    const database = yield* SqliteGatewayDatabase
    const accountCustodyDue = yield* openAccountCustodyDue(database)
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
                  tables: ACCOUNT_CUSTODY_TABLES,
                  round: reconcileAccountCustodyAndCredentials,
                  spacingMillis: COMMAND_DELIVERY_SPACING_MILLIS,
                  idleMillis: COMMAND_DELIVERY_IDLE_MILLIS,
                }),
                answerLendAsks,
                Stream.fromPubSub(accountCustodyDue).pipe(
                  Stream.runForEach(() =>
                    attempt("plugin.account", sealPersonAccounts).pipe(
                      Effect.andThen(
                        attempt("space.credential", resealSpaceCredentials),
                      ),
                    ),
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
