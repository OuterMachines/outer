import { COMPUTER_SETUP_NOT_SUPPORTED_EXIT_CODE } from "@outer/gate/contracts/computer-setup"
import { Config, Effect, FileSystem, Option, Path } from "effect"
import { sha256Hex } from "#outer/crypto/hash"

const SPOOL_NAME = /^[a-z0-9][a-z0-9.-]*$/u
const POLL_SPACING = "1 second"
const POLLS_BEFORE_GIVING_UP = 3600

export const computerSetupSpool = Config.String("OUTER_SETUP_SPOOL").pipe(
  Config.option,
  Effect.orElseSucceed(() => Option.none<string>()),
)

export type SpooledRootStep =
  | { readonly kind: "applied" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "not_supported"; readonly message: string }

const readTrimmed = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => null))
  })

const recordedFailure = (input: {
  readonly recorded: string | null
  readonly digest: string
}): SpooledRootStep | null => {
  if (input.recorded === null) return null
  const [digest, code, ...reason] = input.recorded.split("\n")
  if (digest?.trim() !== input.digest) return null
  const message =
    reason.join(" ").trim() ||
    "The setup script did not finish on this computer."
  return code?.trim() === String(COMPUTER_SETUP_NOT_SUPPORTED_EXIT_CODE)
    ? { kind: "not_supported", message }
    : { kind: "failed", message }
}

export function spoolRootStep(input: {
  readonly spool: string
  readonly name: string
  readonly request: string
  readonly runAgain: boolean
}) {
  return Effect.gen(function* () {
    if (!SPOOL_NAME.test(input.name))
      return {
        kind: "failed",
        message: `The plugin id ${input.name} cannot name a setup on this computer.`,
      } satisfies SpooledRootStep
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const digest = yield* sha256Hex([input.request])
    const file = (suffix: string) =>
      path.join(input.spool, `${input.name}.${suffix}`)
    const applied = () =>
      readTrimmed(file("applied")).pipe(
        Effect.map((recorded) => recorded?.trim() === digest),
      )
    if (input.runAgain) yield* fs.remove(file("applied"), { force: true })
    else if (yield* applied())
      return { kind: "applied" } satisfies SpooledRootStep
    yield* fs.remove(file("failed"), { force: true })
    const running = yield* readTrimmed(file("running"))
    const waiting = yield* readTrimmed(file("request"))
    if (running !== input.request && waiting !== input.request) {
      yield* fs.writeFileString(`${file("request")}.partial`, input.request)
      yield* fs.rename(`${file("request")}.partial`, file("request"))
    }
    for (let poll = 0; poll < POLLS_BEFORE_GIVING_UP; poll += 1) {
      yield* Effect.sleep(POLL_SPACING)
      if (yield* applied()) return { kind: "applied" } satisfies SpooledRootStep
      const failed = recordedFailure({
        recorded: yield* readTrimmed(file("failed")),
        digest,
      })
      if (failed !== null) return failed
    }
    return {
      kind: "failed",
      message: "The setup script did not finish within an hour.",
    } satisfies SpooledRootStep
  })
}
