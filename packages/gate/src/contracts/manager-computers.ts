import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import { Schema } from "effect"

export const MANAGER_COMPUTER_RETURN_HOLD_MILLIS = 600_000

export const ManagerComputerEntrySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("lead") }).annotate({
    description:
      "The computer that leads the Space owner's computers at the time, wherever that is.",
  }),
  Schema.Struct({
    kind: Schema.Literal("computer"),
    computer: ComputerIdSchema,
  }).annotate({
    description: "One of the Space owner's computers, by its id.",
  }),
]).annotate({ identifier: "ManagerComputerEntry" })
export type ManagerComputerEntry = Schema.Schema.Type<
  typeof ManagerComputerEntrySchema
>

export const managerComputerEntryKey = (entry: ManagerComputerEntry) =>
  entry.kind === "lead" ? "lead" : `computer:${entry.computer}`

export const ManagerComputersSchema = Schema.Array(ManagerComputerEntrySchema)
  .check(
    Schema.isMinLength(1),
    Schema.makeFilter((entries: ReadonlyArray<ManagerComputerEntry>) =>
      new Set(entries.map(managerComputerEntryKey)).size === entries.length
        ? undefined
        : "A Space's manager computers name the lead computer and each computer at most once.",
    ),
  )
  .annotate({
    identifier: "ManagerComputers",
    description:
      "The Space's manager computers, in order: the first that can be reached holds its Tasks' seats and runs their harnesses, and the rest are fallbacks. Set by the Space's owner. Without it a Space uses its owner's lead computer.",
  })
export type ManagerComputers = Schema.Schema.Type<typeof ManagerComputersSchema>

export const DEFAULT_MANAGER_COMPUTERS: ManagerComputers = [{ kind: "lead" }]

export const spaceManagerComputers = (rules: {
  readonly managerComputers?: ManagerComputers | undefined
}): ManagerComputers => rules.managerComputers ?? DEFAULT_MANAGER_COMPUTERS

export const SpaceManagerComputerViewSchema = Schema.Struct({
  entry: ManagerComputerEntrySchema,
  computer: Schema.NullOr(
    Schema.Struct({
      computerId: ComputerIdSchema,
      name: Schema.String,
    }),
  ).annotate({
    description:
      "The computer the entry stands for now: the acting lead for the lead entry. null when the lead is not known yet or the computer is no longer one of the owner's.",
  }),
  reachable: Schema.Boolean,
  thinksHere: Schema.Boolean.annotate({
    description:
      "True for the entry whose computer the Space's Tasks are placed on now: the first entry that resolves to a computer that can be reached and can think for this Space.",
  }),
  skipped: Schema.optional(Schema.String).annotate({
    description:
      "Why placement passes this entry over, when it does: it stands for a computer already above it, the computer is no longer one of the owner's, or it runs an Outer too old to be a manager computer.",
  }),
}).annotate({ identifier: "SpaceManagerComputerView" })
export type SpaceManagerComputerView = Schema.Schema.Type<
  typeof SpaceManagerComputerViewSchema
>
