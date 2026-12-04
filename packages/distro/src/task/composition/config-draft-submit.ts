import type {
  ConfigDraftOutcome,
  ConfigDraftValues,
} from "@outer/gate/contracts/config-draft"
import type { QuestionConfigField } from "@outer/gate/contracts/question"
import { Context, Data, type Effect } from "effect"

export type ConfigDraftPersonForm = {
  readonly target?: string | undefined
  readonly images: Readonly<Record<string, string>>
  readonly unshownImages: ReadonlyArray<string>
  readonly allowPasswords: boolean
}

export type ConfigDraftSubmission = {
  readonly personId: string
  readonly spaceId: string
  readonly field: QuestionConfigField
  readonly changes: ConfigDraftValues
  readonly form?: ConfigDraftPersonForm | undefined
}

export type ConfigDraftApplied = {
  readonly outcome: ConfigDraftOutcome
  readonly needsSetup: ReadonlyArray<string>
  readonly deletedSpaceId?: string | undefined
}

export class ConfigDraftNotSubmitted extends Data.TaggedError(
  "ConfigDraftNotSubmitted",
)<{
  readonly code: "config_for_the_person" | "config_invalid" | "config_failed"
  readonly message: string
}> {}

export type ConfigDraftSubmitApi = {
  readonly submit: (
    input: ConfigDraftSubmission,
  ) => Effect.Effect<ConfigDraftApplied, ConfigDraftNotSubmitted>
}

export class ConfigDraftSubmit extends Context.Service<
  ConfigDraftSubmit,
  ConfigDraftSubmitApi
>()("@outer/distro/ConfigDraftSubmit") {}
