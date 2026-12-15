import { clearAttachedBlobs } from "#internal/attachment-blobs"
import {
  ServedPortRefSchema,
  ServedPortViewSchema,
  type ServedPortRef,
  type ServedPortView,
} from "@outer/gate/contracts/served-port"
import {
  type SpacePlaceRunning,
  SpacePlaceRunningSchema,
} from "@outer/gate/contracts/computer-setup"
import {
  type JoinTokenCreated,
  JoinTokenCreatedSchema,
  type JoinTokenCreateInput,
  JoinTokenCreateInputSchema,
  JoinAddressChoiceSchema,
  JoinedPlaceViewSchema,
  JoinListenerViewSchema,
  JoinTokenViewSchema,
} from "@outer/gate/contracts/joined-place"
import {
  JoinedSharedSpaceJoinInputSchema,
  JoinedSharedSpaceSchema,
  SharedSpaceAccountsResponseSchema,
  SharedSpaceInviteCreatedSchema,
  SharedSpaceInviteCreateInputSchema,
  SharedSpaceMemberSchema,
  SharedSpaceMemberUpdateInputSchema,
  SharedSpaceSharingOverviewSchema,
  type JoinedSharedSpace,
  type JoinedSharedSpaceJoinInput,
  type SharedSpaceAccountsResponse,
  type SharedSpaceInviteCreated,
  type SharedSpaceInviteCreateInput,
  type SharedSpaceMember,
  type SharedSpaceMemberUpdateInput,
  type SharedSpaceSharingOverview,
} from "@outer/gate/contracts/shared-spaces"
import {
  SpaceThreadAskAnswerInputSchema,
  type SpaceThreadAskAnswerInput,
  type SpaceThreadConfigDraftSubmitInput,
} from "#internal/space-thread-contract"
import { projectSpaceThread } from "#internal/space-thread-projection"
import {
  forgetSpaceThreadOutboxEntry,
  keepSpaceThreadOutboxEntry,
  spaceThreadSendGivesUpAt,
} from "#internal/space-thread-outbox"
import { foldersChangedFacts } from "#internal/folder-facts"
import { installedDesktopShellBridge } from "#internal/desktop-shell-bridge"
import { SpaceIdentityPatchSchema } from "@outer/gate/contracts/spaces"
import { OuterNameSchema } from "@outer/gate/contracts/addresses"
import {
  MessageDiffFileSchema,
  type MessageDiffFile,
} from "@outer/gate/contracts/task-files"
import type { ConfigDraftSubmitted } from "@outer/gate/contracts/config-draft"
import type { Mutable } from "effect/Types"
import { type PlaceId, PlaceIdSchema } from "@outer/gate/contracts/place"
import {
  SpaceExecutionSetupSchema,
  SpaceMessageActionOperationSchema,
  type SpaceExecutionSetup,
} from "@outer/gate/contracts/space-messages"
import {
  Action,
  Command,
  Resource,
  type ResourceObserverPublisher,
  ViewState,
} from "@outer/constellation"
import type { OuterName } from "@outer/gate/contracts/addresses"
import {
  VmSetupStatusSchema,
  type VmSetupStatus,
} from "@outer/gate/contracts/vm-setup"
import {
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Queue,
  Random,
  type Redacted,
  Result,
  Schema,
  Scope,
  type Types,
} from "effect"

import {
  SpaceThreadAttachmentSchema,
  SpaceThreadCitationSchema,
  SpaceThreadMessageTargetSchema,
  spaceThreadTargetKey,
  type SpaceThreadMessageTarget,
  SpaceThreadCursorSchema,
  SpaceThreadHistoryPageSchema,
  SpaceThreadMessageSchema,
  SpaceThreadReactionSchema,
  SpaceThreadReplySchema,
  type SpaceThreadReply,
  SpaceThreadFolderSchema,
  SpaceThreadRootSchema,
  type SpaceThreadRoot,
  SpaceThreadRoutineSchema,
  type SpaceThreadRoutine,
  SpaceThreadAppSchema,
  type SpaceThreadApp,
  type SpaceThreadFolder,
  SpaceThreadTranscriptSchema,
  SpaceThreadDocumentsSchema,
  type SpaceThreadDocuments,
  SpaceThreadPluginViewsSchema,
  type SpaceThreadPluginViews,
  SpaceThreadPluginViewPageSchema,
  type SpaceThreadPluginViewPage,
  type SpaceThreadAttachment,
  type SpaceThreadCursor,
  type SpaceThreadHistoryPage,
  type SpaceThreadSettings,
  type SpaceThreadTranscript,
  type SpaceThreadTranscriptEncoded,
  SpaceThreadTaskGroupKeySchema,
  type SpaceThreadTaskGroupKey,
} from "#internal/space-thread-contract"

const OuterSpaceThreadResourceInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  space: OuterNameSchema,
})

export const OuterClientSpaceThreadUnavailable = Schema.TaggedStruct(
  "OuterClientSpaceThreadUnavailable",
  {
    version: Schema.Literal(1),
    reason: Schema.Literals(["space-not-found", "thread-unavailable"]),
    taskId: Schema.optional(Schema.NonEmptyString),
    refusal: Schema.optional(Schema.NonEmptyString),
    stopped: Schema.optional(Schema.Literal(true)),
    unreached: Schema.optional(Schema.Literal(true)),
    redacted: Schema.Literal(true),
  },
)
export type OuterClientSpaceThreadUnavailable =
  typeof OuterClientSpaceThreadUnavailable.Type

const cacheResetCallbacks = new Set<() => void>()

export const registerSpaceThreadCacheReset = (reset: () => void) => {
  cacheResetCallbacks.add(reset)
  return () => {
    cacheResetCallbacks.delete(reset)
  }
}

type SpaceThreadSendingFile = {
  readonly fileName: string
  readonly sentBytes: number
  readonly sizeBytes: number
}

const sendingFiles = new Map<string, SpaceThreadSendingFile>()
const sendingStops = new Map<string, Set<() => void>>()
const sendingWatchers = new Set<() => void>()

export const reportSendingFile = (
  messageId: string,
  file: SpaceThreadSendingFile | undefined,
) => {
  if (file === undefined) sendingFiles.delete(messageId)
  else sendingFiles.set(messageId, file)
  for (const watcher of sendingWatchers) watcher()
}

const sendingFileOf = (messageId: string) => sendingFiles.get(messageId)

const watchSendingFiles = (watcher: () => void) => {
  sendingWatchers.add(watcher)
  return () => {
    sendingWatchers.delete(watcher)
  }
}

export const whenSendingFileStopped = (messageId: string, stop: () => void) => {
  const stops = sendingStops.get(messageId) ?? new Set<() => void>()
  stops.add(stop)
  sendingStops.set(messageId, stops)
  return () => {
    stops.delete(stop)
    if (stops.size === 0 && sendingStops.get(messageId) === stops)
      sendingStops.delete(messageId)
  }
}

export const stopSendingFile = (messageId: string) => {
  const stops = sendingStops.get(messageId)
  sendingStops.delete(messageId)
  for (const stop of stops ?? []) stop()
}

export const SPACE_THREAD_SEND_FAILED = "The message could not be sent."

export const spaceThreadUnavailable = (
  reason: OuterClientSpaceThreadUnavailable["reason"],
): OuterClientSpaceThreadUnavailable => ({
  _tag: "OuterClientSpaceThreadUnavailable",
  version: 1,
  reason,
  redacted: true,
})

export const SpaceThreadMessageFileSchema = Schema.Struct({
  mediaType: Schema.NonEmptyString,
  src: Schema.NonEmptyString,
})
export type SpaceThreadMessageFile = typeof SpaceThreadMessageFileSchema.Type

/**
 * The client's view of one Space's thread: an observed transcript and the
 * ability to author a turn into it. Fixture Layers implement it today; the
 * Gateway-backed implementation projects the space-thread fold.
 */
export interface OuterClientSpaceThreadService {
  readonly call?: (input: {
    readonly space: OuterName
    readonly operation: "start" | "toggle-mute" | "toggle-speaker" | "hang-up"
  }) => Effect.Effect<void, OuterClientSpaceThreadUnavailable>
  readonly react?: (input: {
    readonly space: OuterName
    readonly messageId: string
    readonly target?: SpaceThreadMessageTarget
    readonly emoji: string
    readonly task?: string
  }) => Effect.Effect<
    ReadonlyArray<typeof SpaceThreadReactionSchema.Type>,
    OuterClientSpaceThreadUnavailable
  >
  readonly readExecutionSettings?: (input: {
    readonly space: OuterName
    readonly models?: "all"
  }) => Effect.Effect<SpaceExecutionSetup, OuterClientSpaceThreadUnavailable>
  readonly executionSettings?: (input: {
    readonly space: OuterName
    readonly operation: typeof SpaceMessageActionOperationSchema.Type
  }) => Effect.Effect<SpaceExecutionSetup, OuterClientSpaceThreadUnavailable>
  readonly refreshExecutionSettings?: (input: {
    readonly space: OuterName
    readonly models?: "all"
  }) => Effect.Effect<SpaceExecutionSetup, OuterClientSpaceThreadUnavailable>
  readonly submitPlaceAdministratorPassword?: (input: {
    readonly space: OuterName
    readonly placeId: PlaceId
    readonly computer?: string
    readonly password: Redacted.Redacted
  }) => Effect.Effect<SpaceExecutionSetup, OuterClientSpaceThreadUnavailable>
  readonly observeExecutionSettings?: (input: {
    readonly space: OuterName
    readonly models?: "all"
    readonly connections?: string
    readonly publish: ResourceObserverPublisher<
      typeof SpaceExecutionSetupSchema.Encoded
    >
  }) => Effect.Effect<void, OuterClientSpaceThreadUnavailable, Scope.Scope>
  readonly folders?: (input: {
    readonly space: OuterName
  }) => Effect.Effect<
    ReadonlyArray<SpaceThreadFolder>,
    OuterClientSpaceThreadUnavailable
  >
  readonly routines?: (input: {
    readonly space: OuterName
  }) => Effect.Effect<
    ReadonlyArray<SpaceThreadRoutine>,
    OuterClientSpaceThreadUnavailable
  >
  readonly spaceChanges?: (input: {
    readonly space: OuterName
  }) => Effect.Effect<Effect.Effect<void>, never, Scope.Scope>
  readonly routineThread?: (input: {
    readonly space: OuterName
    readonly taskId: string
  }) => Effect.Effect<SpaceThreadRoot, OuterClientSpaceThreadUnavailable>
  readonly detachFolder?: (input: {
    readonly space: OuterName
    readonly folderId: string
  }) => Effect.Effect<
    ReadonlyArray<SpaceThreadFolder>,
    OuterClientSpaceThreadUnavailable
  >
  readonly apps?: (input: {
    readonly space: OuterName
  }) => Effect.Effect<
    ReadonlyArray<SpaceThreadApp>,
    OuterClientSpaceThreadUnavailable
  >
  readonly setAppEnabled?: (input: {
    readonly space: OuterName
    readonly pluginId: string
    readonly enabled: boolean
    readonly accounts?: ReadonlyArray<string>
  }) => Effect.Effect<
    ReadonlyArray<SpaceThreadApp>,
    OuterClientSpaceThreadUnavailable
  >
  readonly vmSetupStatus?: (input: {
    readonly space: OuterName
    readonly placeId: PlaceId
    readonly computer?: string | undefined
  }) => Effect.Effect<VmSetupStatus, OuterClientSpaceThreadUnavailable>
  readonly placeRunning?: (input: {
    readonly space: OuterName
    readonly placeId: PlaceId
    readonly computer: string
  }) => Effect.Effect<SpacePlaceRunning, OuterClientSpaceThreadUnavailable>
  readonly servedPort?: (
    port: ServedPortRef,
  ) => Effect.Effect<ServedPortView, OuterClientSpaceThreadUnavailable>
  readonly joinedPlaces?: (input: {
    readonly space: OuterName
  }) => Effect.Effect<SpaceJoinedPlaces, OuterClientSpaceThreadUnavailable>
  readonly makePlaceToken?: (input: {
    readonly space: OuterName
    readonly token: JoinTokenCreateInput
  }) => Effect.Effect<JoinTokenCreated, OuterClientSpaceThreadUnavailable>
  readonly revokePlaceToken?: (input: {
    readonly space: OuterName
    readonly tokenId: string
  }) => Effect.Effect<SpaceJoinedPlaces, OuterClientSpaceThreadUnavailable>
  readonly releaseJoinedPlace?: (input: {
    readonly space: OuterName
    readonly placeId: string
  }) => Effect.Effect<SpaceJoinedPlaces, OuterClientSpaceThreadUnavailable>
  readonly sharingOverview?: (input: {
    readonly space: OuterName
  }) => Effect.Effect<
    SharedSpaceSharingOverview,
    OuterClientSpaceThreadUnavailable
  >
  readonly createSpaceInvite?: (input: {
    readonly space: OuterName
    readonly invite: SharedSpaceInviteCreateInput
  }) => Effect.Effect<
    SharedSpaceInviteCreated,
    OuterClientSpaceThreadUnavailable
  >
  readonly revokeSpaceInvite?: (input: {
    readonly space: OuterName
    readonly inviteId: string
  }) => Effect.Effect<
    SharedSpaceSharingOverview,
    OuterClientSpaceThreadUnavailable
  >
  readonly updateSpaceMember?: (input: {
    readonly space: OuterName
    readonly memberId: string
    readonly patch: SharedSpaceMemberUpdateInput
  }) => Effect.Effect<SharedSpaceMember, OuterClientSpaceThreadUnavailable>
  readonly joinSharedSpace?: (input: {
    readonly join: JoinedSharedSpaceJoinInput
  }) => Effect.Effect<JoinedSharedSpace, OuterClientSpaceThreadUnavailable>
  readonly leaveSharedSpace?: (input: {
    readonly spaceId: string
  }) => Effect.Effect<
    { readonly spaceId: string; readonly left: true },
    OuterClientSpaceThreadUnavailable
  >
  readonly sharedSpaceAccounts?: (input: {
    readonly spaceId: string
  }) => Effect.Effect<
    SharedSpaceAccountsResponse,
    OuterClientSpaceThreadUnavailable
  >
  readonly vmSetupChanges?: (input: {
    readonly space: OuterName
  }) => Effect.Effect<Effect.Effect<void>, never, Scope.Scope>
  readonly placesChanges?: (input: {
    readonly space: OuterName
  }) => Effect.Effect<Effect.Effect<void>, never, Scope.Scope>
  readonly pluginsChanges?: (input: {
    readonly space: OuterName
  }) => Effect.Effect<Effect.Effect<void>, never, Scope.Scope>
  readonly foldersChanges?: (input: {
    readonly space: OuterName
  }) => Effect.Effect<Effect.Effect<void>, never, Scope.Scope>
  readonly messageFile?: (input: {
    readonly taskId: string
    readonly sha256: string
  }) => Effect.Effect<SpaceThreadMessageFile, OuterClientSpaceThreadUnavailable>
  readonly messageDiff?: (input: {
    readonly taskId: string
    readonly sha256: string
  }) => Effect.Effect<
    ReadonlyArray<MessageDiffFile>,
    OuterClientSpaceThreadUnavailable
  >
  readonly messageDiffPart?: (input: {
    readonly taskId: string
    readonly sha256: string
    readonly index: number
  }) => Effect.Effect<string, OuterClientSpaceThreadUnavailable>
  readonly openTasks?: (input: {
    readonly space: OuterName
    readonly taskIds: ReadonlyArray<string>
  }) => Effect.Effect<void>
  readonly threadOpened?: (input: {
    readonly space: OuterName
    readonly taskId: string
  }) => Effect.Effect<void>
  readonly mentionTasks?: (input: {
    readonly space: OuterName
    readonly query: string | undefined
  }) => Effect.Effect<void>
  readonly moreTasks?: (input: {
    readonly space: OuterName
    readonly group: SpaceThreadTaskGroupKey | "deferred"
    readonly shown: number
  }) => Effect.Effect<void>
  /**
   * Publishes the transcript into the observer and stays open until the
   * observer's Scope closes; an observation that completes is a defect.
   */
  readonly observe: (input: {
    readonly space: typeof OuterNameSchema.Type
    readonly publish: ResourceObserverPublisher<SpaceThreadTranscriptEncoded>
  }) => Effect.Effect<void, OuterClientSpaceThreadUnavailable, Scope.Scope>
  readonly observeDocuments?: (input: {
    readonly space: OuterName
    readonly publish: ResourceObserverPublisher<SpaceThreadDocuments>
  }) => Effect.Effect<void, OuterClientSpaceThreadUnavailable, Scope.Scope>
  readonly observePluginViews?: (input: {
    readonly space: OuterName
    readonly publish: ResourceObserverPublisher<SpaceThreadPluginViews>
  }) => Effect.Effect<void, OuterClientSpaceThreadUnavailable, Scope.Scope>
  readonly observePluginViewPage?: (input: {
    readonly space: OuterName
    readonly pluginId: string
    readonly pageId: string
    readonly publish: ResourceObserverPublisher<SpaceThreadPluginViewPage>
  }) => Effect.Effect<void, OuterClientSpaceThreadUnavailable, Scope.Scope>
  readonly observeSpaceActivity?: (input: {
    readonly publish: ResourceObserverPublisher<SpaceActivity>
  }) => Effect.Effect<void, OuterClientSpaceThreadUnavailable, Scope.Scope>
  /** One page of the messages before a cursor, oldest first. */
  readonly history: (input: {
    readonly space: typeof OuterNameSchema.Type
    readonly before: SpaceThreadCursor
    readonly limit?: number
  }) => Effect.Effect<SpaceThreadHistoryPage, OuterClientSpaceThreadUnavailable>
  readonly send: (input: {
    readonly clientMessageId?: string
    readonly replyTo?: SpaceThreadReply
    readonly space: typeof OuterNameSchema.Type
    readonly task?: string
    readonly reopen?: string
    readonly body: string
    readonly attachments: ReadonlyArray<SpaceThreadAttachment>
  }) => Effect.Effect<void, OuterClientSpaceThreadUnavailable>
  readonly settle?: (input: {
    readonly space: typeof OuterNameSchema.Type
    readonly task: string
  }) => Effect.Effect<void, OuterClientSpaceThreadUnavailable>
  readonly cancel?: (input: {
    readonly space: typeof OuterNameSchema.Type
    readonly task: string
  }) => Effect.Effect<void, OuterClientSpaceThreadUnavailable>
  readonly endWait?: (input: {
    readonly space: typeof OuterNameSchema.Type
    readonly task: string
    readonly triggerKey: string
  }) => Effect.Effect<void, OuterClientSpaceThreadUnavailable>
  readonly updateSettings: (input: {
    readonly space: typeof OuterNameSchema.Type
    readonly patch: SpaceThreadSettingsPatch
  }) => Effect.Effect<void, OuterClientSpaceThreadUnavailable>
  readonly answerAsk?: (
    input: SpaceThreadAskAnswerInput,
  ) => Effect.Effect<SpaceThreadAskDelivery, OuterClientSpaceThreadUnavailable>
  readonly submitConfigDraft?: (
    input: SpaceThreadConfigDraftSubmitInput,
  ) => Effect.Effect<ConfigDraftSubmitted, OuterClientSpaceThreadUnavailable>
}

export type SpaceThreadSettingsPatch = typeof SpaceIdentityPatchSchema.Type &
  Partial<Pick<SpaceThreadSettings, "voice" | "responseStyle" | "speakReplies">>

export class OuterClientSpaceThread extends Context.Service<
  OuterClientSpaceThread,
  OuterClientSpaceThreadService
>()("@outer/client/internal/OuterClientSpaceThread") {}

export const SpaceExecutionSettingsAction = Action.define({
  id: "space-thread.execution.settings",
  input: Schema.Struct({
    space: OuterNameSchema,
    operation: SpaceMessageActionOperationSchema,
  }),
  success: Schema.Struct({
    space: OuterNameSchema,
    setup: SpaceExecutionSetupSchema,
  }),
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({
      label: "Space settings could not be updated. Please try again.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      return {
        space: input.space,
        setup: spaceThread.executionSettings
          ? yield* spaceThread.executionSettings({
              space: input.space,
              operation: input.operation,
            })
          : yield* Effect.fail(spaceThreadUnavailable("thread-unavailable")),
      }
    }),
})

export const SpaceExecutionSettingsRefreshAction = Action.define({
  id: "space-thread.execution.settings.refresh",
  input: Schema.Struct({ space: OuterNameSchema }),
  success: Schema.Struct({
    space: OuterNameSchema,
    setup: SpaceExecutionSetupSchema,
  }),
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({
      label: "Places could not be refreshed. Please try again.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      return {
        space: input.space,
        setup: spaceThread.refreshExecutionSettings
          ? yield* spaceThread.refreshExecutionSettings({ space: input.space })
          : yield* Effect.fail(spaceThreadUnavailable("thread-unavailable")),
      }
    }),
})

export const SpacePlaceAdministratorPasswordAction = Action.define({
  id: "space-thread.execution.settings.administrator",
  input: Schema.Struct({
    space: OuterNameSchema,
    placeId: PlaceIdSchema,
    computer: Schema.optional(Schema.NonEmptyString),
    password: Schema.Redacted(Schema.String),
  }),
  success: Schema.Struct({
    space: OuterNameSchema,
    setup: SpaceExecutionSetupSchema,
  }),
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({
      label: "The password could not be sent. Please try again.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      return {
        space: input.space,
        setup: spaceThread.submitPlaceAdministratorPassword
          ? yield* spaceThread.submitPlaceAdministratorPassword(input)
          : yield* Effect.fail(spaceThreadUnavailable("thread-unavailable")),
      }
    }),
})

export const SpaceExecutionSettingsResource = Resource.define({
  id: "space-thread.execution.settings",
  input: Schema.Struct({
    space: OuterNameSchema,
    connections: Schema.optional(Schema.String),
    models: Schema.optional(Schema.Literal("all")),
  }),
  value: SpaceExecutionSetupSchema,
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread] as const,
  key: {
    codec: Schema.String,
    select: ({ space, connections, models }) =>
      [space, connections ?? "", models ?? ""].join("\u0000"),
  },
  mode: "observer",
  refreshOn: "none",
  acquire: ({
    input,
    publish,
  }: {
    readonly input: {
      readonly space: OuterName
      readonly models?: "all"
      readonly connections?: string
    }
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof SpaceExecutionSetupSchema.Encoded
    >
  }): Effect.Effect<
    void,
    OuterClientSpaceThreadUnavailable,
    OuterClientSpaceThread | Scope.Scope
  > =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      if (spaceThread.observeExecutionSettings) {
        const observed: Mutable<
          Parameters<
            NonNullable<typeof spaceThread.observeExecutionSettings>
          >[0]
        > = { space: input.space, publish }
        if (input.models !== undefined) observed.models = input.models
        if (input.connections !== undefined)
          observed.connections = input.connections
        return yield* spaceThread.observeExecutionSettings(observed)
      }
      if (!spaceThread.readExecutionSettings)
        return yield* Effect.fail(spaceThreadUnavailable("thread-unavailable"))
      yield* publish.initial(
        Schema.encodeSync(SpaceExecutionSetupSchema)(
          yield* spaceThread.readExecutionSettings({
            space: input.space,
            ...(input.models === undefined ? {} : { models: input.models }),
          }),
        ),
      )
      yield* publish.drain
      return yield* Effect.never
    }),
})

export const SpaceFolderDetachAction = Action.define({
  id: "space-thread.folders.detach",
  input: Schema.Struct({
    space: OuterNameSchema,
    folderId: Schema.NonEmptyString,
  }),
  success: Schema.Struct({
    space: OuterNameSchema,
    folders: Schema.Array(SpaceThreadFolderSchema),
  }),
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  outcomeFacts: foldersChangedFacts,
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({
      label: "The folder could not be removed. Please try again.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      return {
        space: input.space,
        folders: spaceThread.detachFolder
          ? yield* spaceThread.detachFolder(input)
          : yield* Effect.fail(spaceThreadUnavailable("thread-unavailable")),
      }
    }),
})

export const SpaceAppEnabledAction = Action.define({
  id: "space-thread.apps.enabled",
  input: Schema.Struct({
    space: OuterNameSchema,
    pluginId: Schema.NonEmptyString,
    enabled: Schema.Boolean,
    accounts: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  }),
  success: Schema.Struct({
    space: OuterNameSchema,
    apps: Schema.Array(SpaceThreadAppSchema),
  }),
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({
      label: "The plugin could not be changed. Please try again.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      return {
        space: input.space,
        apps: spaceThread.setAppEnabled
          ? yield* spaceThread.setAppEnabled(input)
          : yield* Effect.fail(spaceThreadUnavailable("thread-unavailable")),
      }
    }),
})

const SpaceAppsValueSchema = Schema.Array(SpaceThreadAppSchema)

export const SpaceAppsResource = Resource.define({
  id: "space-thread.apps",
  input: Schema.Struct({ space: OuterNameSchema }),
  value: SpaceAppsValueSchema,
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread] as const,
  key: { codec: OuterNameSchema, select: ({ space }) => space },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: { readonly space: OuterName }
    readonly key: OuterName
    readonly publish: ResourceObserverPublisher<
      typeof SpaceAppsValueSchema.Encoded
    >
  }): Effect.Effect<
    void,
    OuterClientSpaceThreadUnavailable,
    OuterClientSpaceThread | Scope.Scope
  > =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      const apps = spaceThread.apps
      if (!apps)
        return yield* Effect.fail(spaceThreadUnavailable("thread-unavailable"))
      const changed =
        spaceThread.pluginsChanges === undefined
          ? undefined
          : yield* spaceThread.pluginsChanges({ space: input.input.space })
      return yield* observePolled({
        schema: SpaceAppsValueSchema,
        read: apps({ space: input.input.space }),
        publish: input.publish,
        ...(changed === undefined ? {} : { changed }),
      })
    }),
})

const SPACE_THREAD_POLL = Duration.seconds(5)
const SPACE_THREAD_CHANGES_SPACING = Duration.seconds(1)

const SpaceRoutinesValueSchema = Schema.Array(SpaceThreadRoutineSchema)

const observePolled = <A, I>(input: {
  readonly schema: Schema.Codec<A, I>
  readonly read: Effect.Effect<A, OuterClientSpaceThreadUnavailable>
  readonly publish: ResourceObserverPublisher<I>
  readonly changed?: Effect.Effect<void>
  readonly readsAtOnce?: boolean
}) =>
  Effect.gen(function* () {
    const encode = Schema.encodeSync(input.schema)
    const same = Schema.toEquivalence(input.schema)
    let last = yield* input.read
    yield* input.publish.initial(encode(last))
    yield* input.publish.drain
    let reconnecting = false
    let readAt = yield* Clock.currentTimeMillis
    const spacing = Duration.toMillis(SPACE_THREAD_CHANGES_SPACING)
    return yield* Effect.forever(
      Effect.gen(function* () {
        if (input.changed === undefined || reconnecting)
          yield* Effect.sleep(SPACE_THREAD_POLL)
        else {
          yield* input.changed
          const wait =
            input.readsAtOnce === true
              ? spacing - ((yield* Clock.currentTimeMillis) - readAt)
              : spacing
          if (wait > 0) yield* Effect.sleep(Math.min(wait, spacing))
        }
        yield* input.read.pipe(
          Effect.ensuring(
            Clock.currentTimeMillis.pipe(
              Effect.map((at) => {
                readAt = at
              }),
            ),
          ),
          Effect.matchEffect({
            onSuccess: (value) =>
              Effect.gen(function* () {
                const changed = !same(last, value)
                last = value
                if (reconnecting) {
                  reconnecting = false
                  yield* input.publish.replay(encode(value))
                  yield* input.publish.drain
                } else if (changed) yield* input.publish.live(encode(value))
              }),
            onFailure: () =>
              Effect.gen(function* () {
                if (reconnecting) return
                reconnecting = true
                yield* input.publish.reconnecting
              }),
          }),
        )
      }),
    )
  })

const observeSpaceRoutines = (input: {
  readonly read: Effect.Effect<
    ReadonlyArray<SpaceThreadRoutine>,
    OuterClientSpaceThreadUnavailable
  >
  readonly publish: ResourceObserverPublisher<
    typeof SpaceRoutinesValueSchema.Encoded
  >
  readonly changed?: Effect.Effect<void>
}) => observePolled({ schema: SpaceRoutinesValueSchema, ...input })

export const SpaceRoutinesResource = Resource.define({
  id: "space-thread.routines",
  input: Schema.Struct({ space: OuterNameSchema }),
  value: SpaceRoutinesValueSchema,
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread] as const,
  key: { codec: OuterNameSchema, select: ({ space }) => space },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: { readonly space: OuterName }
    readonly key: OuterName
    readonly publish: ResourceObserverPublisher<
      typeof SpaceRoutinesValueSchema.Encoded
    >
  }): Effect.Effect<
    void,
    OuterClientSpaceThreadUnavailable,
    OuterClientSpaceThread | Scope.Scope
  > =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      const routines = spaceThread.routines
      if (!routines)
        return yield* Effect.fail(spaceThreadUnavailable("thread-unavailable"))
      const changed =
        spaceThread.spaceChanges === undefined
          ? undefined
          : yield* spaceThread.spaceChanges({ space: input.input.space })
      return yield* observeSpaceRoutines({
        read: routines({ space: input.input.space }),
        publish: input.publish,
        ...(changed === undefined ? {} : { changed }),
      })
    }),
})

export const SpaceRoutineThreadResource = Resource.define({
  id: "space-thread.routine-thread",
  input: Schema.Struct({
    space: OuterNameSchema,
    taskId: Schema.NonEmptyString,
  }),
  value: SpaceThreadRootSchema,
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread] as const,
  key: {
    codec: Schema.String,
    select: ({ space, taskId }) => JSON.stringify([space, taskId]),
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: { readonly space: OuterName; readonly taskId: string }
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof SpaceThreadRootSchema.Encoded
    >
  }): Effect.Effect<
    void,
    OuterClientSpaceThreadUnavailable,
    OuterClientSpaceThread | Scope.Scope
  > =>
    Effect.gen(function* () {
      yield* Scope.Scope
      const spaceThread = yield* OuterClientSpaceThread
      const routineThread = spaceThread.routineThread
      if (!routineThread)
        return yield* Effect.fail(spaceThreadUnavailable("thread-unavailable"))
      const changed =
        spaceThread.spaceChanges === undefined
          ? undefined
          : yield* spaceThread.spaceChanges({ space: input.input.space })
      return yield* observePolled({
        schema: SpaceThreadRootSchema,
        read: routineThread(input.input),
        publish: input.publish,
        ...(changed === undefined ? {} : { changed }),
      })
    }),
})

export const SpaceThreadMessageFileResource = Resource.define({
  id: "space-thread.message-file",
  input: Schema.Struct({
    taskId: Schema.NonEmptyString,
    sha256: Schema.NonEmptyString,
  }),
  value: SpaceThreadMessageFileSchema,
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread] as const,
  key: {
    codec: Schema.String,
    select: ({ taskId, sha256 }) => JSON.stringify([taskId, sha256]),
  },
  mode: "request",
  refreshOn: "none",
  acquire: ({
    input,
  }: {
    readonly input: { readonly taskId: string; readonly sha256: string }
    readonly key: string
  }): Effect.Effect<
    SpaceThreadMessageFile,
    OuterClientSpaceThreadUnavailable,
    OuterClientSpaceThread | Scope.Scope
  > =>
    Effect.gen(function* () {
      yield* Scope.Scope
      const spaceThread = yield* OuterClientSpaceThread
      if (!spaceThread.messageFile)
        return yield* Effect.fail(spaceThreadUnavailable("thread-unavailable"))
      return yield* spaceThread.messageFile(input)
    }),
})

const MessageFileInputSchema = Schema.Struct({
  taskId: Schema.NonEmptyString,
  sha256: Schema.NonEmptyString,
})

export const SpaceThreadMessageDiffResource = Resource.define({
  id: "space-thread.message-diff",
  input: MessageFileInputSchema,
  value: Schema.Array(MessageDiffFileSchema),
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread] as const,
  key: {
    codec: Schema.String,
    select: ({ taskId, sha256 }) => JSON.stringify([taskId, sha256]),
  },
  mode: "request",
  refreshOn: "none",
  acquire: ({
    input,
  }: {
    readonly input: { readonly taskId: string; readonly sha256: string }
    readonly key: string
  }): Effect.Effect<
    ReadonlyArray<MessageDiffFile>,
    OuterClientSpaceThreadUnavailable,
    OuterClientSpaceThread | Scope.Scope
  > =>
    Effect.gen(function* () {
      yield* Scope.Scope
      const spaceThread = yield* OuterClientSpaceThread
      if (!spaceThread.messageDiff)
        return yield* Effect.fail(spaceThreadUnavailable("thread-unavailable"))
      return yield* spaceThread.messageDiff(input)
    }),
})

export const SpaceThreadMessageDiffPartResource = Resource.define({
  id: "space-thread.message-diff-part",
  input: Schema.Struct({
    ...MessageFileInputSchema.fields,
    index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  value: Schema.String,
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread] as const,
  key: {
    codec: Schema.String,
    select: ({ taskId, sha256, index }) =>
      JSON.stringify([taskId, sha256, index]),
  },
  mode: "request",
  refreshOn: "none",
  acquire: ({
    input,
  }: {
    readonly input: {
      readonly taskId: string
      readonly sha256: string
      readonly index: number
    }
    readonly key: string
  }): Effect.Effect<
    string,
    OuterClientSpaceThreadUnavailable,
    OuterClientSpaceThread | Scope.Scope
  > =>
    Effect.gen(function* () {
      yield* Scope.Scope
      const spaceThread = yield* OuterClientSpaceThread
      if (!spaceThread.messageDiffPart)
        return yield* Effect.fail(spaceThreadUnavailable("thread-unavailable"))
      return yield* spaceThread.messageDiffPart(input)
    }),
})

const SpaceFoldersValueSchema = Schema.Array(SpaceThreadFolderSchema)

export const SpaceFoldersResource = Resource.define({
  id: "space-thread.folders",
  input: Schema.Struct({ space: OuterNameSchema, refreshKey: Schema.Number }),
  value: SpaceFoldersValueSchema,
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread] as const,
  key: {
    codec: Schema.String,
    select: ({ space, refreshKey }) => JSON.stringify([space, refreshKey]),
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: { readonly space: OuterName; readonly refreshKey: number }
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof SpaceFoldersValueSchema.Encoded
    >
  }): Effect.Effect<
    void,
    OuterClientSpaceThreadUnavailable,
    OuterClientSpaceThread | Scope.Scope
  > =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      const folders = spaceThread.folders
      if (!folders)
        return yield* Effect.fail(spaceThreadUnavailable("thread-unavailable"))
      const changed =
        spaceThread.foldersChanges === undefined
          ? undefined
          : yield* spaceThread.foldersChanges({ space: input.input.space })
      return yield* observePolled({
        schema: SpaceFoldersValueSchema,
        read: folders({ space: input.input.space }),
        publish: input.publish,
        readsAtOnce: true,
        ...(changed === undefined ? {} : { changed }),
      })
    }),
})

const SPACE_VM_SETUP_STATUS_POLL = Duration.seconds(3)
const SPACE_VM_SETUP_READ_SPACING = Duration.seconds(1)

const SpaceVmSetupStatusValueSchema = Schema.NullOr(VmSetupStatusSchema)

const sameVmSetupStatus = Schema.toEquivalence(SpaceVmSetupStatusValueSchema)

const vmSetupStatusReadIsTerminal = (
  failure: OuterClientSpaceThreadUnavailable,
) => failure.reason === "space-not-found"

const observeVmSetupStatus = (input: {
  readonly read: Effect.Effect<VmSetupStatus, OuterClientSpaceThreadUnavailable>
  readonly publish: ResourceObserverPublisher<
    typeof SpaceVmSetupStatusValueSchema.Encoded
  >
  readonly changed?: Effect.Effect<void>
}) =>
  Effect.gen(function* () {
    const encode = Schema.encodeSync(SpaceVmSetupStatusValueSchema)
    let last: VmSetupStatus | null = yield* input.read.pipe(
      Effect.catch((failure) =>
        vmSetupStatusReadIsTerminal(failure)
          ? Effect.fail(failure)
          : Effect.succeed(null),
      ),
    )
    yield* input.publish.initial(encode(last))
    yield* input.publish.drain
    let reconnecting = false
    return yield* Effect.forever(
      Effect.gen(function* () {
        if (input.changed === undefined || reconnecting)
          yield* Effect.sleep(SPACE_VM_SETUP_STATUS_POLL)
        else yield* input.changed
        yield* input.read.pipe(
          Effect.matchEffect({
            onSuccess: (status) =>
              Effect.gen(function* () {
                const changed = !sameVmSetupStatus(last, status)
                last = status
                if (reconnecting) {
                  reconnecting = false
                  yield* input.publish.replay(encode(status))
                  yield* input.publish.drain
                } else if (changed) yield* input.publish.live(encode(status))
              }),
            onFailure: (failure) =>
              vmSetupStatusReadIsTerminal(failure)
                ? Effect.fail(failure)
                : Effect.gen(function* () {
                    if (reconnecting || last === null) return
                    reconnecting = true
                    yield* input.publish.reconnecting
                  }),
          }),
        )
      }),
    )
  })

const SPACE_SERVED_PORT_POLL = Duration.seconds(15)

const SpaceServedPortValueSchema = Schema.NullOr(ServedPortViewSchema)

export const SpaceServedPortResource = Resource.define({
  id: "space-thread.served-port",
  input: ServedPortRefSchema,
  value: SpaceServedPortValueSchema,
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread] as const,
  key: {
    codec: Schema.String,
    select: ({ taskId, placeId, port }) =>
      JSON.stringify([taskId, placeId, port]),
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: ServedPortRef
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof SpaceServedPortValueSchema.Encoded
    >
  }): Effect.Effect<
    void,
    OuterClientSpaceThreadUnavailable,
    OuterClientSpaceThread | Scope.Scope
  > =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      const read = spaceThread.servedPort
      if (!read)
        return yield* Effect.fail(spaceThreadUnavailable("thread-unavailable"))
      const encode = Schema.encodeSync(SpaceServedPortValueSchema)
      const readNow = read(input.input).pipe(
        Effect.map((view): ServedPortView | null => view),
        Effect.orElseSucceed(() => null),
      )
      yield* input.publish.initial(encode(yield* readNow))
      yield* input.publish.drain
      return yield* Effect.forever(
        Effect.gen(function* () {
          yield* Effect.sleep(SPACE_SERVED_PORT_POLL)
          yield* input.publish.live(encode(yield* readNow))
        }),
      )
    }),
})

const servedPortTabs = new Map<string, Window>()

const servedPortTabKey = ({ taskId, placeId, port }: ServedPortRef) =>
  JSON.stringify([taskId, placeId, port])

export const reserveServedPortTab = (port: ServedPortRef) => {
  if (
    typeof window === "undefined" ||
    installedDesktopShellBridge() !== undefined
  )
    return
  const tab = window.open("", "_blank")
  if (tab === null) return
  tab.opener = null
  const key = servedPortTabKey(port)
  servedPortTabs.get(key)?.close()
  servedPortTabs.set(key, tab)
}

const takeServedPortTab = (port: ServedPortRef) => {
  const key = servedPortTabKey(port)
  const tab = servedPortTabs.get(key)
  servedPortTabs.delete(key)
  return tab
}

const safeHttpUrl = (raw: string | null): string | null => {
  if (raw === null || !URL.canParse(raw)) return null
  const parsed = new URL(raw)
  return parsed.protocol === "http:" || parsed.protocol === "https:"
    ? parsed.toString()
    : null
}

const showServedPort = (view: ServedPortView, tab: Window | undefined) => {
  const url = view.state === "open" && view.web ? safeHttpUrl(view.url) : null
  if (url === null) tab?.close()
  else if (tab !== undefined) {
    if (!tab.closed) tab.location.replace(url)
  } else if (typeof window !== "undefined")
    window.open(url, "_blank", "noopener,noreferrer")
}

export const SpaceServedPortResolveAction = Action.define({
  id: "space-thread.served-port.resolve",
  input: ServedPortRefSchema,
  success: ServedPortViewSchema,
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "The port could not be reached just now." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      if (!spaceThread.servedPort)
        return yield* Effect.fail(spaceThreadUnavailable("thread-unavailable"))
      return yield* spaceThread.servedPort(input)
    }),
})

export const SpaceServedPortOpenAction = Action.define({
  id: "space-thread.served-port.open",
  input: ServedPortRefSchema,
  success: ServedPortViewSchema,
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "The port could not be reached just now." }),
  },
  run: ({ input }) =>
    Effect.sync(() => takeServedPortTab(input)).pipe(
      Effect.flatMap((tab) =>
        Effect.gen(function* () {
          const spaceThread = yield* OuterClientSpaceThread
          if (!spaceThread.servedPort)
            return yield* Effect.fail(
              spaceThreadUnavailable("thread-unavailable"),
            )
          const view = yield* spaceThread.servedPort(input)
          yield* Effect.sync(() => showServedPort(view, tab))
          return view
        }).pipe(Effect.onError(() => Effect.sync(() => tab?.close()))),
      ),
    ),
})

const SPACE_PLACE_RUNNING_POLL = Duration.seconds(3)

const SpacePlaceRunningValueSchema = Schema.NullOr(SpacePlaceRunningSchema)

export const SpacePlaceRunningResource = Resource.define({
  id: "space-thread.place-running",
  input: Schema.Struct({
    space: OuterNameSchema,
    placeId: PlaceIdSchema,
    computer: Schema.NonEmptyString,
  }),
  value: SpacePlaceRunningValueSchema,
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread] as const,
  key: {
    codec: Schema.String,
    select: ({ space, placeId, computer }) =>
      JSON.stringify([space, placeId, computer]),
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: {
      readonly space: OuterName
      readonly placeId: PlaceId
      readonly computer: string
    }
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof SpacePlaceRunningValueSchema.Encoded
    >
  }): Effect.Effect<
    void,
    OuterClientSpaceThreadUnavailable,
    OuterClientSpaceThread | Scope.Scope
  > =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      const read = spaceThread.placeRunning
      if (!read)
        return yield* Effect.fail(spaceThreadUnavailable("thread-unavailable"))
      const encode = Schema.encodeSync(SpacePlaceRunningValueSchema)
      const readNow = read(input.input).pipe(
        Effect.map((running): SpacePlaceRunning | null => running),
        Effect.orElseSucceed(() => null),
      )
      yield* input.publish.initial(encode(yield* readNow))
      yield* input.publish.drain
      return yield* Effect.forever(
        Effect.gen(function* () {
          yield* Effect.sleep(SPACE_PLACE_RUNNING_POLL)
          yield* input.publish.live(encode(yield* readNow))
        }),
      )
    }),
})

export const SpaceJoinedPlacesSchema = Schema.Struct({
  tokens: Schema.Array(JoinTokenViewSchema),
  addresses: Schema.Array(JoinAddressChoiceSchema),
  listeners: Schema.Array(JoinListenerViewSchema),
  installCommand: Schema.NullOr(Schema.String),
  places: Schema.Array(JoinedPlaceViewSchema),
})
export type SpaceJoinedPlaces = typeof SpaceJoinedPlacesSchema.Type

export const SpaceJoinedPlacesResource = Resource.define({
  id: "space-thread.joined-places",
  input: Schema.Struct({ space: OuterNameSchema, refreshKey: Schema.Number }),
  value: SpaceJoinedPlacesSchema,
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread] as const,
  key: {
    codec: Schema.String,
    select: ({ space, refreshKey }) => JSON.stringify([space, refreshKey]),
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: { readonly space: OuterName; readonly refreshKey: number }
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof SpaceJoinedPlacesSchema.Encoded
    >
  }): Effect.Effect<
    void,
    OuterClientSpaceThreadUnavailable,
    OuterClientSpaceThread | Scope.Scope
  > =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      const read = spaceThread.joinedPlaces
      if (!read)
        return yield* Effect.fail(spaceThreadUnavailable("thread-unavailable"))
      const changed =
        spaceThread.placesChanges === undefined
          ? undefined
          : yield* spaceThread.placesChanges({ space: input.input.space })
      return yield* observePolled({
        schema: SpaceJoinedPlacesSchema,
        read: read({ space: input.input.space }),
        publish: input.publish,
        ...(changed === undefined ? {} : { changed, readsAtOnce: true }),
      })
    }),
})

export const SpacePlaceTokenMakeAction = Action.define({
  id: "space-thread.place-token.make",
  input: Schema.Struct({
    space: OuterNameSchema,
    token: JoinTokenCreateInputSchema,
  }),
  success: Schema.Struct({
    space: OuterNameSchema,
    made: JoinTokenCreatedSchema,
  }),
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({
      label:
        failure.refusal ?? "The token could not be made. Please try again.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      return {
        space: input.space,
        made: spaceThread.makePlaceToken
          ? yield* spaceThread.makePlaceToken(input)
          : yield* Effect.fail(spaceThreadUnavailable("thread-unavailable")),
      }
    }),
})

export const SpacePlaceTokenRevokeAction = Action.define({
  id: "space-thread.place-token.revoke",
  input: Schema.Struct({
    space: OuterNameSchema,
    tokenId: Schema.NonEmptyString,
  }),
  success: Schema.Struct({
    space: OuterNameSchema,
    joined: SpaceJoinedPlacesSchema,
  }),
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({
      label:
        failure.refusal ?? "The token could not be revoked. Please try again.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      return {
        space: input.space,
        joined: spaceThread.revokePlaceToken
          ? yield* spaceThread.revokePlaceToken(input)
          : yield* Effect.fail(spaceThreadUnavailable("thread-unavailable")),
      }
    }),
})

export const SpaceJoinedPlaceReleaseAction = Action.define({
  id: "space-thread.joined-place.release",
  input: Schema.Struct({
    space: OuterNameSchema,
    placeId: Schema.NonEmptyString,
  }),
  success: Schema.Struct({
    space: OuterNameSchema,
    joined: SpaceJoinedPlacesSchema,
  }),
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({
      label:
        failure.refusal ?? "The place could not be released. Please try again.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      return {
        space: input.space,
        joined: spaceThread.releaseJoinedPlace
          ? yield* spaceThread.releaseJoinedPlace(input)
          : yield* Effect.fail(spaceThreadUnavailable("thread-unavailable")),
      }
    }),
})

export const SpaceSharingOverviewResource = Resource.define({
  id: "space-thread.sharing.overview",
  input: Schema.Struct({ space: OuterNameSchema, refreshKey: Schema.Number }),
  value: SharedSpaceSharingOverviewSchema,
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread] as const,
  key: {
    codec: Schema.String,
    select: ({ space, refreshKey }) => JSON.stringify([space, refreshKey]),
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: { readonly space: OuterName; readonly refreshKey: number }
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof SharedSpaceSharingOverviewSchema.Encoded
    >
  }): Effect.Effect<
    void,
    OuterClientSpaceThreadUnavailable,
    OuterClientSpaceThread | Scope.Scope
  > =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      const read = spaceThread.sharingOverview
      if (!read)
        return yield* Effect.fail(spaceThreadUnavailable("thread-unavailable"))
      return yield* observePolled({
        schema: SharedSpaceSharingOverviewSchema,
        read: read({ space: input.input.space }),
        publish: input.publish,
      })
    }),
})

export const SpaceInviteCreateAction = Action.define({
  id: "space-thread.sharing.invite.create",
  input: Schema.Struct({
    space: OuterNameSchema,
    invite: SharedSpaceInviteCreateInputSchema,
  }),
  success: Schema.Struct({
    space: OuterNameSchema,
    created: SharedSpaceInviteCreatedSchema,
  }),
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({
      label:
        failure.refusal ?? "The invite could not be created. Please try again.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      return {
        space: input.space,
        created: spaceThread.createSpaceInvite
          ? yield* spaceThread.createSpaceInvite(input)
          : yield* Effect.fail(spaceThreadUnavailable("thread-unavailable")),
      }
    }),
})

export const SpaceInviteRevokeAction = Action.define({
  id: "space-thread.sharing.invite.revoke",
  input: Schema.Struct({
    space: OuterNameSchema,
    inviteId: Schema.NonEmptyString,
  }),
  success: Schema.Struct({
    space: OuterNameSchema,
    overview: SharedSpaceSharingOverviewSchema,
  }),
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({
      label:
        failure.refusal ?? "The invite could not be revoked. Please try again.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      return {
        space: input.space,
        overview: spaceThread.revokeSpaceInvite
          ? yield* spaceThread.revokeSpaceInvite(input)
          : yield* Effect.fail(spaceThreadUnavailable("thread-unavailable")),
      }
    }),
})

export const SpaceMemberUpdateAction = Action.define({
  id: "space-thread.sharing.member.update",
  input: Schema.Struct({
    space: OuterNameSchema,
    memberId: Schema.NonEmptyString,
    patch: SharedSpaceMemberUpdateInputSchema,
  }),
  success: Schema.Struct({
    space: OuterNameSchema,
    member: SharedSpaceMemberSchema,
  }),
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({
      label:
        failure.refusal ??
        "The member access could not be updated. Please try again.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      return {
        space: input.space,
        member: spaceThread.updateSpaceMember
          ? yield* spaceThread.updateSpaceMember(input)
          : yield* Effect.fail(spaceThreadUnavailable("thread-unavailable")),
      }
    }),
})

export const SharedSpaceJoinAction = Action.define({
  id: "space-thread.shared-spaces.join",
  input: Schema.Struct({
    join: JoinedSharedSpaceJoinInputSchema,
  }),
  success: Schema.Struct({
    space: JoinedSharedSpaceSchema,
  }),
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({
      label:
        failure.refusal ??
        "Could not join that shared Space. Check the link or code and try again.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      return {
        space: spaceThread.joinSharedSpace
          ? yield* spaceThread.joinSharedSpace(input)
          : yield* Effect.fail(spaceThreadUnavailable("thread-unavailable")),
      }
    }),
})

export const SharedSpaceLeaveAction = Action.define({
  id: "space-thread.shared-spaces.leave",
  input: Schema.Struct({
    spaceId: Schema.NonEmptyString,
  }),
  success: Schema.Struct({
    spaceId: Schema.NonEmptyString,
    left: Schema.Literal(true),
  }),
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({
      label:
        failure.refusal ??
        "Could not leave this shared Space. Please try again.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      return spaceThread.leaveSharedSpace
        ? yield* spaceThread.leaveSharedSpace(input)
        : yield* Effect.fail(spaceThreadUnavailable("thread-unavailable"))
    }),
})

export const SharedSpaceAccountsResource = Resource.define({
  id: "space-thread.shared-spaces.accounts",
  input: Schema.Struct({
    spaceId: Schema.NonEmptyString,
    refreshKey: Schema.Number,
  }),
  value: SharedSpaceAccountsResponseSchema,
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread] as const,
  key: {
    codec: Schema.String,
    select: ({ spaceId, refreshKey }) => JSON.stringify([spaceId, refreshKey]),
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: { readonly spaceId: string; readonly refreshKey: number }
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof SharedSpaceAccountsResponseSchema.Encoded
    >
  }): Effect.Effect<
    void,
    OuterClientSpaceThreadUnavailable,
    OuterClientSpaceThread | Scope.Scope
  > =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      const read = spaceThread.sharedSpaceAccounts
      if (!read)
        return yield* Effect.fail(spaceThreadUnavailable("thread-unavailable"))
      return yield* observePolled({
        schema: SharedSpaceAccountsResponseSchema,
        read: read({ spaceId: input.input.spaceId }),
        publish: input.publish,
      })
    }),
})

export const SpaceVmSetupStatusResource = Resource.define({
  id: "space-thread.vm-setup.status",
  input: Schema.Struct({
    space: OuterNameSchema,
    placeId: PlaceIdSchema,
    computer: Schema.optional(Schema.NonEmptyString),
  }),
  value: SpaceVmSetupStatusValueSchema,
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread] as const,
  key: {
    codec: Schema.String,
    select: ({ space, placeId, computer }) =>
      JSON.stringify([space, placeId, computer ?? null]),
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: {
      readonly space: OuterName
      readonly placeId: PlaceId
      readonly computer?: string | undefined
    }
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof SpaceVmSetupStatusValueSchema.Encoded
    >
  }): Effect.Effect<
    void,
    OuterClientSpaceThreadUnavailable,
    OuterClientSpaceThread | Scope.Scope
  > =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      const read = spaceThread.vmSetupStatus
      if (!read)
        return yield* Effect.fail(spaceThreadUnavailable("thread-unavailable"))
      const changed =
        spaceThread.vmSetupChanges === undefined
          ? undefined
          : yield* spaceThread.vmSetupChanges({ space: input.input.space })
      return yield* observeVmSetupStatus({
        read: read(input.input),
        publish: input.publish,
        ...(changed === undefined
          ? {}
          : {
              changed: Effect.sleep(SPACE_VM_SETUP_READ_SPACING).pipe(
                Effect.andThen(changed),
              ),
            }),
      })
    }),
})

export const SpaceThreadAskDeliverySchema = Schema.Literals([
  "answered",
  "awaiting",
])
export type SpaceThreadAskDelivery = typeof SpaceThreadAskDeliverySchema.Type

export const SpaceThreadAskAnswerAction = Action.define({
  id: "space-thread.ask.answer",
  input: SpaceThreadAskAnswerInputSchema,
  success: Schema.Struct({
    interactionRequestId: Schema.NonEmptyString,
    delivery: SpaceThreadAskDeliverySchema,
  }),
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: {
    policy: "serialize-by-key",
    key: {
      codec: Schema.NonEmptyString,
      select: (input) => input.interactionRequestId,
    },
  },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({
      label:
        failure.refusal ?? "The answer could not be sent. Please try again.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      if (!spaceThread.answerAsk)
        return yield* Effect.fail(spaceThreadUnavailable("thread-unavailable"))
      const delivery = yield* spaceThread.answerAsk(input)
      return { interactionRequestId: input.interactionRequestId, delivery }
    }),
})

export const OuterSpaceThreadResource = Resource.define({
  id: "outer.space-thread.transcript",
  input: OuterSpaceThreadResourceInputSchema,
  value: SpaceThreadTranscriptSchema,
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread] as const,
  key: {
    codec: OuterNameSchema,
    select: ({ space }) => space,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof OuterSpaceThreadResourceInputSchema.Type
    readonly key: OuterName
    readonly publish: ResourceObserverPublisher<SpaceThreadTranscriptEncoded>
  }): Effect.Effect<
    void,
    OuterClientSpaceThreadUnavailable,
    OuterClientSpaceThread | Scope.Scope
  > =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      yield* spaceThread.observe({
        space: input.input.space,
        publish: input.publish,
      })
    }),
})

// The transcript each recently shown or preloaded Space last published. A
// Space's observation ends with its last reader, so going back to one starts a
// new observation that is pending for at least a round trip; drawing the
// remembered transcript meanwhile keeps a Space you just left from flashing
// its skeleton. Bounded, and the Space shown least recently goes first.
const REMEMBERED_SPACE_TRANSCRIPTS = 16
const rememberedSpaceTranscripts = new Map<string, SpaceThreadTranscript>()
const firstSpaceTranscript = Deferred.makeUnsafe<void>()
const FIRST_SPACE_TRANSCRIPT_WAIT = Duration.seconds(3)

const afterFirstSpaceTranscript = Deferred.await(firstSpaceTranscript).pipe(
  Effect.timeoutOption(FIRST_SPACE_TRANSCRIPT_WAIT),
  Effect.asVoid,
)

export const rememberSpaceThreadTranscript = (
  space: string,
  transcript: SpaceThreadTranscript,
): void => {
  Deferred.doneUnsafe(firstSpaceTranscript, Effect.void)
  if (rememberedSpaceTranscripts.get(space) === transcript) return
  rememberedSpaceTranscripts.delete(space)
  rememberedSpaceTranscripts.set(space, transcript)
  for (const stale of rememberedSpaceTranscripts.keys()) {
    if (rememberedSpaceTranscripts.size <= REMEMBERED_SPACE_TRANSCRIPTS) break
    rememberedSpaceTranscripts.delete(stale)
  }
}

export const rememberedSpaceThreadTranscript = (
  space: string,
): SpaceThreadTranscript | undefined => rememberedSpaceTranscripts.get(space)

type SpaceThreadComposer = Pick<OuterSpaceThreadState, "draft" | "attachments">

const rememberedComposers = new Map<string, SpaceThreadComposer>()

export const rememberSpaceThreadComposer = (
  space: string,
  change: Partial<SpaceThreadComposer>,
): void => {
  const composer = {
    draft: "",
    attachments: [],
    ...rememberedComposers.get(space),
    ...change,
  }
  if (composer.draft === "" && composer.attachments.length === 0)
    rememberedComposers.delete(space)
  else rememberedComposers.set(space, composer)
}

export const rememberedSpaceThreadComposer = (
  space: string,
): SpaceThreadComposer | undefined => rememberedComposers.get(space)

export const clearSpaceThreadMemoryCaches = (): void => {
  clearAttachedBlobs()
  rememberedSpaceTranscripts.clear()
  rememberedComposers.clear()
  for (const tab of servedPortTabs.values()) {
    try {
      tab.close()
    } catch {
      // noop
    }
  }
  servedPortTabs.clear()
  for (const reset of cacheResetCallbacks) {
    try {
      reset()
    } catch {
      // noop
    }
  }
}

export const SpaceDocumentsResource = Resource.define({
  id: "outer.space-thread.documents",
  input: Schema.Struct({ space: OuterNameSchema }),
  value: SpaceThreadDocumentsSchema,
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread] as const,
  key: { codec: OuterNameSchema, select: ({ space }) => space },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: { readonly space: OuterName }
    readonly key: OuterName
    readonly publish: ResourceObserverPublisher<SpaceThreadDocuments>
  }): Effect.Effect<
    void,
    OuterClientSpaceThreadUnavailable,
    OuterClientSpaceThread | Scope.Scope
  > =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      if (spaceThread.observeDocuments === undefined) {
        yield* input.publish.initial({
          space: input.input.space,
          enabled: false,
          directory: null,
          versionId: null,
          taskId: null,
          documents: [],
          images: {},
          people: [],
        })
        yield* input.publish.drain
        return yield* Effect.never
      }
      return yield* spaceThread.observeDocuments({
        space: input.input.space,
        publish: input.publish,
      })
    }),
})

export const SpacePluginViewsResource = Resource.define({
  id: "outer.space-thread.plugin-views",
  input: Schema.Struct({ space: OuterNameSchema }),
  value: SpaceThreadPluginViewsSchema,
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread] as const,
  key: { codec: OuterNameSchema, select: ({ space }) => space },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: { readonly space: OuterName }
    readonly key: OuterName
    readonly publish: ResourceObserverPublisher<SpaceThreadPluginViews>
  }): Effect.Effect<
    void,
    OuterClientSpaceThreadUnavailable,
    OuterClientSpaceThread | Scope.Scope
  > =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      if (spaceThread.observePluginViews === undefined) {
        yield* input.publish.initial({ space: input.input.space, views: [] })
        yield* input.publish.drain
        return yield* Effect.never
      }
      return yield* spaceThread.observePluginViews({
        space: input.input.space,
        publish: input.publish,
      })
    }),
})

const SpacePluginViewPageInputSchema = Schema.Struct({
  space: OuterNameSchema,
  pluginId: Schema.NonEmptyString,
  pageId: Schema.NonEmptyString,
})

export const SpacePluginViewPageResource = Resource.define({
  id: "outer.space-thread.plugin-view-page",
  input: SpacePluginViewPageInputSchema,
  value: SpaceThreadPluginViewPageSchema,
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread] as const,
  key: {
    codec: Schema.String,
    select: ({ space, pluginId, pageId }) =>
      JSON.stringify([space, pluginId, pageId]),
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof SpacePluginViewPageInputSchema.Type
    readonly key: string
    readonly publish: ResourceObserverPublisher<SpaceThreadPluginViewPage>
  }): Effect.Effect<
    void,
    OuterClientSpaceThreadUnavailable,
    OuterClientSpaceThread | Scope.Scope
  > =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      if (spaceThread.observePluginViewPage === undefined) {
        yield* input.publish.initial({
          state: "view_missing",
          ...input.input,
        })
        yield* input.publish.drain
        return yield* Effect.never
      }
      return yield* spaceThread.observePluginViewPage({
        ...input.input,
        publish: input.publish,
      })
    }),
})

export const SpaceActivitySchema = Schema.Struct({
  running: Schema.Array(Schema.String),
  lastMessages: Schema.Array(
    Schema.Struct({ space: Schema.String, at: Schema.String }),
  ),
})
export type SpaceActivity = typeof SpaceActivitySchema.Type

export const SpaceActivityResource = Resource.define({
  id: "outer.space-thread.activity",
  input: Schema.Struct({ version: Schema.Literal(1) }),
  value: SpaceActivitySchema,
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread] as const,
  key: { codec: Schema.String, select: () => "space-activity" },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: { readonly version: 1 }
    readonly key: string
    readonly publish: ResourceObserverPublisher<SpaceActivity>
  }): Effect.Effect<
    void,
    OuterClientSpaceThreadUnavailable,
    OuterClientSpaceThread | Scope.Scope
  > =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      yield* afterFirstSpaceTranscript
      if (spaceThread.observeSpaceActivity === undefined) {
        yield* input.publish.initial({ running: [], lastMessages: [] })
        yield* input.publish.drain
        return yield* Effect.never
      }
      return yield* spaceThread.observeSpaceActivity({ publish: input.publish })
    }),
})

/** History paged in above the observed tail, oldest first. */
const OuterSpaceThreadHistorySchema = Schema.Struct({
  space: OuterNameSchema,
  messages: SpaceThreadHistoryPageSchema.fields.messages,
  /** The next page's cursor; absent once the record is exhausted. */
  earlier: Schema.optional(SpaceThreadCursorSchema),
})

export const OuterSpaceThreadStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  draft: Schema.String,
  optimisticSends: Schema.optional(
    Schema.Array(
      Schema.Struct({
        space: OuterNameSchema,
        task: Schema.optional(Schema.NonEmptyString),
        message: SpaceThreadMessageSchema,
      }),
    ),
  ),
  /** Files chosen for the next turn, sent with it and cleared afterwards. */
  attachments: Schema.Array(SpaceThreadAttachmentSchema),
  history: Schema.optional(OuterSpaceThreadHistorySchema),
  documentToggle: Schema.optional(
    Schema.Struct({ space: OuterNameSchema, sequence: Schema.Number }),
  ),
  reactionUpdates: Schema.optional(
    Schema.Array(
      Schema.Struct({
        space: OuterNameSchema,
        messageId: Schema.String,
        target: Schema.optional(SpaceThreadMessageTargetSchema),
        reactions: Schema.Array(SpaceThreadReactionSchema),
      }),
    ),
  ),
  failedSends: Schema.optional(
    Schema.Array(
      Schema.Struct({
        space: OuterNameSchema,
        task: Schema.optional(Schema.NonEmptyString),
        message: SpaceThreadMessageSchema,
        label: Schema.String,
      }),
    ),
  ),
})
export type OuterSpaceThreadState = typeof OuterSpaceThreadStateSchema.Type

const OuterSpaceThreadEventSchema = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("send-started"),
    space: OuterNameSchema,
    task: Schema.optional(Schema.NonEmptyString),
    message: SpaceThreadMessageSchema,
    reconciledMessageIds: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("send-accepted"),
    messageId: Schema.String,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("send-progress"),
    messageId: Schema.String,
    sending: Schema.optional(
      Schema.Struct({
        fileName: Schema.NonEmptyString,
        sentBytes: Schema.Number,
        sizeBytes: Schema.Number,
      }),
    ),
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("send-shown"),
    messageId: Schema.String,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("sends-reconciled"),
    space: OuterNameSchema,
    task: Schema.optional(Schema.NonEmptyString),
    messageIds: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("reactions-updated"),
    space: OuterNameSchema,
    messageId: Schema.String,
    target: Schema.optional(SpaceThreadMessageTargetSchema),
    reactions: Schema.Array(SpaceThreadReactionSchema),
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("send-failed"),
    space: OuterNameSchema,
    task: Schema.optional(Schema.NonEmptyString),
    message: SpaceThreadMessageSchema,
    label: Schema.String,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("draft-changed"),
    draft: Schema.String,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("draft-cleared"),
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("composer-restored"),
    draft: Schema.String,
    attachments: Schema.Array(SpaceThreadAttachmentSchema),
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("attachments-added"),
    attachments: Schema.Array(SpaceThreadAttachmentSchema),
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("attachment-removed"),
    id: Schema.String,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("history-loaded"),
    page: SpaceThreadHistoryPageSchema,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("history-cleared"),
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("document-toggled"),
    space: OuterNameSchema,
  }),
])

export const OuterSpaceThreadViewState = ViewState.define({
  id: "outer.space-thread.view",
  scope: "surface",
  state: OuterSpaceThreadStateSchema,
  event: OuterSpaceThreadEventSchema,
  initial: {
    requires: [] as const,
    acquire: Effect.sync(
      (): OuterSpaceThreadState => ({
        version: 1,
        draft: "",
        attachments: [],
      }),
    ),
  },
  reduce: (state, event): OuterSpaceThreadState => {
    switch (event._tag) {
      case "send-started": {
        const reconciled = new Set(event.reconciledMessageIds)
        const kept = (state.optimisticSends ?? []).filter(
          (send) =>
            !(
              send.space === event.space &&
              (reconciled.has(send.message.id) ||
                (send.message.clientMessageId !== undefined &&
                  reconciled.has(send.message.clientMessageId)))
            ),
        )
        const pendingKept = kept.filter((send) => send.message.pending === true)
        const acceptedKept = kept
          .filter((send) => send.message.pending !== true)
          .slice(-31)
        return {
          ...state,
          optimisticSends: [
            ...acceptedKept,
            ...pendingKept,
            {
              space: event.space,
              ...(event.task === undefined ? {} : { task: event.task }),
              message: event.message,
            },
          ],
        }
      }
      case "send-progress":
        return {
          ...state,
          optimisticSends: (state.optimisticSends ?? []).map((send) => {
            if (send.message.id !== event.messageId) return send
            const { sending: _shown, ...message } = send.message
            return {
              ...send,
              message:
                event.sending === undefined
                  ? message
                  : { ...message, sending: event.sending },
            }
          }),
        }
      case "send-accepted":
        return {
          ...state,
          optimisticSends: (state.optimisticSends ?? []).map((send) =>
            send.message.id === event.messageId
              ? { ...send, message: { ...send.message, pending: false } }
              : send,
          ),
        }
      case "send-shown":
        return {
          ...state,
          optimisticSends: (state.optimisticSends ?? []).filter(
            (send) => send.message.id !== event.messageId,
          ),
        }
      case "sends-reconciled": {
        const shown = new Set(event.messageIds)
        const next = (state.optimisticSends ?? []).filter(
          (send) =>
            !(
              send.space === event.space &&
              send.task === event.task &&
              send.message.pending !== true &&
              (shown.has(send.message.id) ||
                (send.message.clientMessageId !== undefined &&
                  shown.has(send.message.clientMessageId)))
            ),
        )
        return next.length === (state.optimisticSends?.length ?? 0)
          ? state
          : { ...state, optimisticSends: next }
      }
      case "reactions-updated": {
        const next = [
          ...(state.reactionUpdates ?? []).filter(
            (update) =>
              update.space !== event.space ||
              update.messageId !== event.messageId ||
              spaceThreadTargetKey(update.messageId, update.target) !==
                spaceThreadTargetKey(event.messageId, event.target),
          ),
          {
            space: event.space,
            messageId: event.messageId,
            target: event.target,
            reactions: event.reactions,
          },
        ].slice(-64)
        return {
          ...state,
          reactionUpdates: next,
        }
      }
      case "send-failed":
        return {
          ...state,
          optimisticSends: (state.optimisticSends ?? []).filter(
            (send) => send.message.id !== event.message.id,
          ),
          failedSends: [
            ...(state.failedSends ?? []),
            {
              space: event.space,
              ...(event.task === undefined ? {} : { task: event.task }),
              message: event.message,
              label: event.label,
            },
          ].slice(-32),
        }
      case "draft-changed":
        return { ...state, draft: event.draft }
      case "draft-cleared":
        return { ...state, draft: "", attachments: [] }
      case "composer-restored":
        return { ...state, draft: event.draft, attachments: event.attachments }
      case "attachments-added":
        return {
          ...state,
          attachments: [...state.attachments, ...event.attachments],
        }
      case "attachment-removed":
        return {
          ...state,
          attachments: state.attachments.filter(
            (attachment) => attachment.id !== event.id,
          ),
        }
      case "history-loaded": {
        // Pages stack oldest-first above what is already held; a page that
        // arrives twice, or for another Space, adds nothing twice.
        const held =
          state.history?.space === event.page.space
            ? state.history.messages
            : []
        const known = new Set(held.map((message) => message.id))
        const fresh = event.page.messages.filter(
          (message) => !known.has(message.id),
        )
        return {
          ...state,
          history: {
            space: event.page.space,
            messages: [...fresh, ...held],
            ...(event.page.earlier === undefined
              ? {}
              : { earlier: event.page.earlier }),
          },
        }
      }
      case "history-cleared": {
        const { history: _history, ...rest } = state
        return rest
      }
      case "document-toggled":
        return {
          ...state,
          documentToggle: {
            space: event.space,
            sequence: (state.documentToggle?.sequence ?? 0) + 1,
          },
        }
    }
    return event satisfies never
  },
})

export const SpaceDocumentToggleAction = Action.define({
  id: "space.document.toggle",
  input: Schema.Struct({ version: Schema.Literal(1), space: OuterNameSchema }),
  success: Schema.Struct({ version: Schema.Literal(1) }),
  failure: Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("space-document-toggle-failure"),
    redacted: Schema.Literal(true),
  }),
  requires: [],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "The document could not be toggled." }),
  },
  run: ({ input }) =>
    ViewState.transition(OuterSpaceThreadViewState, {
      version: 1,
      _tag: "document-toggled",
      space: input.space,
    }).pipe(Effect.as({ version: 1 as const })),
})

export const SpaceDocumentToggleCommand = Command.define({
  id: "space.document.toggle",
  action: SpaceDocumentToggleAction,
})

const SpaceThreadSendInputSchema = Schema.Struct({
  reconciledMessageIds: Schema.optional(Schema.Array(Schema.String)),
  replyTo: Schema.optional(SpaceThreadReplySchema),
  version: Schema.Literal(1),
  space: OuterNameSchema,
  task: Schema.optional(Schema.NonEmptyString),
  reopen: Schema.optional(Schema.NonEmptyString),
  body: Schema.String,
  attachments: Schema.Array(SpaceThreadAttachmentSchema),
  citations: Schema.optional(Schema.Array(SpaceThreadCitationSchema)),
  resend: Schema.optional(
    Schema.Struct({
      clientMessageId: Schema.NonEmptyString,
      sentAt: Schema.String,
      givenUp: Schema.optional(Schema.Literal(true)),
    }),
  ),
})
const SpaceThreadSendSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
})
const SpaceThreadSendFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("space-thread-send-failure"),
  reason: Schema.Literals(["space-not-found", "thread-unavailable"]),
  redacted: Schema.Literal(true),
})
const SpaceThreadSendFailurePresentationSchema = Schema.Struct({
  label: Schema.String,
})
const SpaceThreadSendDiagnosticsSchema = Schema.Struct({
  redacted: Schema.Literal(true),
})

const SEND_AGAIN_AFTER_AT_MOST = Duration.seconds(5)

const sendUntilReached = (
  send: Effect.Effect<void, OuterClientSpaceThreadUnavailable>,
  giveUpAt: number,
) =>
  Effect.gen(function* () {
    let tries = 0
    let sent = yield* Effect.result(send)
    while (
      Result.isFailure(sent) &&
      sent.failure.unreached === true &&
      (yield* Clock.currentTimeMillis) < giveUpAt
    ) {
      yield* Effect.sleep(
        Duration.min(Duration.seconds(2 ** tries), SEND_AGAIN_AFTER_AT_MOST),
      )
      tries += 1
      sent = yield* Effect.result(send)
    }
    return yield* Result.isSuccess(sent)
      ? Effect.void
      : Effect.fail(sent.failure)
  })

export const SpaceThreadSendAction = Action.define({
  id: "space-thread.send",
  input: SpaceThreadSendInputSchema,
  success: SpaceThreadSendSuccessSchema,
  failure: SpaceThreadSendFailureSchema,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "parallel" },
  diagnostics: {
    codec: SpaceThreadSendDiagnosticsSchema,
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: SpaceThreadSendFailurePresentationSchema,
    map: () => ({ label: SPACE_THREAD_SEND_FAILED }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      const sentAt =
        input.resend?.sentAt ??
        new Date(yield* Clock.currentTimeMillis).toISOString()
      const messageId =
        input.resend?.clientMessageId ??
        `local-send:${sentAt}:${yield* Random.nextInt}:${yield* Random.nextInt}`
      const message = {
        id: messageId,
        clientMessageId: messageId,
        reply: input.replyTo,
        sender: { id: "self", name: "You", isSelf: true },
        sentAt,
        body: input.body,
        attachments: input.attachments,
        citations: input.citations,
      }
      yield* ViewState.transition(OuterSpaceThreadViewState, {
        version: 1,
        _tag: "send-started",
        space: input.space,
        ...(input.task === undefined ? {} : { task: input.task }),
        message: { ...message, pending: true },
        reconciledMessageIds: input.reconciledMessageIds ?? [],
      })
      if (input.resend?.givenUp === true) {
        forgetSpaceThreadOutboxEntry(messageId)
        yield* ViewState.transition(OuterSpaceThreadViewState, {
          version: 1,
          _tag: "send-failed",
          space: input.space,
          ...(input.task === undefined ? {} : { task: input.task }),
          message,
          label: SPACE_THREAD_SEND_FAILED,
        })
        return yield* Effect.fail({
          version: 1,
          _tag: "space-thread-send-failure",
          reason: "thread-unavailable",
          redacted: true,
        } as const)
      }
      keepSpaceThreadOutboxEntry({
        space: input.space,
        task: input.task,
        reopen: input.reopen,
        clientMessageId: messageId,
        sentAt,
        body: input.body,
        replyTo: input.replyTo,
        citations: input.citations,
        attachments: input.attachments,
      })
      const sent: Types.Mutable<
        Parameters<OuterClientSpaceThreadService["send"]>[0]
      > = {
        clientMessageId: messageId,
        space: input.space,
        body: input.body,
        attachments: input.attachments,
      }
      if (input.task !== undefined) sent.task = input.task
      if (input.reopen !== undefined) sent.reopen = input.reopen
      if (input.replyTo !== undefined) sent.replyTo = input.replyTo
      const shown = yield* Queue.unbounded<SpaceThreadSendingFile | undefined>()
      const release = watchSendingFiles(() => {
        Queue.offerUnsafe(shown, sendingFileOf(messageId))
      })
      const showing = yield* Queue.take(shown).pipe(
        Effect.flatMap((sending) =>
          ViewState.transition(OuterSpaceThreadViewState, {
            version: 1,
            _tag: "send-progress",
            messageId,
            ...(sending === undefined ? {} : { sending }),
          }),
        ),
        Effect.forever,
        Effect.forkChild,
      )
      yield* sendUntilReached(
        spaceThread.send(sent),
        spaceThreadSendGivesUpAt(sentAt),
      ).pipe(
        Effect.ensuring(
          Effect.sync(release).pipe(Effect.andThen(Fiber.interrupt(showing))),
        ),
        Effect.tap(() =>
          Effect.sync(() => forgetSpaceThreadOutboxEntry(messageId)),
        ),
        Effect.tapError((failure) =>
          Effect.sync(() => forgetSpaceThreadOutboxEntry(messageId)).pipe(
            Effect.andThen(
              ViewState.transition(OuterSpaceThreadViewState, {
                version: 1,
                _tag: "send-failed",
                space: input.space,
                ...(input.task === undefined ? {} : { task: input.task }),
                message: {
                  ...message,
                  taskId: failure.taskId,
                  ...(failure.stopped === true ? { sendStopped: true } : {}),
                },
                label:
                  failure.refusal ??
                  (failure.taskId === undefined
                    ? SPACE_THREAD_SEND_FAILED
                    : "Your message was saved, but the reply could not start."),
              }),
            ),
          ),
        ),
        Effect.mapError(
          (failure) =>
            ({
              version: 1,
              _tag: "space-thread-send-failure",
              reason: failure.reason,
              redacted: true,
            }) as const,
        ),
      )
      yield* ViewState.transition(OuterSpaceThreadViewState, {
        version: 1,
        _tag: "send-accepted",
        messageId,
      })
      return { version: 1 as const }
    }),
})

const SpaceThreadTaskEndInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  space: OuterNameSchema,
  task: Schema.NonEmptyString,
})
const SpaceThreadTaskEndFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("space-thread-task-end-failure"),
  reason: Schema.Literals(["space-not-found", "thread-unavailable"]),
  refusal: Schema.optional(Schema.NonEmptyString),
  redacted: Schema.Literal(true),
})

export const SpaceThreadMoreTasksAction = Action.define({
  id: "space-thread.tasks.more",
  input: Schema.Struct({
    space: OuterNameSchema,
    group: Schema.Union([
      SpaceThreadTaskGroupKeySchema,
      Schema.Literal("deferred"),
    ]),
    shown: Schema.Int,
  }),
  success: Schema.Struct({ version: Schema.Literal(1) }),
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "More tasks could not be read." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      if (spaceThread.moreTasks !== undefined)
        yield* spaceThread.moreTasks(input)
      return { version: 1 as const }
    }),
})

export const SpaceThreadOpenTasksAction = Action.define({
  id: "space-thread.tasks.open",
  input: Schema.Struct({
    space: OuterNameSchema,
    taskIds: Schema.Array(Schema.NonEmptyString),
  }),
  success: Schema.Struct({ version: Schema.Literal(1) }),
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "The task could not be read." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      if (spaceThread.openTasks !== undefined)
        yield* spaceThread.openTasks(input)
      return { version: 1 as const }
    }),
})

export const SpaceThreadMentionTasksAction = Action.define({
  id: "space-thread.tasks.mention",
  input: Schema.Struct({
    space: OuterNameSchema,
    query: Schema.optional(Schema.String),
  }),
  success: Schema.Struct({ version: Schema.Literal(1) }),
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "Tasks could not be searched." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      if (spaceThread.mentionTasks !== undefined)
        yield* spaceThread.mentionTasks({
          space: input.space,
          query: input.query,
        })
      return { version: 1 as const }
    }),
})

export const SpaceThreadThreadOpenedAction = Action.define({
  id: "space-thread.thread.opened",
  input: Schema.Struct({
    space: OuterNameSchema,
    taskId: Schema.NonEmptyString,
  }),
  success: Schema.Struct({ version: Schema.Literal(1) }),
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "The task could not be read." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      if (spaceThread.threadOpened !== undefined)
        yield* spaceThread.threadOpened(input)
      return { version: 1 as const }
    }),
})

export const SpaceThreadTaskSettleAction = Action.define({
  id: "space-thread.task.settle",
  input: SpaceThreadTaskEndInputSchema,
  success: SpaceThreadSendSuccessSchema,
  failure: SpaceThreadTaskEndFailureSchema,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "parallel" },
  diagnostics: {
    codec: SpaceThreadSendDiagnosticsSchema,
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: SpaceThreadSendFailurePresentationSchema,
    map: (failure) => ({
      label: failure.refusal ?? "This task could not be settled.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      const failure = {
        version: 1,
        _tag: "space-thread-task-end-failure",
        reason: "thread-unavailable",
        redacted: true,
      } as const
      if (spaceThread.settle === undefined) return yield* Effect.fail(failure)
      yield* spaceThread.settle({ space: input.space, task: input.task }).pipe(
        Effect.mapError((unavailable) => ({
          ...failure,
          reason: unavailable.reason,
          ...(unavailable.refusal === undefined
            ? {}
            : { refusal: unavailable.refusal }),
        })),
      )
      return { version: 1 as const }
    }),
})

export type SpaceThreadTaskEndAction = typeof SpaceThreadTaskSettleAction

export const SpaceThreadTaskCancelAction = Action.define({
  id: "space-thread.task.cancel",
  input: SpaceThreadTaskEndInputSchema,
  success: SpaceThreadSendSuccessSchema,
  failure: SpaceThreadTaskEndFailureSchema,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "parallel" },
  diagnostics: {
    codec: SpaceThreadSendDiagnosticsSchema,
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: SpaceThreadSendFailurePresentationSchema,
    map: (failure) => ({
      label: failure.refusal ?? "This task could not be canceled.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      const failure = {
        version: 1,
        _tag: "space-thread-task-end-failure",
        reason: "thread-unavailable",
        redacted: true,
      } as const
      if (spaceThread.cancel === undefined) return yield* Effect.fail(failure)
      yield* spaceThread.cancel({ space: input.space, task: input.task }).pipe(
        Effect.mapError((unavailable) => ({
          ...failure,
          reason: unavailable.reason,
          ...(unavailable.refusal === undefined
            ? {}
            : { refusal: unavailable.refusal }),
        })),
      )
      return { version: 1 as const }
    }),
})

const SpaceThreadTaskEndWaitInputSchema = Schema.Struct({
  ...SpaceThreadTaskEndInputSchema.fields,
  triggerKey: Schema.NonEmptyString,
})

export const SpaceThreadTaskEndWaitAction = Action.define({
  id: "space-thread.task.end-wait",
  input: SpaceThreadTaskEndWaitInputSchema,
  success: SpaceThreadSendSuccessSchema,
  failure: SpaceThreadTaskEndFailureSchema,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "parallel" },
  diagnostics: {
    codec: SpaceThreadSendDiagnosticsSchema,
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: SpaceThreadSendFailurePresentationSchema,
    map: (failure) => ({
      label: failure.refusal ?? "This trigger could not be removed.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      const failure = {
        version: 1,
        _tag: "space-thread-task-end-failure",
        reason: "thread-unavailable",
        redacted: true,
      } as const
      if (spaceThread.endWait === undefined) return yield* Effect.fail(failure)
      yield* spaceThread
        .endWait({
          space: input.space,
          task: input.task,
          triggerKey: input.triggerKey,
        })
        .pipe(
          Effect.mapError((unavailable) => ({
            ...failure,
            reason: unavailable.reason,
            ...(unavailable.refusal === undefined
              ? {}
              : { refusal: unavailable.refusal }),
          })),
        )
      return { version: 1 as const }
    }),
})

const SpaceThreadHistoryLoadInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  space: OuterNameSchema,
  before: SpaceThreadCursorSchema,
  until: Schema.optional(Schema.NonEmptyString),
  pages: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2 })),
  ),
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })),
  ),
})

const HISTORY_PAGES_TO_REVEAL = 50
const MIN_HISTORY_MESSAGES_PER_LOAD = 24
const MAX_HISTORY_FILL_PAGES = 4
const SpaceThreadHistoryLoadFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("space-thread-history-failure"),
  reason: Schema.Literals(["space-not-found", "thread-unavailable"]),
  redacted: Schema.Literal(true),
})

/** Pages one more stretch of history into the Surface's view state. */
export const SpaceThreadHistoryLoadAction = Action.define({
  id: "space-thread.history.load",
  input: SpaceThreadHistoryLoadInputSchema,
  success: SpaceThreadHistoryPageSchema,
  failure: SpaceThreadHistoryLoadFailureSchema,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: SpaceThreadSendDiagnosticsSchema,
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: SpaceThreadSendFailurePresentationSchema,
    map: () => ({ label: "Earlier messages could not be loaded." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      const held = (yield* ViewState.read(OuterSpaceThreadViewState)).history
      const loaded = held?.space === input.space ? held : undefined
      if (loaded !== undefined && loaded.earlier === undefined)
        return { version: 1 as const, space: input.space, messages: [] }
      let before = loaded?.earlier ?? input.before
      let loadedMessages = 0
      const requestedPages = input.pages ?? 1
      const maxPages = Math.max(requestedPages, MAX_HISTORY_FILL_PAGES)
      for (let pages = 1; ; pages += 1) {
        const page = yield* spaceThread
          .history(
            input.limit === undefined
              ? { space: input.space, before }
              : { space: input.space, before, limit: input.limit },
          )
          .pipe(
            Effect.mapError(
              (failure) =>
                ({
                  version: 1,
                  _tag: "space-thread-history-failure",
                  reason: failure.reason,
                  redacted: true,
                }) as const,
            ),
          )
        loadedMessages += page.messages.length
        yield* ViewState.transition(OuterSpaceThreadViewState, {
          version: 1,
          _tag: "history-loaded",
          page,
        })
        if (
          page.earlier === undefined ||
          (input.until === undefined
            ? pages >= requestedPages &&
              (loadedMessages >= MIN_HISTORY_MESSAGES_PER_LOAD ||
                pages >= maxPages)
            : pages >= HISTORY_PAGES_TO_REVEAL ||
              page.messages.some((message) => message.id === input.until))
        )
          return page
        before = page.earlier
      }
    }),
})

export const SpaceThreadLoadAction = Action.define({
  id: "space-thread.thread.load",
  input: Schema.Struct({
    version: Schema.Literal(1),
    space: OuterNameSchema,
    messageId: Schema.NonEmptyString,
    target: Schema.optional(SpaceThreadMessageTargetSchema),
    messages: Schema.Array(SpaceThreadMessageSchema),
    before: Schema.optional(SpaceThreadCursorSchema),
  }),
  success: Schema.Struct({
    space: OuterNameSchema,
    messageId: Schema.NonEmptyString,
    target: Schema.optional(SpaceThreadMessageTargetSchema),
    messages: Schema.Array(SpaceThreadMessageSchema),
  }),
  failure: SpaceThreadHistoryLoadFailureSchema,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "replace" },
  diagnostics: {
    codec: SpaceThreadSendDiagnosticsSchema,
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: SpaceThreadSendFailurePresentationSchema,
    map: () => ({ label: "The full thread could not be loaded." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      let messages = input.messages
      let cursor = input.before
      const seen = new Set<string>()
      while (
        !projectSpaceThread(messages, input.messageId, input.target).complete
      ) {
        if (cursor === undefined || seen.has(cursor)) {
          return yield* Effect.fail(
            spaceThreadUnavailable("thread-unavailable"),
          )
        }
        seen.add(cursor)
        const page = yield* spaceThread.history({
          space: input.space,
          before: cursor,
        })
        messages = [...page.messages, ...messages]
        cursor = page.earlier
      }
      return {
        space: input.space,
        messageId: input.messageId,
        target: input.target,
        messages: projectSpaceThread(messages, input.messageId, input.target)
          .messages,
      }
    }).pipe(
      Effect.timeout("20 seconds"),
      Effect.mapError(() => ({
        version: 1 as const,
        _tag: "space-thread-history-failure" as const,
        reason: "thread-unavailable" as const,
        redacted: true as const,
      })),
    ),
})

const SpaceThreadSettingsUpdateInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  space: OuterNameSchema,
  patch: Schema.Struct({
    ...SpaceIdentityPatchSchema.fields,
    spaceThread: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
    responseStyle: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
    speakReplies: Schema.optional(Schema.Boolean),
  }),
})
const SpaceThreadSettingsUpdateSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
})
const SpaceThreadSettingsUpdateFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("space-thread-settings-update-failure"),
  reason: Schema.Literals(["space-not-found", "thread-unavailable"]),
  redacted: Schema.Literal(true),
})

export const SpaceThreadSettingsUpdateAction = Action.define({
  id: "space-thread.settings.update",
  input: SpaceThreadSettingsUpdateInputSchema,
  success: SpaceThreadSettingsUpdateSuccessSchema,
  failure: SpaceThreadSettingsUpdateFailureSchema,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: SpaceThreadSendDiagnosticsSchema,
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: SpaceThreadSendFailurePresentationSchema,
    map: () => ({ label: "The Space settings could not be updated." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      yield* spaceThread
        .updateSettings({ space: input.space, patch: input.patch })
        .pipe(
          Effect.mapError(
            (failure) =>
              ({
                version: 1,
                _tag: "space-thread-settings-update-failure",
                reason: failure.reason,
                redacted: true,
              }) as const,
          ),
        )
      return { version: 1 as const }
    }),
})

export const SpaceThreadReactionAction = Action.define({
  id: "space-thread.react",
  input: Schema.Struct({
    space: OuterNameSchema,
    messageId: Schema.NonEmptyString,
    target: Schema.optional(SpaceThreadMessageTargetSchema),
    emoji: Schema.NonEmptyString.check(Schema.isMaxLength(32)),
    task: Schema.optional(Schema.NonEmptyString).annotate({
      description:
        "The Task whose own thread holds the message, for a reaction in a task thread panel rather than the Space conversation.",
    }),
  }),
  success: Schema.Struct({ space: OuterNameSchema, messageId: Schema.String }),
  failure: Schema.Struct({
    space: OuterNameSchema,
    messageId: Schema.String,
    target: Schema.optional(SpaceThreadMessageTargetSchema),
    refusal: Schema.optional(Schema.NonEmptyString),
  }),
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: SpaceThreadSendDiagnosticsSchema,
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: SpaceThreadSendFailurePresentationSchema,
    map: (failure) => ({
      label: failure.refusal ?? "The reaction could not be saved. Try again.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      const reactions = yield* (
        spaceThread.react === undefined
          ? Effect.fail(spaceThreadUnavailable("thread-unavailable"))
          : spaceThread.react(input)
      ).pipe(
        Effect.mapError((failure) => ({
          space: input.space,
          messageId: input.messageId,
          target: input.target,
          ...(failure.refusal === undefined
            ? {}
            : { refusal: failure.refusal }),
        })),
      )
      yield* ViewState.transition(OuterSpaceThreadViewState, {
        version: 1,
        _tag: "reactions-updated",
        space: input.space,
        messageId: input.messageId,
        target: input.target,
        reactions,
      })
      return { space: input.space, messageId: input.messageId }
    }),
})

export const SpaceThreadCallAction = Action.define({
  id: "space-thread.call",
  input: Schema.Struct({
    space: OuterNameSchema,
    operation: Schema.Literals([
      "start",
      "toggle-mute",
      "toggle-speaker",
      "hang-up",
    ]),
  }),
  success: Schema.Struct({ space: OuterNameSchema }),
  failure: OuterClientSpaceThreadUnavailable,
  requires: [OuterClientSpaceThread],
  concurrency: { policy: "parallel" },
  diagnostics: {
    codec: SpaceThreadSendDiagnosticsSchema,
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: SpaceThreadSendFailurePresentationSchema,
    map: (failure) => ({
      label: failure.refusal ?? "The call could not be updated.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const spaceThread = yield* OuterClientSpaceThread
      if (spaceThread.call === undefined)
        return yield* Effect.fail(spaceThreadUnavailable("thread-unavailable"))
      yield* spaceThread.call(input)
      return { space: input.space }
    }),
})

export const SpaceThreadCallToggleCommand = Command.define({
  id: "space-thread.call.toggle",
  action: SpaceThreadCallAction,
})
