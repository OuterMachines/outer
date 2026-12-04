import { personRef } from "@outer/gate/contracts/context-identity"
import {
  type AdmitSubmissionCommand,
  DECLARED_ROOT_PEER_PATH,
  DECLARED_ROOT_PEER_SCHEMA_VERSION,
} from "@outer/gate/contracts/admit-submission"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { TaskDeclaration } from "@outer/gate/contracts/space-declaration"
import { Data, Duration, Effect, Option } from "effect"
import { askComputer } from "#outer/fleet/computer-peer-request"
import {
  OuterComputerPairingRepository,
  pairedComputerName,
} from "#outer/computers/pairing-repository"
import {
  managerComputerForNewTasks,
  tasksArriveHere,
} from "#outer/task/composition/task-create-on-manager-computer"

const DECLARED_ROOT_ANSWERED_WITHIN = Duration.seconds(60)

export class DeclaredRootOnManagerComputerError extends Data.TaggedError(
  "DeclaredRootOnManagerComputerError",
)<{
  readonly message: string
}> {}

export function admitDeclaredOnManagerComputer(input: {
  readonly spaceId: string
  readonly owner: OwnerPrincipalRef
  readonly actor: string
  readonly command: AdmitSubmissionCommand
  readonly declaration: TaskDeclaration
}) {
  return Effect.gen(function* () {
    if (input.owner.kind !== "context_identity") return Option.none<string>()
    const managerComputer = yield* managerComputerForNewTasks(input.spaceId)
    if (Option.isNone(managerComputer)) return Option.none<string>()
    const computer = yield* pairedComputerName(
      yield* OuterComputerPairingRepository,
      managerComputer.value,
    )
    const asked = yield* askComputer({
      person: personRef(input.owner.contextIdentityId),
      computerId: managerComputer.value,
      computerName: computer,
      path: DECLARED_ROOT_PEER_PATH,
      body: JSON.stringify({
        schemaVersion: DECLARED_ROOT_PEER_SCHEMA_VERSION,
        spaceId: input.spaceId,
        actor: input.actor,
        command: input.command,
        declaration: input.declaration,
      }),
      request: "declared-root.request",
      reply: "declared-root.reply",
      timeout: DECLARED_ROOT_ANSWERED_WITHIN,
    }).pipe(Effect.result)
    if (asked._tag === "Failure") {
      if (asked.failure.fieldsUnknown === true)
        return yield* new DeclaredRootOnManagerComputerError({
          message: `${asked.failure.message} It is asked again the next time the Space's roots are checked.`,
        })
      if (
        asked.failure.unreached === true ||
        asked.failure.callUnknown === true
      )
        return Option.none<string>()
      return yield* new DeclaredRootOnManagerComputerError({
        message: `${computer}, the computer this Space's Tasks think on, did not say whether it made this root: ${asked.failure.message} It is asked again the next time the Space's roots are checked.`,
      })
    }
    const reply = asked.success
    if (reply.kind === "refused")
      return yield* new DeclaredRootOnManagerComputerError({
        message: `${computer}, the computer this Space's Tasks think on, did not make this root: ${reply.message}`,
      })
    yield* tasksArriveHere([reply.taskId])
    return Option.some(reply.taskId)
  })
}
