import {
  ACCOUNT_SETTINGS_PATH,
  type AccountFileRefusal,
} from "@outer/gate/contracts/account-settings"
import { Effect, Option } from "effect"
import { declaredHarnessOptions } from "#outer/processor-setup/processor-setup-service"
import { accountSettingsFile } from "#outer/users/account-files"

export function undeclaredHarnessOptions(input: {
  readonly personId: string
  readonly files: ReadonlyArray<{
    readonly path: string
    readonly content: string | null
  }>
}) {
  return Effect.gen(function* () {
    const file = input.files.find(
      (candidate) => candidate.path === ACCOUNT_SETTINGS_PATH,
    )
    if (file === undefined || file.content === null) return []
    const settings = yield* accountSettingsFile
      .decode(file.content)
      .pipe(Effect.option)
    if (Option.isNone(settings)) return []
    const named = Object.entries(settings.value.agents ?? {}).flatMap(
      ([agentId, agent]) =>
        agent.harnesses.flatMap((harness) =>
          Object.entries(harness.options ?? {}).map(([option, on]) => ({
            agentId,
            processorId: harness.processorId,
            option,
            on,
          })),
        ),
    )
    if (named.length === 0) return []
    const declared = yield* declaredHarnessOptions(input.personId)
    return named.flatMap(
      ({
        agentId,
        processorId,
        option,
        on,
      }): ReadonlyArray<AccountFileRefusal> =>
        declared
          .get(processorId)
          ?.some((candidate) => candidate.id === option) === true
          ? []
          : [
              {
                path: ACCOUNT_SETTINGS_PATH,
                message: `Agent "${agentId}" turns ${on ? "on" : "off"} the option "${option}" for the harness ${processorId}, which declares no such option.`,
                versionId: null,
              },
            ],
    )
  })
}
