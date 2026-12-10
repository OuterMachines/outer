import {
  Action,
  Resource,
  type ResourceObserverPublisher,
} from "@outer/constellation"
import { OuterNameSchema } from "@outer/gate/contracts/addresses"
import {
  ConfigDraftActionSchema,
  type ConfigDraftOutcome,
  ConfigDraftOutcomeSchema,
  ConfigDraftSubjectSchema,
  type ConfigDraftValues,
  ConfigDraftValuesSchema,
  CONFIG_DRAFT_KIND_FIELD_PREFIX,
  CONFIG_DRAFT_NETWORK_OFF,
  CONFIG_DRAFT_NETWORK_ON,
  CONFIG_DRAFT_SETTING_FIELD_PREFIX,
  configDraftAppliedByGateway,
  configDraftForm,
} from "@outer/gate/contracts/config-draft"
import type { AccountAgent } from "@outer/gate/contracts/account-settings"
import {
  type NetworkOptionChange,
  type NetworkOptionSettingValue,
  type NetworkOptionView,
  type NetworkOptionsView,
  networkOptionSettingFromText,
} from "@outer/gate/contracts/network-option"
import {
  type UserPluginAccounts,
  type UserPluginAccountsChangeInput,
  type UserPluginAccountsChangeResult,
  UserPluginAccountSignInSchema,
} from "@outer/gate/contracts/user-plugins"
import { PROVIDER_AUTHORIZATION_SESSION_TTL_MS } from "@outer/gate/contracts/users-auth"
import {
  Cause,
  Clock,
  Duration,
  Effect,
  Exit,
  Fiber,
  Option,
  Result,
  Schema,
  type Scope,
  type Types,
} from "effect"
import { OuterClientCreation, uploadFolder } from "#creation-data"
import {
  AGENT_ROLE_OFF,
  type AgentModel,
  agentModelValue,
  approvalModels,
  mergedCatalog,
  offeredModels,
  tupleFor,
  voiceModels,
  withAddedHarnessModels,
  withVoiceModel,
} from "#internal/agent-models"
import { OuterClientProviderConnections } from "#provider-connections-data"
import { devicePairingChanges, OuterClientComputers } from "#internal/computers"
import {
  DevicePairingKindSchema,
  DevicePairingSchema,
} from "#internal/computers-contract"
import { OuterClientPlugins } from "#internal/plugins"
import {
  DEVICE_CODE_POLL_RETRY_CEILING,
  DEVICE_CODE_POLL_SPACING,
  signInChanged,
} from "#internal/device-code-watch"
import {
  FoldersChangedFactSchema,
  foldersChanged,
} from "#internal/folder-facts"
import { OuterClientSetup } from "#internal/setup"
import { OuterClientNetworkOptions } from "#network-options-data"
import { OuterClientSpaceNavigation } from "#internal/space-navigation"
import {
  OuterClientSpaceThread,
  SpaceThreadAskDeliverySchema,
} from "#internal/space-thread"
import type { SpaceThreadConfigDraftSubmitInput } from "#internal/space-thread-contract"

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))

const ConfigDraftApplyInputSchema = Schema.Struct({
  space: OuterNameSchema,
  interactionRequestId: NonEmptyString,
  fieldId: NonEmptyString,
  decision: Schema.Literals(["submit", "discard"]),
  subject: ConfigDraftSubjectSchema,
  action: ConfigDraftActionSchema,
  target: Schema.optional(NonEmptyString),
  values: ConfigDraftValuesSchema,
  secrets: Schema.Record(Schema.String, Schema.String),
  images: Schema.Record(Schema.String, Schema.String),
  unusedImages: Schema.optional(Schema.Array(NonEmptyString)),
  labels: Schema.Record(Schema.String, Schema.String),
  applied: Schema.optional(ConfigDraftOutcomeSchema),
  upload: Schema.optional(
    Schema.Struct({
      uploadId: NonEmptyString,
      pack: Schema.instanceOf(Blob),
    }),
  ),
})
type ConfigDraftApplyInput = typeof ConfigDraftApplyInputSchema.Type
export type ConfigDraftApplyRequest = typeof ConfigDraftApplyInputSchema.Encoded

const ConfigDraftApplyFailureSchema = Schema.TaggedStruct(
  "ConfigDraftApplyFailure",
  {
    message: Schema.String,
    applied: Schema.optional(ConfigDraftOutcomeSchema),
  },
)
type ConfigDraftApplyFailure = typeof ConfigDraftApplyFailureSchema.Type

const failed = (message: string): ConfigDraftApplyFailure => ({
  _tag: "ConfigDraftApplyFailure",
  message,
})

const refused = (message: string) => () => failed(message)

const textOf = (values: ConfigDraftValues, id: string) => {
  const value = values[id]
  return typeof value === "string" ? value.trim() : ""
}

const listOf = (values: ConfigDraftValues, id: string) => {
  const value = values[id]
  return Array.isArray(value) ? value : []
}

const labelOf = (input: ConfigDraftApplyInput, value: string) =>
  input.labels[value] ?? value

type Applied = {
  readonly summary: string
  readonly target?: string
  readonly spaceId?: string | undefined
}

const requiredTarget = (input: ConfigDraftApplyInput) =>
  input.target === undefined
    ? Effect.fail(failed("Choose what to change first."))
    : Effect.succeed(input.target)

const spaceNamed = <A extends { readonly id: string; readonly slug: string }>(
  spaces: ReadonlyArray<A>,
  named: string,
) => spaces.find((space) => space.slug === named || space.id === named)

const spaceIdOf = (named: string) =>
  Effect.gen(function* () {
    const spaces = yield* (yield* OuterClientCreation).spaces()
    return spaceNamed(spaces, named)?.id
  }).pipe(Effect.orElseSucceed(() => undefined))

const withAgentRole = (
  agent: AccountAgent,
  role: "default" | "permission" | "voice",
  value: string,
  models: ReadonlyArray<AgentModel>,
): AccountAgent => {
  const current = agent[role]
  const stillHeld =
    current !== undefined &&
    (role === "voice" ||
      agent.harnesses.some(
        (harness) => harness.processorId === current.processorId,
      ))
  const { [role]: _previous, ...rest } = agent
  if (value === AGENT_ROLE_OFF) return rest
  if (current !== undefined && stillHeld && value === agentModelValue(current))
    return agent
  const model = models.find((candidate) => agentModelValue(candidate) === value)
  return model === undefined
    ? stillHeld
      ? agent
      : rest
    : { ...rest, [role]: tupleFor(model, current) }
}

const applyAgent = (input: ConfigDraftApplyInput) =>
  Effect.gen(function* () {
    const agentId = yield* requiredTarget(input)
    const connections = yield* OuterClientProviderConnections
    const unavailable = refused("Your agents could not be read.")
    const snapshot = yield* connections
      .command({ kind: "list" })
      .pipe(Effect.mapError(unavailable))
    const agents = snapshot.agents ?? {}
    const previous = agents[agentId]
    if (previous === undefined)
      return yield* Effect.fail(failed("That agent could not be found."))
    const main = yield* (yield* OuterClientSetup)
      .main({ kind: "main", models: "all" })
      .pipe(Effect.mapError(unavailable))
    const readSpace = (yield* OuterClientSpaceThread).readExecutionSettings
    const here =
      readSpace === undefined
        ? undefined
        : yield* readSpace({ space: input.space, models: "all" }).pipe(
            Effect.mapError(unavailable),
          )
    const catalog = mergedCatalog(
      here?.processors ?? [],
      main.execution?.processors ?? [],
    )
    const chosen = listOf(input.values, "harnesses")
    if (chosen.length === 0)
      return yield* Effect.fail(failed("Keep at least one harness."))
    const name = textOf(input.values, "name")
    const named: AccountAgent = {
      ...previous,
      ...(name === "" ? {} : { name }),
      harnesses: chosen.map(
        (processorId) =>
          previous.harnesses.find(
            (harness) => harness.processorId === processorId,
          ) ?? { processorId },
      ),
    }
    const offering = withAddedHarnessModels(named, previous, catalog)
    const defaulted = withAgentRole(
      offering,
      "default",
      textOf(input.values, "model"),
      offeredModels(offering, catalog),
    )
    const approving = withAgentRole(
      defaulted,
      "permission",
      textOf(input.values, "approval"),
      approvalModels(offering, catalog),
    )
    const voiced = withAgentRole(
      approving,
      "voice",
      textOf(input.values, "voice"),
      voiceModels(catalog),
    )
    const next = withVoiceModel(voiced, voiced.voice, catalog)
    yield* connections
      .command({ kind: "save_agents", agents: { ...agents, [agentId]: next } })
      .pipe(Effect.mapError(refused("The agent could not be saved.")))
    return {
      summary: `Updated the agent ${next.name}`,
      target: agentId,
    } satisfies Applied
  })

const createFolder = (input: ConfigDraftApplyInput) =>
  Effect.gen(function* () {
    const creation = yield* OuterClientCreation
    const spaces = yield* creation
      .spaces()
      .pipe(Effect.mapError((failure) => failed(failure.message)))
    const kindFields = Object.fromEntries(
      Object.entries(input.values).flatMap(([id, value]) =>
        id.startsWith(CONFIG_DRAFT_KIND_FIELD_PREFIX) &&
        typeof value === "string"
          ? [
              [
                id.slice(CONFIG_DRAFT_KIND_FIELD_PREFIX.length),
                value === "true" ? true : value === "false" ? false : value,
              ] as const,
            ]
          : [],
      ),
    )
    const connectionType = textOf(input.values, "connection_type")
    const folderPath = textOf(input.values, "folder")
    const computerId = textOf(input.values, "computer")
    if (textOf(input.values, "source") === "upload") {
      if (input.upload === undefined || computerId === "")
        return yield* Effect.fail(
          failed("Choose the files to send and the computer to keep them on."),
        )
      const uploaded = yield* uploadFolder({
        uploadId: input.upload.uploadId,
        computer: computerId,
        displayName: textOf(input.values, "name"),
        spaceIds: listOf(input.values, "spaces").flatMap((slug) => {
          const id = spaceNamed(spaces, slug)?.id
          return id === undefined ? [] : [id]
        }),
        pack: input.upload.pack,
      }).pipe(Effect.mapError((failure) => failed(failure.message)))
      return {
        summary: `Created the folder ${uploaded.displayName}`,
        target: uploaded.folderId,
      } satisfies Applied
    }
    const fromFolder =
      textOf(input.values, "source") !== "details" &&
      folderPath !== "" &&
      computerId !== ""
    const syncMode = textOf(input.values, "sync_mode")
    const created = yield* creation
      .create({
        kind: "folder",
        kindId: textOf(input.values, "kind"),
        displayName: textOf(input.values, "name"),
        ...(fromFolder
          ? {
              source: { computerId, path: folderPath },
              authority:
                syncMode === "direct"
                  ? ({ kind: "computer", computerId } as const)
                  : ({ kind: "lead" } as const),
            }
          : {}),
        spaceIds: listOf(input.values, "spaces").flatMap((slug) => {
          const id = spaceNamed(spaces, slug)?.id
          return id === undefined ? [] : [id]
        }),
        fields: kindFields,
        connectionType:
          connectionType === "secret_binding" ||
          connectionType === "external_session"
            ? connectionType
            : "app_connection",
        connectionId: textOf(input.values, "connection"),
      })
      .pipe(Effect.mapError((failure) => failed(failure.message)))
    if (created.kind !== "folder")
      return yield* Effect.fail(failed("The folder was not created."))
    return {
      summary: `Created the folder ${created.displayName}`,
      target: created.folderId,
    } satisfies Applied
  })

const addedComputerSummary = (added: string, update: string) => {
  if (update === "added")
    return `Added the computer ${added}, but it runs an older Outer, so update Outer on ${added} to use all features`
  if (update === "this")
    return `Added the computer ${added}, but this computer runs an older Outer, so update Outer on this computer to use all features`
  return `Added the computer ${added}`
}

const applyDevice = (input: ConfigDraftApplyInput) =>
  Effect.succeed({
    summary:
      textOf(input.values, "added") === ""
        ? `No ${textOf(input.values, "kind") === "computer" ? "computer was added" : "device was connected"}`
        : textOf(input.values, "kind") === "computer"
          ? addedComputerSummary(
              textOf(input.values, "added"),
              textOf(input.values, "update"),
            )
          : `Connected ${textOf(input.values, "added")}`,
  } satisfies Applied)

const NETWORK_FOLLOW_WITHIN = "15 minutes"
const NETWORK_REOPEN_GRACE_MS = 3_000

const networkSettled = (option: NetworkOptionView | undefined, on: boolean) =>
  option === undefined ||
  (option.on === on &&
    (on
      ? option.state === "ready" || option.state === "failed"
      : option.state === "off"))

const networkReached = (option: NetworkOptionView | undefined) =>
  option === undefined || option.addresses.length === 0
    ? ""
    : `; Outer is reached at ${option.addresses.map((address) => address.url).join(", ")}`

const networkOutcome = (input: {
  readonly done: string
  readonly on: boolean
  readonly option: NetworkOptionView | undefined
}) => {
  const { option } = input
  if (!input.on || option === undefined) return input.done
  switch (option.state) {
    case "ready":
      return `${input.done}${networkReached(option)}`
    case "failed":
      return `${input.done}, but it failed${option.message === null ? "" : `: ${option.message}`}`
    case "needs_you":
      return `${input.done}, but it still needs the person${option.message === null ? "" : `: ${option.message}`}`
    case "starting":
      return `${input.done}, but it is still starting${option.message === null ? "" : `: ${option.message}`}`
    case "off":
      return input.done
  }
  return option.state satisfies never
}

const optionOf = (view: NetworkOptionsView, optionId: string) =>
  view.options.find((option) => option.optionId === optionId)

const applyNetwork = (input: ConfigDraftApplyInput) =>
  Effect.gen(function* () {
    const networkOptions = yield* OuterClientNetworkOptions
    const optionId = yield* requiredTarget(input)
    const computerId = textOf(input.values, "computer")
    if (computerId === "")
      return yield* Effect.fail(failed("Choose a computer first."))
    const refusal = (failure: { readonly message: string }) =>
      failed(failure.message)
    const before = yield* networkOptions
      .read(computerId)
      .pipe(Effect.mapError(refusal))
    const option = optionOf(before, optionId)
    if (option === undefined)
      return yield* Effect.fail(
        failed(
          `${before.computer.name} has no network option ${labelOf(input, optionId)}.`,
        ),
      )
    const wanted = textOf(input.values, "on")
    const on =
      wanted === CONFIG_DRAFT_NETWORK_ON
        ? true
        : wanted === CONFIG_DRAFT_NETWORK_OFF
          ? false
          : option.on
    const settings: Record<string, NetworkOptionSettingValue> = {}
    for (const setting of option.settings) {
      const typed =
        input.values[`${CONFIG_DRAFT_SETTING_FIELD_PREFIX}${setting.key}`]
      if (typeof typed !== "string") continue
      const value = networkOptionSettingFromText(setting, typed)
      if (value === undefined)
        return yield* Effect.fail(
          failed(`${setting.label} does not take ${JSON.stringify(typed)}.`),
        )
      if (value !== setting.value) settings[setting.key] = value
    }
    const changedSettings = option.settings.filter(
      (setting) => settings[setting.key] !== undefined,
    )
    const turned = on !== option.on
    const change: Types.Mutable<NetworkOptionChange> = {}
    if (turned) change.on = on
    if (changedSettings.length > 0) change.settings = settings
    if (turned || changedSettings.length > 0)
      yield* networkOptions
        .change({ computerId, optionId, change })
        .pipe(Effect.mapError(refusal))
    const reopens = on && option.on && changedSettings.length > 0
    let unsettledSeen = false
    const followed = yield* networkOptions
      .follow({
        computerId,
        settled: (view, sinceMillis) => {
          if (!networkSettled(optionOf(view, optionId), on)) {
            unsettledSeen = true
            return false
          }
          return (
            !reopens || unsettledSeen || sinceMillis >= NETWORK_REOPEN_GRACE_MS
          )
        },
      })
      .pipe(
        Effect.timeoutOption(NETWORK_FOLLOW_WITHIN),
        Effect.mapError(refusal),
      )
    const after =
      followed._tag === "Some"
        ? followed.value
        : yield* networkOptions.read(computerId).pipe(Effect.mapError(refusal))
    const where = after.computer.name
    const changedNames = changedSettings
      .map((setting) => setting.label.toLowerCase())
      .join(", ")
    const done = turned
      ? `Turned ${on ? "on" : "off"} ${option.label} on ${where}${changedNames === "" ? "" : `, with its ${changedNames} changed`}`
      : changedNames === ""
        ? `${option.label} on ${where} was already ${on ? "on" : "off"}`
        : `Changed ${option.label}'s ${changedNames} on ${where}`
    return {
      summary: networkOutcome({ done, on, option: optionOf(after, optionId) }),
      target: optionId,
    } satisfies Applied
  })

const applyApp = (input: ConfigDraftApplyInput) =>
  Effect.gen(function* () {
    const plugins = yield* OuterClientPlugins
    const pluginId = yield* requiredTarget(input)
    const app = labelOf(input, pluginId)
    if (input.action === "connect") {
      const space = textOf(input.values, "space")
      if (space === "")
        return yield* Effect.fail(failed("Choose a Space first."))
      const settings = Object.fromEntries(
        [
          ...Object.entries(input.values).flatMap(([id, value]) =>
            typeof value === "string" ? [[id, value] as const] : [],
          ),
          ...Object.entries(input.secrets),
        ].flatMap(([id, value]) =>
          id.startsWith(CONFIG_DRAFT_KIND_FIELD_PREFIX) && value.trim() !== ""
            ? [[id.slice(CONFIG_DRAFT_KIND_FIELD_PREFIX.length), value.trim()]]
            : [],
        ),
      )
      if (Object.keys(settings).length === 0)
        return yield* Effect.fail(
          failed("Fill in what the app gave you first."),
        )
      yield* plugins
        .settings({ pluginId, space, values: settings })
        .pipe(
          Effect.mapError(
            refused(`The plugin ${app} could not be connected in that Space.`),
          ),
        )
      return {
        summary: `Connected the plugin ${app} in ${labelOf(input, space)}`,
        target: pluginId,
        spaceId: yield* spaceIdOf(space),
      } satisfies Applied
    }
    if (input.action === "link") {
      const code = textOf(input.values, "code")
      if (code === "")
        return yield* Effect.fail(failed("Type the pairing code first."))
      yield* plugins
        .link({ pluginId, code })
        .pipe(
          Effect.mapError(
            refused(
              "That code did not link an account. Message the app again for a new code.",
            ),
          ),
        )
      return {
        summary: `Linked your account in the plugin ${app}`,
        target: pluginId,
      } satisfies Applied
    }
    if (input.action === "grant") {
      yield* plugins
        .grantPermissions({ pluginId })
        .pipe(
          Effect.mapError(
            refused(`macOS could not be asked for ${app}'s permissions.`),
          ),
        )
      return {
        summary: `Asked macOS for ${app}'s permissions`,
        target: pluginId,
      } satisfies Applied
    }
    return yield* Effect.fail(failed("This card is no longer available."))
  })

const applyDraft = (input: ConfigDraftApplyInput) => {
  switch (input.subject) {
    case "agent":
      return applyAgent(input)
    case "folder":
      return input.action === "create"
        ? createFolder(input)
        : Effect.fail(failed("This card is no longer available."))
    case "device":
      return applyDevice(input)
    case "app":
      return applyApp(input)
    case "plugin_account":
      return Effect.fail(failed("Add the account on the card first."))
    case "network":
      return applyNetwork(input)
    default:
      return Effect.fail(failed("This card is no longer available."))
  }
}

const outcomeOf = (
  input: ConfigDraftApplyInput,
  applied: Applied | undefined,
): ConfigDraftOutcome => {
  const form = configDraftForm(input)
  if (applied === undefined)
    return {
      outcome: "discarded",
      summary: `${form?.title ?? "The change"} was cancelled.`,
    }
  const { code: _code, ...values } = input.values
  const outcome: Types.Mutable<ConfigDraftOutcome> = {
    outcome: "applied",
    summary: applied.summary,
    values,
  }
  const target = applied.target ?? input.target
  if (target !== undefined) outcome.target = target
  if (applied.spaceId !== undefined) outcome.spaceId = applied.spaceId
  return outcome
}

const answered = (
  input: ConfigDraftApplyInput,
  outcome: ConfigDraftOutcome,
  delivery: typeof SpaceThreadAskDeliverySchema.Type,
) => ({
  interactionRequestId: input.interactionRequestId,
  subject: input.subject,
  action: input.action,
  outcome,
  delivery,
})

const leaveDeletedSpace = () =>
  Effect.gen(function* () {
    const main = yield* (yield* OuterClientSetup).main({ kind: "main" })
    yield* (yield* OuterClientSpaceNavigation).openSpace(main.slug, {
      replace: true,
    })
  }).pipe(Effect.ignore)

const startSetups = (pluginIds: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const plugins = yield* OuterClientPlugins
    yield* Effect.forEach(
      pluginIds,
      (pluginId) => plugins.setup({ pluginId }).pipe(Effect.ignore),
      { discard: true },
    )
  })

const submitOnGateway = (input: ConfigDraftApplyInput) =>
  Effect.gen(function* () {
    const submit = (yield* OuterClientSpaceThread).submitConfigDraft
    if (submit === undefined)
      return yield* Effect.fail(failed("Changes are unavailable here."))
    const submission: Types.Mutable<SpaceThreadConfigDraftSubmitInput> = {
      space: input.space,
      interactionRequestId: input.interactionRequestId,
      values: input.values,
    }
    if (input.target !== undefined) submission.target = input.target
    if (Object.keys(input.images).length > 0) submission.images = input.images
    if (input.unusedImages !== undefined && input.unusedImages.length > 0)
      submission.unshownImages = input.unusedImages
    const submitted = yield* submit(submission).pipe(
      Effect.mapError((failure) =>
        failed(failure.refusal ?? "The change could not be made. Try again."),
      ),
    )
    const { outcome } = submitted
    if (submitted.needsSetup !== undefined)
      yield* startSetups(submitted.needsSetup)
    if (
      input.subject === "space" &&
      input.action === "delete" &&
      outcome.target === input.space
    ) {
      yield* leaveDeletedSpace()
      return answered(input, outcome, "answered")
    }
    if (submitted.answered || submitted.askingSpaceDeleted === true)
      return answered(input, outcome, "answered")
    return yield* Effect.fail({
      ...failed(
        `${outcome.summary}, but the agent could not be told yet. Try again to tell it.`,
      ),
      applied: outcome,
    })
  })

const applyAndAnswer = (input: ConfigDraftApplyInput) =>
  Effect.gen(function* () {
    const spaceThread = yield* OuterClientSpaceThread
    if (spaceThread.answerAsk === undefined)
      return yield* Effect.fail(failed("Answers are unavailable here."))
    if (
      input.applied === undefined &&
      input.decision === "submit" &&
      configDraftAppliedByGateway(input)
    )
      return yield* submitOnGateway(input)
    const applied: Applied | undefined =
      input.applied === undefined && input.decision === "submit"
        ? yield* applyDraft(input)
        : undefined
    const outcome = input.applied ?? outcomeOf(input, applied)
    const delivery = yield* spaceThread
      .answerAsk({
        space: input.space,
        interactionRequestId: input.interactionRequestId,
        configAnswer: { fieldId: input.fieldId, value: outcome },
      })
      .pipe(
        Effect.mapError(() =>
          outcome.outcome === "applied"
            ? {
                ...failed(
                  `${outcome.summary}, but the agent could not be told yet. Try again to tell it.`,
                ),
                applied: outcome,
              }
            : failed("The draft could not be cancelled. Try again."),
        ),
      )
    return answered(input, outcome, delivery)
  })

const ConfigDraftSubmissionResultSchema = Schema.Union([
  Schema.TaggedStruct("finished", { outcome: ConfigDraftOutcomeSchema }),
  Schema.TaggedStruct("failed", {
    message: Schema.String,
    applied: Schema.optional(ConfigDraftOutcomeSchema),
  }),
])
type ConfigDraftSubmissionResult = typeof ConfigDraftSubmissionResultSchema.Type

const ConfigDraftSubmissionSchema = Schema.Struct({
  attempt: Schema.Int,
  decision: ConfigDraftApplyInputSchema.fields.decision,
  values: ConfigDraftValuesSchema,
  target: Schema.optional(NonEmptyString),
  result: Schema.optional(ConfigDraftSubmissionResultSchema),
})
export type ConfigDraftSubmission = typeof ConfigDraftSubmissionSchema.Type

const submissions = new Map<string, ConfigDraftSubmission>()
const submissionObservers = new Set<{
  readonly interactionRequestId: string
  readonly publish: ResourceObserverPublisher<
    typeof ConfigDraftSubmissionSchema.Encoded | null
  >
}>()

const finishedObservers = new Set<
  ResourceObserverPublisher<ReadonlyArray<string>>
>()

const configDraftFinished = (interactionRequestId: string) =>
  submissions.get(interactionRequestId)?.result?._tag === "finished"

export const finishedConfigDrafts = () =>
  [...submissions.keys()].filter(configDraftFinished)

const recordSubmission = (
  interactionRequestId: string,
  submission: ConfigDraftSubmission,
) =>
  Effect.gen(function* () {
    submissions.set(interactionRequestId, submission)
    yield* Effect.forEach(
      [...submissionObservers].filter(
        (observer) => observer.interactionRequestId === interactionRequestId,
      ),
      (observer) => observer.publish.live(submission),
      { discard: true },
    )
    if (submission.result?._tag === "finished")
      yield* Effect.forEach(
        [...finishedObservers],
        (publish) => publish.live(finishedConfigDrafts()),
        { discard: true },
      )
  })

export const configDraftSubmission = (interactionRequestId: string) =>
  submissions.get(interactionRequestId)

const ConfigDraftSubmissionInputSchema = Schema.Struct({
  interactionRequestId: NonEmptyString,
})

export const ConfigDraftSubmissionResource = Resource.define({
  id: "space-thread.config-draft.submission",
  input: ConfigDraftSubmissionInputSchema,
  value: Schema.NullOr(ConfigDraftSubmissionSchema),
  failure: Schema.Never,
  requires: [] as const,
  key: {
    codec: Schema.String,
    select: ({ interactionRequestId }) =>
      `config-draft-submission:${interactionRequestId}`,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof ConfigDraftSubmissionInputSchema.Type
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof ConfigDraftSubmissionSchema.Encoded | null
    >
  }): Effect.Effect<void, never, Scope.Scope> =>
    Effect.gen(function* () {
      const observer = {
        interactionRequestId: input.input.interactionRequestId,
        publish: input.publish,
      }
      yield* input.publish.initial(
        submissions.get(observer.interactionRequestId) ?? null,
      )
      yield* input.publish.drain
      submissionObservers.add(observer)
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          submissionObservers.delete(observer)
        }),
      )
      yield* Effect.never
    }),
})

export const FinishedConfigDraftsResource = Resource.define({
  id: "space-thread.config-draft.finished",
  input: Schema.Struct({}),
  value: Schema.Array(NonEmptyString),
  failure: Schema.Never,
  requires: [] as const,
  key: {
    codec: Schema.String,
    select: () => "config-draft-finished",
  },
  mode: "observer",
  refreshOn: "none",
  acquire: ({
    publish,
  }: {
    readonly publish: ResourceObserverPublisher<ReadonlyArray<string>>
  }): Effect.Effect<void, never, Scope.Scope> =>
    Effect.gen(function* () {
      yield* publish.initial(finishedConfigDrafts())
      yield* publish.drain
      finishedObservers.add(publish)
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          finishedObservers.delete(publish)
        }),
      )
      yield* Effect.never
    }),
})

const submissionResult = (
  exit: Exit.Exit<
    { readonly outcome: ConfigDraftOutcome },
    ConfigDraftApplyFailure
  >,
): ConfigDraftSubmissionResult =>
  Exit.isSuccess(exit)
    ? { _tag: "finished", outcome: exit.value.outcome }
    : Option.match(Cause.findErrorOption(exit.cause), {
        onNone: () => ({
          _tag: "failed",
          message: "The change could not be finished. Try again.",
        }),
        onSome: (failure) => ({
          _tag: "failed",
          message: failure.message,
          ...(failure.applied === undefined
            ? {}
            : { applied: failure.applied }),
        }),
      })

const startDraft = (input: ConfigDraftApplyInput) =>
  Effect.gen(function* () {
    const attempt =
      (submissions.get(input.interactionRequestId)?.attempt ?? 0) + 1
    const submission: ConfigDraftSubmission = {
      attempt,
      decision: input.decision,
      values: input.values,
      ...(input.target === undefined ? {} : { target: input.target }),
    }
    yield* recordSubmission(input.interactionRequestId, submission)
    return yield* applyAndAnswer(input).pipe(
      Effect.onExit((exit) =>
        recordSubmission(input.interactionRequestId, {
          ...submission,
          result: submissionResult(exit),
        }),
      ),
      Effect.forkDetach({ startImmediately: true }),
    )
  })

const submitDraft = (input: ConfigDraftApplyInput) =>
  Effect.flatMap(startDraft(input), Fiber.join)

export const ConfigDraftApplyAction = Action.define({
  id: "space-thread.config-draft.apply",
  input: ConfigDraftApplyInputSchema,
  success: Schema.Struct({
    interactionRequestId: NonEmptyString,
    subject: ConfigDraftSubjectSchema,
    action: ConfigDraftActionSchema,
    outcome: ConfigDraftOutcomeSchema,
    delivery: SpaceThreadAskDeliverySchema,
  }),
  failure: ConfigDraftApplyFailureSchema,
  requires: [
    OuterClientSpaceThread,
    OuterClientCreation,
    OuterClientProviderConnections,
    OuterClientComputers,
    OuterClientPlugins,
    OuterClientSetup,
    OuterClientSpaceNavigation,
    OuterClientNetworkOptions,
  ],
  concurrency: { policy: "serialize" },
  outcomeFacts: {
    codec: FoldersChangedFactSchema,
    map: (success) =>
      success.outcome.outcome === "applied" &&
      (success.subject === "folder" ||
        (success.subject === "space" && success.action === "delete"))
        ? foldersChanged
        : [],
  },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) => submitDraft(input),
})

export const NetworkDraftAction = Action.define({
  id: "space-thread.config-draft.network",
  input: ConfigDraftApplyInputSchema,
  success: Schema.Struct({ interactionRequestId: NonEmptyString }),
  failure: ConfigDraftApplyFailureSchema,
  requires: ConfigDraftApplyAction.requires,
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) =>
    startDraft(input).pipe(
      Effect.as({ interactionRequestId: input.interactionRequestId }),
    ),
})

const DeviceDraftCodeInputSchema = Schema.Struct({
  space: OuterNameSchema,
  interactionRequestId: NonEmptyString,
  fieldId: NonEmptyString,
  kind: DevicePairingKindSchema,
})

const devicePairings = new Map<string, string>()

const finishWhenPaired = (
  input: typeof DeviceDraftCodeInputSchema.Type,
  pairingId: string,
  computerId: string | undefined,
) =>
  Effect.gen(function* () {
    const computers = yield* OuterClientComputers
    const changed = yield* devicePairingChanges(computers, computerId)
    let progress = yield* computers.pairingProgress(pairingId, computerId)
    while (progress.status === "waiting") {
      yield* changed
      progress = yield* computers.pairingProgress(pairingId, computerId)
    }
    if (
      progress.added === null ||
      devicePairings.get(input.interactionRequestId) !== pairingId ||
      submissions.has(input.interactionRequestId)
    )
      return
    yield* submitDraft({
      space: input.space,
      interactionRequestId: input.interactionRequestId,
      fieldId: input.fieldId,
      decision: "submit",
      subject: "device",
      action: "create",
      values: {
        kind: input.kind,
        added: progress.added.name,
        ...(progress.added.update === undefined
          ? {}
          : { update: progress.added.update }),
      },
      secrets: {},
      images: {},
      labels: {},
    })
  }).pipe(Effect.ignore, Effect.scoped)

export const DeviceDraftCodeAction = Action.define({
  id: "space-thread.config-draft.device-code",
  input: DeviceDraftCodeInputSchema,
  success: Schema.Struct({ pairing: DevicePairingSchema }),
  failure: ConfigDraftApplyFailureSchema,
  requires: ConfigDraftApplyAction.requires,
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const pairing = yield* (yield* OuterClientComputers)
        .makePairing(input.kind, {
          interactionRequestId: input.interactionRequestId,
        })
        .pipe(
          Effect.mapError((failure) =>
            failed(failure.message ?? "A code could not be made. Try again."),
          ),
        )
      devicePairings.set(input.interactionRequestId, pairing.pairingId)
      yield* finishWhenPaired(
        input,
        pairing.pairingId,
        pairing.computer?.computerId,
      ).pipe(Effect.forkDetach({ startImmediately: true }))
      return { pairing }
    }),
})

const AccountDraftStepSchema = Schema.Union([
  Schema.TaggedStruct("paste", {
    secret: Schema.String,
    fields: Schema.Record(Schema.String, Schema.String),
  }),
  Schema.TaggedStruct("sign_in", {}),
  Schema.TaggedStruct("answer", {
    loginId: NonEmptyString,
    value: Schema.String,
  }),
  Schema.TaggedStruct("cancel", { loginId: NonEmptyString }),
])

const AccountDraftInputSchema = Schema.Struct({
  space: OuterNameSchema,
  interactionRequestId: NonEmptyString,
  fieldId: NonEmptyString,
  pluginId: NonEmptyString,
  appId: NonEmptyString,
  pluginName: NonEmptyString,
  kindId: NonEmptyString,
  kindLabel: NonEmptyString,
  label: Schema.optional(NonEmptyString),
  before: Schema.Array(Schema.String),
  step: AccountDraftStepSchema,
})
export type AccountDraftInput = typeof AccountDraftInputSchema.Type

type AccountSignIn = UserPluginAccountsChangeResult["signIn"]

const accountSignIns = new Map<string, AccountSignIn>()
const accountSignInObservers = new Set<{
  readonly interactionRequestId: string
  readonly publish: ResourceObserverPublisher<
    typeof UserPluginAccountSignInSchema.Encoded | null
  >
}>()

const recordAccountSignIn = (
  interactionRequestId: string,
  signIn: AccountSignIn,
) =>
  Effect.gen(function* () {
    accountSignIns.set(interactionRequestId, signIn)
    yield* Effect.forEach(
      [...accountSignInObservers].filter(
        (observer) => observer.interactionRequestId === interactionRequestId,
      ),
      (observer) => observer.publish.live(signIn),
      { discard: true },
    )
  })

export const AccountDraftSignInResource = Resource.define({
  id: "space-thread.config-draft.account-sign-in",
  input: ConfigDraftSubmissionInputSchema,
  value: Schema.NullOr(UserPluginAccountSignInSchema),
  failure: Schema.Never,
  requires: [] as const,
  key: {
    codec: Schema.String,
    select: ({ interactionRequestId }) =>
      `config-draft-account-sign-in:${interactionRequestId}`,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof ConfigDraftSubmissionInputSchema.Type
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof UserPluginAccountSignInSchema.Encoded | null
    >
  }): Effect.Effect<void, never, Scope.Scope> =>
    Effect.gen(function* () {
      const observer = {
        interactionRequestId: input.input.interactionRequestId,
        publish: input.publish,
      }
      yield* input.publish.initial(
        accountSignIns.get(observer.interactionRequestId) ?? null,
      )
      yield* input.publish.drain
      accountSignInObservers.add(observer)
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          accountSignInObservers.delete(observer)
        }),
      )
      yield* Effect.never
    }),
})

type AccountChanged = {
  readonly accounts: UserPluginAccounts | null
  readonly accountId: string | null
}

const answerAccount = (input: AccountDraftInput, changed: AccountChanged) =>
  Effect.gen(function* () {
    if (configDraftFinished(input.interactionRequestId)) return
    const before = new Set(input.before)
    const added = changed.accounts?.accounts.find((account) =>
      changed.accountId === null
        ? !before.has(account.accountId) && account.kindId === input.kindId
        : account.accountId === changed.accountId,
    )
    const already = added !== undefined && before.has(added.accountId)
    const wanted = input.label
    const name =
      added === undefined
        ? undefined
        : wanted === undefined || wanted === added.label
          ? added.label
          : yield* (yield* OuterClientPlugins)
              .accounts({
                pluginId: input.pluginId,
                change: {
                  action: "rename",
                  accountId: added.accountId,
                  label: wanted,
                },
              })
              .pipe(
                Effect.as(wanted),
                Effect.orElseSucceed(() => added.label),
              )
    const values: ConfigDraftValues =
      added === undefined || name === undefined
        ? { kind: input.kindId }
        : {
            kind: input.kindId,
            label: name,
            default: added.default ? "yes" : "no",
          }
    const applied: ConfigDraftOutcome = {
      outcome: "applied",
      summary:
        added === undefined || name === undefined
          ? `Added an account to ${input.pluginName} (${input.kindLabel})`
          : `${already ? "Updated" : "Added"} ${name} ${already ? "on" : "to"} ${input.pluginName} (${input.kindLabel})${already ? ", which was already added" : ""}${added.default ? ", as the default account" : ""}`,
      target: input.appId,
      values,
    }
    yield* submitDraft({
      space: input.space,
      interactionRequestId: input.interactionRequestId,
      fieldId: input.fieldId,
      decision: "submit",
      subject: "plugin_account",
      action: "create",
      target: input.appId,
      values,
      secrets: {},
      images: {},
      labels: {},
      applied,
    })
  })

const accountChange = (
  input: AccountDraftInput,
  change: UserPluginAccountsChangeInput,
) =>
  Effect.gen(function* () {
    return yield* (yield* OuterClientPlugins)
      .accounts({ pluginId: input.pluginId, change })
      .pipe(
        Effect.mapError((failure) =>
          failed(failure.refusal ?? "The account could not be added."),
        ),
      )
  })

const signInDeadline = (expiresAt: string | undefined) =>
  Effect.gen(function* () {
    const recorded =
      expiresAt === undefined ? Number.NaN : Date.parse(expiresAt)
    if (Number.isFinite(recorded)) return recorded
    return (
      (yield* Clock.currentTimeMillis) + PROVIDER_AUTHORIZATION_SESSION_TTL_MS
    )
  })

const currentLogin = (interactionRequestId: string) => {
  const step = accountSignIns.get(interactionRequestId)?.step
  return step !== undefined && "loginId" in step ? step.loginId : undefined
}

const finishWhenSignedIn = (
  input: AccountDraftInput,
  loginId: string,
  expiresAt: string | undefined,
) =>
  Effect.gen(function* () {
    const deadline = yield* signInDeadline(expiresAt)
    const changed = yield* signInChanged(
      (yield* OuterClientPlugins).signInChanges,
    )
    let failures = 0
    while (currentLogin(input.interactionRequestId) === loginId) {
      const polled = yield* Effect.result(
        (yield* OuterClientPlugins).accounts({
          pluginId: input.pluginId,
          change: { action: "sign_in_continue", loginId },
        }),
      )
      if (currentLogin(input.interactionRequestId) !== loginId) return
      if (Result.isFailure(polled)) {
        failures += 1
        const delay = Duration.min(
          Duration.times(DEVICE_CODE_POLL_SPACING, 2 ** Math.min(failures, 16)),
          DEVICE_CODE_POLL_RETRY_CEILING,
        )
        if (
          polled.failure.refusal !== undefined ||
          (yield* Clock.currentTimeMillis) + Duration.toMillis(delay) > deadline
        ) {
          yield* recordAccountSignIn(input.interactionRequestId, {
            kindId: input.kindId,
            step: {
              state: "error",
              message:
                polled.failure.refusal ??
                "The sign-in could not continue. Start it again.",
            },
          })
          return
        }
        yield* Effect.sleep(delay)
        continue
      }
      failures = 0
      yield* recordAccountSignIn(
        input.interactionRequestId,
        polled.success.signIn,
      )
      const state = polled.success.signIn?.step.state
      if (state === "success") yield* answerAccount(input, polled.success)
      if (state !== "authorize") return
      yield* changed
    }
  }).pipe(Effect.ignore, Effect.scoped)

const followSignIn = (
  input: AccountDraftInput,
  result: AccountChanged & { readonly signIn: AccountSignIn },
) =>
  Effect.gen(function* () {
    yield* recordAccountSignIn(input.interactionRequestId, result.signIn)
    const step = result.signIn?.step
    if (step?.state === "success") yield* answerAccount(input, result)
    if (step?.state === "authorize")
      yield* finishWhenSignedIn(input, step.loginId, step.expiresAt).pipe(
        Effect.forkDetach({ startImmediately: true }),
      )
  })

const runAccountDraft = (input: AccountDraftInput) =>
  Effect.gen(function* () {
    const step = input.step
    switch (step._tag) {
      case "paste": {
        const secret = step.secret.trim()
        if (secret === "") return yield* Effect.fail(failed("Paste it first."))
        const result = yield* accountChange(input, {
          action: "add",
          kindId: input.kindId,
          secret,
          ...(Object.keys(step.fields).length === 0
            ? {}
            : { fields: step.fields }),
        })
        yield* answerAccount(input, result)
        return { signIn: null }
      }
      case "sign_in": {
        const result = yield* accountChange(input, {
          action: "sign_in",
          kindId: input.kindId,
        })
        yield* followSignIn(input, result)
        return { signIn: result.signIn }
      }
      case "answer": {
        const result = yield* accountChange(input, {
          action: "sign_in_continue",
          loginId: step.loginId,
          value: step.value,
        })
        yield* followSignIn(input, result)
        return { signIn: result.signIn }
      }
      case "cancel": {
        yield* recordAccountSignIn(input.interactionRequestId, null)
        yield* accountChange(input, {
          action: "sign_in_cancel",
          loginId: step.loginId,
        }).pipe(Effect.ignore)
        return { signIn: null }
      }
    }
    return step satisfies never
  })

export const AccountDraftAction = Action.define({
  id: "space-thread.config-draft.account",
  input: AccountDraftInputSchema,
  success: Schema.Struct({
    signIn: Schema.NullOr(UserPluginAccountSignInSchema),
  }),
  failure: ConfigDraftApplyFailureSchema,
  requires: ConfigDraftApplyAction.requires,
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) => runAccountDraft(input),
})
