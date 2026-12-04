import { Option, Predicate, Schema } from "effect"

type Json = Schema.Schema.Type<typeof Schema.Json>

const THIS_COMPUTER = /\b[Tt]his computer\b/gu
const MENTIONS_THIS_COMPUTER = /\b[Tt]his computer\b/u
const REASON_FIELDS: ReadonlySet<string> = new Set(["message", "reason"])
const decodeJsonObject = Schema.decodeUnknownOption(Schema.JsonObject)

export function namingComputer(text: string, computerName: string) {
  return text.replaceAll(THIS_COMPUTER, computerName)
}

export function unreachedComputerHeadline(computerName: string) {
  return `No access to ${computerName}`
}

export function unreachedComputerStatement(computerName: string) {
  return `No access to ${computerName} right now; this Task runs there and continues when it's back.`
}

export function startingComputerHeadline(computerName: string) {
  return `${computerName} is starting up`
}

export function startingComputerStatement(computerName: string) {
  return `${computerName} is starting up; this Task runs there and continues once it's ready.`
}

export function updatingComputerHeadline(computerName: string) {
  return `${computerName} is updating`
}

export function updatingComputerStatement(computerName: string) {
  return `${computerName} is finishing an update and takes no work until it keeps the update; this Task runs there and continues once it does.`
}

export function startingComputerMessage(computerName: string) {
  return `${computerName} is starting up and takes work once it's ready.`
}

export function restartingComputerMessage(computerName: string) {
  return `${computerName} is starting again after its update and takes work once it's ready.`
}

export function updatingComputerMessage(computerName: string) {
  return `${computerName} installed an update and takes no work until it keeps it, which can take about 15 minutes, or rolls it back.`
}

export function updatingOlderComputerMessage(computerName: string) {
  return `${computerName} runs an older Outer than this computer and was asked to update; it takes work again once it runs the newer one.`
}

export function updatingOlderComputerStatement(computerName: string) {
  return `${computerName} runs an older Outer than this computer and was asked to update; this Task runs there and continues once ${computerName} runs the newer one.`
}

export function olderComputerHeadline(computerName: string) {
  return `${computerName} needs an update`
}

export function olderComputerStatement(computerName: string) {
  return `${computerName} runs an older Outer than this computer and needs an update; this Task runs there and continues once ${computerName} runs the newer one.`
}

export function newerComputerHeadline() {
  return "This computer needs an update"
}

export function newerComputerStatement(computerName: string) {
  return `This computer runs an older Outer than ${computerName} and needs an update; this Task runs there, and this computer hears from it again once this computer runs the newer one.`
}

export function newerPlaceStatement(computerName: string) {
  return `This computer runs an older Outer than ${computerName} and needs an update; this Task's calls into ${computerName}'s places fail until this computer runs the newer one.`
}

export function newerPlaceWaitStatement(computerName: string) {
  return `This computer runs an older Outer than ${computerName} and needs an update; this Task's turn waits for its place there and starts once this computer runs the newer one.`
}

export function olderPlaceCallReason(computerName: string) {
  return `${computerName} runs an Outer too old to take calls from a Task on another computer; update Outer there`
}

export function newerPlaceCallReason(computerName: string) {
  return `${computerName} runs a newer Outer than this computer; update Outer on this computer`
}

export function unreachedPlaceStatement(computerName: string) {
  return `No access to ${computerName} right now; this Task's calls into ${computerName}'s places fail until it's back.`
}

export function startingPlaceStatement(computerName: string) {
  return `${computerName} is starting up; this Task's calls into ${computerName}'s places fail until it's ready.`
}

export function updatingPlaceStatement(computerName: string) {
  return `${computerName} is finishing an update and takes no work until it keeps the update; this Task's calls into ${computerName}'s places fail until it does.`
}

export function updatingOlderPlaceStatement(computerName: string) {
  return `${computerName} runs an older Outer than this computer and was asked to update; this Task's calls into ${computerName}'s places fail until it runs the newer one.`
}

export function olderPlaceStatement(computerName: string) {
  return `${computerName} runs an older Outer than this computer and needs an update; this Task's calls into ${computerName}'s places fail until it runs the newer one.`
}

export function unreachedPlaceWaitStatement(computerName: string) {
  return `No access to ${computerName} right now; this Task's turn waits for its place there and starts once it's back.`
}

export function startingPlaceWaitStatement(computerName: string) {
  return `${computerName} is starting up; this Task's turn waits for its place there and starts once it's ready.`
}

export function updatingPlaceWaitStatement(computerName: string) {
  return `${computerName} is finishing an update and takes no work until it keeps the update; this Task's turn waits for its place there and starts once it does.`
}

export function updatingOlderPlaceWaitStatement(computerName: string) {
  return `${computerName} runs an older Outer than this computer and was asked to update; this Task's turn waits for its place there and starts once ${computerName} runs the newer one.`
}

export function olderPlaceWaitStatement(computerName: string) {
  return `${computerName} runs an older Outer than this computer and needs an update; this Task's turn waits for its place there and starts once ${computerName} runs the newer one.`
}

export function unreachedComputerMessage(computerName: string) {
  return `No access to ${computerName} right now.`
}

export function refusedOnComputer(input: {
  readonly computer: string
  readonly refusal: string
}) {
  return `${input.computer} refused it: ${namingComputer(input.refusal, input.computer)}`
}

export function namedIn(value: Json, computerName: string): Json {
  if (Array.isArray(value))
    return value.map((item) => namedIn(item, computerName))
  return Option.match(decodeJsonObject(value), {
    onNone: () => value,
    onSome: (object) =>
      Object.fromEntries(
        Object.entries(object).map(([key, field]) => [
          key,
          Predicate.isString(field) && REASON_FIELDS.has(key)
            ? namingComputer(field, computerName)
            : namedIn(field, computerName),
        ]),
      ),
  })
}

export function mentionsThisComputer(text: string) {
  return MENTIONS_THIS_COMPUTER.test(text)
}

export function namingComputerIn<A, Encoded extends Json>(input: {
  readonly schema: Schema.Codec<A, Encoded>
  readonly value: Encoded
  readonly computerName: string
}) {
  return Schema.decodeUnknownEffect(input.schema)(
    namedIn(input.value, input.computerName),
  )
}
