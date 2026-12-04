import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { Effect, Option } from "effect"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { TaskMove } from "#outer/execution-host/task-move"
import { endDeliveriesTo } from "#outer/journal/command-outbox"
import { awayTaskTaker } from "#outer/fleet/away-computer-tasks"
import {
  ComputerAvailability,
  SEAT_TAKEOVER_SILENCE_MILLIS,
} from "#outer/fleet/computer-availability"
import {
  askLeadForSeat,
  leadDecisionForPerson,
} from "#outer/fleet/computer-lead"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  OuterComputerPairingRepository,
  pairedComputerName,
} from "#outer/computers/pairing-repository"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import { TaskQueryService } from "#outer/task/queries/service"

export function takeSeatFromAwayHolder(input: {
  readonly person: ContextIdentityRef
  readonly spaceId: string
  readonly taskId: string
  readonly holder: string
  readonly reason: (computer: string) => string
}) {
  return Effect.gen(function* () {
    const availability = yield* ComputerAvailability
    const moves = yield* TaskMove
    const queries = yield* TaskQueryService
    const scheduler = yield* AttemptSchedulerService
    const spaceRepository = yield* SpaceRepository
    const pairings = yield* OuterComputerPairingRepository
    const me = (yield* (yield* LocalComputerIdentity).current()).computerId
    if (!(yield* availability.away([input.holder])).has(input.holder))
      return false
    const decision = yield* leadDecisionForPerson(
      input.person.contextIdentityId,
    )
    const granted =
      decision.kind === "follower" &&
      (yield* askLeadForSeat({
        personId: input.person.contextIdentityId,
        seat: {
          family: "task",
          objectId: input.taskId,
          spaceId: input.spaceId,
          holder: input.holder,
        },
        purpose: "person",
      }).pipe(
        Effect.map((answer) =>
          Option.exists(
            answer,
            (found) => found.kind === "granted" && found.grant.taker === me,
          ),
        ),
        Effect.tap((yes) =>
          yes
            ? Effect.void
            : Effect.logInfo(
                "The lead of the person's computers did not grant this computer the away computer's Task, so what waits on it keeps waiting.",
                { taskId: input.taskId, holder: input.holder },
              ),
        ),
        Effect.orElseSucceed(() => false),
      ))
    if (decision.kind === "undecided") return false
    if (decision.kind === "follower" && !granted) return false
    if (
      !granted &&
      (yield* availability.silentFor(input.holder)) <
        SEAT_TAKEOVER_SILENCE_MILLIS
    )
      return false
    const owner = yield* spaceRepository.loadSpaceOwner(input.spaceId)
    if (!ownerPrincipalRefsEqual(owner, input.person)) return false
    const task = yield* queries.getTask(input.taskId)
    if (Option.isNone(task)) return false
    const reachable = yield* availability.reachable(
      (yield* pairings.listActivePairedComputers())
        .filter((pair) => pair.status === "active" && pair.revokedAt === null)
        .map((pair) => pair.peer.computerId),
    )
    const taker = granted
      ? me
      : yield* awayTaskTaker({
          spaceId: input.spaceId,
          holder: input.holder,
          me,
          reachable,
        })
    if (taker !== me) {
      yield* Effect.logInfo(
        "Another computer is the one to take over this away computer's Task, so what waits on it goes to the Task once that computer holds it.",
        { taskId: input.taskId, holder: input.holder, taker: taker ?? null },
      )
      return false
    }
    const computer = yield* pairedComputerName(pairings, input.holder)
    const moved = yield* moves.move({
      taskId: input.taskId,
      reason: input.reason(computer),
      holderAway: true,
      commandKey: `away-holder:${input.taskId}:${input.holder}`,
      author: { kind: "runtime", personId: input.person.contextIdentityId },
    })
    if (moved.cutOff !== undefined)
      yield* scheduler.endTakenOver({ taskId: input.taskId, ...moved.cutOff })
    yield* endDeliveriesTo(yield* SqliteGatewayDatabase, {
      computerId: input.holder,
      why: "This computer took the Task over from the away computer the command was on its way to, so it goes to the Task's new holder.",
    })
    return true
  }).pipe(
    Effect.catchTag("TaskMoveRefused", (refusal) =>
      Effect.logInfo(
        "The away computer still holds this Task's seat, so what waits on it keeps waiting.",
        { taskId: input.taskId, holder: input.holder, refusal },
      ).pipe(Effect.as(false)),
    ),
  )
}
