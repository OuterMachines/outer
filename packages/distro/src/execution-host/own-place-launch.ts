import {
  harnessTestScratchEnvironment,
  type OwnerOsAccountRecord,
  refuseRealHarnessHome,
} from "@outer/services/execution-host"
import { Effect } from "effect"

const PLACE_PULSE_ASKED = "asked"

export function ownPlaceLaunchDeclaration(input: {
  readonly account: OwnerOsAccountRecord
  readonly personPath: ReadonlyArray<string>
  readonly taskApi:
    | {
        readonly inherited: Readonly<Record<string, string>>
        readonly clientDirectory: string
      }
    | undefined
}) {
  return Effect.gen(function* () {
    yield* refuseRealHarnessHome({
      environment: { HOME: input.account.homeDirectory },
      homeRequired: true,
    })
    return {
      ...input.taskApi?.inherited,
      ...(yield* harnessTestScratchEnvironment),
      OUTER_EXECUTION_ISOLATION: "own",
      OUTER_PLACE_PULSE: PLACE_PULSE_ASKED,
      HOME: input.account.homeDirectory,
      USER: input.account.username,
      LOGNAME: input.account.username,
      SHELL: input.account.loginShell,
      PATH: [
        ...(input.taskApi === undefined ? [] : [input.taskApi.clientDirectory]),
        ...input.personPath,
      ].join(":"),
      TMPDIR: "/tmp",
      TMP: "/tmp",
      TEMP: "/tmp",
    }
  })
}

export function isolatedLaunchDeclaration(
  declaration: Readonly<Record<string, string | undefined>>,
) {
  return Effect.gen(function* () {
    yield* refuseRealHarnessHome({
      environment: declaration,
      homeRequired: false,
    })
    return {
      ...declaration,
      ...(yield* harnessTestScratchEnvironment),
      OUTER_PLACE_PULSE: PLACE_PULSE_ASKED,
    }
  })
}
