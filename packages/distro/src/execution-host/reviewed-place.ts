import type { ExecutionConfinementClass } from "@outer/gate/contracts/execution-host"
import type { GatewayRecord } from "@outer/gate/contracts/common"
import { personRef } from "@outer/gate/contracts/context-identity"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { Effect } from "effect"
import {
  TaskPlaceAuthority,
  type TaskPlaceCheck,
} from "#outer/execution-host/task-place"

const placeKinds = {
  unconfined:
    "The computer itself: commands and tools run as the computer's owner, with that person's own files, sign-ins and, for computer use, their real desktop.",
  kernel_confined:
    "A sandbox on the computer, made for Tasks: the operating system confines what runs there to the folders and network the Task was given.",
  container_confined:
    "A container on the computer, made for Tasks: what runs there sees the container's files and the Folders the Task was given, not the computer owner's other files.",
  vm_confined:
    "A virtual machine made for Tasks: what runs there sees the machine's own files and desktop and the Folders the Task was given, not the computer owner's other files or desktop.",
} as const satisfies Record<ExecutionConfinementClass, string>

const commandNetworks = {
  open: "Commands may reach the internet.",
  locked: "Commands have no internet access for this Task here.",
  direct:
    "Commands may reach the internet over the place's own connection, which Outer cannot filter.",
} as const satisfies Record<TaskPlaceCheck["network"], string>

export function reviewedPlaceOf(input: {
  readonly check: TaskPlaceCheck
  readonly computerId: string
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const { check } = input
    const declaration = check.declaration
    const computers = yield* (yield* TaskPlaceAuthority).computers.pipe(
      Effect.orElseSucceed(() => []),
    )
    const owner = declaration?.owner ?? check.attachment?.ownedBy ?? null
    const computer = {
      name:
        computers.find((known) => known.computerId === input.computerId)
          ?.name ??
        declaration?.hostName ??
        input.computerId,
      owner:
        owner === null
          ? "Outer does not know whose computer this is."
          : ownerPrincipalRefsEqual(owner, personRef(input.personId))
            ? "The author's own computer."
            : "Another person's computer, not the author's.",
    }
    const place: GatewayRecord = {
      name: `${declaration?.displayName ?? check.choice.placeId} on ${computer.name}`,
      kind:
        declaration === null
          ? "Outer does not know what kind of place this is."
          : placeKinds[declaration.confinement],
      computer,
      commandNetwork: check.commandNetwork
        ? commandNetworks[check.network]
        : "Web access is off for this place, so its commands have no internet access.",
    }
    if (declaration?.commandSandbox === "workspace_write")
      place.commandSandbox =
        "A harness with a command sandbox of its own confines each command to writing in the Task's folders and temp, unless the command asks to run outside it; a tool call is not confined by it."
    const cannot = declaration?.cannot.map((limit) => limit.sentence) ?? []
    if (cannot.length > 0) place.cannot = cannot
    return place
  })
}
