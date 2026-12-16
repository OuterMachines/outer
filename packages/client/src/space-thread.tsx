import {
  forgetAttachedBlob,
  rememberAttachedBlob,
  withImagesDimensions,
} from "#internal/attachment-blobs"
import {
  formatSelectionQuotes,
  type SpaceSelectionQuote,
} from "#internal/space-quotes"
import { SpacePlacesSettings } from "#space-joined-places"
import {
  SharedSpaceComposerNotice,
  SpaceSharingSettings,
} from "#space-sharing-settings"
import { browserCurrentLocation, useCurrentLocation } from "#current-location"
import {
  groupSpaceThreadRoutinesByState,
  groupSpaceThreadTasksByState,
  spaceThreadTaskGroupLabels,
  spaceThreadPlaces,
  spaceThreadWaitingOnYou,
  spaceThreadActivityAge,
  spaceThreadFolderCaption,
  spaceThreadScheduleDetail,
  spaceThreadScheduleFailing,
  spaceThreadAttemptWaitingLabel,
  spaceThreadTaskStatusLabel,
  spaceThreadWaitLabel,
  spaceThreadWaitRows,
  type SpaceThreadWaitRow,
  spaceThreadRunningStatusLines,
  spaceThreadRunningTaskCount,
  spaceThreadTaskFinished,
} from "#internal/space-thread-activity"
import {
  type CurrentLocation,
  currentLocationAttachment,
  currentLocationMapsUrl,
} from "@outer/gate/contracts/current-location"
import {
  BrowserPreviewHost,
  type BrowserPreviewTarget,
} from "#browser-preview-host"
import { DocumentPreviewHost } from "#document-preview-host"
import { fileTypeLabel } from "#internal/document-preview"
import {
  ArtifactViewerHost,
  SpaceThreadArtifactCards,
} from "#artifact-viewer-host"
import { ManagedSpaceSettingsPages } from "#managed-control"
import { SpaceThreadConfigDraft, useFinishedConfigDrafts } from "#config-draft"
import {
  useOuterClientRouteCreateFolderSpace,
  useOuterClientRouteAttachFolderSpace,
  useOuterClientRouteSpace,
  useOuterClientRouteSpaceView,
  useOuterClientRouteSpaceViewPage,
} from "#internal/route-projection"
import type { ResourceState } from "@outer/constellation"
import {
  type ComponentProps,
  type ReactNode,
  createContext,
  isValidElement,
  memo,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react"
import { useComposerDictation, withDictatedText } from "#composer-dictation"
import { OuterNameSchema } from "@outer/gate/contracts/addresses"
import { Effect, Option, Schema, Struct, type Types } from "effect"
import { taskLabel } from "@outer/gate/contracts/task"
import type { SpacePlaceView } from "@outer/gate/contracts/space-messages"
import { UNPLACED_PLACE_ID } from "@outer/gate/contracts/place"
import {
  useAction,
  useCommandRegistration,
  useResource,
  useViewState,
} from "@outer/constellation/react-dom"
import {
  ApprovalFileChip,
  ApprovalRequest,
  type ApprovalRequestFile,
  InlineLinkEmbed,
  LinkCard,
  LinkCards,
  MessageAttachments,
  LocationRequest,
  type AppSidebarItem,
  type LocationRequestAnswer,
  QuestionCard,
  CardPagerScope,
  type CardPagerPosition,
  CardPages,
  ConfigDraftCard,
  type ConfigDraftCardField,
  type ConfigDraftCardState,
  AttachmentTray,
  Button,
  Composer,
  ComposerSkeleton,
  type ComposerMention,
  type ComposerProps,
  DelegationReport,
  TaskBrief,
  SpaceChip,
  ReferenceChip,
  ReferencePreview,
  TaskChip,
  TaskPreviews,
  type TaskPreview,
  type TaskWait,
  type TaskRowEntry,
  type TaskRowLink,
  markdownPlainText,
  EmptyState,
  FolderExplorer,
  type FolderExplorerEntry,
  IconButton,
  ToggleListDialog,
  InlineArtifactStrip,
  Markdown,
  MarkdownFileLink,
  MarkdownFilePathContext,
  type MarkdownArtifactPreview,
  type MarkdownArtifactPreviewLine,
  type MarkdownMediaEmbed,
  foldedMessageBodyHeight,
  markMessagesShown,
  Message,
  MessageCardRow,
  Text,
  OuterThemeRegion,
  ReplyPreview,
  QuoteChips,
  type QuoteChipItem,
  SpaceDocumentPage,
  SpacePluginViewPage,
  SpacePillSidebarToggle,
  type SpacePluginViewHeading,
  OuterUiDocument,
  SpaceDocumentLinkChip,
  MentionChip,
  SettingsGroup,
  SettingsPanelSearch,
  SettingsPanelSurface,
  SettingsPanelSection,
  SettingsPanelSections,
  Lightbox,
  type LightboxMedia,
  type DocumentPreviewThread,
  SettingsPanel,
  SettingsDialog,
  SettingsPage,
  SettingsSidebar,
  type SettingsSidebarSection,
  SidebarResizeHandle,
  RootRow,
  RootRowsLoading,
  SettingsRow,
  Sheet,
  SpaceChildTasksButton,
  SpaceComposerPills,
  SpaceHeaderPill,
  SpaceTaskDetailsButton,
  SpaceThreadPane,
  SpaceThreadSkeleton,
  SpacePanelRowsSkeleton,
  Stack,
  StatusBadge,
  TitleTrigger,
  type TranscriptRowSpec,
  WindowedTranscript,
  revealTranscriptRow,
} from "@outer/ui-react"
import {
  computerReadinessSummary,
  computerReadinessTransitional,
} from "#internal/computer-readiness"
import type { ComputerReadinessState } from "@outer/gate/contracts/computer-pairing"

import type {
  OuterSpaceThreadSurfaceInput,
  SpaceThreadAskAnswer,
  SpaceThreadAttachment,
  SpaceThreadCitation,
  SpaceThreadDelegation,
  SpaceThreadDocuments,
  SpaceThreadPluginView,
  SpaceThreadPluginViewPage,
  SpaceThreadFormAnswer,
  SpaceThreadLink,
  SpaceThreadMessage,
  SpaceThreadMessageTarget,
  SpaceThreadFolder,
  SpaceThreadRoutine,
  SpaceThreadRoot,
  SpaceThreadSpaceLink,
  SpaceThreadTask,
  SpaceThreadTaskLink,
  SpaceThreadTaskStatus,
  SpaceThreadTranscript,
} from "#internal/space-thread-contract"
import {
  type OuterSpaceSettingsSurfaceInput,
  type SpaceSettingsSection,
  SpaceSettingsSectionSchema,
} from "#internal/space-settings-navigation"
import {
  SpaceThreadMessageSchema,
  SpaceThreadReactionSchema,
  SpaceThreadRootSchema,
  SpaceThreadTaskGroupKeySchema,
  type SpaceThreadTaskGroupKey,
  compareSpaceThreadMessages,
  foldSpaceThreadStartedTasks,
  projectSpaceThreadTarget,
  spaceThreadMessageOnlyStartsTasks,
  spaceThreadLastSpokenMessage,
  spaceThreadReportedDelegations,
  spaceThreadStartedTasks,
  spaceThreadAutoApproveTask,
  spaceThreadMessageTargets,
  spaceThreadMessageEndsRun,
  spaceThreadAskOpen,
  spaceThreadAskRuns,
  spaceThreadAsksHeldBy,
  type SpaceThreadAskRun,
  spaceThreadForwardContinues,
  spaceThreadLatestReceipt,
  type SpaceThreadMessageReceipt,
  spaceThreadMessageSpacing,
  spaceThreadMessageExcerpt,
  spaceThreadOutgoingColor,
  spaceThreadTargetKey,
  spaceThreadMessageKey,
  spaceThreadQuestionsAfterTheirMessages,
  resolveSpaceThreadEmbeddedAttachment,
  resolveSpaceThreadEmbeddedLink,
  spaceThreadEmbeddedAttachmentIds,
  spaceThreadEmbeddedLinkIds,
} from "#internal/space-thread-contract"
import {
  MAXIMUM_SPACE_SETTINGS_PANEL_WIDTH_PX,
  MINIMUM_SPACE_SETTINGS_PANEL_WIDTH_PX,
  makeUiDocumentPresentationTarget,
} from "@outer/design-contract"
import {
  decodeAdmittedUiDocument,
  type UiDocumentNode,
} from "@outer/services/ui-document"
import { useOuterClientPreparedAppearance } from "#internal/application-appearance"
import { useOuterClientSessionSpaceCatalog } from "#internal/command-shortcut-presentation"
import { identityColorValue } from "#internal/identity-palette"
import { projectSpaceThreadTaskThread } from "#internal/space-thread-task-thread"
import { installedDesktopShellBridge } from "#internal/desktop-shell-bridge"
import {
  dedupeSpaceThreadAskedCopies,
  foldSpaceThreadTail,
  projectSpaceThreadSendFailures,
  projectSpaceThreadOptimisticSends,
} from "#internal/space-thread-fold"
import {
  type OuterSpaceThreadState,
  OuterSpaceThreadStateSchema,
  OuterSpaceThreadResource,
  OuterSpaceThreadViewState,
  SpaceDocumentToggleCommand,
  SpaceThreadAskAnswerAction,
  type SpaceThreadAskDelivery,
  SpaceThreadHistoryLoadAction,
  SpaceThreadReactionAction,
  SpaceFolderDetachAction,
  SpaceAppsResource,
  SpaceRoutinesResource,
  SpaceRoutineThreadResource,
  SpaceDocumentsResource,
  SpacePluginViewsResource,
  SpacePluginViewPageResource,
  SpaceFoldersResource,
  SpaceExecutionSettingsAction,
  SpaceExecutionSettingsResource,
  SpaceThreadCallAction,
  SpaceThreadCallToggleCommand,
  SpaceThreadSendAction,
  SpaceThreadTaskSettleAction,
  SpaceThreadTaskCancelAction,
  SpaceThreadTaskEndWaitAction,
  type SpaceThreadTaskEndAction,
  SpaceThreadMoreTasksAction,
  SpaceThreadOpenTasksAction,
  SpaceThreadMentionTasksAction,
  SpaceThreadThreadOpenedAction,
  SPACE_THREAD_SEND_FAILED,
  registerSpaceThreadCacheReset,
  rememberSpaceThreadComposer,
  stopSendingFile,
  rememberSpaceThreadTranscript,
  rememberedSpaceThreadComposer,
  rememberedSpaceThreadTranscript,
  SpaceServedPortOpenAction,
  reserveServedPortTab,
  SpaceServedPortResource,
  SpaceThreadMessageDiffPartResource,
  SpaceThreadMessageDiffResource,
} from "#internal/space-thread"
import { readSpaceThreadCallLevels } from "#internal/space-thread-call"
import {
  claimSpaceThreadOutbox,
  spaceThreadSendGivesUpAt,
  type SpaceThreadOutboxEntry,
} from "#internal/space-thread-outbox"
import { folderSyncModeSummary, OuterFolderSyncDialog } from "#account-folders"
import {
  buildFolderFileAttachment,
  encodeExplorerFilesForUpload,
  fileVisualFor,
  OuterFolderContentsExplorer,
  OuterSharedChatFilesExplorer,
} from "#folder-explorer"
import {
  collectSharedChatFiles,
  type SharedChatFileItem,
} from "#internal/shared-chat-files"
import { readDroppedExplorerFiles } from "#internal/folder-explorer-store"
import {
  AccountFoldersResource,
  CreationCatalogResource,
  LocalPathResource,
  FolderAttachAction,
  FolderFileReadAction,
  FolderFilesMutateAction,
  RevealPathAction,
  SpaceFolderResource,
  type AccountFolderEntry,
} from "#creation-data"
import {
  SpacePolicySettings,
  SpaceIdentitySettings,
  SpaceUsageLimitSwitch,
} from "#space-message-actions"
import {
  SpaceComputersList,
  formatCpuCount,
  formatVmMemory,
} from "#space-vm-settings"
import { SpaceAppsList } from "#space-apps"
import { useOuterRootViewNavigation } from "#internal/root-view-navigation"
import {
  citationMarkdown,
  citationPlainText,
  citedReference,
  citedSpaceLink,
  citedTaskIds,
  citedTaskLink,
  delegationAction,
  taskLinkPath,
  type SpaceThreadReferenceNames,
} from "#internal/space-thread-references"

import { OuterBotIdentityContext } from "#internal/bot-identity"
import { OuterSetupMainResource } from "#internal/setup"
import { SpaceUsageSettingsPage } from "#usage-settings"
import { SpacePluginsSettings } from "#space-plugins-settings"
import {
  SPACE_MAIN_DOCUMENT,
  mentionMarkdown,
  mentionsViewer,
  parseSpaceDocument,
  spaceDocumentChildren,
  spaceDocumentImage,
  spaceDocumentParents,
  spaceDocumentTarget,
  spaceDocumentTitle,
} from "#internal/space-documents"

const timeFormat = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
})

const formatTime = (iso: string): string => timeFormat.format(new Date(iso))

type OuterSpaceThreadStateApartFromDraft = Omit<OuterSpaceThreadState, "draft">

const selectView = (snapshot: {
  readonly value: OuterSpaceThreadState
}): OuterSpaceThreadStateApartFromDraft => snapshot.value

const sameApartFromDraft = Schema.toEquivalence(
  OuterSpaceThreadStateSchema.mapFields(Struct.omit(["draft"])),
)

const sameSavedReactions = Schema.toEquivalence(
  Schema.UndefinedOr(Schema.Array(SpaceThreadReactionSchema)),
)

const sameStringMap = (
  left: ReadonlyMap<string, string>,
  right: ReadonlyMap<string, string>,
): boolean => {
  if (left === right) return true
  if (left.size !== right.size) return false
  for (const [key, value] of left) {
    if (right.get(key) !== value) return false
  }
  return true
}

const noop = () => undefined

const formatBytes = (bytes: number): string =>
  bytes >= 1_000_000
    ? `${(bytes / 1_000_000).toFixed(1)} MB`
    : bytes >= 1_000
      ? `${Math.round(bytes / 1_000)} KB`
      : `${bytes} B`

const attachmentKind = (file: File): string => {
  if (file.type.startsWith("image/")) return ""
  return fileTypeLabel(file.name, file.type)
}

const describeAttachments = (
  files: ReadonlyArray<File>,
): ReadonlyArray<SpaceThreadAttachment> => {
  const batchId = Date.now()
  return files.map((file, index) => {
    const kind = attachmentKind(file)
    const description =
      kind === ""
        ? formatBytes(file.size)
        : `${kind} · ${formatBytes(file.size)}`
    if (file.type.startsWith("audio/"))
      return {
        id: `picked-${batchId}-${index}`,
        name: file.name,
        description,
        audio: { src: rememberAttachedBlob(file) },
      }
    if (file.type.startsWith("video/"))
      return {
        id: `picked-${batchId}-${index}`,
        name: file.name,
        description,
        video: { src: rememberAttachedBlob(file) },
      }
    return file.type.startsWith("image/")
      ? {
          id: `picked-${batchId}-${index}`,
          name: file.name,
          description,
          preview: {
            src: rememberAttachedBlob(file),
            alt: file.name,
          },
        }
      : {
          id: `picked-${batchId}-${index}`,
          name: file.name,
          description,
          document: {
            src: rememberAttachedBlob(file),
            mediaType: file.type,
          },
        }
  })
}

const addSizedAttachments = (
  files: ReadonlyArray<File>,
  add: (attachments: ReadonlyArray<SpaceThreadAttachment>) => void,
) => {
  Effect.runFork(
    withImagesDimensions(describeAttachments(files)).pipe(Effect.map(add)),
  )
}

const pickAttachmentFiles = (
  onPicked: (files: ReadonlyArray<File>) => void,
) => {
  const input = document.createElement("input")
  input.type = "file"
  input.multiple = true
  input.addEventListener("change", () => {
    const files = Array.from(input.files ?? [])
    if (files.length === 0) return
    onPicked(files)
  })
  input.click()
}

const sameSpaceThreadMessageDeep = Schema.toEquivalence(
  SpaceThreadMessageSchema,
)
const sameSpaceThreadMessage = (
  left: SpaceThreadMessage,
  right: SpaceThreadMessage,
) => left === right || sameSpaceThreadMessageDeep(left, right)

const sameTaskTrees = Schema.toEquivalence(
  Schema.UndefinedOr(Schema.Array(SpaceThreadRootSchema)),
)

type AttachmentOpenOriginThread =
  | { readonly kind: "space" }
  | {
      readonly kind: "task"
      readonly root: SpaceThreadRoot
      readonly space: OuterSpaceThreadSurfaceInput["space"]
      readonly spaceName: string
      readonly spaceSpeaker: SpaceThreadMessage["sender"]
      readonly routine?: boolean
    }

type AttachmentOpenContext = {
  readonly fromSelf?: boolean
  readonly sentAt?: string
  readonly messageTaskId?: string
  readonly thread?: AttachmentOpenOriginThread
  readonly hideThread?: boolean
}

type SpaceAttachmentOpenHandler = (
  attachment: SpaceThreadAttachment,
  gallery?: ReadonlyArray<SpaceThreadAttachment>,
  thumbnail?: HTMLElement,
  context?: AttachmentOpenContext,
) => void

const findNestedSpaceThreadTask = (
  tasks: ReadonlyArray<SpaceThreadTask>,
  id: string,
): SpaceThreadTask | undefined => {
  for (const task of tasks) {
    if (task.id === id) return task
    if (task.tasks !== undefined) {
      const found = findNestedSpaceThreadTask(task.tasks, id)
      if (found !== undefined) return found
    }
  }
  return undefined
}

const findSpaceThreadTaskRoot = (
  roots: ReadonlyArray<SpaceThreadRoot>,
  id: string,
): SpaceThreadRoot | undefined => {
  for (const root of roots) {
    if (root.id === id || root.thread?.tasks.includes(id)) return root
    if (root.tasks !== undefined) {
      const child = findNestedSpaceThreadTask(root.tasks, id)
      if (child !== undefined) {
        return {
          ...child,
          title: child.title ?? `Task ${child.shortId}`,
        }
      }
    }
  }
  return undefined
}

const sameSpaceThreadMessageRow = (
  previous: {
    readonly space: OuterSpaceThreadSurfaceInput["space"]
    readonly message: SpaceThreadMessage
    readonly target?: SpaceThreadMessageTarget
    readonly spacing?: number
    readonly onOpenAttachment: SpaceAttachmentOpenHandler
    readonly reactionsSupported?: boolean
    readonly reactionTask?: string
    readonly reactionColor?: string
    readonly outgoingColor?: string
    readonly onOpenReply?: (
      message: SpaceThreadMessage,
      target?: SpaceThreadMessageTarget,
    ) => void
    readonly error?: string
    readonly showTime?: boolean
    readonly receipt?: SpaceThreadMessageReceipt
    readonly showStartedTasks?: boolean
    readonly forwardContinues?: boolean
    readonly onOpenTasks?: () => void
    readonly askedFor?: string
    readonly showAuthor?: boolean
    readonly inline?: boolean
    readonly eagerVisible?: boolean
  },
  next: {
    readonly space: OuterSpaceThreadSurfaceInput["space"]
    readonly message: SpaceThreadMessage
    readonly target?: SpaceThreadMessageTarget
    readonly spacing?: number
    readonly onOpenAttachment: SpaceAttachmentOpenHandler
    readonly reactionsSupported?: boolean
    readonly reactionTask?: string
    readonly reactionColor?: string
    readonly outgoingColor?: string
    readonly onOpenReply?: (
      message: SpaceThreadMessage,
      target?: SpaceThreadMessageTarget,
    ) => void
    readonly error?: string
    readonly showTime?: boolean
    readonly receipt?: SpaceThreadMessageReceipt
    readonly showStartedTasks?: boolean
    readonly forwardContinues?: boolean
    readonly onOpenTasks?: () => void
    readonly askedFor?: string
    readonly showAuthor?: boolean
    readonly inline?: boolean
    readonly eagerVisible?: boolean
  },
) =>
  previous.space === next.space &&
  previous.inline === next.inline &&
  previous.eagerVisible === next.eagerVisible &&
  previous.askedFor === next.askedFor &&
  previous.showAuthor === next.showAuthor &&
  previous.onOpenAttachment === next.onOpenAttachment &&
  previous.error === next.error &&
  previous.onOpenReply === next.onOpenReply &&
  previous.reactionsSupported === next.reactionsSupported &&
  previous.reactionTask === next.reactionTask &&
  previous.reactionColor === next.reactionColor &&
  previous.outgoingColor === next.outgoingColor &&
  previous.spacing === next.spacing &&
  previous.showTime === next.showTime &&
  previous.receipt === next.receipt &&
  previous.showStartedTasks === next.showStartedTasks &&
  previous.forwardContinues === next.forwardContinues &&
  previous.onOpenTasks === next.onOpenTasks &&
  spaceThreadTargetKey(previous.message.id, previous.target) ===
    spaceThreadTargetKey(next.message.id, next.target) &&
  sameSpaceThreadMessage(previous.message, next.message)

const DRAWN_ROWS = 48
const CAUGHT_UP_ITEMS = 300
const REVEAL_ITEMS = 500
const HISTORY_LOADING_HOLD_MS = 350

type ReactionTargetSnapshot = {
  readonly savedReactions: SpaceThreadMessage["reactions"]
  readonly error: string | undefined
  readonly pending: boolean
}

const EMPTY_REACTION_TARGET_SNAPSHOT: ReactionTargetSnapshot = {
  savedReactions: undefined,
  error: undefined,
  pending: false,
}

type ReactionExecuteInput = {
  readonly space: OuterSpaceThreadSurfaceInput["space"]
  readonly messageId: string
  readonly target?: SpaceThreadMessageTarget
  readonly emoji: string
  readonly task?: string
}

type ReactionFailureNotice = {
  readonly key: string
  readonly label: string
}

type SpaceReactionStore = {
  readonly subscribe: (key: string, listener: () => void) => () => void
  readonly getSnapshot: (key: string) => ReactionTargetSnapshot
  readonly execute: (input: ReactionExecuteInput) => void
  readonly sync: (input: {
    readonly updates: OuterSpaceThreadState["reactionUpdates"]
    readonly failure: ReactionFailureNotice | undefined
    readonly hasActive: boolean
    readonly executeFn: (input: ReactionExecuteInput) => void
  }) => void
}

const reactionStoreKey = (
  space: OuterSpaceThreadSurfaceInput["space"],
  targetKey: string,
) => `${space}\u0000${targetKey}`

function createSpaceReactionStore(): SpaceReactionStore {
  const listeners = new Map<string, Set<() => void>>()
  const snapshots = new Map<string, ReactionTargetSnapshot>()
  const pendingKeys = new Set<string>()
  let executeFn: ((input: ReactionExecuteInput) => void) | undefined

  const notify = (key: string) => {
    const group = listeners.get(key)
    if (group === undefined) return
    for (const listener of group) listener()
  }

  const sameSnapshot = (
    left: ReactionTargetSnapshot,
    right: ReactionTargetSnapshot,
  ) =>
    left.pending === right.pending &&
    left.error === right.error &&
    sameSavedReactions(left.savedReactions, right.savedReactions)

  const writeSnapshot = (key: string, next: ReactionTargetSnapshot) => {
    const previous = snapshots.get(key) ?? EMPTY_REACTION_TARGET_SNAPSHOT
    if (sameSnapshot(previous, next)) return
    if (
      next.savedReactions === undefined &&
      next.error === undefined &&
      !next.pending
    )
      snapshots.delete(key)
    else snapshots.set(key, next)
    notify(key)
  }

  return {
    subscribe: (key, listener) => {
      let group = listeners.get(key)
      if (group === undefined) {
        group = new Set()
        listeners.set(key, group)
      }
      group.add(listener)
      return () => {
        const current = listeners.get(key)
        if (current === undefined) return
        current.delete(listener)
        if (current.size === 0) listeners.delete(key)
      }
    },
    getSnapshot: (key) => snapshots.get(key) ?? EMPTY_REACTION_TARGET_SNAPSHOT,
    execute: (input) => {
      const key = reactionStoreKey(
        input.space,
        spaceThreadTargetKey(input.messageId, input.target),
      )
      pendingKeys.add(key)
      const current = snapshots.get(key) ?? EMPTY_REACTION_TARGET_SNAPSHOT
      writeSnapshot(key, { ...current, pending: true, error: undefined })
      executeFn?.(input)
    },
    sync: (input) => {
      executeFn = input.executeFn
      if (!input.hasActive) pendingKeys.clear()
      const nextByKey = new Map<string, SpaceThreadMessage["reactions"]>()
      for (const update of input.updates ?? []) {
        const key = reactionStoreKey(
          update.space,
          spaceThreadTargetKey(update.messageId, update.target),
        )
        nextByKey.set(key, update.reactions)
      }
      const touched = new Set<string>([
        ...snapshots.keys(),
        ...nextByKey.keys(),
        ...pendingKeys,
      ])
      if (input.failure !== undefined) touched.add(input.failure.key)
      for (const key of touched) {
        writeSnapshot(key, {
          savedReactions: nextByKey.get(key),
          error:
            input.failure !== undefined && input.failure.key === key
              ? input.failure.label
              : undefined,
          pending: pendingKeys.has(key),
        })
      }
    },
  }
}

const SpaceReactionStoreContext = createContext<SpaceReactionStore | null>(null)

const selectAllReactionUpdates = (snapshot: {
  readonly value: OuterSpaceThreadState
}) => snapshot.value.reactionUpdates

const SpaceReactionStoreSync = ({
  store,
}: {
  readonly store: SpaceReactionStore
}) => {
  const reaction = useAction(SpaceThreadReactionAction)
  const updates = useViewState(
    OuterSpaceThreadViewState,
    selectAllReactionUpdates,
  )
  const hasActive =
    reaction.state.active.length > 0 || reaction.state.queued.length > 0
  const executeFn = useCallback(
    (input: ReactionExecuteInput) => {
      reaction.execute(
        input.task === undefined
          ? {
              space: input.space,
              messageId: input.messageId,
              target: input.target,
              emoji: input.emoji,
            }
          : {
              space: input.space,
              messageId: input.messageId,
              target: input.target,
              emoji: input.emoji,
              task: input.task,
            },
      )
    },
    [reaction],
  )
  const latest = reaction.state.latest
  const failure: ReactionFailureNotice | undefined =
    latest._tag === "expected-failure"
      ? {
          key: reactionStoreKey(
            latest.failure.space,
            spaceThreadTargetKey(
              latest.failure.messageId,
              latest.failure.target,
            ),
          ),
          label: latest.presentation.label,
        }
      : undefined
  const syncStore = useCallback(
    (marker: HTMLSpanElement | null) => {
      if (marker === null) return undefined
      store.sync({
        updates: updates.state,
        failure,
        hasActive,
        executeFn,
      })
      return undefined
    },
    [store, updates.state, failure, hasActive, executeFn],
  )
  return <span ref={syncStore} hidden />
}

const SpaceReactionStoreProvider = ({
  children,
}: {
  readonly children: ReactNode
}) => {
  const storeRef = useRef<SpaceReactionStore | null>(null)
  if (storeRef.current === null) storeRef.current = createSpaceReactionStore()
  const store = storeRef.current
  return (
    <SpaceReactionStoreContext value={store}>
      <SpaceReactionStoreSync store={store} />
      {children}
    </SpaceReactionStoreContext>
  )
}

function estimateAttachmentIntrinsicHeight(
  attachments: ReadonlyArray<SpaceThreadAttachment>,
): number {
  if (attachments.length === 0) return 0
  let height = 0
  let imageCount = 0
  let firstImageHeight = 0
  for (const attachment of attachments) {
    if (attachment.audio !== undefined) {
      height += 64
    } else if (attachment.video !== undefined) {
      height += 188
    } else if (attachment.preview !== undefined) {
      imageCount += 1
      if (imageCount === 1) {
        const width = attachment.preview.width
        const imgHeight = attachment.preview.height
        firstImageHeight =
          width !== undefined && imgHeight !== undefined && width > 0
            ? Math.round(
                imgHeight * Math.min(1, 300 / width, 220 / imgHeight),
              ) + 8
            : 188
      }
    } else {
      height += 88
    }
  }
  if (imageCount === 1) height += firstImageHeight
  else if (imageCount === 2) height += 178
  else if (imageCount > 2) height += 352
  return height
}

function estimateSpaceThreadTargetHeight(
  message: SpaceThreadMessage,
  showTime: boolean,
  showAuthor: boolean,
): number {
  let height = (showTime ? 34 : 18) + (showAuthor ? 24 : 0)
  if (message.reply !== undefined) height += 36
  if (message.reactions !== undefined && message.reactions.length > 0)
    height += 24
  const body = message.body
  if (body.length > 0) {
    let lineBreaks = 0
    for (let index = 0; index < body.length; index += 1) {
      if (body.charCodeAt(index) === 10) lineBreaks += 1
    }
    const wrappedLines = Math.max(1, Math.ceil(body.length / 64))
    const codeFences = body.includes("```") ? 56 : 0
    const bodyHeight = wrappedLines * 21 + lineBreaks * 10 + codeFences
    height +=
      message.sender.isSelf === true
        ? foldedMessageBodyHeight(bodyHeight)
        : bodyHeight
  }
  height += estimateAttachmentIntrinsicHeight(message.attachments)
  for (const link of message.links ?? []) {
    height += link.kind === "web" && link.image !== undefined ? 214 : 74
  }
  if (message.ask !== undefined) height += 140
  const startedCount = spaceThreadStartedTasks(message).length
  if (startedCount > 0) height += startedCount * 42 + 12
  return Math.max(40, height)
}

const ROW_HEIGHT_ESTIMATES_KEPT = 20_000
const rowHeightEstimates = new Map<
  string,
  { readonly body: string; readonly height: number }
>()

const spaceThreadAskSearchText = (
  ask: SpaceThreadMessage["ask"],
): ReadonlyArray<string> =>
  ask === undefined
    ? []
    : [
        ask.prompt ?? "",
        ask.place?.question ?? "",
        ...ask.choices.flatMap((choice) => [
          choice.label,
          choice.description ?? "",
        ]),
        ask.answer?.kind === "own_words" ? ask.answer.text : "",
      ]

const spaceThreadSearchText = (message: SpaceThreadMessage) =>
  message.attachments.length === 0 &&
  message.ask === undefined &&
  message.links === undefined &&
  message.delegations === undefined &&
  message.forwardedNote === undefined
    ? message.body
    : [
        message.body,
        message.forwardedNote?.text ?? "",
        ...message.attachments.map((attachment) => attachment.name),
        ...spaceThreadAskSearchText(message.ask),
        ...(message.links ?? []).map((link) => link.title),
        ...(message.delegations ?? []).map(
          (delegation) => delegation.target.title ?? "",
        ),
      ]
        .filter((text) => text !== "")
        .join("\n")

const estimateSpaceThreadRowHeight = (
  message: SpaceThreadMessage,
  spacing: number,
  showTime: boolean,
  showAuthor: boolean,
) => {
  const held = rowHeightEstimates.get(message.id)
  let height = held?.body === message.body ? held.height : undefined
  if (height === undefined) {
    height = estimateSpaceThreadTargetHeight(message, false, false)
    if (rowHeightEstimates.size >= ROW_HEIGHT_ESTIMATES_KEPT)
      rowHeightEstimates.clear()
    rowHeightEstimates.set(message.id, { body: message.body, height })
  }
  return height + spacing + (showTime ? 16 : 0) + (showAuthor ? 24 : 0)
}

const SpaceMessageRevealContext = createContext<
  ((messageId: string) => void) | undefined
>(undefined)

const SpaceTaskOpenerContext = createContext<
  ((link: SpaceThreadTaskLink) => void) | undefined
>(undefined)

const useOpenSpaceTask = () => {
  const navigation = useOuterRootViewNavigation()
  const opener = useContext(SpaceTaskOpenerContext)
  return (
    opener ??
    ((link: SpaceThreadTaskLink) => navigation.open(taskLinkPath(link), ""))
  )
}

const SpaceLinkChip = ({ link }: { readonly link: SpaceThreadSpaceLink }) => {
  const navigation = useOuterRootViewNavigation()
  const listed = useOuterClientSessionSpaceCatalog().find(
    (item) => item.id === link.spaceId,
  )
  const space = link.space ?? listed?.id
  return (
    <SpaceChip
      name={link.name ?? listed?.label ?? "Unavailable Space"}
      avatar={link.avatar ?? listed?.avatar}
      color={identityColorValue(link.color) ?? listed?.color}
      onOpen={
        space === undefined
          ? undefined
          : () => navigation.open(`/spaces/${encodeURIComponent(space)}`, "")
      }
    />
  )
}

const LocalFileLink = ({
  path,
  children,
}: {
  readonly path: string
  readonly children: ReactNode
}) => {
  const local = useResource(LocalPathResource, { path })
  const reveal = useAction(RevealPathAction)
  const label = installedDesktopShellBridge()?.pathReveal?.label
  return label !== undefined &&
    (local.status === "ready" || local.status === "refreshing") &&
    local.value &&
    reveal.state.latest._tag !== "expected-failure" ? (
    <MarkdownFileLink label={label} onReveal={() => reveal.execute({ path })}>
      {children}
    </MarkdownFileLink>
  ) : (
    children
  )
}

const localFileLink = (path: string, children: ReactNode) => (
  <LocalFileLink path={path}>{children}</LocalFileLink>
)

export const attachmentBadgeOf = (
  attachment: SpaceThreadAttachment,
): string => {
  if (attachment.fileKind === "diff") return "DIFF"
  const dot = attachment.name.lastIndexOf(".")
  const ext = dot > 0 ? attachment.name.slice(dot + 1) : ""
  return ext.length > 0 && ext.length <= 5 ? ext.toUpperCase() : "FILE"
}

const DIFF_PREVIEW_MAX_LINES = 18

const parseUnifiedDiffPreview = (
  filePath: string,
  text: string,
): MarkdownArtifactPreview => {
  const rawLines = text.replace(/\r\n/gu, "\n").split("\n")
  let hunkHeader: string | undefined
  const lines: Array<MarkdownArtifactPreviewLine> = []
  let inHunk = false
  for (const line of rawLines) {
    if (line.startsWith("@@")) {
      if (!inHunk) {
        hunkHeader = line
        inHunk = true
        continue
      }
      break
    }
    if (!inHunk) continue
    if (line.startsWith("+") && !line.startsWith("+++")) {
      lines.push({ kind: "add", text: line })
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      lines.push({ kind: "del", text: line })
    } else if (line.length > 0) {
      lines.push({ kind: "context", text: line })
    }
    if (lines.length >= DIFF_PREVIEW_MAX_LINES) break
  }
  return { filePath, hunkHeader, lines }
}

const SpaceThreadEmbeddedDiffStripWithPart = ({
  attachment,
  stored,
  filePath,
  fileIndex,
  meta,
  additions,
  deletions,
  expanded,
  onExpandedChange,
  onOpen,
}: {
  readonly attachment: SpaceThreadAttachment
  readonly stored: NonNullable<SpaceThreadAttachment["stored"]>
  readonly filePath: string
  readonly fileIndex: number
  readonly meta?: string
  readonly additions: number
  readonly deletions: number
  readonly expanded: boolean
  readonly onExpandedChange: (expanded: boolean) => void
  readonly onOpen?: () => void
}) => {
  const part = useResource(SpaceThreadMessageDiffPartResource, {
    taskId: stored.taskId,
    sha256: stored.sha256,
    index: fileIndex,
  })
  const preview =
    part.status === "ready" || part.status === "refreshing"
      ? parseUnifiedDiffPreview(filePath, part.value)
      : undefined
  return (
    <InlineArtifactStrip
      embed={{
        kind: "artifact",
        id: attachment.id,
        name: attachment.name,
        badge: attachmentBadgeOf(attachment),
        meta,
        additions,
        deletions,
        preview,
        peekAvailable: true,
        previewLoading: part.status === "pending",
        expanded,
        onExpandedChange,
        onOpen,
      }}
    />
  )
}

const SpaceThreadEmbeddedDiffStrip = ({
  attachment,
  stored,
  onOpen,
}: {
  readonly attachment: SpaceThreadAttachment
  readonly stored: NonNullable<SpaceThreadAttachment["stored"]>
  readonly onOpen?: () => void
}) => {
  const [expanded, setExpanded] = useState(false)
  const diff = useResource(SpaceThreadMessageDiffResource, {
    taskId: stored.taskId,
    sha256: stored.sha256,
  })
  const files =
    diff.status === "ready" || diff.status === "refreshing"
      ? diff.value
      : undefined
  const additions =
    files === undefined
      ? undefined
      : files.reduce((sum, file) => sum + file.additions, 0)
  const deletions =
    files === undefined
      ? undefined
      : files.reduce((sum, file) => sum + file.deletions, 0)
  const firstTextIndex =
    files?.findIndex((file) => !file.binary && file.lines > 0) ?? -1
  const firstTextFile =
    firstTextIndex >= 0 ? files?.[firstTextIndex] : undefined
  const fileCountLabel =
    files === undefined
      ? undefined
      : files.length === 1
        ? "1 file"
        : `${files.length} files`
  const description = attachment.description.trim()
  const meta =
    [fileCountLabel, description.length > 0 ? description : undefined]
      .filter((part): part is string => part !== undefined)
      .join(" · ") || undefined

  if (
    expanded &&
    firstTextFile !== undefined &&
    additions !== undefined &&
    deletions !== undefined
  ) {
    return (
      <SpaceThreadEmbeddedDiffStripWithPart
        attachment={attachment}
        stored={stored}
        filePath={firstTextFile.path}
        fileIndex={firstTextIndex}
        meta={meta}
        additions={additions}
        deletions={deletions}
        expanded={expanded}
        onExpandedChange={setExpanded}
        onOpen={onOpen}
      />
    )
  }

  return (
    <InlineArtifactStrip
      embed={{
        kind: "artifact",
        id: attachment.id,
        name: attachment.name,
        badge: attachmentBadgeOf(attachment),
        meta,
        additions,
        deletions,
        peekAvailable: firstTextFile !== undefined,
        expanded,
        onExpandedChange: setExpanded,
        onOpen,
      }}
    />
  )
}

const attachmentToMarkdownEmbed = (
  attachment: SpaceThreadAttachment,
  allAttachments: ReadonlyArray<SpaceThreadAttachment>,
  captionText: string,
  onOpenAttachment?: (
    attachment: SpaceThreadAttachment,
    gallery?: ReadonlyArray<SpaceThreadAttachment>,
    thumbnail?: HTMLElement,
  ) => void,
): MarkdownMediaEmbed => {
  const caption = captionText.trim()
  if (attachment.video !== undefined) {
    return {
      kind: "video",
      src: attachment.video.src,
      poster: attachment.video.poster,
      durationSeconds: attachment.video.durationSeconds,
      name: attachment.name,
      caption: caption.length > 0 ? caption : undefined,
      onOpen:
        onOpenAttachment === undefined
          ? undefined
          : (thumbnail) => onOpenAttachment(attachment, undefined, thumbnail),
    }
  }
  if (attachment.audio !== undefined) {
    return {
      kind: "audio",
      src: attachment.audio.src,
      durationSeconds: attachment.audio.durationSeconds,
      waveform: attachment.audio.waveform,
      name: attachment.name,
      caption: caption.length > 0 ? caption : undefined,
    }
  }
  if (attachment.preview !== undefined) {
    const gallery = allAttachments.filter(
      (candidate) =>
        candidate.preview !== undefined &&
        candidate.video === undefined &&
        candidate.audio === undefined,
    )
    return {
      kind: "image",
      src: attachment.preview.src,
      alt: caption.length > 0 ? caption : attachment.preview.alt,
      width: attachment.preview.width,
      height: attachment.preview.height,
      caption: caption.length > 0 ? caption : undefined,
      onOpen:
        onOpenAttachment === undefined
          ? undefined
          : (thumbnail) =>
              onOpenAttachment(
                attachment,
                gallery.length > 1 ? gallery : undefined,
                thumbnail,
              ),
    }
  }
  return {
    kind: "artifact",
    id: attachment.id,
    name: attachment.name,
    badge: attachmentBadgeOf(attachment),
    meta: attachment.description.trim() || undefined,
    caption: caption.length > 0 ? caption : undefined,
    downloadUrl: attachment.document?.src,
    downloadName: attachment.name,
    additions: attachment.diffSummary?.additions,
    deletions: attachment.diffSummary?.deletions,
    preview: attachment.diffSummary?.preview,
    onOpen:
      onOpenAttachment === undefined
        ? undefined
        : () => onOpenAttachment(attachment),
  }
}

const SpaceThreadMessageBody = memo(
  ({
    message,
    attachments,
    onOpenAttachment,
  }: {
    readonly message: SpaceThreadMessage
    readonly attachments?: ReadonlyArray<SpaceThreadAttachment>
    readonly onOpenAttachment?: (
      attachment: SpaceThreadAttachment,
      gallery?: ReadonlyArray<SpaceThreadAttachment>,
      thumbnail?: HTMLElement,
    ) => void
  }) => {
    const openTask = useOpenSpaceTask()
    const names = useContext(SpaceReferenceNamesContext)
    const places = useContext(SpacePlacesContext)
    const folderOpen = useContext(SpaceFolderOpenContext)
    const openWebBrowser = useContext(SpaceBrowserOpenContext)?.openWeb
    const source = useMemo(
      () =>
        citationMarkdown(
          message.body,
          message.citations,
          message.spaceLinks,
          names,
        ),
      [message.body, message.citations, message.spaceLinks, names],
    )
    const embedAttachments = attachments ?? message.attachments
    const embedLinks = message.links
    const resolveEmbed = useMemo(() => {
      const links = embedLinks ?? []
      if (embedAttachments.length === 0 && links.length === 0) return undefined
      return (href: string, text: string) => {
        const found = resolveSpaceThreadEmbeddedAttachment(
          embedAttachments,
          href,
        )
        if (found !== undefined) {
          if (
            found.fileKind === "diff" &&
            found.stored !== undefined &&
            found.diffSummary === undefined
          ) {
            return (
              <SpaceThreadEmbeddedDiffStrip
                attachment={found}
                stored={found.stored}
                onOpen={
                  onOpenAttachment === undefined
                    ? undefined
                    : () => onOpenAttachment(found)
                }
              />
            )
          }
          return attachmentToMarkdownEmbed(
            found,
            embedAttachments,
            text,
            onOpenAttachment,
          )
        }
        const foundLink = resolveSpaceThreadEmbeddedLink(links, href)
        if (foundLink === undefined) return undefined
        if (foundLink.kind === "port") {
          return (
            <SpaceThreadPortLinkCard
              link={foundLink}
              inline
              caption={text}
              messageTaskId={message.taskId}
            />
          )
        }
        return {
          kind: "link" as const,
          title: foundLink.title,
          address: foundLink.url,
          image: foundLink.image,
          icon: foundLink.icon,
          caption: text,
          action: webLinkCardAction(foundLink, openWebBrowser, message.taskId),
          menu: [
            {
              id: "copy-link",
              label: "Copy link",
              icon: "link" as const,
              onPress: () => copyText(foundLink.url),
            },
          ],
        }
      }
    }, [
      embedAttachments,
      embedLinks,
      message.taskId,
      onOpenAttachment,
      openWebBrowser,
    ])
    const resolveAppLink = useCallback(
      (href: string, children: ReactNode) => {
        const spaceLink = citedSpaceLink(href, message.spaceLinks)
        if (spaceLink !== undefined) return <SpaceLinkChip link={spaceLink} />
        const reference = referenceChip(
          href,
          children,
          names,
          places,
          folderOpen,
          message.taskId,
        )
        if (reference !== undefined) return reference
        const citation = citedTaskLink(href, message.citations)
        return citation === undefined ? undefined : (
          <TaskChip
            title={citation.title ?? taskLabel(citation)}
            status={citation.status}
            statusLabel={spaceThreadTaskStatusLabel(citation.status)}
            onOpen={() => openTask(citation)}
            preview={spaceTaskPreviewOf([
              { link: citation, status: citation.status },
            ])}
          />
        )
      },
      [
        folderOpen,
        message.citations,
        message.spaceLinks,
        message.taskId,
        names,
        openTask,
        places,
      ],
    )
    if (source.trim().length === 0) return null
    return (
      <Markdown
        source={source}
        pending={message.pending === true && message.sender.isSelf !== true}
        resolveEmbed={resolveEmbed}
        resolveAppLink={resolveAppLink}
      />
    )
  },
)

const relativeTime = new Intl.RelativeTimeFormat(undefined, {
  numeric: "auto",
})

const updatedAgo = (iso: string, now: number) => {
  const minutes = Math.round((Date.parse(iso) - now) / 60_000)
  if (Math.abs(minutes) < 60) return relativeTime.format(minutes, "minute")
  const hours = Math.round(minutes / 60)
  if (Math.abs(hours) < 24) return relativeTime.format(hours, "hour")
  return relativeTime.format(Math.round(hours / 24), "day")
}

type SpaceTaskRecord =
  | SpaceThreadRoot
  | NonNullable<SpaceThreadRoot["tasks"]>[number]

const SpaceTaskTreesContext = createContext<
  ReadonlyArray<SpaceThreadRoot> | undefined
>(undefined)

type SpaceMentions = {
  readonly mentions: ReadonlyArray<ComposerMention>
  readonly loading: boolean
  readonly answered?: string
  readonly onQuery?: (query: string | undefined) => void
}

const SpaceMentionsContext = createContext<SpaceMentions>({
  mentions: [],
  loading: false,
})

const SpaceReferenceNamesContext = createContext<SpaceThreadReferenceNames>({
  folders: new Map(),
  places: new Map(),
})

const SpacePlacesContext = createContext<ReadonlyArray<SpacePlaceView>>([])

const spacePlace = (
  places: ReadonlyArray<SpacePlaceView>,
  placeId: string,
  computerId?: string,
) => {
  const matching = places.filter((place) => place.placeId === placeId)
  return computerId === undefined
    ? (matching.find((place) => place.isDefault) ??
        matching.find((place) => place.attached) ??
        matching[0])
    : matching.find((place) => place.computer.computerId === computerId)
}

const placeNetworkLabels = {
  open: "Open",
  locked: "Locked",
  direct: "Direct",
} as const

const placePreview = (place: SpacePlaceView) => {
  const size =
    place.vm === undefined
      ? undefined
      : (place.vmSize ?? place.vm.defaultSize ?? undefined)
  return (
    <ReferencePreview
      name={place.displayName}
      icon={place.vm === undefined ? "laptop" : "chip"}
      meta={
        place.isDefault
          ? `On ${place.computer.name} · Default`
          : `On ${place.computer.name}`
      }
      details={[
        {
          label: "Type",
          value:
            place.vm === undefined
              ? "Directly on the computer"
              : "Virtual machine",
        },
        ...(size === undefined
          ? []
          : [
              {
                label: "Size",
                value: `${formatVmMemory(size.memoryBytes)}, ${formatCpuCount(size.cpuCount)}`,
              },
            ]),
        ...(place.network === undefined
          ? []
          : [
              {
                label: "Network",
                value: placeNetworkLabels[place.network],
              },
            ]),
      ]}
    />
  )
}

type SpaceFolderOpenTarget = {
  readonly handle: string
  readonly path?: string
  readonly directory?: boolean
}

type SpaceFolderOpenContextOptions = {
  readonly messageTaskId?: string
  readonly thread?: AttachmentOpenOriginThread
}

type SpaceFolderOpenHandler = (
  target: SpaceFolderOpenTarget,
  context?: SpaceFolderOpenContextOptions,
) => void

type SpaceFolderOpenContextValue = {
  readonly openFolder: SpaceFolderOpenHandler
  readonly hasFolder: (handle: string) => boolean
}

const SpaceFolderOpenContext = createContext<
  SpaceFolderOpenContextValue | undefined
>(undefined)

const folderLinkBaseName = (path: string) => {
  const slash = path.lastIndexOf("/")
  return slash < 0 ? path : path.slice(slash + 1)
}

const folderLinkParentDir = (path: string) => {
  const slash = path.lastIndexOf("/")
  return slash < 0 ? "" : path.slice(0, slash)
}

const hasFileExtension = (path: string) => {
  const name = folderLinkBaseName(path)
  const dot = name.lastIndexOf(".")
  return dot > 0 && dot < name.length - 1
}

const KNOWN_EXTENSIONLESS_FILES = new Set([
  "dockerfile",
  "makefile",
  "license",
  "readme",
  "changelog",
  "procfile",
  "gemfile",
  "brewfile",
  "justfile",
  "vagrantfile",
  "cmakelists",
])

const looksLikeDirectoryPath = (path: string) =>
  !hasFileExtension(path) &&
  !KNOWN_EXTENSIONLESS_FILES.has(folderLinkBaseName(path).toLowerCase())

const resolveSpaceFolder = (
  folders: ReadonlyArray<SpaceThreadFolder>,
  key: string,
): SpaceThreadFolder | undefined => {
  const exact = folders.find(
    (folder) => folder.handle === key || folder.id === key,
  )
  if (exact !== undefined) return exact
  const lowered = key.toLowerCase()
  return (
    folders.find((folder) => folder.handle.toLowerCase() === lowered) ??
    folders.find((folder) => folder.name.toLowerCase() === lowered)
  )
}

const referenceChip = (
  href: string,
  children: ReactNode,
  names: SpaceThreadReferenceNames,
  places: ReadonlyArray<SpacePlaceView>,
  folderOpen?: SpaceFolderOpenContextValue,
  messageTaskId?: string,
) => {
  const reference = citedReference(href, names)
  if (reference === undefined) return undefined
  if (reference.kind === "folder") {
    const isDirectory =
      reference.path === undefined ||
      reference.directory === true ||
      looksLikeDirectoryPath(reference.path)
    const pathBaseName =
      reference.path === undefined
        ? undefined
        : folderLinkBaseName(reference.path)
    const customText =
      reference.customLabel === true ? plainText(children).trim() : ""
    const label =
      customText.length > 0 ? customText : (pathBaseName ?? reference.name)
    const icon = isDirectory
      ? ("folder" as const)
      : fileVisualFor({ name: pathBaseName ?? label }).icon
    const parentDir =
      reference.path === undefined
        ? undefined
        : folderLinkParentDir(reference.path)
    const previewMeta =
      reference.path === undefined
        ? undefined
        : parentDir !== ""
          ? `${reference.name}/${parentDir}`
          : reference.name
    const canOpen = folderOpen?.hasFolder(reference.key) === true
    return (
      <ReferenceChip
        name={label}
        icon={icon}
        preview={
          <ReferencePreview
            name={pathBaseName ?? reference.name}
            icon={icon}
            {...(previewMeta === undefined ? {} : { meta: previewMeta })}
            {...(canOpen
              ? {
                  details: [
                    {
                      label: "Click",
                      value: isDirectory ? "Open folder" : "Open file",
                    },
                  ],
                }
              : {})}
          />
        }
        {...(canOpen
          ? {
              onOpen: () => {
                const target: Types.Mutable<SpaceFolderOpenTarget> = {
                  handle: reference.key,
                }
                if (reference.path !== undefined) target.path = reference.path
                if (reference.directory === true) target.directory = true
                folderOpen.openFolder(
                  target,
                  messageTaskId === undefined ? undefined : { messageTaskId },
                )
              },
            }
          : {})}
      />
    )
  }
  const place = places.find((candidate) => candidate.name === reference.key)
  return (
    <ReferenceChip
      name={reference.name}
      icon="laptop"
      preview={place === undefined ? undefined : placePreview(place)}
    />
  )
}

const SpaceTaskTitlesContext = createContext<ReadonlyMap<string, string>>(
  new Map(),
)

const spaceTaskTitles = (
  taskTrees: ReadonlyArray<SpaceThreadRoot>,
  messages: ReadonlyArray<SpaceThreadMessage>,
): ReadonlyMap<string, string> => {
  const titles = new Map<string, string>()
  for (const citation of messages.flatMap((message) => message.citations ?? []))
    for (const key of [citation.taskId, ...(citation.attemptIds ?? [])])
      titles.set(key, citation.title ?? taskLabel(citation))
  for (const task of taskTrees.flatMap((taskTree) => [
    taskTree,
    ...(taskTree.tasks ?? []),
  ]))
    titles.set(task.id, task.title ?? taskLabel(task))
  return titles
}

const spaceMentions = (input: {
  readonly taskTrees: ReadonlyArray<SpaceThreadRoot>
  readonly duplicates: ReadonlySet<string>
  readonly messages: ReadonlyArray<SpaceThreadMessage>
  readonly computers: ReadonlyArray<SpacePlaceView>
  readonly folders: ReadonlyArray<SpaceThreadFolder>
  readonly spaces: ReadonlyArray<AppSidebarItem>
}): ReadonlyArray<ComposerMention> => {
  const entries = [
    ...groupSpaceThreadTasksByState(
      input.taskTrees,
      spaceThreadWaitingOnYou(input.messages),
    )
      .flatMap((group) => group.tasks)
      .map((task) => ({
        id: `task:${task.id}`,
        title: task.title ?? `Task ${task.shortId}`,
        distinct: task.shortId,
        detail: spaceThreadTaskStatusLabel(
          task.thread?.status ?? task.status,
          task.watching,
        ),
        group: "Tasks",
        icon: "root-list" as const,
        reference: `[cite:${task.id}]`,
      })),
    ...input.spaces.map((listed) => ({
      id: `space:${listed.id}`,
      title: listed.label,
      distinct: listed.id,
      detail: "Space",
      group: "Spaces",
      icon: "spaces" as const,
      reference: `[space:${listed.id}]`,
    })),
    ...input.computers.map((computer) => ({
      id: `place:${computer.name}`,
      title: computer.displayName,
      distinct: computer.name,
      detail: computer.computer.name,
      group: "Places",
      icon: "cloud" as const,
      reference: `[place:${computer.name}]`,
    })),
    ...input.folders.map((folder) => ({
      id: `folder:${folder.id}`,
      title: folder.name,
      distinct: `@${folder.handle}`,
      detail: folder.kind,
      group: "Folders",
      icon: "folder" as const,
      reference: `[folder:${folder.handle}]`,
    })),
  ]
  const titleCounts = new Map<string, number>()
  for (const entry of entries) {
    titleCounts.set(entry.title, (titleCounts.get(entry.title) ?? 0) + 1)
  }
  return entries.map((entry) => ({
    id: entry.id,
    label:
      titleCounts.get(entry.title) === 1 && !input.duplicates.has(entry.id)
        ? entry.title
        : `${entry.title} (${entry.distinct})`,
    detail: entry.detail,
    group: entry.group,
    icon: entry.icon,
    reference: entry.reference,
  }))
}

const spaceTaskCitations = (
  body: string,
  space: string,
  taskTrees: ReadonlyArray<SpaceThreadRoot>,
): ReadonlyArray<SpaceThreadCitation> => {
  if (!body.includes("[cite:")) return []
  return citedTaskIds(body).flatMap((taskId) => {
    const task = taskTrees.find((taskTree) => taskTree.id === taskId)
    if (task === undefined) return []
    const citation: Types.Mutable<SpaceThreadCitation> = {
      taskId,
      space,
      rootId: task.id,
      shortId: task.shortId,
    }
    if (task.title !== undefined) citation.title = task.title
    const status = task.thread?.status ?? task.status
    if (status !== undefined) citation.status = status
    return [citation]
  })
}

const spaceTaskRecord = (
  taskTrees: ReadonlyArray<SpaceThreadRoot>,
  taskId: string,
): SpaceTaskRecord | undefined => {
  for (const taskTree of taskTrees) {
    if (taskTree.id === taskId) return taskTree
    const child = taskTree.tasks?.find((task) => task.id === taskId)
    if (child !== undefined) return child
  }
  return undefined
}

const PREVIEW_TEXT_LIMIT = 400

const previewText = (source: string | undefined) => {
  if (source === undefined) return undefined
  const text = markdownPlainText(source)
  if (text.length === 0) return undefined
  return text.length > PREVIEW_TEXT_LIMIT
    ? `${text.slice(0, PREVIEW_TEXT_LIMIT - 1).trimEnd()}…`
    : text
}

const latestTaskMessage = (record: SpaceTaskRecord) =>
  "messages" in record
    ? record.messages?.toSorted((left, right) =>
        right.sentAt.localeCompare(left.sentAt),
      )[0]?.body
    : undefined

const latestTaskActivity = (record: SpaceTaskRecord) => {
  const activity = record.activity?.toSorted((left, right) =>
    right.recordedAt.localeCompare(left.recordedAt),
  )[0]
  return activity?.detail ?? activity?.title
}

const spaceTaskPreview = (input: {
  readonly link: SpaceThreadTaskLink
  readonly status: SpaceThreadTaskStatus | undefined
  readonly record: SpaceTaskRecord | undefined
  readonly now: number
}): TaskPreview => {
  const { record } = input
  const status =
    (record !== undefined && "thread" in record
      ? record.thread?.status
      : undefined) ??
    record?.status ??
    input.status ??
    "running"
  const waits =
    record === undefined || spaceThreadTaskFinished(status)
      ? []
      : (record.waits ?? [])
  const statusLabel =
    (status === "waiting" ? spaceThreadWaitLabel(waits) : undefined) ??
    spaceThreadTaskStatusLabel(status)
  const updatedAt = record?.updatedAt ?? record?.startedAt
  const age =
    updatedAt === undefined
      ? undefined
      : input.now - Date.parse(updatedAt) < 60_000
        ? "just now"
        : updatedAgo(updatedAt, input.now)
  const latest =
    record === undefined
      ? undefined
      : ((spaceThreadTaskFinished(status) ? undefined : record.away) ??
        previewText(latestTaskMessage(record)) ??
        previewText(record.summary) ??
        previewText(latestTaskActivity(record)) ??
        (spaceThreadTaskFinished(status)
          ? undefined
          : previewText(record.statusLine)) ??
        (record.detail === statusLabel
          ? undefined
          : previewText(record.detail)))
  return {
    id: input.link.taskId,
    title: record?.title ?? input.link.title ?? taskLabel(input.link),
    status,
    statusLabel,
    age,
    latest,
    waits:
      waits.length === 0 ? undefined : taskWaitsOf(spaceThreadWaitRows(waits)),
  }
}

const SpaceTaskPreviewContent = ({
  tasks,
  more,
}: {
  readonly tasks: ReadonlyArray<{
    readonly link: SpaceThreadTaskLink
    readonly status?: SpaceThreadTaskStatus
  }>
  readonly more: number
}) => {
  const taskTrees = useContext(SpaceTaskTreesContext) ?? []
  const now = Date.now()
  return (
    <TaskPreviews
      more={more}
      previews={tasks.map(({ link, status }) =>
        spaceTaskPreview({
          link,
          status,
          record: spaceTaskRecord(taskTrees, link.taskId),
          now,
        }),
      )}
    />
  )
}

const spaceTaskPreviewOf = (
  tasks: ReadonlyArray<{
    readonly link: SpaceThreadTaskLink
    readonly status?: SpaceThreadTaskStatus
  }>,
  more = 0,
) => <SpaceTaskPreviewContent tasks={tasks} more={more} />

type SpaceDocumentPlace = {
  readonly open: boolean
  readonly path: string
  readonly back: ReadonlyArray<string>
  readonly forward: ReadonlyArray<string>
}

const SPACE_DOCUMENT_HOME: SpaceDocumentPlace = {
  open: false,
  path: SPACE_MAIN_DOCUMENT,
  back: [],
  forward: [],
}

const DOCUMENT_HISTORY_LIMIT = 50

const documentPlaceAt = (
  place: SpaceDocumentPlace,
  path: string,
): SpaceDocumentPlace =>
  path === place.path
    ? { ...place, open: true }
    : {
        open: true,
        path,
        back: [...place.back, place.path].slice(-DOCUMENT_HISTORY_LIMIT),
        forward: [],
      }

const documentPlaceBack = (
  place: SpaceDocumentPlace,
): SpaceDocumentPlace | undefined => {
  const path = place.back.at(-1)
  return path === undefined
    ? undefined
    : {
        open: true,
        path,
        back: place.back.slice(0, -1),
        forward: [place.path, ...place.forward],
      }
}

const documentPlaceForward = (
  place: SpaceDocumentPlace,
): SpaceDocumentPlace | undefined => {
  const [path, ...forward] = place.forward
  return path === undefined
    ? undefined
    : { open: true, path, back: [...place.back, place.path], forward }
}

const plainText = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : Array.isArray(node)
      ? node.map(plainText).join("")
      : isValidElement<{
            readonly children?: ReactNode
            readonly text?: string
          }>(node)
        ? typeof node.props.text === "string"
          ? node.props.text
          : plainText(node.props.children)
        : ""

type SpaceDocumentQuote = {
  readonly space: string
  readonly title: string
  readonly path: string
  readonly excerpt: string
  readonly directory?: string | null
  readonly view?: string
}

type SpaceTaskQuote = SpaceDocumentQuote & { readonly taskId: string }

type SpaceTalkPanel = {
  readonly taskId: string
  readonly placeholder: string
  readonly quoted: SpaceDocumentQuote | undefined
  readonly onDismissQuote: () => void
  readonly autoFocus: boolean
}

const talkPanelProps = (talk: SpaceTalkPanel | undefined, taskId: string) =>
  talk === undefined || talk.taskId !== taskId
    ? {}
    : {
        placeholder: talk.placeholder,
        quoted: talk.quoted,
        onDismissQuote: talk.onDismissQuote,
        autoFocus: talk.autoFocus,
      }

type SpaceTalkTarget = {
  readonly space: string
  readonly taskId: string
  readonly title: string
}

const formatDocumentQuote = (
  quoted: SpaceDocumentQuote | undefined,
  typed: string,
) => {
  const typedBody = typed.trim()
  if (quoted === undefined) return typedBody
  return [
    quoted.view === undefined
      ? `Quoting the document "${quoted.title}" (${quoted.directory ?? ""}${quoted.path}):`
      : `Quoting the ${quoted.view} page "${quoted.title}":`,
    quoted.excerpt
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n"),
    ...(typedBody.length === 0 ? [] : ["", typedBody]),
  ].join("\n")
}

const selectionQuoteItems = (
  quotes: ReadonlyArray<SpaceSelectionQuote>,
): ReadonlyArray<QuoteChipItem> =>
  quotes.map((quote) => ({
    id: quote.id,
    text: quote.text,
    source: quote.sender,
    kind: quote.kind,
    groupTitle: quote.groupTitle,
  }))

const fileSelectionQuote = (
  file: string,
  text: string,
): SpaceSelectionQuote => {
  const id = crypto.randomUUID()
  return { id, messageId: id, sender: file, text, file }
}

const focusPreviewComposer = (label: string) =>
  requestAnimationFrame(() =>
    document
      .querySelector<HTMLTextAreaElement>(
        `[data-outer-document-content] textarea[aria-label="${CSS.escape(label)}"]`,
      )
      ?.focus({ preventScroll: true }),
  )

const rememberedDocumentPlaces = new Map<string, SpaceDocumentPlace>()
const seenDocumentVersions = new Map<string, string>()

const READ_ONLY_VIEW_TARGET = makeUiDocumentPresentationTarget(() => undefined)

const levelTwoHeadings = (
  node: UiDocumentNode,
): ReadonlyArray<SpacePluginViewHeading> =>
  node.kind === "heading"
    ? node.level === 2
      ? [{ nodeId: node.nodeId, text: node.text }]
      : []
    : node.kind === "card" && node.title !== undefined
      ? [
          { nodeId: node.nodeId, text: node.title },
          ...node.children.flatMap(levelTwoHeadings),
        ]
      : node.kind === "split"
        ? [...node.main, ...node.aside].flatMap(levelTwoHeadings)
        : "children" in node
          ? node.children.flatMap(levelTwoHeadings)
          : []

const viewSearch = (pluginId: string, page?: string) =>
  `?${new URLSearchParams(
    page === undefined ? { view: pluginId } : { view: pluginId, page },
  ).toString()}`

const shownViewDocument = (document: typeof Schema.Json.Type) =>
  Effect.runSync(
    Effect.option(
      Effect.try(() =>
        decodeAdmittedUiDocument({ document, admittedActions: [] }),
      ),
    ),
  )

const useViewTaskReference = (
  tasks: ReadonlyArray<SpaceThreadCitation>,
  talk?: {
    readonly taskId: string
    readonly open: (task: SpaceThreadCitation) => void
  },
) => {
  const openSpaceTask = useOpenSpaceTask()
  const openTask = (task: SpaceThreadCitation) =>
    talk !== undefined && task.taskId === talk.taskId
      ? talk.open(task)
      : openSpaceTask(task)
  const byId = useMemo(
    () => new Map(tasks.map((task) => [task.taskId, task])),
    [tasks],
  )
  return (taskId: string) => {
    const task = byId.get(taskId)
    if (task === undefined) return undefined
    const pausedOnBudget =
      task.status === "waiting" &&
      (task.budgetPaused === true ||
        (task.budget ?? []).some((limit) => limit.left === 0))
    return {
      title: task.title ?? taskLabel(task),
      status: task.status,
      statusLabel: pausedOnBudget
        ? "Paused, budget spent"
        : spaceThreadTaskStatusLabel(task.status),
      onOpen: () => openTask(task),
      ...(task.budget === undefined ? {} : { budget: task.budget }),
    }
  }
}

const viewTalkTask = (page: SpaceThreadPluginViewPage | undefined) =>
  page?.state === "shown" && page.talkTo !== undefined
    ? page.tasks.find((task) => task.taskId === page.talkTo)
    : undefined

const viewTaskTitle = (task: SpaceThreadCitation) =>
  task.title ?? taskLabel(task)

const SpacePluginViewPageContent = ({
  space,
  spaceName,
  pluginId,
  pageId,
  label,
  onQuote,
  onTalk,
  onQuoteToTask,
}: {
  readonly space: string
  readonly spaceName: string
  readonly pluginId: string
  readonly pageId: string
  readonly label: string
  readonly onQuote: (quote: SpaceDocumentQuote) => void
  readonly onTalk: (task: SpaceThreadCitation) => void
  readonly onQuoteToTask: (
    task: SpaceThreadCitation,
    quote: SpaceDocumentQuote,
  ) => void
}) => {
  const navigation = useOuterRootViewNavigation()
  const spacePath = `/spaces/${encodeURIComponent(space)}`
  const resource = useResource(SpacePluginViewPageResource, {
    space,
    pluginId,
    pageId,
  })
  const page =
    resource.status === "ready" || resource.status === "refreshing"
      ? resource.value
      : undefined
  const shown = page?.state === "shown" ? page : undefined
  const asked = JSON.stringify([space, pluginId, pageId])
  const [left, setLeft] = useState<string>()
  if (page !== undefined && page.state !== "shown" && left !== asked) {
    setLeft(asked)
    navigation.open(
      spacePath,
      page.state === "page_missing" ? viewSearch(pluginId) : "",
      { replace: true },
    )
  }
  const document = useMemo(
    () =>
      shown === undefined ? Option.none() : shownViewDocument(shown.document),
    [shown],
  )
  const talkTask = viewTalkTask(shown)
  const taskReference = useViewTaskReference(
    shown?.tasks ?? [],
    talkTask === undefined
      ? undefined
      : { taskId: talkTask.taskId, open: onTalk },
  )
  if (shown === undefined) return null
  const title = Option.match(document, {
    onNone: () => label,
    onSome: (decoded) => decoded.title ?? label,
  })
  const quoteOf = (excerpt: string): SpaceDocumentQuote => ({
    space,
    title,
    path: pageId,
    excerpt,
    view: label,
  })
  return (
    <SpacePluginViewPage
      key={asked}
      label={title}
      above={{
        label,
        onOpen: () => navigation.open(spacePath, viewSearch(pluginId)),
      }}
      quoteActions={
        talkTask === undefined
          ? [
              {
                id: "space",
                label: "Quote",
                onQuote: (excerpt) => onQuote(quoteOf(excerpt)),
              },
            ]
          : [
              {
                id: "space",
                label: `Quote in ${spaceName}`,
                onQuote: (excerpt) => onQuote(quoteOf(excerpt)),
              },
              {
                id: "task",
                label: `Quote in ${viewTaskTitle(talkTask)}`,
                onQuote: (excerpt) => onQuoteToTask(talkTask, quoteOf(excerpt)),
              },
            ]
      }
    >
      {Option.isNone(document) ? (
        <Text tone="muted">This page can't be shown right now.</Text>
      ) : (
        <OuterUiDocument
          aria-label={title}
          document={document.value}
          target={READ_ONLY_VIEW_TARGET}
          interactionState={[]}
          images={[]}
          variant="page"
          taskReference={taskReference}
          openPage={(next) =>
            navigation.open(spacePath, viewSearch(pluginId, next))
          }
        />
      )}
    </SpacePluginViewPage>
  )
}

const SpacePluginPageTalkToggle = ({
  space,
  pluginId,
  pageId,
  isOpen,
  onToggle,
}: {
  readonly space: string
  readonly pluginId: string
  readonly pageId: string
  readonly isOpen: (taskId: string) => boolean
  readonly onToggle: (task: SpaceThreadCitation) => void
}) => {
  const resource = useResource(SpacePluginViewPageResource, {
    space,
    pluginId,
    pageId,
  })
  const talkTask = viewTalkTask(
    resource.status === "ready" || resource.status === "refreshing"
      ? resource.value
      : undefined,
  )
  if (talkTask === undefined) return null
  const title = viewTaskTitle(talkTask)
  return (
    <SpacePillSidebarToggle
      sidebar={{
        open: isOpen(talkTask.taskId),
        onToggle: () => onToggle(talkTask),
        openLabel: `Message ${title}`,
        closeLabel: `Hide ${title}`,
      }}
    />
  )
}

const SpacePluginViewContent = ({
  view,
  onOpenPage,
}: {
  readonly view: SpaceThreadPluginView
  readonly onOpenPage: (page: string) => void
}) => {
  const document = useMemo(
    () => shownViewDocument(view.document),
    [view.document],
  )
  const taskReference = useViewTaskReference(view.tasks)
  return (
    <SpacePluginViewPage
      label={view.label}
      {...(view.description === undefined
        ? {}
        : { description: view.description })}
      headings={Option.match(document, {
        onNone: () => [],
        onSome: ({ root }) => levelTwoHeadings(root),
      })}
    >
      {Option.isNone(document) ? (
        <Text tone="muted">This view can't be shown right now.</Text>
      ) : (
        <OuterUiDocument
          aria-label={view.label}
          document={document.value}
          target={READ_ONLY_VIEW_TARGET}
          interactionState={[]}
          images={[]}
          variant="page"
          taskReference={taskReference}
          openPage={onOpenPage}
        />
      )}
    </SpacePluginViewPage>
  )
}

const SpaceDocumentView = ({
  documents,
  spaceName,
  path,
  onOpenPath,
  onBack,
  onForward,
  onOpenSpaceDocument,
  onQuote,
  onQuoteToDocuments,
}: {
  readonly documents: SpaceThreadDocuments
  readonly spaceName: string
  readonly path: string
  readonly onOpenPath: (path: string) => void
  readonly onBack?: () => void
  readonly onForward?: () => void
  readonly onOpenSpaceDocument: (space: string, path: string) => void
  readonly onQuote: (title: string, path: string, excerpt: string) => void
  readonly onQuoteToDocuments?: (
    title: string,
    path: string,
    excerpt: string,
  ) => void
}) => {
  const openTask = useOpenSpaceTask()
  const names = useContext(SpaceReferenceNamesContext)
  const places = useContext(SpacePlacesContext)
  const folderOpen = useContext(SpaceFolderOpenContext)
  const found = documents.documents.find((document) => document.path === path)
  if (found === undefined)
    return (
      <EmptyState
        icon="file"
        title={
          path === SPACE_MAIN_DOCUMENT
            ? "Nothing here yet"
            : "This document is gone"
        }
        description="The Space's agents write this page as they work: what is happening, what is planned and what happened."
      />
    )
  const parsed = parseSpaceDocument(found)
  const source = mentionMarkdown(
    citationMarkdown(parsed.body, found.citations, found.spaceLinks, names),
    documents.people,
  )
  const link = (target: string) => ({
    title: spaceDocumentTitle(documents, target),
    onOpen: () => onOpenPath(target),
  })
  return (
    <SpaceDocumentPage
      key={path}
      icon={parsed.icon}
      title={parsed.title}
      meta={
        <>
          <span>Updated {updatedAgo(found.updatedAt, Date.now())}</span>
          {found.updatedBy === undefined ? null : (
            <>
              <span>by</span>
              <TaskChip
                title={found.updatedBy.title ?? taskLabel(found.updatedBy)}
                status={found.updatedBy.status}
                statusLabel={spaceThreadTaskStatusLabel(found.updatedBy.status)}
                onOpen={() => {
                  if (found.updatedBy !== undefined) openTask(found.updatedBy)
                }}
                preview={spaceTaskPreviewOf([
                  { link: found.updatedBy, status: found.updatedBy.status },
                ])}
              />
            </>
          )}
        </>
      }
      body={source}
      trail={
        path === SPACE_MAIN_DOCUMENT
          ? []
          : [SPACE_MAIN_DOCUMENT, ...spaceDocumentParents(path)].map(link)
      }
      subDocuments={spaceDocumentChildren(documents, path).map(link)}
      onBack={onBack}
      onForward={onForward}
      {...(onQuoteToDocuments === undefined
        ? {
            onQuote: (excerpt: string) => onQuote(parsed.title, path, excerpt),
          }
        : {
            quoteActions: [
              {
                id: "space",
                label: `Quote in ${spaceName}`,
                onQuote: (excerpt: string) =>
                  onQuote(parsed.title, path, excerpt),
              },
              {
                id: "documents",
                label: "Quote in Documents",
                onQuote: (excerpt: string) =>
                  onQuoteToDocuments(parsed.title, path, excerpt),
              },
            ],
          })}
      resolveImage={(href) => spaceDocumentImage(documents, path, href)}
      resolveAppLink={(href, children) => {
        const spaceLink = citedSpaceLink(href, found.spaceLinks)
        if (spaceLink !== undefined) return <SpaceLinkChip link={spaceLink} />
        const reference = referenceChip(
          href,
          children,
          names,
          places,
          folderOpen,
        )
        if (reference !== undefined) return reference
        const citation = citedTaskLink(href, found.citations)
        if (citation !== undefined)
          return (
            <TaskChip
              title={citation.title ?? taskLabel(citation)}
              status={citation.status}
              statusLabel={spaceThreadTaskStatusLabel(citation.status)}
              onOpen={() => openTask(citation)}
              preview={spaceTaskPreviewOf([
                { link: citation, status: citation.status },
              ])}
            />
          )
        const target = spaceDocumentTarget(path, href)
        if (target === undefined) return undefined
        if (target.kind === "person") {
          const person = documents.people.find(
            (candidate) => candidate.id === target.personId,
          )
          return person?.name === null || person === undefined ? (
            children
          ) : (
            <MentionChip name={person.name} self={person.isViewer} />
          )
        }
        if (target.kind === "space-document")
          return (
            <SpaceDocumentLinkChip
              title={plainText(children) || target.path}
              onOpen={() => onOpenSpaceDocument(target.space, target.path)}
            />
          )
        const exists = documents.documents.some(
          (document) => document.path === target.path,
        )
        return (
          <SpaceDocumentLinkChip
            title={
              exists
                ? spaceDocumentTitle(documents, target.path)
                : plainText(children) || target.path
            }
            onOpen={exists ? () => onOpenPath(target.path) : undefined}
          />
        )
      }}
    />
  )
}

const SpaceThreadAskReadiness = ({
  state,
}: {
  readonly state: ComputerReadinessState | undefined
}) => {
  const readiness = computerReadinessSummary(state)
  return readiness === undefined ? null : (
    <StatusBadge signal={readiness.signal} label={readiness.label} />
  )
}

const SpaceThreadAnswerWaits = ({
  ask,
  awaiting,
}: {
  readonly ask: NonNullable<SpaceThreadMessage["ask"]>
  readonly awaiting: boolean
}) =>
  ask.answerWaits !== undefined || awaiting ? (
    <Text size="caption" tone="subtle">
      {ask.answerWaits ??
        "Answer sent. It reaches the asking task when its computer is reachable."}
    </Text>
  ) : null

const SpaceThreadApprovalFile = ({
  file,
}: {
  readonly file: ApprovalRequestFile
}) => {
  const local = useResource(LocalPathResource, { path: file.path })
  const reveal = useAction(RevealPathAction)
  const label = installedDesktopShellBridge()?.pathReveal?.label
  return label !== undefined &&
    (local.status === "ready" || local.status === "refreshing") &&
    local.value &&
    reveal.state.latest._tag !== "expected-failure" ? (
    <ApprovalFileChip
      file={file}
      openLabel={label}
      onOpen={() => reveal.execute({ path: file.path })}
    />
  ) : (
    <ApprovalFileChip file={file} />
  )
}

const spaceThreadApprovalFile = (file: ApprovalRequestFile) => (
  <SpaceThreadApprovalFile file={file} />
)

const SpaceThreadAskQuestion = ({
  message,
  ask,
}: {
  readonly message: SpaceThreadMessage
  readonly ask: NonNullable<SpaceThreadMessage["ask"]>
}) => {
  const places = useContext(SpacePlacesContext)
  const askedPlace = ask.place
  const place =
    askedPlace === undefined
      ? undefined
      : spacePlace(places, askedPlace.placeId, askedPlace.computerId)
  const placeChip =
    place === undefined ? undefined : (
      <ReferenceChip
        name={place.computer.name}
        icon={place.vm === undefined ? "laptop" : "chip"}
        preview={placePreview(place)}
      />
    )
  if (ask.request !== undefined)
    return (
      <ApprovalRequest
        request={ask.request}
        {...(placeChip === undefined ? {} : { place: placeChip })}
        renderFile={spaceThreadApprovalFile}
      />
    )
  if (askedPlace === undefined || placeChip === undefined)
    return (
      <SpaceThreadMessageBody
        message={
          ask.prompt === undefined ? message : { ...message, body: ask.prompt }
        }
      />
    )
  return (
    <Stack gap="tight" align="start">
      <Text>{placeChip}</Text>
      <SpaceThreadMessageBody
        message={{ ...message, body: askedPlace.question }}
      />
    </Stack>
  )
}

const SpaceThreadAskExpired = ({
  message,
  ask,
  expired,
  docked = false,
}: {
  readonly message: SpaceThreadMessage
  readonly ask: NonNullable<SpaceThreadMessage["ask"]>
  readonly expired: string
  readonly docked?: boolean
}) => (
  <QuestionCard
    question={ask.prompt ?? message.body}
    questionContent={<SpaceThreadAskQuestion message={message} ask={ask} />}
    options={[]}
    docked={docked}
    onChoose={() => undefined}
  >
    <Text size="caption" tone="subtle">
      {expired}
    </Text>
  </QuestionCard>
)

export const SpaceThreadAskChoicesView = ({
  question,
  questionContent,
  ask,
  answer,
  pending,
  docked = false,
  error,
  awaiting = false,
  onChoose,
  onAnswer,
}: {
  readonly question: string
  readonly questionContent?: ReactNode
  readonly ask: NonNullable<SpaceThreadMessage["ask"]>
  readonly answer?: SpaceThreadAskAnswer
  readonly pending: boolean
  readonly docked?: boolean
  readonly error?: string
  readonly awaiting?: boolean
  readonly onChoose: (optionId: string) => void
  readonly onAnswer: (ownAnswer: string) => void
}) => (
  <QuestionCard
    question={question}
    questionContent={questionContent}
    options={ask.choices}
    ownAnswer={ask.ownAnswer === true}
    {...(answer === undefined ? {} : { answer })}
    pending={pending}
    docked={docked}
    onChoose={onChoose}
    onAnswer={onAnswer}
  >
    {answer === undefined ? (
      <SpaceThreadAskReadiness state={ask.computerReadiness} />
    ) : null}
    {error === undefined ? null : <Text tone="critical">{error}</Text>}
    <SpaceThreadAnswerWaits
      ask={ask}
      awaiting={awaiting && error === undefined}
    />
  </QuestionCard>
)

type SpaceThreadAskReply =
  | { readonly optionId: string }
  | { readonly ownAnswer: string }
  | { readonly formAnswer: SpaceThreadFormAnswer }
  | {
      readonly locationAnswer: {
        readonly fieldId: string
        readonly value: CurrentLocation | null
      }
    }

type SpaceThreadAskOutcome =
  | { readonly delivery: SpaceThreadAskDelivery }
  | { readonly error: string }

type SpaceThreadCallOperation = "start" | "toggle-mute" | "hang-up"

const STARTING_CALL: NonNullable<SpaceThreadTranscript["call"]> = {
  status: "calling",
  muted: false,
}

const useOptimisticSpaceThreadCall = (
  live: SpaceThreadTranscript["call"],
  latest: { readonly _tag: string; readonly executionId?: unknown },
) => {
  const latestExecution = latest._tag === "none" ? null : latest.executionId
  const [pressed, setPressed] = useState<
    | { readonly kind: "start"; readonly after: typeof latestExecution }
    | { readonly kind: "hang-up" }
  >()
  const settled =
    pressed?.kind === "start"
      ? live !== undefined ||
        (latest._tag === "expected-failure" &&
          latestExecution !== pressed.after)
      : pressed?.kind === "hang-up" && live === undefined
  if (pressed !== undefined && settled) setPressed(undefined)
  const call =
    pressed === undefined || settled
      ? live
      : pressed.kind === "hang-up"
        ? undefined
        : (live ?? STARTING_CALL)
  return {
    call,
    press: (operation: SpaceThreadCallOperation) => {
      if (operation === "start")
        setPressed({ kind: "start", after: latestExecution })
      if (operation === "hang-up") setPressed({ kind: "hang-up" })
    },
  }
}

const useSpaceThreadAskAnswer = (
  space: OuterSpaceThreadSurfaceInput["space"],
  interactionRequestId: string,
  refused: string | undefined,
) => {
  const action = useAction(SpaceThreadAskAnswerAction)
  const latest = action.state.latest
  const latestExecution = latest._tag === "none" ? null : latest.executionId
  const [sentAfter, setSentAfter] = useState<typeof latestExecution>()
  const [outcome, setOutcome] = useState<SpaceThreadAskOutcome>()
  const ownOutcome =
    sentAfter === undefined || latestExecution === sentAfter
      ? undefined
      : latest._tag === "expected-failure"
        ? { error: latest.presentation.label }
        : latest._tag === "succeeded" &&
            latest.value.interactionRequestId === interactionRequestId
          ? { delivery: latest.value.delivery }
          : undefined
  if (ownOutcome !== undefined) {
    setSentAfter(undefined)
    setOutcome(ownOutcome)
  }
  const deliveredElsewhere =
    latest._tag === "succeeded" &&
    latest.value.interactionRequestId === interactionRequestId
      ? latest.value.delivery
      : undefined
  const settled = ownOutcome ?? outcome
  const pending = sentAfter !== undefined && ownOutcome === undefined
  const delivery =
    settled !== undefined && "delivery" in settled
      ? settled.delivery
      : deliveredElsewhere
  const refusedShown =
    refused !== undefined && !pending && delivery !== "answered"
  return {
    pending,
    delivery: refusedShown ? undefined : delivery,
    error:
      settled !== undefined && "error" in settled
        ? settled.error
        : refusedShown
          ? refused
          : undefined,
    send: (reply: SpaceThreadAskReply) => {
      setOutcome(undefined)
      setSentAfter(latestExecution)
      action.execute({ space, interactionRequestId, ...reply })
    },
  }
}

const SpaceThreadLocationRequest = ({
  space,
  message,
  ask,
  requesterName,
  docked = false,
}: {
  readonly space: OuterSpaceThreadSurfaceInput["space"]
  readonly message: SpaceThreadMessage
  readonly ask: NonNullable<SpaceThreadMessage["ask"]>
  readonly requesterName: string
  readonly docked?: boolean
}) => {
  const asked = useSpaceThreadAskAnswer(
    space,
    ask.interactionRequestId,
    ask.answerRefused,
  )
  const [sent, setSent] = useState<LocationRequestAnswer>()
  const answer = (value: CurrentLocation | null) => {
    if (ask.locationFieldId === undefined) return
    setSent(value === null ? "declined" : "shared")
    asked.send({ locationAnswer: { fieldId: ask.locationFieldId, value } })
  }
  const capture = useCurrentLocation(
    browserCurrentLocation,
    ask.interactionRequestId,
    answer,
  )
  const pending = capture.pending || asked.pending
  const locationError = capture.error ?? asked.error
  const settledAnswer =
    asked.delivery !== undefined || ask.answer !== undefined
      ? (sent ?? "answered")
      : undefined
  const openLocationSettings =
    installedDesktopShellBridge()?.openLocationSettings
  const prompt = ask.prompt ?? message.body
  return (
    <LocationRequest
      requesterName={requesterName}
      question={prompt}
      questionContent={
        prompt === "" ? undefined : (
          <SpaceThreadMessageBody
            message={
              ask.prompt === undefined
                ? message
                : { ...message, body: ask.prompt }
            }
          />
        )
      }
      {...(settledAnswer === undefined ? {} : { answer: settledAnswer })}
      {...(locationError === undefined ? {} : { error: locationError })}
      disabled={pending || settledAnswer !== undefined}
      pending={pending}
      docked={docked}
      onShare={capture.request}
      onDeny={() => answer(null)}
      {...(openLocationSettings === undefined || capture.accessOff !== true
        ? {}
        : { onOpenSettings: () => void openLocationSettings() })}
    >
      {capture.pending ? <span role="status">Finding location…</span> : null}
      {ask.answerWaits !== undefined ? (
        <span>{ask.answerWaits}</span>
      ) : asked.delivery === "awaiting" ? (
        <span>Answer saved. Waiting for the asking computer.</span>
      ) : null}
    </LocationRequest>
  )
}

type SpaceThreadFormField = NonNullable<
  NonNullable<SpaceThreadMessage["ask"]>["fields"]
>[number]

type SpaceThreadFormValue = string | ReadonlyArray<string>

const formFieldStart = (field: SpaceThreadFormField): SpaceThreadFormValue => {
  switch (field.kind) {
    case "text":
      return field.text ?? ""
    case "secret":
      return ""
    case "file":
      return field.fileNames?.join(", ") ?? ""
    case "choice":
      return field.multiple === true
        ? (field.picked ?? [])
        : (field.picked?.[0] ??
            field.options.find((option) => option.recommended === true)
              ?.optionId ??
            "")
  }
  return field satisfies never
}

const formCardField = (
  field: SpaceThreadFormField,
  value: SpaceThreadFormValue,
): ConfigDraftCardField => {
  const required = field.optional !== true
  const typed = typeof value === "string" ? value : ""
  switch (field.kind) {
    case "text":
      return {
        kind: "text",
        id: field.id,
        label: field.label,
        value: typed,
        required,
      }
    case "secret":
      return {
        kind: "secret",
        id: field.id,
        label: field.label,
        value: typed,
        required,
        placeholder: `Saved to your Passwords as ${field.name}`,
      }
    case "file":
      return {
        kind: "file",
        id: field.id,
        label: field.label,
        value: typed,
        required,
      }
    case "choice": {
      const options = field.options.map((option) => {
        const offered: Types.Mutable<
          Extract<ConfigDraftCardField, { kind: "choice" }>["options"][number]
        > = { value: option.optionId, label: option.label }
        if (option.description !== undefined)
          offered.description = option.description
        return offered
      })
      return field.multiple === true
        ? {
            kind: "choices",
            id: field.id,
            label: field.label,
            value: typeof value === "string" ? [] : value,
            options,
            required,
          }
        : {
            kind: "choice",
            id: field.id,
            label: field.label,
            value: typed,
            options,
            required,
          }
    }
  }
  return field satisfies never
}

const formAnswerShown = (
  field: SpaceThreadFormField,
  value: SpaceThreadFormValue,
) => {
  switch (field.kind) {
    case "text":
      return typeof value === "string" ? value.trim() : ""
    case "secret":
      return field.savedAs !== undefined || value !== ""
        ? `saved as ${field.savedAs ?? field.name}`
        : ""
    case "file":
      return typeof value === "string" ? value : ""
    case "choice": {
      const picked = typeof value === "string" ? [value] : value
      return field.options
        .filter((option) => picked.includes(option.optionId))
        .map((option) => option.label)
        .join(", ")
    }
  }
  return field satisfies never
}

const formSummary = (
  fields: ReadonlyArray<SpaceThreadFormField>,
  valueOf: (field: SpaceThreadFormField) => SpaceThreadFormValue,
) =>
  fields
    .flatMap((field) => {
      const shown = formAnswerShown(field, valueOf(field))
      return shown === "" ? [] : [`${field.label}: ${shown}`]
    })
    .join("; ") || "Answered"

const formAnswerOf = (input: {
  readonly fields: ReadonlyArray<SpaceThreadFormField>
  readonly valueOf: (field: SpaceThreadFormField) => SpaceThreadFormValue
  readonly files: ReadonlyMap<string, File>
}) =>
  Effect.gen(function* () {
    const values: Record<string, SpaceThreadFormValue> = {}
    const secrets: Array<
      Extract<SpaceThreadFormAnswer, { kind: "values" }>["secrets"][number]
    > = []
    const files: Array<
      Extract<SpaceThreadFormAnswer, { kind: "values" }>["files"][number]
    > = []
    for (const field of input.fields) {
      const value = input.valueOf(field)
      switch (field.kind) {
        case "text":
          if (typeof value === "string" && value.trim() !== "")
            values[field.id] = value.trim()
          break
        case "secret":
          if (typeof value === "string" && value !== "")
            secrets.push({
              fieldId: field.id,
              name: field.name,
              site: field.site,
              password: value,
            })
          break
        case "file": {
          const file = input.files.get(field.id)
          if (file !== undefined)
            files.push({
              fieldId: field.id,
              spaceId: field.spaceId,
              fileName: file.name || "file",
              mediaType: file.type || "application/octet-stream",
              blob: file,
            })
          break
        }
        case "choice": {
          const picked =
            typeof value === "string" ? (value === "" ? [] : [value]) : value
          if (picked.length > 0) values[field.id] = picked
          break
        }
      }
    }
    return { kind: "values", values, secrets, files } as const
  })

const SpaceThreadAskForm = ({
  space,
  message,
  ask,
  fields,
  docked = false,
}: {
  readonly space: OuterSpaceThreadSurfaceInput["space"]
  readonly message: SpaceThreadMessage
  readonly ask: NonNullable<SpaceThreadMessage["ask"]>
  readonly fields: ReadonlyArray<SpaceThreadFormField>
  readonly docked?: boolean
}) => {
  const asked = useSpaceThreadAskAnswer(
    space,
    ask.interactionRequestId,
    ask.answerRefused,
  )
  const [edited, setEdited] = useState<
    ReadonlyMap<string, SpaceThreadFormValue>
  >(new Map())
  const [files, setFiles] = useState<ReadonlyMap<string, File>>(new Map())
  const [readError, setReadError] = useState<string>()
  const [sent, setSent] = useState<"submit" | "discard">()
  const valueOf = (field: SpaceThreadFormField) =>
    edited.get(field.id) ?? formFieldStart(field)
  const delivered = asked.delivery !== undefined
  const error = readError ?? asked.error
  const state: ConfigDraftCardState =
    ask.skipped === true || (delivered && sent === "discard")
      ? { kind: "discarded" }
      : ask.answer !== undefined || (delivered && sent === "submit")
        ? { kind: "applied", summary: formSummary(fields, valueOf) }
        : sent !== undefined && error === undefined
          ? { kind: "pending", decision: sent }
          : { kind: "editing" }
  return (
    <ConfigDraftCard
      title={ask.prompt ?? message.body}
      fields={fields.map((field) => formCardField(field, valueOf(field)))}
      submitLabel="Send"
      state={state}
      docked={docked}
      {...(error === undefined ? {} : { error })}
      onChange={(id, value) =>
        setEdited((current) => new Map(current).set(id, value))
      }
      onFileChange={(id, file) => {
        setFiles((current) => new Map(current).set(id, file))
        setEdited((current) => new Map(current).set(id, file.name))
      }}
      onSubmit={() => {
        setReadError(undefined)
        setSent("submit")
        void Effect.runPromise(
          formAnswerOf({ fields, valueOf, files }).pipe(
            Effect.match({
              onSuccess: (formAnswer) => asked.send({ formAnswer }),
              onFailure: (failure) => {
                setSent(undefined)
                setReadError(failure)
              },
            }),
          ),
        )
      }}
      onDiscard={() => {
        setReadError(undefined)
        setSent("discard")
        asked.send({ formAnswer: { kind: "skipped" } })
      }}
    >
      {ask.answerWaits !== undefined ||
      (asked.delivery === "awaiting" && error === undefined) ? (
        <SpaceThreadAnswerWaits
          ask={ask}
          awaiting={asked.delivery === "awaiting" && error === undefined}
        />
      ) : undefined}
    </ConfigDraftCard>
  )
}

const SpaceThreadAskChoices = ({
  space,
  message,
  ask,
  docked = false,
}: {
  readonly space: OuterSpaceThreadSurfaceInput["space"]
  readonly message: SpaceThreadMessage
  readonly ask: NonNullable<SpaceThreadMessage["ask"]>
  readonly docked?: boolean
}) => {
  const asked = useSpaceThreadAskAnswer(
    space,
    ask.interactionRequestId,
    ask.answerRefused,
  )
  const [sent, setSent] = useState<SpaceThreadAskAnswer>()
  const [touchIdError, setTouchIdError] = useState<string>()
  const [verifyingTouchId, setVerifyingTouchId] = useState(false)
  const answer =
    ask.answer ??
    (asked.pending || asked.delivery !== undefined ? sent : undefined)
  const error = touchIdError ?? asked.error
  const chooseOption = (optionId: string) => {
    setTouchIdError(undefined)
    const verifyTouchId =
      optionId === "approve" &&
      ask.interactionRequestId.startsWith("passwords-use:")
        ? installedDesktopShellBridge()?.verifyTouchId
        : undefined
    if (verifyTouchId === undefined) {
      setSent({ kind: "choice", optionId })
      asked.send({ optionId })
      return
    }
    setVerifyingTouchId(true)
    void verifyTouchId("approve use of a protected saved password")
      .then((result) => {
        setVerifyingTouchId(false)
        if (result.status === "cancelled") {
          setTouchIdError(
            result.message ?? "Touch ID verification was cancelled.",
          )
          return
        }
        setSent({ kind: "choice", optionId })
        asked.send({ optionId })
      })
      .catch(() => {
        setVerifyingTouchId(false)
        setTouchIdError("Touch ID verification could not finish.")
      })
  }
  return (
    <SpaceThreadAskChoicesView
      question={ask.prompt ?? message.body}
      questionContent={<SpaceThreadAskQuestion message={message} ask={ask} />}
      ask={ask}
      {...(answer === undefined ? {} : { answer })}
      pending={asked.pending || verifyingTouchId}
      docked={docked}
      {...(error === undefined ? {} : { error })}
      awaiting={asked.delivery === "awaiting"}
      onChoose={chooseOption}
      onAnswer={(ownAnswer) => {
        setTouchIdError(undefined)
        setSent({ kind: "own_words", text: ownAnswer })
        asked.send({ ownAnswer })
      }}
    />
  )
}

export const SpaceThreadDelegations = ({
  delegations,
}: {
  readonly delegations: NonNullable<SpaceThreadMessage["delegations"]>
}) => {
  const openTask = useOpenSpaceTask()
  return (
    <DelegationReport
      label="Delegated in this reply"
      items={delegations.map((delegation) => ({
        id: delegation.id,
        action: delegationAction(delegation),
        target: taskLabel(delegation.target),
        onOpen: () => openTask(delegation.target),
      }))}
    />
  )
}

const SHOWN_STARTED_TASKS = 3

const startedTaskRuns = <T extends SpaceThreadDelegation>(
  started: ReadonlyArray<T>,
): ReadonlyArray<ReadonlyArray<T>> =>
  started.reduce<Array<Array<T>>>((runs, task) => {
    const run = runs.at(-1)
    const previous = run?.at(-1)
    if (
      run !== undefined &&
      previous !== undefined &&
      spaceThreadAutoApproveTask(previous) &&
      spaceThreadAutoApproveTask(task)
    )
      run.push(task)
    else runs.push([task])
    return runs
  }, [])

const useStartedTaskRows = (
  message: SpaceThreadMessage,
  onOpenTasks: (() => void) | undefined,
): ReadonlyArray<TaskRowEntry> => {
  const openTask = useOpenSpaceTask()
  const started = spaceThreadStartedTasks(message)
  const row = (task: (typeof started)[number]): TaskRowLink => ({
    id: task.id,
    label: task.target.title ?? taskLabel(task.target),
    status: task.status,
    statusLabel: task.commandState ?? spaceThreadTaskStatusLabel(task.status),
    ...(task.commandState === undefined ? {} : { command: task.commandState }),
    onOpen: () => openTask(task.target),
    preview: spaceTaskPreviewOf([{ link: task.target, status: task.status }]),
  })
  const runRow = (
    run: ReadonlyArray<(typeof started)[number]>,
  ): TaskRowEntry => {
    const [first] = run
    return first !== undefined && run.length === 1
      ? row(first)
      : {
          id: `${run[0]?.id ?? message.id}:auto-approve`,
          label: `Auto Approve ×${run.length}`,
          rows: run.map(row),
        }
  }
  const runs = startedTaskRuns(started)
  const more = message.startedMore
  if (runs.length + (more?.count ?? 0) <= SHOWN_STARTED_TASKS)
    return runs.map(runRow)
  const shownRuns = runs.slice(0, SHOWN_STARTED_TASKS - 1)
  const rest = runs.slice(SHOWN_STARTED_TASKS - 1).flat()
  const [firstHidden] = rest
  const restStatus = startedTasksStatus([
    ...rest.map((task) => task.status ?? "running"),
    ...(more?.statuses ?? []).map((entry) => entry.status),
  ])
  return [
    ...shownRuns.map(runRow),
    {
      id: `${message.id}:more-tasks`,
      label: `${rest.length + (more?.count ?? 0)} more tasks`,
      status: restStatus,
      statusLabel: spaceThreadTaskStatusLabel(restStatus),
      onOpen:
        onOpenTasks ??
        (() => {
          if (firstHidden !== undefined) openTask(firstHidden.target)
        }),
      preview: spaceTaskPreviewOf(
        rest.map((task) => ({ link: task.target, status: task.status })),
        more?.count ?? 0,
      ),
    },
  ]
}

const startedTasksStatus = (
  statuses: ReadonlyArray<SpaceThreadTaskStatus>,
): SpaceThreadTaskStatus => {
  const [first] = statuses
  if (first !== undefined && statuses.every((status) => status === first))
    return first
  if (statuses.some((status) => !spaceThreadTaskFinished(status)))
    return "running"
  return statuses.includes("failed") ? "failed" : "finished"
}

const messageAuthor = (message: SpaceThreadMessage, showAuthor: boolean) =>
  showAuthor && message.sender.isSelf !== true
    ? {
        name: message.sender.name,
        avatar: message.sender.avatar,
        color: identityColorValue(message.sender.color),
      }
    : undefined

const SpaceThreadTaskLine = ({
  message,
  spacing,
  showTime = false,
  showAuthor = false,
  eagerVisible = false,
  onOpenTasks,
}: {
  readonly message: SpaceThreadMessage
  readonly spacing?: number
  readonly showTime?: boolean
  readonly showAuthor?: boolean
  readonly eagerVisible?: boolean
  readonly onOpenTasks?: () => void
}) => {
  const tasks = useStartedTaskRows(message, onOpenTasks)
  return (
    <Message
      spacing={spacing}
      sender={message.sender.name}
      author={messageAuthor(message, showAuthor)}
      timestamp={formatTime(message.sentAt)}
      sentAt={showTime ? message.sentAt : undefined}
      tasks={tasks}
      eagerVisible={eagerVisible}
    >
      {null}
    </Message>
  )
}

const REVEAL_FRAMES = 1200

const revealQuotedMessage =
  (messageId: string, frames = REVEAL_FRAMES) =>
  () => {
    const quoted = document.querySelector(
      `[data-outer-message-id="${CSS.escape(messageId)}"]`,
    )
    if (quoted === null) {
      revealTranscriptRow(messageId)
      if (frames > 0)
        requestAnimationFrame(revealQuotedMessage(messageId, frames - 1))
      return
    }
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    quoted.scrollIntoView({ block: "center" })
    if (still) return
    quoted.querySelector("[data-outer-message-bubble]")?.animate(
      [
        { transform: "scale(1)", filter: "brightness(1)" },
        { transform: "scale(1.04)", filter: "brightness(1.6)" },
        { transform: "scale(1)", filter: "brightness(1)" },
      ],
      { duration: 600, delay: 120, easing: "cubic-bezier(0.2, 0, 0, 1)" },
    )
  }

const SpaceThreadMessageTargetView = memo(
  function SpaceThreadMessageTargetView({
    space,
    message: sourceMessage,
    target,
    spacing,
    onOpenAttachment,
    onOpenReply,
    reactionsSupported = false,
    reactionTask,
    reactionColor,
    outgoingColor,
    deferBody = false,
    error,
    showTime = false,
    receipt,
    showStartedTasks = false,
    forwardContinues = false,
    onOpenTasks,
    askedFor,
    showAuthor = false,
    inline = false,
    eagerVisible = false,
  }: {
    readonly space: OuterSpaceThreadSurfaceInput["space"]
    readonly message: SpaceThreadMessage
    readonly target?: SpaceThreadMessageTarget
    readonly spacing?: number
    readonly onOpenAttachment: SpaceAttachmentOpenHandler
    readonly onOpenReply?: (
      message: SpaceThreadMessage,
      target?: SpaceThreadMessageTarget,
    ) => void
    readonly reactionsSupported?: boolean
    readonly reactionTask?: string
    readonly reactionColor?: string
    readonly outgoingColor?: string
    /** A mount-time hint only; the row comparator ignores later changes. */
    readonly deferBody?: boolean
    readonly error?: string
    readonly showTime?: boolean
    readonly receipt?: SpaceThreadMessageReceipt
    readonly showStartedTasks?: boolean
    readonly forwardContinues?: boolean
    readonly onOpenTasks?: () => void
    readonly askedFor?: string
    readonly showAuthor?: boolean
    /** One card of a row of the message's files: see MessageCardRow. */
    readonly inline?: boolean
    readonly eagerVisible?: boolean
  }) {
    const taskTitles = useContext(SpaceTaskTitlesContext)
    const names = useContext(SpaceReferenceNamesContext)
    const message = projectSpaceThreadTarget(sourceMessage, target)
    const expiredAsk =
      message.ask?.expired === undefined ? undefined : message.ask
    const liveAsk = expiredAsk === undefined ? message.ask : undefined
    const choiceAsk =
      liveAsk === undefined ||
      liveAsk.locationFieldId !== undefined ||
      liveAsk.config !== undefined ||
      liveAsk.fields !== undefined
        ? undefined
        : liveAsk
    const formFields = liveAsk?.fields
    const embeddedLinkIds =
      target === undefined || target.kind === "text"
        ? spaceThreadEmbeddedLinkIds(sourceMessage)
        : new Set<string>()
    const hasEmbeddedMedia =
      (target === undefined || target.kind === "text") &&
      (spaceThreadEmbeddedAttachmentIds(sourceMessage).size > 0 ||
        embeddedLinkIds.size > 0)
    const unembeddedLinks = (message.links ?? []).filter(
      (link) => !embeddedLinkIds.has(link.id),
    )
    const dockableConfig =
      liveAsk?.config !== undefined && liveAsk.config.group === undefined
    const hasDockedAsk =
      message.body.trim().length > 0 &&
      (message.ask?.docked === true || message.ask?.prompt !== undefined) &&
      (choiceAsk !== undefined ||
        formFields !== undefined ||
        liveAsk?.locationFieldId !== undefined ||
        dockableConfig ||
        expiredAsk !== undefined)
    const dockedFooter = !hasDockedAsk ? undefined : (
      <>
        {liveAsk?.locationFieldId ? (
          <SpaceThreadLocationRequest
            key={liveAsk.interactionRequestId}
            space={space}
            message={message}
            ask={liveAsk}
            requesterName={askedFor ?? message.sender.name}
            docked
          />
        ) : null}
        {dockableConfig && liveAsk?.config !== undefined ? (
          <SpaceThreadConfigDraft
            key={liveAsk.interactionRequestId}
            space={space}
            interactionRequestId={liveAsk.interactionRequestId}
            config={liveAsk.config}
          />
        ) : null}
        {liveAsk === undefined || formFields === undefined ? null : (
          <SpaceThreadAskForm
            key={liveAsk.interactionRequestId}
            space={space}
            message={message}
            ask={liveAsk}
            fields={formFields}
            docked
          />
        )}
        {expiredAsk?.expired === undefined ? null : (
          <SpaceThreadAskExpired
            key={expiredAsk.interactionRequestId}
            message={message}
            ask={expiredAsk}
            expired={expiredAsk.expired}
            docked
          />
        )}
        {choiceAsk === undefined ? null : (
          <SpaceThreadAskChoices
            key={choiceAsk.interactionRequestId}
            space={space}
            message={message}
            ask={choiceAsk}
            docked
          />
        )}
      </>
    )
    const openMessageAttachment = useCallback(
      (
        attachment: SpaceThreadAttachment,
        gallery?: ReadonlyArray<SpaceThreadAttachment>,
        thumbnail?: HTMLElement,
      ) =>
        onOpenAttachment(attachment, gallery, thumbnail, {
          fromSelf: message.sender.isSelf === true,
          sentAt: message.sentAt,
          messageTaskId: message.taskId,
        }),
      [message.sender.isSelf, message.sentAt, message.taskId, onOpenAttachment],
    )
    const artifactAttachments = message.attachments.filter(
      (attachment) => attachment.fileKind === "artifact",
    )
    const fileAttachments = message.attachments.filter(
      (attachment) => attachment.fileKind !== "artifact",
    )
    const reported = spaceThreadReportedDelegations(message)
    const startedTaskRows = useStartedTaskRows(sourceMessage, onOpenTasks)
    const openTask = useOpenSpaceTask()
    const taskThreads = showStartedTasks
      ? (sourceMessage.taskThreads ?? [])
      : []
    const taskReplies = taskThreads.reduce(
      (sum, thread) => sum + thread.replies,
      0,
    )
    const repliedThreads = taskThreads.filter((thread) => thread.replies > 0)
    const [onlyThread, ...moreThreads] =
      repliedThreads.length > 0 ? repliedThreads : taskThreads
    const onlyThreadLink =
      moreThreads.length === 0 ? onlyThread?.link : undefined
    const openTaskThreads =
      onlyThreadLink === undefined
        ? onOpenTasks
        : () => openTask(onlyThreadLink)
    const forwardedTo =
      showStartedTasks && !forwardContinues
        ? (sourceMessage.forwardedTo ?? [])
        : []
    const [firstForward] = forwardedTo
    const forwarded =
      firstForward === undefined
        ? undefined
        : {
            label:
              forwardedTo.length === 1
                ? "Sent to a thread"
                : `Sent to ${forwardedTo.length} threads`,
            onOpen:
              forwardedTo.length > 1 && onOpenTasks !== undefined
                ? onOpenTasks
                : () => openTask(firstForward),
          }
    const targetKey = spaceThreadTargetKey(message.id, target)
    const reactionStore = useContext(SpaceReactionStoreContext)
    const reactionKey = reactionStoreKey(space, targetKey)
    const [reactionSnapshot, setReactionSnapshot] =
      useState<ReactionTargetSnapshot>(() =>
        reactionStore === null
          ? EMPTY_REACTION_TARGET_SNAPSHOT
          : reactionStore.getSnapshot(reactionKey),
      )
    const [reactionBoundKey, setReactionBoundKey] = useState(reactionKey)
    if (reactionBoundKey !== reactionKey) {
      setReactionBoundKey(reactionKey)
      setReactionSnapshot(
        reactionStore === null
          ? EMPTY_REACTION_TARGET_SNAPSHOT
          : reactionStore.getSnapshot(reactionKey),
      )
    }
    const bindReactionSubscription = useCallback(
      (marker: HTMLElement | null) => {
        if (marker === null || reactionStore === null) return undefined
        const sync = () =>
          setReactionSnapshot(reactionStore.getSnapshot(reactionKey))
        sync()
        return reactionStore.subscribe(reactionKey, sync)
      },
      [reactionStore, reactionKey],
    )
    const revealMessage = useContext(SpaceMessageRevealContext)
    const revealReply = (messageId: string) => () => {
      revealMessage?.(messageId)
      requestAnimationFrame(() =>
        requestAnimationFrame(revealQuotedMessage(messageId)),
      )
    }
    const savedReactions = reactionSnapshot.savedReactions
    const reactionError = reactionSnapshot.error
    const reactionPending = reactionSnapshot.pending
    const estimatedHeight = estimateSpaceThreadTargetHeight(
      message,
      showTime,
      showAuthor,
    )
    const messageHasMedia =
      hasEmbeddedMedia ||
      message.attachments.some(
        (attachment) =>
          attachment.preview !== undefined || attachment.video !== undefined,
      ) ||
      unembeddedLinks.some(
        (link) => link.kind === "web" && link.image !== undefined,
      )
    const sendingFile = message.sending
    const lastTarget = spaceThreadMessageTargets(sourceMessage).at(-1)
    const lastOfMessage =
      target === undefined ||
      lastTarget === undefined ||
      spaceThreadTargetKey(message.id, lastTarget) === targetKey
    const sending =
      lastOfMessage &&
      message.sender.isSelf === true &&
      message.pending === true &&
      sendingFile !== undefined
        ? {
            fileName: sendingFile.fileName,
            percent:
              (sendingFile.sentBytes * 100) /
              Math.max(sendingFile.sizeBytes, 1),
            onStop: () => stopSendingFile(message.id),
          }
        : undefined
    const failure =
      message.sender.isSelf !== true
        ? undefined
        : error !== undefined
          ? {
              status:
                message.taskId === undefined || message.notSent !== undefined
                  ? "Not sent"
                  : "Reply failed",
              detail: error,
              ...(lastOfMessage &&
              (message.taskId === undefined || message.notSent !== undefined) &&
              error !== SPACE_THREAD_SEND_FAILED
                ? {
                    note: {
                      tone:
                        message.sendStopped === true
                          ? ("neutral" as const)
                          : ("critical" as const),
                      text: error,
                    },
                  }
                : {}),
            }
          : message.replyFailure === undefined
            ? undefined
            : { status: "Reply failed", detail: message.replyFailure.summary }
    return (
      <Message
        messageId={message.id}
        target={targetKey}
        spacing={spacing}
        inline={inline}
        sender={message.sender.name}
        author={messageAuthor(message, showAuthor)}
        sendAnimationKey={sourceMessage.body}
        timestamp={formatTime(message.sentAt)}
        sentAt={showTime ? message.sentAt : undefined}
        receipt={showTime && sending === undefined ? receipt : undefined}
        sending={sending}
        outgoing={message.sender.isSelf === true}
        bubbleColor={
          message.sender.isSelf === true
            ? (outgoingColor ?? identityColorValue(message.sender.color))
            : undefined
        }
        rich={hasEmbeddedMedia || hasDockedAsk}
        dockedFooter={dockedFooter}
        attachments={
          message.attachments.length === 0 &&
          unembeddedLinks.length === 0 &&
          (choiceAsk === undefined || hasDockedAsk) &&
          (formFields === undefined || hasDockedAsk) &&
          (expiredAsk === undefined || hasDockedAsk) &&
          message.usageLimit?.state !== "waiting" &&
          (!liveAsk?.locationFieldId || hasDockedAsk) &&
          (liveAsk?.config === undefined || hasDockedAsk) ? undefined : (
            <>
              {message.usageLimit?.state === "waiting" ? (
                <SpaceUsageLimitSwitch
                  space={space}
                  usageLimit={message.usageLimit}
                />
              ) : null}
              {fileAttachments.length > 0 ? (
                <MessageAttachments
                  attachments={fileAttachments}
                  onOpen={openMessageAttachment}
                  accentColor={reactionColor}
                  outgoingColor={
                    message.sender.isSelf ? outgoingColor : undefined
                  }
                />
              ) : null}
              {artifactAttachments.length > 0 ? (
                <SpaceThreadArtifactCards
                  attachments={artifactAttachments}
                  onOpen={openMessageAttachment}
                />
              ) : null}
              {unembeddedLinks.length === 0 ? null : (
                <SpaceThreadLinkCards
                  links={unembeddedLinks}
                  messageTaskId={message.taskId}
                />
              )}
              {hasDockedAsk || !liveAsk?.locationFieldId ? null : (
                <SpaceThreadLocationRequest
                  key={liveAsk.interactionRequestId}
                  space={space}
                  message={message}
                  ask={liveAsk}
                  requesterName={askedFor ?? message.sender.name}
                />
              )}
              {hasDockedAsk || liveAsk?.config === undefined ? null : (
                <SpaceThreadConfigDraft
                  key={liveAsk.interactionRequestId}
                  space={space}
                  interactionRequestId={liveAsk.interactionRequestId}
                  config={liveAsk.config}
                />
              )}
              {hasDockedAsk ||
              liveAsk === undefined ||
              formFields === undefined ? null : (
                <SpaceThreadAskForm
                  key={liveAsk.interactionRequestId}
                  space={space}
                  message={message}
                  ask={liveAsk}
                  fields={formFields}
                />
              )}
              {hasDockedAsk || expiredAsk?.expired === undefined ? null : (
                <SpaceThreadAskExpired
                  key={expiredAsk.interactionRequestId}
                  message={message}
                  ask={expiredAsk}
                  expired={expiredAsk.expired}
                />
              )}
              {hasDockedAsk || choiceAsk === undefined ? null : (
                <SpaceThreadAskChoices
                  key={choiceAsk.interactionRequestId}
                  space={space}
                  message={message}
                  ask={choiceAsk}
                />
              )}
            </>
          )
        }
        callSummary={message.callSummary}
        pending={message.pending === true}
        deferBody={deferBody}
        containsForm={message.ask !== undefined}
        containsMedia={messageHasMedia}
        eagerVisible={eagerVisible}
        estimatedHeight={estimatedHeight}
        articleRef={
          reactionsSupported && reactionStore !== null
            ? bindReactionSubscription
            : undefined
        }
        error={failure === undefined ? (error ?? reactionError) : reactionError}
        failure={failure}
        reactions={savedReactions ?? message.reactions}
        reactionColor={reactionColor}
        replyCount={taskReplies}
        hasThread={taskThreads.length > 0}
        onOpenReplies={openTaskThreads}
        forwarded={forwarded}
        tasks={showStartedTasks ? startedTaskRows : undefined}
        reactionPending={reactionPending}
        onReply={
          onOpenReply === undefined ||
          error !== undefined ||
          message.pending === true
            ? undefined
            : () => onOpenReply(sourceMessage, target)
        }
        onReact={
          !reactionsSupported ||
          reactionStore === null ||
          error !== undefined ||
          message.pending === true
            ? undefined
            : (emoji) =>
                reactionStore.execute({
                  space,
                  messageId: message.id,
                  target,
                  emoji,
                  ...(reactionTask === undefined ? {} : { task: reactionTask }),
                })
        }
        copyText={
          message.callSummary === undefined && message.body.trim() !== ""
            ? citationPlainText(
                message.body,
                taskTitles,
                names,
                message.spaceLinks,
              )
            : undefined
        }
        reply={
          message.reply === undefined ? undefined : (
            <ReplyPreview
              sender={message.reply.senderName}
              timestamp={formatTime(message.reply.sentAt)}
              onPress={revealReply(message.reply.messageId)}
            >
              {citationPlainText(message.reply.excerpt, taskTitles, names)}
            </ReplyPreview>
          )
        }
      >
        {(message.body && (message.ask === undefined || hasDockedAsk)) ||
        reported.length > 0 ? (
          <Stack gap="relaxed">
            {message.ask !== undefined &&
            !hasDockedAsk ? null : message.tone === "error" ? (
              <Text tone="critical">{message.body}</Text>
            ) : (
              <SpaceThreadMessageBody
                message={message}
                attachments={sourceMessage.attachments}
                onOpenAttachment={openMessageAttachment}
              />
            )}
            {reported.length > 0 ? (
              <SpaceThreadDelegations delegations={reported} />
            ) : null}
          </Stack>
        ) : null}
      </Message>
    )
  },
  sameSpaceThreadMessageRow,
)

const SpaceThreadMessageView = (
  props: ComponentProps<typeof SpaceThreadMessageTargetView> & {
    readonly focusedTarget?: { readonly selection?: SpaceThreadMessageTarget }
    readonly endsRun?: boolean
    readonly group?: boolean
  },
) => {
  const { endsRun = false, group = false, ...rowProps } = props
  const renderTarget = (
    target: SpaceThreadMessageTarget | undefined,
    index: number,
    last: boolean,
    inline = false,
  ) => {
    return (
      <SpaceThreadMessageTargetView
        {...rowProps}
        key={spaceThreadTargetKey(
          props.message.clientMessageId ?? props.message.id,
          target,
        )}
        target={target}
        inline={inline}
        spacing={inline ? 0 : index === 0 ? props.spacing : 6}
        showAuthor={group && index === 0}
        showTime={endsRun && last}
        receipt={endsRun && last ? props.receipt : undefined}
        showStartedTasks={last && props.focusedTarget === undefined}
      />
    )
  }
  if (props.focusedTarget)
    return renderTarget(props.focusedTarget.selection, 0, true)
  if (spaceThreadMessageOnlyStartsTasks(props.message))
    return (
      <SpaceThreadTaskLine
        message={props.message}
        spacing={props.spacing}
        showTime={endsRun}
        showAuthor={group}
        eagerVisible={props.eagerVisible}
        onOpenTasks={props.onOpenTasks}
      />
    )
  const targets = spaceThreadMessageTargets(props.message)
  // A message's files are each a target of their own, to react and reply to
  // one at a time, but they show side by side in one wrapping row, as the
  // images of a message share one gallery.
  const runs = spaceThreadFileCardRuns(props.message, targets)
  return (
    <>
      {runs.map((run) =>
        run.length === 1 ? (
          renderTarget(
            run[0]!.target,
            run[0]!.index,
            run[0]!.index === targets.length - 1,
          )
        ) : (
          <MessageCardRow
            key={`files:${spaceThreadTargetKey(
              props.message.clientMessageId ?? props.message.id,
              run[0]!.target,
            )}`}
            outgoing={props.message.sender.isSelf === true}
            spacing={run[0]!.index === 0 ? props.spacing : 6}
          >
            {run.map(({ target, index }) =>
              renderTarget(target, index, index === targets.length - 1, true),
            )}
          </MessageCardRow>
        ),
      )}
    </>
  )
}

const spaceThreadFileCardRuns = (
  message: SpaceThreadMessage,
  targets: ReadonlyArray<SpaceThreadMessageTarget>,
): ReadonlyArray<
  ReadonlyArray<{
    readonly target: SpaceThreadMessageTarget
    readonly index: number
  }>
> => {
  const fileCard = (target: SpaceThreadMessageTarget) => {
    if (target.kind !== "attachment") return false
    const attachment = message.attachments.find(
      (candidate) => candidate.id === target.attachmentId,
    )
    return (
      attachment !== undefined &&
      attachment.fileKind !== "artifact" &&
      attachment.preview === undefined &&
      attachment.video === undefined &&
      attachment.audio === undefined &&
      attachment.location === undefined
    )
  }
  const runs: Array<
    Array<{ readonly target: SpaceThreadMessageTarget; readonly index: number }>
  > = []
  targets.forEach((target, index) => {
    const previous = runs.at(-1)
    const last = previous?.at(-1)
    if (
      previous !== undefined &&
      last !== undefined &&
      fileCard(last.target) &&
      fileCard(target)
    )
      previous.push({ target, index })
    else runs.push([{ target, index }])
  })
  return runs
}

const askRunHolding = (runs: ReadonlyArray<SpaceThreadAskRun>, index: number) =>
  runs.find((run) => run.start <= index && index <= run.end)

const SpaceThreadAskRunView = ({
  messages,
  renderMessage,
}: {
  readonly messages: ReadonlyArray<SpaceThreadMessage>
  readonly renderMessage: (
    message: SpaceThreadMessage,
    index: number,
  ) => ReactNode
}) => {
  const finished = new Set(useFinishedConfigDrafts())
  const open = (message: SpaceThreadMessage) =>
    spaceThreadAskOpen(message) &&
    !finished.has(message.ask?.interactionRequestId ?? "")
  const [at, setAt] = useState<{
    readonly id: string | undefined
    readonly revisiting: boolean
  }>(() => ({
    id: (messages.find(open) ?? messages.at(-1))?.id,
    revisiting: false,
  }))
  const held = messages.findIndex((message) => message.id === at.id)
  const current = messages[held]
  const onward =
    current !== undefined && (at.revisiting || open(current))
      ? undefined
      : (messages.find((message, index) => index > held && open(message)) ??
        messages.find(open))
  const shown =
    onward !== undefined
      ? messages.indexOf(onward)
      : held === -1
        ? messages.length - 1
        : held
  if (onward !== undefined) setAt({ id: onward.id, revisiting: false })
  const pager: CardPagerPosition = {
    index: shown,
    count: messages.length,
    noun: "question",
    onMove: (step) => {
      const next = messages[shown + step]
      if (next !== undefined) setAt({ id: next.id, revisiting: !open(next) })
    },
  }
  return (
    <CardPages
      shown={shown}
      pages={messages.map((message, index) => ({
        key: message.clientMessageId ?? message.id,
        page: (
          <CardPagerScope pager={pager}>
            {renderMessage(message, index)}
          </CardPagerScope>
        ),
      }))}
    />
  )
}

type SpaceFolderPanelTarget = {
  readonly folderId: string
  readonly path?: string
  readonly notice?: string
  readonly nonce?: number
}

type SpaceThreadPanelView =
  | "roots"
  | "agents"
  | "routines"
  | "computers"
  | "folders"
  | { readonly folders: SpaceFolderPanelTarget }
  | "apps"
  | { readonly taskTree: string; readonly child?: string }
  | {
      readonly routine: string
      readonly title: string
      readonly child?: { readonly id: string; readonly title: string }
    }
  | {
      readonly task: string
      readonly space: OuterSpaceThreadSurfaceInput["space"]
      readonly title: string
    }

const panelViewTaskId = (view: SpaceThreadPanelView) =>
  typeof view !== "object" || "folders" in view
    ? undefined
    : "taskTree" in view
      ? (view.child ?? view.taskTree)
      : "routine" in view
        ? (view.child?.id ?? view.routine)
        : view.task

type AwaitedTaskPanel = {
  readonly taskId: string
  readonly otherwise: SpaceThreadPanelView
  readonly remembered: boolean
}

const rememberedPanelViews = new Map<string, SpaceThreadPanelView>()

const rememberedOpenSections = new Map<string, boolean>()

registerSpaceThreadCacheReset(() => {
  rememberedDocumentPlaces.clear()
  seenDocumentVersions.clear()
  rememberedPanelViews.clear()
  rememberedOpenSections.clear()
})

const rememberedSectionOpen = (
  space: string,
  list: "tasks" | "routines",
  section: string,
  openAtFirst: boolean,
) => {
  const key = JSON.stringify([space, list, section])
  return {
    defaultOpen: rememberedOpenSections.get(key) ?? openAtFirst,
    onOpenChange: (open: boolean) => rememberedOpenSections.set(key, open),
  }
}

const childTaskPath = (
  tasks: ReadonlyArray<SpaceThreadTask>,
  taskId: string,
): ReadonlyArray<SpaceThreadTask> | undefined => {
  for (const task of tasks) {
    if (task.id === taskId) return [task]
    const below = childTaskPath(task.tasks ?? [], taskId)
    if (below !== undefined) return [task, ...below]
  }
  return undefined
}

const taskWithItsParents = (
  taskTrees: ReadonlyArray<SpaceThreadRoot>,
  taskId: string,
): ReadonlyArray<string> => {
  for (const taskTree of taskTrees) {
    const path = childTaskPath(taskTree.tasks ?? [], taskId)
    if (path !== undefined)
      return [...path.map((task) => task.id).toReversed(), taskTree.id]
  }
  return [taskId]
}

const taskPanelView = (
  taskTrees: ReadonlyArray<SpaceThreadRoot>,
  taskId: string,
): SpaceThreadPanelView | undefined => {
  const tree = taskTrees.find(
    (taskTree) =>
      taskTree.id === taskId || (taskTree.thread?.tasks ?? []).includes(taskId),
  )
  if (tree !== undefined) return { taskTree: tree.id }
  const parent = taskTrees.find(
    (taskTree) => childTaskPath(taskTree.tasks ?? [], taskId) !== undefined,
  )
  return parent === undefined
    ? undefined
    : { taskTree: parent.id, child: taskId }
}

const RevealFolderButton = ({
  label,
  onReveal,
}: {
  readonly label: string
  readonly onReveal: () => void
}) => (
  <Button size="settings" variant="native" onPress={onReveal}>
    {label}
  </Button>
)

const SpaceFolderRevealButton = ({
  space,
  label,
  onReveal,
}: {
  readonly space: string
  readonly label: string
  readonly onReveal: (path: string) => void
}) => {
  const folderPath = useResource(SpaceFolderResource, { slug: space })
  const path =
    folderPath.status === "ready" || folderPath.status === "refreshing"
      ? folderPath.value
      : null
  return path === null ? null : (
    <RevealFolderButton label={label} onReveal={() => onReveal(path)} />
  )
}

const useFolderPrewarming = () => useAction(SpaceExecutionSettingsAction)

const SpaceFoldersBody = ({
  space,
  target,
  folders,
  accountFolders,
  sharedChatFiles,
  taskTitles,
  prewarming,
  onOpenAttachment,
  onEdit,
}: {
  readonly space: string
  readonly target?: SpaceFolderPanelTarget
  readonly folders: ReadonlyArray<SpaceThreadFolder> | "loading" | "failed"
  readonly accountFolders: ReadonlyArray<AccountFolderEntry>
  readonly sharedChatFiles: ReadonlyArray<SharedChatFileItem>
  readonly taskTitles: ReadonlyMap<string, string>
  readonly prewarming: ReturnType<typeof useFolderPrewarming>
  readonly onOpenAttachment: SpaceAttachmentOpenHandler
  readonly onEdit: () => void
}) => {
  const [selected, setSelected] = useState<string>()
  const [appliedTarget, setAppliedTarget] = useState(target)
  const [activeView, setActiveView] = useState<
    | { readonly kind: "root" }
    | {
        readonly kind: "folder"
        readonly folderId: string
        readonly path?: string
        readonly notice?: string
        readonly nonce?: number
      }
    | { readonly kind: "shared-in-chat" }
  >(() =>
    target === undefined
      ? { kind: "root" }
      : {
          kind: "folder",
          folderId: target.folderId,
          path: target.path,
          notice: target.notice,
          nonce: target.nonce,
        },
  )
  if (target !== appliedTarget) {
    setAppliedTarget(target)
    if (target !== undefined) {
      setActiveView({
        kind: "folder",
        folderId: target.folderId,
        path: target.path,
        notice: target.notice,
        nonce: target.nonce,
      })
    }
  }
  const [rootNotice, setRootNotice] = useState<string>()
  const [syncingFolderId, setSyncingFolderId] = useState<string>()
  const [filter, setFilter] = useState("")
  const reveal = useAction(RevealPathAction)
  const mutateFiles = useAction(FolderFilesMutateAction)
  const [pendingRootUpload, setPendingRootUpload] = useState<{
    readonly before: unknown
    readonly folderId: string
    readonly folderName: string
    readonly count: number
  }>()
  const mutateLatest = mutateFiles.state.latest
  const mutateIdle =
    mutateFiles.state.active.length === 0 &&
    mutateFiles.state.queued.length === 0
  if (
    pendingRootUpload !== undefined &&
    mutateLatest !== pendingRootUpload.before &&
    mutateIdle
  ) {
    const handled = pendingRootUpload
    setPendingRootUpload(undefined)
    if (mutateLatest._tag === "succeeded") {
      setRootNotice(
        `Uploaded ${handled.count} ${handled.count === 1 ? "file" : "files"} to ${handled.folderName}.`,
      )
      setActiveView({ kind: "folder", folderId: handled.folderId })
    } else if (mutateLatest._tag === "expected-failure") {
      setRootNotice(mutateLatest.presentation.label)
    }
  }
  const [seenReveal, setSeenReveal] = useState(reveal.state.latest)
  const [prewarmChosen, setPrewarmChosen] = useState<
    ReadonlyMap<string, boolean>
  >(new Map())
  const prewarmLatest = prewarming.state.latest
  const [prewarmSeen, setPrewarmSeen] = useState(prewarmLatest)
  const [prewarmSavedOver, setPrewarmSavedOver] = useState<
    typeof folders | undefined
  >()
  if (prewarmSeen !== prewarmLatest) {
    setPrewarmSeen(prewarmLatest)
    if (prewarmLatest._tag === "expected-failure") setPrewarmChosen(new Map())
    if (prewarmLatest._tag === "succeeded") setPrewarmSavedOver(folders)
  }
  if (prewarmSavedOver !== undefined && prewarmSavedOver !== folders) {
    setPrewarmSavedOver(undefined)
    setPrewarmChosen(new Map())
  }

  const updateView = (
    next:
      | { readonly kind: "root" }
      | { readonly kind: "folder"; readonly folderId: string }
      | { readonly kind: "shared-in-chat" },
  ) => setActiveView(next)

  const editAction = {
    icon: "edit",
    label: "Edit folders",
    onPress: onEdit,
  } as const
  if (folders === "loading") return <RootRowsLoading label="Loading folders" />
  if (
    folders === "failed" ||
    (folders.length === 0 && sharedChatFiles.length === 0)
  )
    return (
      <>
        <SettingsPanelSearch
          label="Filter folders"
          value={filter}
          onValueChange={setFilter}
          action={editAction}
        />
        {folders === "failed" ? (
          <EmptyState
            icon="folder"
            title="Folders unavailable"
            description="This space's folders could not be loaded."
          />
        ) : (
          <EmptyState
            icon="folder"
            title="No folders yet"
            description="Folders, repositories and services attached to this space will appear here."
          />
        )}
      </>
    )
  const opened = folders.find((folder) => folder.id === selected)
  const openedAccountFolder = accountFolders.find(
    (folder) => folder.folderId === opened?.id,
  )
  const syncingFolder = accountFolders.find(
    (folder) => folder.folderId === syncingFolderId,
  )
  const openedFolder = openedAccountFolder?.localFolder
  const openedSpaceFolder =
    opened !== undefined &&
    opened.mode !== "volume" &&
    (opened.ownFolder === true || opened.handle === "folder") &&
    opened.sharedFrom === undefined &&
    opened.family === "materializable_file_tree"
  const openedPrewarm =
    opened === undefined
      ? undefined
      : (prewarmChosen.get(opened.id) ?? opened.prewarm)
  const prewarmFailure =
    prewarmLatest._tag === "expected-failure"
      ? prewarmLatest.presentation.label
      : undefined
  const revealLabel = installedDesktopShellBridge()?.pathReveal?.label
  const revealFailure =
    reveal.state.latest !== seenReveal &&
    reveal.state.latest._tag === "expected-failure"
      ? reveal.state.latest.presentation.label
      : undefined

  const spaceOwnFolder =
    folders.find(
      (folder) =>
        folder.ownFolder === true ||
        (folder.handle === "folder" &&
          folder.kind === "Managed folder" &&
          folder.sharedFrom === undefined),
    ) ?? folders.find((folder) => folder.kind === "Managed folder")

  const isFolderWritable = (folder: SpaceThreadFolder) =>
    folder.kind === "Managed folder" && folder.sharedFrom === undefined

  const openFolderSettings = (folderId: string) => {
    setSeenReveal(reveal.state.latest)
    setSelected(folderId)
  }

  const needle = filter.trim().toLowerCase()
  const shown = folders.filter(
    (folder) =>
      needle === "" ||
      folder.name.toLowerCase().includes(needle) ||
      folder.kind.toLowerCase().includes(needle) ||
      folder.handle.toLowerCase().includes(needle),
  )
  const showSharedInChatRow =
    needle === "" ||
    "shared in chat".includes(needle) ||
    "threads".includes(needle) ||
    "artifacts".includes(needle)

  const drilledFolder =
    activeView.kind === "folder"
      ? folders.find((folder) => folder.id === activeView.folderId)
      : undefined

  const rootEntries: ReadonlyArray<FolderExplorerEntry> = [
    ...shown.map((folder): FolderExplorerEntry => {
      const writable = isFolderWritable(folder)
      const isVolume = folder.mode === "volume"
      const caption = spaceThreadFolderCaption(folder)
      const accountMatch = accountFolders.find(
        (item) => item.folderId === folder.id,
      )
      return {
        id: folder.id,
        name: folder.name,
        kind: "folder",
        icon: writable || isVolume ? "folder" : "branch",
        tileTone: "default",
        badge: writable || isVolume ? undefined : "Git",
        detail: [folder.kind, caption]
          .filter((part) => part !== "")
          .join(" · "),
        canDropInto: writable,
        menu: [
          {
            id: "open",
            label: "Open folder",
            icon: "folder",
            onPress: () => updateView({ kind: "folder", folderId: folder.id }),
          },
          {
            id: "settings",
            label: "Folder settings",
            icon: "settings",
            onPress: () => openFolderSettings(folder.id),
          },
          ...(accountMatch !== undefined &&
          accountMatch.preparation === undefined
            ? [
                {
                  id: "sync",
                  label: "Sync settings",
                  icon: "computers" as const,
                  onPress: () => setSyncingFolderId(accountMatch.folderId),
                },
              ]
            : []),
        ],
      }
    }),
    ...(showSharedInChatRow
      ? [
          {
            id: "__shared_in_chat__",
            name: "Shared in chat",
            kind: "folder" as const,
            icon: "file" as const,
            tileTone: "info" as const,
            detail: `${sharedChatFiles.length} ${sharedChatFiles.length === 1 ? "file" : "files"} from threads`,
            canDropInto: false,
            menu: [
              {
                id: "open",
                label: "Browse shared files",
                icon: "folder" as const,
                onPress: () => updateView({ kind: "shared-in-chat" }),
              },
            ],
          },
        ]
      : []),
  ]

  const handleRootDrop = (transfer: DataTransfer, targetEntryId?: string) => {
    const targetFolder =
      targetEntryId !== undefined
        ? folders.find((folder) => folder.id === targetEntryId)
        : spaceOwnFolder
    if (targetFolder === undefined || !isFolderWritable(targetFolder)) return
    void readDroppedExplorerFiles(transfer).then(({ files }) => {
      if (files.length === 0) return
      setRootNotice(
        `Uploading ${files.length} ${files.length === 1 ? "file" : "files"} to ${targetFolder.name}…`,
      )
      void encodeExplorerFilesForUpload(files)
        .then((encoded) => {
          setPendingRootUpload({
            before: mutateFiles.state.latest,
            folderId: targetFolder.id,
            folderName: targetFolder.name,
            count: encoded.length,
          })
          mutateFiles.execute({
            folderId: targetFolder.id,
            mutation: {
              kind: "upload",
              targetDir: "",
              files: [...encoded],
            },
          })
        })
        .catch(() => {
          setRootNotice("Could not read one of the dropped files.")
        })
    })
  }

  return (
    <>
      {drilledFolder !== undefined ? (
        <OuterFolderContentsExplorer
          key={`${drilledFolder.id}:${String(activeView.kind === "folder" ? (activeView.nonce ?? 0) : 0)}`}
          variant="compact"
          rootLabel="Folders"
          taskTitles={taskTitles}
          initialPath={
            activeView.kind === "folder" ? activeView.path : undefined
          }
          initialNotice={
            activeView.kind === "folder" ? activeView.notice : undefined
          }
          folder={{
            id: drilledFolder.id,
            name: drilledFolder.name,
            handle:
              drilledFolder.mode === "volume"
                ? undefined
                : drilledFolder.handle,
            kind: drilledFolder.kind,
            writable: isFolderWritable(drilledFolder),
          }}
          onBackToRoot={() => updateView({ kind: "root" })}
          onOpenFolderSettings={() => openFolderSettings(drilledFolder.id)}
          onOpenFile={(file, element) => {
            onOpenAttachment(file.attachment, undefined, element, {
              fromSelf: false,
              sentAt: file.modifiedAt,
              messageTaskId: file.producerTaskId,
              thread: { kind: "space" },
              hideThread: file.producerTaskId === undefined,
            })
          }}
        />
      ) : activeView.kind === "shared-in-chat" ? (
        <OuterSharedChatFilesExplorer
          rootLabel="Folders"
          items={sharedChatFiles}
          saveTargetFolder={
            spaceOwnFolder === undefined
              ? undefined
              : { id: spaceOwnFolder.id, name: spaceOwnFolder.name }
          }
          onBackToRoot={() => updateView({ kind: "root" })}
          onOpenItem={(item, element) => {
            onOpenAttachment(item.attachment, undefined, element, {
              fromSelf: item.fromSelf,
              sentAt: item.sentAt,
              messageTaskId: item.messageTaskId,
              thread: { kind: "space" },
            })
          }}
        />
      ) : (
        <FolderExplorer
          variant="compact"
          breadcrumbs={[]}
          onNavigateBreadcrumb={() => {}}
          entries={rootEntries}
          query={filter}
          onQueryChange={setFilter}
          searchLabel="Filter folders"
          searchAction={editAction}
          statusNotice={rootNotice}
          dropLabel={
            spaceOwnFolder === undefined
              ? undefined
              : `Drop files to add to ${spaceOwnFolder.name}`
          }
          dropHint={
            spaceOwnFolder === undefined
              ? undefined
              : `Drop files here to upload to ${spaceOwnFolder.name}`
          }
          empty={{
            icon: "folder",
            title: "No folders match",
            description: "Try another name or kind.",
          }}
          onOpenEntry={(entry) => {
            setRootNotice(undefined)
            if (entry.id === "__shared_in_chat__") {
              updateView({ kind: "shared-in-chat" })
              return
            }
            updateView({ kind: "folder", folderId: entry.id })
          }}
          onDropExternalFiles={
            spaceOwnFolder === undefined ? undefined : handleRootDrop
          }
        />
      )}
      <Sheet
        title={opened?.name ?? "Folder"}
        open={opened !== undefined}
        onOpenChange={(open) => {
          if (!open) setSelected(undefined)
        }}
        actions={
          revealLabel === undefined ? undefined : openedFolder !== undefined ? (
            <RevealFolderButton
              label={revealLabel}
              onReveal={() => reveal.execute({ path: openedFolder })}
            />
          ) : openedSpaceFolder ? (
            <SpaceFolderRevealButton
              space={space}
              label={revealLabel}
              onReveal={(path) => reveal.execute({ path })}
            />
          ) : undefined
        }
      >
        {revealFailure === undefined ? null : (
          <p role="alert">{revealFailure}</p>
        )}
        {opened === undefined ? null : (
          <SettingsGroup label="Details" plain>
            <SettingsRow
              title="Kind"
              control={{ kind: "value", value: opened.kind }}
            />
            <SettingsRow
              title={opened.mode === "volume" ? "Name for Tasks" : "Mention"}
              control={{
                kind: "value",
                value:
                  opened.mode === "volume"
                    ? opened.handle
                    : `@${opened.handle}`,
              }}
            />
            <SettingsRow
              title="From"
              control={{
                kind: "value",
                value:
                  opened.sharedFrom === undefined
                    ? "This space"
                    : (opened.sharedFrom ?? "Shared with this space"),
              }}
            />
          </SettingsGroup>
        )}
        {openedAccountFolder === undefined ||
        openedAccountFolder.preparation !== undefined ? null : (
          <SettingsGroup label="Sync" plain>
            <SettingsRow
              title="Sync settings"
              description={folderSyncModeSummary(openedAccountFolder)}
              control={{ kind: "navigate" }}
              onPress={() => {
                setSelected(undefined)
                setSyncingFolderId(openedAccountFolder.folderId)
              }}
            />
          </SettingsGroup>
        )}
        {opened === undefined ? null : opened.prewarmPlaces !== undefined ? (
          opened.prewarmPlaces.length === 0 ? null : (
            <SettingsGroup label="Prewarm" plain>
              {opened.prewarmPlaces.map((place) => {
                const choiceKey = `${opened.id}\u0000${place.placeId}\u0000${place.computerId}`
                const checked = prewarmChosen.get(choiceKey) ?? place.prewarm
                const description =
                  place.confinement === "unconfined"
                    ? `Runs .outer/prewarm.sh unconfined on ${place.computerName}`
                    : place.confinement === "kernel_confined"
                      ? `Runs .outer/prewarm.sh sandboxed on ${place.computerName}`
                      : `Prewarms in spare VMs on ${place.computerName}`
                return (
                  <SettingsRow
                    key={`${place.placeId}@${place.computerId}`}
                    title={place.displayName}
                    description={description}
                    control={{
                      kind: "switch",
                      checked,
                      disabled:
                        prewarming.state.active.length > 0 ||
                        prewarming.state.queued.length > 0,
                      onChange: (on) => {
                        setPrewarmChosen(
                          new Map(prewarmChosen).set(choiceKey, on),
                        )
                        prewarming.execute({
                          space,
                          operation: {
                            kind: "configure_folder_prewarm",
                            folderId: opened.id,
                            placeId: place.placeId,
                            computer: place.computerId,
                            prewarm: on,
                          },
                        })
                      },
                    }}
                  />
                )
              })}
              {prewarmFailure === undefined ? null : (
                <p role="alert">{prewarmFailure}</p>
              )}
            </SettingsGroup>
          )
        ) : openedPrewarm === undefined ? null : (
          <SettingsGroup label="Prewarm" plain>
            <SettingsRow
              title="Prewarm"
              description="Copies it into this space's VMs before tasks start"
              control={{
                kind: "switch",
                checked: openedPrewarm,
                disabled:
                  prewarming.state.active.length > 0 ||
                  prewarming.state.queued.length > 0,
                onChange: (on) => {
                  setPrewarmChosen(new Map(prewarmChosen).set(opened.id, on))
                  prewarming.execute({
                    space,
                    operation: {
                      kind: "configure_folder_prewarm",
                      folderId: opened.id,
                      prewarm: on,
                    },
                  })
                },
              }}
            />
            {prewarmFailure === undefined ? null : (
              <p role="alert">{prewarmFailure}</p>
            )}
          </SettingsGroup>
        )}
      </Sheet>
      {syncingFolder === undefined ? null : (
        <OuterFolderSyncDialog
          key={syncingFolder.folderId}
          folder={syncingFolder}
          revealLabel={revealLabel}
          onRevealPath={(path) => reveal.execute({ path })}
          onClose={() => setSyncingFolderId(undefined)}
        />
      )}
    </>
  )
}

const routineRunnerLabel = {
  agent: "An agent",
  program: "A program",
  person: "A person",
} as const

const nextRunFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
})

const useSpaceRoutineAbout = (
  space: OuterSpaceThreadSurfaceInput["space"],
  routine: SpaceThreadRoutine | undefined,
  goal: string | undefined,
) => {
  const apps = useResource(SpaceAppsResource, { space })
  const app =
    routine?.app !== undefined &&
    (apps.status === "ready" || apps.status === "refreshing")
      ? apps.value.find((entry) => entry.id === routine.app)
      : undefined
  return {
    description: goal || app?.description || undefined,
    appName: app?.name,
  }
}

const SpaceRoutineFacts = ({
  routine,
  appName,
}: {
  readonly routine: SpaceThreadRoutine
  readonly appName: string | undefined
}) => {
  const triggers = routine.triggers ?? []
  const age = routine.ran
    ? spaceThreadActivityAge(routine, Date.now())
    : undefined
  return (
    <>
      {triggers.length === 0 ? null : (
        <SettingsGroup label="Runs" plain>
          {triggers.map((trigger) => (
            <SettingsRow
              key={trigger.key}
              title={trigger.label}
              control={{
                kind: "value",
                value:
                  trigger.nextAt === undefined
                    ? ""
                    : `Next ${nextRunFormat.format(new Date(trigger.nextAt))}`,
              }}
            />
          ))}
        </SettingsGroup>
      )}
      <SettingsGroup label="Details" plain>
        <SettingsRow
          title="Done by"
          control={{
            kind: "value",
            value: routineRunnerLabel[routine.runner ?? "agent"],
          }}
        />
        <SettingsRow
          title="From"
          control={{
            kind: "value",
            value:
              routine.app === undefined
                ? "This space"
                : (appName ?? routine.app),
          }}
        />
        <SettingsRow
          title="Last run"
          control={{
            kind: "value",
            value: !routine.ran
              ? "Not run yet"
              : age === undefined
                ? spaceThreadTaskStatusLabel(routine.status)
                : age === "now"
                  ? "Just now"
                  : `${age} ago`,
          }}
        />
      </SettingsGroup>
    </>
  )
}

const SpaceRoutinesList = ({
  space,
  color,
  onOpenRoutine,
}: {
  readonly space: OuterSpaceThreadSurfaceInput["space"]
  readonly color?: string
  readonly onOpenRoutine: (routine: SpaceThreadRoutine) => void
}) => {
  const routines = useResource(SpaceRoutinesResource, { space })
  const [filter, setFilter] = useState("")
  if (routines.status === "failed")
    return (
      <EmptyState
        icon="clock"
        title="Routines unavailable"
        description="This space's routines could not be loaded."
      />
    )
  if (routines.status !== "ready" && routines.status !== "refreshing")
    return <RootRowsLoading label="Loading routines" />
  if (routines.value.length === 0)
    return (
      <EmptyState
        icon="clock"
        title="No routines yet"
        description="Standing tasks that run on a schedule or an event will appear here."
      />
    )
  const needle = filter.trim().toLowerCase()
  const shown = routines.value.filter(
    (routine) =>
      needle === "" ||
      [
        routine.title ?? `Task ${routine.shortId}`,
        routine.shortId,
        routine.detail,
        ...(routine.triggers ?? []).map((trigger) => trigger.label),
      ].some((text) => text.toLowerCase().includes(needle)),
  )
  return (
    <>
      <SettingsPanelSearch
        label="Filter routines"
        value={filter}
        onValueChange={setFilter}
      />
      {shown.length === 0 ? (
        <EmptyState
          icon="clock"
          title="No routines match"
          description="Try another name or schedule."
        />
      ) : (
        <SettingsPanelSections>
          {groupSpaceThreadRoutinesByState(shown).map((group) => (
            <SettingsPanelSection
              key={group.key}
              label={group.label}
              {...rememberedSectionOpen(space, "routines", group.key, true)}
              items={group.routines.map((routine) => ({
                id: routine.id,
                content: (
                  <RootRow
                    title={routine.title ?? `Task ${routine.shortId}`}
                    detail={routine.detail}
                    elapsed={
                      routine.ran
                        ? (spaceThreadActivityAge(routine, Date.now()) ??
                          spaceThreadTaskStatusLabel(routine.status))
                        : "Not run yet"
                    }
                    status={routine.status}
                    iconColor={color}
                    onPress={() => onOpenRoutine(routine)}
                  />
                ),
              }))}
            />
          ))}
        </SettingsPanelSections>
      )}
    </>
  )
}

const SpaceFoldersList = ({
  space,
  target,
  sharedChatFiles,
  taskTitles,
  onOpenAttachment,
}: {
  readonly space: OuterSpaceThreadSurfaceInput["space"]
  readonly target?: SpaceFolderPanelTarget
  readonly sharedChatFiles: ReadonlyArray<SharedChatFileItem>
  readonly taskTitles: ReadonlyMap<string, string>
  readonly onOpenAttachment: SpaceAttachmentOpenHandler
}) => {
  const navigation = useOuterRootViewNavigation()
  const creatingHere = useOuterClientRouteCreateFolderSpace() === space
  const attachingHere = useOuterClientRouteAttachFolderSpace() === space
  const adding = creatingHere || attachingHere
  const [added, setAdded] = useState(() => ({ adding, count: Date.now() }))
  const [editing, setEditing] = useState(false)
  const [removedAt, setRemovedAt] = useState<number>()
  const detach = useAction(SpaceFolderDetachAction)
  const attach = useAction(FolderAttachAction)
  const prewarming = useFolderPrewarming()
  const [prewarmSaves, setPrewarmSaves] = useState({
    latest: prewarming.state.latest,
    count: 0,
  })
  if (prewarmSaves.latest !== prewarming.state.latest)
    setPrewarmSaves({
      latest: prewarming.state.latest,
      count:
        prewarmSaves.count +
        (prewarming.state.latest._tag === "succeeded" ? 1 : 0),
    })
  const listed = useResource(SpaceFoldersResource, {
    space,
    refreshKey: added.count + prewarmSaves.count,
  })
  const account = useResource(AccountFoldersResource, { version: 1 })
  if (added.adding !== adding)
    setAdded({ adding, count: added.count + (adding ? 0 : 1) })
  const latest = detach.state.latest
  const listedFolders =
    listed.status === "ready" || listed.status === "refreshing"
      ? listed.value
      : undefined
  const [detachedOver, setDetachedOver] = useState({
    latest,
    listed: listedFolders,
  })
  if (detachedOver.latest !== latest)
    setDetachedOver({ latest, listed: listedFolders })
  const folders =
    latest._tag === "succeeded" &&
    latest.value.space === space &&
    removedAt === added.count &&
    detachedOver.listed === listedFolders
      ? latest.value.folders
      : listedFolders !== undefined
        ? listedFolders
        : listed.status === "failed"
          ? ("failed" as const)
          : ("loading" as const)
  const accountList =
    account.status === "ready" || account.status === "refreshing"
      ? account.value
      : undefined
  const spaceId = accountList?.spaces.find((entry) => entry.slug === space)?.id
  const attached = typeof folders === "string" ? [] : folders
  const switchable = attached.filter((folder) => folder.mode !== "volume")
  const yours = (accountList?.folders ?? []).filter(
    (folder) =>
      folder.mode !== "volume" &&
      !attached.some((entry) => entry.id === folder.folderId),
  )
  const accountItem = (folder: AccountFolderEntry, enabled: boolean) => ({
    id: folder.folderId,
    title: folder.displayName,
    detail: `${folder.kind} · ${folder.owned ? "Yours" : "Shared with you"}`,
    icon: "folder" as const,
    enabled,
  })
  const pending =
    detach.state.active.length > 0 ||
    detach.state.queued.length > 0 ||
    attach.state.active.length > 0 ||
    attach.state.queued.length > 0
  const attachFailure =
    attach.state.latest._tag === "expected-failure"
      ? attach.state.latest.presentation.label
      : undefined
  const createFolder = () => {
    setEditing(false)
    navigation.open(`/spaces/${encodeURIComponent(space)}`, "?create=folder")
  }
  return (
    <Stack gap="relaxed">
      <SpaceFoldersBody
        space={space}
        target={target}
        folders={folders}
        accountFolders={accountList?.folders ?? []}
        sharedChatFiles={sharedChatFiles}
        taskTitles={taskTitles}
        prewarming={prewarming}
        onOpenAttachment={onOpenAttachment}
        onEdit={() => setEditing(true)}
      />
      <ToggleListDialog
        open={editing}
        title="Folders"
        description="Folders, repositories and services this space can use. Turn one of your folders on to share it with this space."
        noun={{ one: "folder", many: "folders" }}
        emptyIcon="folder"
        items={[
          ...switchable.map((folder) => ({
            id: folder.id,
            title: folder.name,
            detail: `${folder.kind} · ${spaceThreadFolderCaption(folder)}`,
            icon: "folder" as const,
            enabled: true,
            ...(folder.ownFolder === true
              ? { locked: "This space's own folder, so it stays here" }
              : {}),
          })),
          ...(spaceId === undefined
            ? []
            : yours.map((folder) =>
                accountItem(folder, folder.spaceIds.includes(spaceId)),
              )),
        ]}
        pending={pending}
        error={
          latest._tag === "expected-failure"
            ? latest.presentation.label
            : attachFailure
        }
        create={{ label: "New folder", onPress: createFolder }}
        onToggle={(folderIds, on) => {
          for (const folderId of folderIds) {
            if (attached.some((entry) => entry.id === folderId)) {
              setRemovedAt(added.count)
              detach.execute({ space, folderId })
            } else if (spaceId !== undefined)
              attach.execute({
                folderId,
                attach: on ? [spaceId] : [],
                detach: on ? [] : [spaceId],
              })
          }
        }}
        onClose={() => setEditing(false)}
      />
    </Stack>
  )
}

const SpaceDetailsPanel = ({
  transcript,
  space,
  onClose,
  width,
  panelView,
  onPanelViewChange,
  onOpenSettings,
  onOpenAttachment,
  senderColor,
  documentsTaskId,
  quotedDocuments,
  onDismissDocumentsQuote,
  autoFocusDocuments,
  talk,
}: {
  readonly senderColor?: string
  readonly onOpenAttachment: SpaceAttachmentOpenHandler
  readonly transcript: SpaceThreadTranscript
  readonly space: OuterSpaceThreadSurfaceInput["space"]
  readonly onClose: () => void
  readonly width: number
  readonly panelView: SpaceThreadPanelView
  readonly onPanelViewChange: (view: SpaceThreadPanelView) => void
  readonly onOpenSettings: () => void
  readonly documentsTaskId?: string | null
  readonly quotedDocuments?: SpaceDocumentQuote
  readonly onDismissDocumentsQuote?: () => void
  readonly autoFocusDocuments?: boolean
  readonly talk?: SpaceTalkPanel
}) => {
  useResource(SpaceRoutinesResource, { space })
  const moreTasks = useAction(SpaceThreadMoreTasksAction)
  const deferredTasks = transcript.deferredTasks
  const taskTrees = transcript.taskTrees ?? []
  const folderTarget =
    typeof panelView === "object" && "folders" in panelView
      ? panelView.folders
      : undefined
  const foldersTabOpen = panelView === "folders" || folderTarget !== undefined
  const sharedChatFiles = useMemo(
    () => (foldersTabOpen ? collectSharedChatFiles(transcript, taskTrees) : []),
    [foldersTabOpen, taskTrees, transcript],
  )
  const folderTaskTitles = useMemo(
    () =>
      foldersTabOpen
        ? new Map(
            taskTrees.flatMap((root) =>
              root.title === undefined ? [] : [[root.id, root.title] as const],
            ),
          )
        : new Map<string, string>(),
    [foldersTabOpen, taskTrees],
  )
  const spaceSpeaker = transcript.messages.find(
    (message) => message.sender.isSelf !== true,
  )?.sender ?? { id: space, name: transcript.space.name }
  const openWait = (opens: SpaceThreadWaitOpens) => {
    if (opens.kind === "computers") return () => onPanelViewChange("computers")
    const view = taskPanelView(taskTrees, opens.taskId)
    return view === undefined ? undefined : () => onPanelViewChange(view)
  }
  if (typeof panelView === "object" && "task" in panelView)
    return (
      <SpaceOtherTaskPanel
        key={panelView.task}
        task={panelView}
        senderColor={senderColor}
        width={width}
        onOpenAttachment={onOpenAttachment}
        onClose={onClose}
        onBack={() => onPanelViewChange("roots")}
      />
    )
  if (typeof panelView === "object" && "routine" in panelView) {
    const { child, ...routine } = panelView
    const isDocuments =
      documentsTaskId !== null &&
      documentsTaskId !== undefined &&
      routine.routine === documentsTaskId
    return child === undefined ? (
      <SpaceRoutineThreadPanel
        key={routine.routine}
        space={space}
        spaceName={transcript.space.name}
        routine={routine.routine}
        title={routine.title}
        spaceSpeaker={spaceSpeaker}
        senderColor={senderColor}
        width={width}
        onOpenAttachment={onOpenAttachment}
        onClose={onClose}
        onBack={() => onPanelViewChange("routines")}
        onOpenChild={(opened) =>
          onPanelViewChange({ ...routine, child: opened })
        }
        {...talkPanelProps(talk, routine.routine)}
        {...(isDocuments
          ? {
              placeholder: "Message Documents",
              quoted: quotedDocuments,
              onDismissQuote: onDismissDocumentsQuote,
              autoFocus: autoFocusDocuments,
              hideOpeningBrief: true,
              emptyState: (
                <EmptyState
                  icon="file"
                  title="Documents"
                  description="Chat directly with the Documents assistant to draft, edit, or organize this Space's pages. Changes appear live."
                />
              ),
            }
          : {})}
      />
    ) : (
      <SpaceRoutineThreadPanel
        key={child.id}
        space={space}
        spaceName={transcript.space.name}
        routine={child.id}
        title={child.title}
        spaceSpeaker={spaceSpeaker}
        senderColor={senderColor}
        width={width}
        onOpenAttachment={onOpenAttachment}
        onClose={onClose}
        onBack={() => onPanelViewChange(routine)}
        backLabel={`Back to ${routine.title}`}
      />
    )
  }
  const selectedRoot =
    typeof panelView === "object" && "taskTree" in panelView
      ? taskTrees.find((taskTree) => taskTree.id === panelView.taskTree)
      : undefined
  const selectedPath =
    typeof panelView === "object" &&
    "taskTree" in panelView &&
    typeof panelView.child === "string" &&
    selectedRoot !== undefined
      ? childTaskPath(selectedRoot.tasks ?? [], panelView.child)
      : undefined
  const selectedChild = selectedPath?.at(-1)
  if (selectedRoot !== undefined && selectedChild !== undefined) {
    const parent = selectedPath?.at(-2) ?? selectedRoot
    return (
      <SpaceTaskThreadPanel
        key={selectedChild.id}
        space={space}
        spaceName={transcript.space.name}
        asks={transcript.messages.filter(
          spaceThreadAsksHeldBy([selectedChild.id], selectedChild.requestId),
        )}
        spaceSpeaker={spaceSpeaker}
        senderColor={senderColor}
        root={selectedChild}
        width={width}
        onOpenAttachment={onOpenAttachment}
        onClose={onClose}
        onBack={() =>
          onPanelViewChange(
            parent === selectedRoot
              ? { taskTree: selectedRoot.id }
              : { taskTree: selectedRoot.id, child: parent.id },
          )
        }
        backLabel={`Back to ${parent.title ?? `Task ${parent.shortId}`}`}
        openWait={openWait}
        onOpenChild={
          (selectedChild.tasks ?? []).length === 0
            ? undefined
            : (child) => onPanelViewChange({ taskTree: selectedRoot.id, child })
        }
      />
    )
  }
  if (selectedRoot !== undefined) {
    const threadTasks = selectedRoot.thread?.tasks ?? [selectedRoot.id]
    return (
      <SpaceTaskThreadPanel
        key={selectedRoot.id}
        space={space}
        spaceName={transcript.space.name}
        asks={transcript.messages.filter(
          spaceThreadAsksHeldBy(threadTasks, selectedRoot.requestId),
        )}
        spaceSpeaker={spaceSpeaker}
        senderColor={senderColor}
        root={selectedRoot}
        width={width}
        onOpenAttachment={onOpenAttachment}
        onClose={onClose}
        onBack={() => onPanelViewChange("roots")}
        onOpenChild={(child) =>
          onPanelViewChange({ taskTree: selectedRoot.id, child })
        }
        openWait={openWait}
        {...talkPanelProps(talk, selectedRoot.id)}
      />
    )
  }
  return (
    <SettingsPanel
      label="Space details"
      title="Space details"
      width={width}
      onClose={onClose}
      settings={{
        selected: false,
        onPress: onOpenSettings,
      }}
      identity={{
        name: transcript.space.name,
        profileControl: (
          <SpaceIdentitySettings space={space} transcript={transcript} />
        ),
      }}
      segments={{
        items: [
          { id: "roots", label: "Tasks", icon: "root-list" },
          { id: "computers", label: "Places", icon: "cloud" },
          { id: "folders", label: "Folders", icon: "folder" },
          { id: "apps", label: "Plugins", icon: "store" },
          { id: "routines", label: "Routines", icon: "clock" },
        ],
        selected: foldersTabOpen
          ? "folders"
          : typeof panelView === "string"
            ? panelView
            : "roots",
        onSelect: (id) =>
          onPanelViewChange(
            id === "roots" ||
              id === "routines" ||
              id === "computers" ||
              id === "folders" ||
              id === "apps"
              ? id
              : "roots",
          ),
      }}
    >
      {panelView === "computers" ? (
        <SpaceComputersList key={space} space={space} color={senderColor} />
      ) : foldersTabOpen ? (
        <SpaceFoldersList
          key={space}
          space={space}
          target={folderTarget}
          sharedChatFiles={sharedChatFiles}
          taskTitles={folderTaskTitles}
          onOpenAttachment={onOpenAttachment}
        />
      ) : panelView === "apps" ? (
        <SpaceAppsList key={space} space={space} color={senderColor} />
      ) : panelView === "routines" ? (
        <SpaceRoutinesList
          key={space}
          space={space}
          color={senderColor}
          onOpenRoutine={(routine) =>
            onPanelViewChange({
              routine: routine.id,
              title: routine.title ?? `Task ${routine.shortId}`,
            })
          }
        />
      ) : transcript.taskTreesLoading === true && !deferredTasks?.count ? (
        <SpacePanelRowsSkeleton label="Loading tasks" />
      ) : taskTrees.length === 0 && !deferredTasks?.count ? (
        <EmptyState
          icon="root-list"
          title="No tasks yet"
          description={
            transcript.conversationRunning
              ? `${transcript.space.name} is working on this itself. Tasks it starts will appear here.`
              : "Tasks started from this conversation will appear here."
          }
        />
      ) : (
        <SettingsPanelSections>
          {deferredTasks === undefined ? null : (
            <SettingsPanelSection
              label="Task histories syncing"
              count={deferredTasks.count}
              onReachEnd={
                deferredTasks.tasks.length < deferredTasks.count
                  ? () =>
                      moreTasks.execute({
                        space,
                        group: "deferred",
                        shown: deferredTasks.tasks.length,
                      })
                  : undefined
              }
              items={deferredTasks.tasks.map((task) => ({
                id: task.taskId,
                content: (
                  <SettingsRow
                    title={task.taskId}
                    {...(task.holder === null
                      ? {}
                      : { description: `Held by ${task.holder}` })}
                    control={{
                      kind: "value",
                      value:
                        task.outcome === "succeeded"
                          ? "Succeeded"
                          : task.outcome === "failed"
                            ? "Failed"
                            : task.outcome === "canceled"
                              ? "Canceled"
                              : task.state === "settled"
                                ? "Settled"
                                : task.state === "open"
                                  ? "Open"
                                  : "Syncing",
                    }}
                  />
                ),
              }))}
            />
          )}
          {spaceTaskGroupsOf(transcript, taskTrees).map((group) => (
            <SettingsPanelSection
              key={group.key}
              label={group.label}
              {...rememberedSectionOpen(
                space,
                "tasks",
                group.key,
                group.key !== "completed",
              )}
              hint={
                group.key === "waiting-on-you"
                  ? "Decisions, reviews, and permission requests."
                  : undefined
              }
              count={group.count}
              onReachEnd={
                group.count !== undefined && group.count > group.tasks.length
                  ? () =>
                      moreTasks.execute({
                        space,
                        group: group.key,
                        shown: group.tasks.length,
                      })
                  : undefined
              }
              items={group.tasks.map((task) => ({
                id: task.id,
                content: (
                  <SpaceTaskListRow
                    space={space}
                    task={task}
                    color={senderColor}
                    onOpen={() => onPanelViewChange({ taskTree: task.id })}
                  />
                ),
              }))}
            />
          ))}
        </SettingsPanelSections>
      )}
    </SettingsPanel>
  )
}

const copyText = (text: string) =>
  Effect.runFork(
    Effect.tryPromise(() => navigator.clipboard.writeText(text)).pipe(
      Effect.ignore,
    ),
  )

type BrowserOpenContext = {
  readonly messageTaskId?: string
  readonly thread?: AttachmentOpenOriginThread
}

type SpaceBrowserOpenHandler = (
  target: BrowserPreviewTarget,
  origin?: HTMLElement,
  onOpenExternal?: () => void,
  context?: BrowserOpenContext,
) => void

type SpaceBrowserOpenContextValue = {
  readonly openPort: SpaceBrowserOpenHandler
  readonly openWeb?: SpaceBrowserOpenHandler | undefined
}

const SpaceBrowserOpenContext = createContext<
  SpaceBrowserOpenContextValue | undefined
>(undefined)

type PreviewModalContent =
  | {
      readonly kind: "document"
      readonly attachment: SpaceThreadAttachment
      readonly gallery?: ReadonlyArray<SpaceThreadAttachment>
    }
  | {
      readonly kind: "browser"
      readonly target: BrowserPreviewTarget
      readonly onOpenExternal?: () => void
    }

const openWebAddress = (url: string) => {
  if (!URL.canParse(url)) return
  const parsed = new URL(url)
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return
  window.open(parsed.toString(), "_blank", "noopener,noreferrer")
}

const forgetAttachmentBlobs = (attachment: SpaceThreadAttachment) => {
  if (attachment.preview?.src !== undefined) {
    forgetAttachedBlob(attachment.preview.src)
  }
  if (attachment.audio?.src !== undefined) {
    forgetAttachedBlob(attachment.audio.src)
  }
  if (attachment.video?.src !== undefined) {
    forgetAttachedBlob(attachment.video.src)
  }
  if (attachment.document?.src !== undefined) {
    forgetAttachedBlob(attachment.document.src)
  }
}

function SpaceThreadPortLinkCard({
  link,
  inline = false,
  caption,
  messageTaskId,
}: {
  readonly link: Extract<SpaceThreadLink, { readonly kind: "port" }>
  readonly inline?: boolean
  readonly caption?: string
  readonly messageTaskId?: string
}) {
  const state = useResource(SpaceServedPortResource, link.port)
  const open = useAction(SpaceServedPortOpenAction)
  const openPortBrowser = useContext(SpaceBrowserOpenContext)?.openPort
  const [copied, setCopied] = useState(false)
  const fallback = `Port ${link.port.port}`
  const view =
    state.status === "ready" || state.status === "refreshing"
      ? state.value
      : undefined
  const renderCard = (card: {
    readonly title: string
    readonly address: string
    readonly closed?: boolean
    readonly note?: string
    readonly action?:
      | {
          readonly kind: "open"
          readonly opening?: boolean
          readonly onOpen: (origin?: HTMLElement) => void
          readonly onOpenExternal?: () => void
          readonly externalLabel?: string
          readonly openingExternal?: boolean
        }
      | {
          readonly kind: "copy"
          readonly copied?: boolean
          readonly onCopy: () => void
        }
  }) =>
    inline ? (
      <InlineLinkEmbed
        embed={{
          kind: "link",
          ...card,
          ...(caption === undefined ? {} : { caption }),
        }}
      />
    ) : (
      <LinkCard {...card} />
    )
  if (view === undefined)
    return renderCard({
      title: link.title,
      address: fallback,
      note:
        state.status === "failed"
          ? "This port could not be read."
          : "Checking the port…",
    })
  if (view === null)
    return renderCard({
      title: link.title,
      address: fallback,
      note: "This port cannot be reached from here.",
    })
  if (view.state === "closed")
    return renderCard({
      title: link.title,
      address: view.listens,
      closed: true,
      note: view.reason ?? "This port has closed.",
    })
  if (view.web) {
    const openingExternal =
      open.state.active.length > 0 || open.state.queued.length > 0
    const openExternal =
      view.url === null
        ? undefined
        : () => {
            reserveServedPortTab(link.port)
            open.execute(link.port)
          }
    return renderCard({
      title: link.title,
      address: view.listens,
      note: view.url === null ? (view.reason ?? undefined) : undefined,
      action:
        view.url === null
          ? undefined
          : openPortBrowser !== undefined
            ? {
                kind: "open",
                onOpen: (origin) =>
                  openPortBrowser(
                    { kind: "port", title: link.title, port: link.port, view },
                    origin,
                    openExternal,
                    { messageTaskId },
                  ),
                onOpenExternal: openExternal,
                externalLabel: "Open in external browser",
                openingExternal,
              }
            : openExternal === undefined
              ? undefined
              : {
                  kind: "open",
                  opening: openingExternal,
                  onOpen: openExternal,
                },
    })
  }
  const address =
    view.address === null
      ? undefined
      : `${view.address.host}:${view.address.port}`
  return renderCard({
    title: link.title,
    address: address ?? view.listens,
    note: address === undefined ? (view.reason ?? undefined) : undefined,
    action:
      address === undefined
        ? undefined
        : {
            kind: "copy",
            copied,
            onCopy: () => {
              copyText(address)
              setCopied(true)
            },
          },
  })
}

function webLinkCardAction(
  link: Extract<SpaceThreadLink, { readonly kind: "web" }>,
  openWebBrowser: SpaceBrowserOpenHandler | undefined,
  messageTaskId?: string,
) {
  if (openWebBrowser === undefined) {
    return {
      kind: "open" as const,
      onOpen: () => openWebAddress(link.url),
    }
  }
  return {
    kind: "open" as const,
    onOpen: (origin?: HTMLElement) =>
      openWebBrowser(
        { kind: "web", title: link.title, url: link.url },
        origin,
        () => openWebAddress(link.url),
        { messageTaskId },
      ),
    onOpenExternal: () => openWebAddress(link.url),
    externalLabel: "Open in external browser",
  }
}

function SpaceThreadLinkCards({
  links,
  messageTaskId,
}: {
  readonly links: ReadonlyArray<SpaceThreadLink>
  readonly messageTaskId?: string
}) {
  const openWebBrowser = useContext(SpaceBrowserOpenContext)?.openWeb
  return (
    <LinkCards>
      {links.map((link) =>
        link.kind === "web" ? (
          <LinkCard
            key={link.id}
            title={link.title}
            address={link.url}
            image={link.image}
            icon={link.icon}
            action={webLinkCardAction(link, openWebBrowser, messageTaskId)}
            menu={[
              {
                id: "copy-link",
                label: "Copy link",
                icon: "link",
                onPress: () => copyText(link.url),
              },
            ]}
          />
        ) : (
          <SpaceThreadPortLinkCard
            key={link.id}
            link={link}
            messageTaskId={messageTaskId}
          />
        ),
      )}
    </LinkCards>
  )
}

const useTaskEnd = (
  action: SpaceThreadTaskEndAction,
  {
    space,
    task,
    resolved,
  }: {
    readonly space: OuterSpaceThreadSurfaceInput["space"]
    readonly task: string
    readonly resolved: boolean
  },
) => {
  const settle = useAction(action)
  const [sent, setSent] = useState<{
    readonly task: string
    readonly from: unknown
  }>()
  const outcome =
    sent === undefined || settle.state.latest === sent.from
      ? undefined
      : settle.state.latest
  const inFlight =
    settle.state.active.length > 0 || settle.state.queued.length > 0
  const awaitingResolved =
    sent?.task === task && outcome?._tag === "succeeded" && !resolved
  return {
    pending: inFlight || awaitingResolved,
    failure:
      outcome?._tag === "expected-failure"
        ? outcome.presentation.label
        : undefined,
    execute: () => {
      setSent({ task, from: settle.state.latest })
      settle.execute({ version: 1, space, task })
    },
  }
}

const isSpaceThreadTaskGroupKey = Schema.is(SpaceThreadTaskGroupKeySchema)

const spaceTaskGroupsOf = (
  transcript: SpaceThreadTranscript,
  taskTrees: ReadonlyArray<SpaceThreadRoot>,
): ReadonlyArray<{
  readonly key: SpaceThreadTaskGroupKey
  readonly label: string
  readonly count?: number
  readonly tasks: ReadonlyArray<SpaceThreadRoot>
}> => {
  if (transcript.taskGroups === undefined)
    return groupSpaceThreadTasksByState(
      taskTrees,
      spaceThreadWaitingOnYou(transcript.messages),
    ).flatMap((group) =>
      isSpaceThreadTaskGroupKey(group.key)
        ? [{ ...group, key: group.key }]
        : [],
    )
  const byId = new Map(taskTrees.map((task) => [task.id, task] as const))
  return transcript.taskGroups.flatMap((group) =>
    group.key === "waiting-on-you" || group.count > 0
      ? [
          {
            key: group.key,
            label: spaceThreadTaskGroupLabels[group.key],
            count: group.count,
            tasks: group.taskIds.flatMap((taskId) => {
              const task = byId.get(taskId)
              return task === undefined ? [] : [task]
            }),
          },
        ]
      : [],
  )
}

const SpaceTaskListRow = memo(
  ({
    space,
    task,
    color,
    onOpen,
  }: {
    readonly space: OuterSpaceThreadSurfaceInput["space"]
    readonly task: SpaceThreadRoot
    readonly color?: string
    readonly onOpen: () => void
  }) => {
    const resolved =
      task.thread?.resolved ?? spaceThreadTaskFinished(task.status)
    const endsTask = {
      space,
      task: task.thread?.tasks?.at(-1) ?? task.id,
      resolved,
    }
    const settle = useTaskEnd(SpaceThreadTaskSettleAction, endsTask)
    const cancel = useTaskEnd(SpaceThreadTaskCancelAction, endsTask)
    const ending = settle.pending || cancel.pending
    const link = new URL(
      `#${taskLinkPath({ taskId: task.id, space, rootId: task.id, shortId: task.shortId })}`,
      window.location.href,
    ).href
    const now = Date.now()
    const schedule = task.schedule
    const names = useContext(SpaceReferenceNamesContext)
    const places = useContext(SpacePlacesContext)
    const status = task.thread?.status ?? task.status ?? "running"
    const placeId =
      status === "running" || status === "finishing" ? task.placeId : undefined
    const place =
      placeId === undefined
        ? undefined
        : spacePlace(places, placeId, task.placeComputerId)
    const readiness = resolved
      ? undefined
      : computerReadinessSummary(
          (task.thread?.tasks.length ?? 1) > 1
            ? task.thread?.awayReadiness
            : task.awayReadiness,
        )
    const summary =
      schedule === undefined
        ? task.detail
        : spaceThreadScheduleDetail({ status, schedule }, now)
    return (
      <RootRow
        title={task.title ?? `Task ${task.shortId}`}
        badge={
          readiness !== undefined ? (
            <StatusBadge signal={readiness.signal} label={readiness.label} />
          ) : placeId === undefined ? undefined : placeId ===
            UNPLACED_PLACE_ID ? (
            <ReferenceChip name="No place" icon="minus" tone="subtle" />
          ) : (
            <ReferenceChip
              name={
                place?.computer.name ?? names.places.get(placeId) ?? placeId
              }
              icon="laptop"
              tone="subtle"
              preview={place === undefined ? undefined : placePreview(place)}
            />
          )
        }
        detail={summary}
        elapsed={
          spaceThreadActivityAge(task, now) ??
          spaceThreadTaskStatusLabel(status)
        }
        status={
          spaceThreadScheduleFailing({ status, schedule }) ? "failed" : status
        }
        iconColor={color}
        pending={ending}
        onPress={onOpen}
        menu={{
          label: "Task actions",
          items: [
            {
              id: "copy-id",
              label: "Copy task ID",
              icon: "copy",
              onPress: () => copyText(task.id),
            },
            {
              id: "copy-link",
              label: "Copy link",
              icon: "link",
              onPress: () => copyText(link),
            },
            ...(resolved || ending
              ? []
              : [
                  {
                    id: "settle",
                    label: "Settle",
                    icon: "check-circle" as const,
                    onPress: settle.execute,
                  },
                ]),
            ...(resolved || ending || spaceThreadTaskFinished(status)
              ? []
              : [
                  {
                    id: "cancel",
                    label: "Cancel",
                    icon: "stop-circle" as const,
                    onPress: cancel.execute,
                    confirm: {
                      title: "Cancel this task?",
                      detail:
                        "Outer asks the computer running this Task to stop. If it’s offline, cancellation waits for it to reconnect. The conversation and history stay.",
                      action: "Cancel task",
                      dismiss: "Keep running",
                    },
                  },
                ]),
          ],
        }}
      />
    )
  },
)

const SpaceOtherTaskPanel = ({
  task,
  senderColor,
  width,
  onOpenAttachment,
  onClose,
  onBack,
}: {
  readonly task: Extract<SpaceThreadPanelView, { readonly task: string }>
  readonly senderColor?: string
  readonly width: number
  readonly onOpenAttachment: SpaceAttachmentOpenHandler
  readonly onClose: () => void
  readonly onBack: () => void
}) => {
  const account = useResource(AccountFoldersResource, { version: 1 })
  const spaceName =
    (account.status === "ready" || account.status === "refreshing"
      ? account.value.spaces.find((entry) => entry.slug === task.space)
          ?.displayName
      : undefined) || task.space
  return (
    <SpaceRoutineThreadPanel
      space={task.space}
      spaceName={spaceName}
      routine={task.task}
      title={task.title}
      spaceSpeaker={{ id: task.space, name: spaceName }}
      senderColor={senderColor}
      width={width}
      onOpenAttachment={onOpenAttachment}
      onClose={onClose}
      onBack={onBack}
      backLabel="Back to tasks"
      noun="task"
    />
  )
}

const SpaceRoutineThreadPanel = ({
  space,
  spaceName,
  routine,
  title,
  spaceSpeaker,
  senderColor,
  width,
  onOpenAttachment,
  onClose,
  onBack,
  onOpenChild,
  backLabel = "Back to routines",
  noun = "routine",
  placeholder,
  quoted,
  onDismissQuote,
  emptyState,
  autoFocus,
  hideOpeningBrief = false,
}: {
  readonly space: OuterSpaceThreadSurfaceInput["space"]
  readonly spaceName: string
  readonly routine: string
  readonly title: string
  readonly spaceSpeaker: SpaceThreadMessage["sender"]
  readonly senderColor?: string
  readonly width: number
  readonly onOpenAttachment: SpaceAttachmentOpenHandler
  readonly onClose: () => void
  readonly onBack?: () => void
  readonly onOpenChild?: (child: {
    readonly id: string
    readonly title: string
  }) => void
  readonly backLabel?: string
  readonly noun?: "routine" | "task"
  readonly placeholder?: string
  readonly quoted?: SpaceDocumentQuote
  readonly onDismissQuote?: () => void
  readonly emptyState?: ReactNode
  readonly autoFocus?: boolean
  readonly hideOpeningBrief?: boolean
}) => {
  const thread = useResource(SpaceRoutineThreadResource, {
    space,
    taskId: routine,
  })
  const routines = useResource(SpaceRoutinesResource, { space })
  const record =
    routines.status === "ready" || routines.status === "refreshing"
      ? routines.value.find((entry) => entry.id === routine)
      : undefined
  const notAttempted = record !== undefined && record.attempted === false
  const about = useSpaceRoutineAbout(
    space,
    record,
    thread.status === "ready" || thread.status === "refreshing"
      ? thread.value.turns?.[0]?.body
      : undefined,
  )
  if (thread.status === "ready" || thread.status === "refreshing")
    return (
      <SpaceTaskThreadPanel
        space={space}
        spaceName={spaceName}
        asks={[]}
        spaceSpeaker={spaceSpeaker}
        senderColor={senderColor}
        root={
          notAttempted ||
          (hideOpeningBrief && thread.value.turns?.[0]?.fromPerson !== true)
            ? { ...thread.value, turns: thread.value.turns?.slice(1) }
            : thread.value
        }
        width={width}
        onOpenAttachment={(attachment, gallery, thumbnail, context) =>
          onOpenAttachment(attachment, gallery, thumbnail, {
            ...context,
            thread:
              context?.thread?.kind === "task"
                ? { ...context.thread, routine: true }
                : context?.thread,
          })
        }
        onClose={onClose}
        onBack={onBack}
        backLabel={backLabel}
        placeholder={placeholder}
        quoted={quoted}
        onDismissQuote={onDismissQuote}
        emptyState={emptyState}
        autoFocus={autoFocus}
        details={
          record === undefined ? undefined : (
            <Stack gap="normal">
              {!notAttempted || about.description === undefined ? null : (
                <Text size="label" tone="muted">
                  {about.description}
                </Text>
              )}
              <SpaceRoutineFacts routine={record} appName={about.appName} />
            </Stack>
          )
        }
        {...(onOpenChild === undefined
          ? {}
          : {
              onOpenChild: (taskId: string) => {
                const opened = thread.value.tasks?.find(
                  (task) => task.id === taskId,
                )
                onOpenChild({
                  id: taskId,
                  title:
                    opened === undefined
                      ? "Task"
                      : (opened.title ?? `Task ${opened.shortId}`),
                })
              },
            })}
        settleable={false}
      />
    )
  return (
    <SettingsPanelSurface label="Task thread" width={width}>
      <SpaceThreadPane
        label={title}
        leading={
          onBack === undefined ? undefined : (
            <IconButton
              icon="back"
              label={backLabel}
              round
              material
              onPress={onBack}
            />
          )
        }
        actions={
          <IconButton
            icon="close"
            label="Close"
            round
            material
            onPress={onClose}
          />
        }
        header={<TitleTrigger label={title} showAvatar={false} />}
        composer={thread.status === "failed" ? null : <ComposerSkeleton />}
      >
        {thread.status === "failed" ? (
          <EmptyState
            icon="clock"
            title={noun === "task" ? "Task unavailable" : "Routine unavailable"}
            description={
              noun === "task"
                ? "This task could not be loaded."
                : "This routine's latest run could not be loaded."
            }
          />
        ) : (
          <RootRowsLoading label={`Loading ${noun}`} />
        )}
      </SpaceThreadPane>
    </SettingsPanelSurface>
  )
}

type SpaceThreadWaitOpens = NonNullable<SpaceThreadWaitRow["opens"]>

type WaitTriggerRemoval = (triggerKey: string) => {
  readonly pending: boolean
  readonly failure: string | undefined
  readonly execute: () => void
}

const taskWaitsOf = (
  rows: ReadonlyArray<SpaceThreadWaitRow>,
  openWait?: (opens: SpaceThreadWaitOpens) => (() => void) | undefined,
  removal?: WaitTriggerRemoval,
): ReadonlyArray<TaskWait> =>
  rows.map((row) => {
    const removing =
      row.trigger === undefined ? undefined : removal?.(row.trigger.key)
    const wait: Types.Mutable<TaskWait> = {
      id: row.id,
      title: row.title,
    }
    const state = removing?.failure ?? row.state
    if (state !== undefined) wait.state = state
    if (row.status !== undefined) wait.status = row.status
    if (row.icon !== undefined) wait.icon = row.icon
    const onOpen = row.opens === undefined ? undefined : openWait?.(row.opens)
    if (onOpen !== undefined) wait.onOpen = onOpen
    if (removing !== undefined && row.trigger !== undefined)
      wait.remove = {
        label: row.trigger.stopLabel,
        pending: removing.pending,
        onPress: removing.execute,
      }
    return wait
  })

const useWaitTriggerRemoval = ({
  space,
  task,
  triggerKeys,
}: {
  readonly space: OuterSpaceThreadSurfaceInput["space"]
  readonly task: string
  readonly triggerKeys: ReadonlyArray<string>
}): WaitTriggerRemoval => {
  const remove = useAction(SpaceThreadTaskEndWaitAction)
  const [sent, setSent] = useState<{
    readonly triggerKey: string
    readonly from: unknown
  }>()
  const outcome =
    sent === undefined || remove.state.latest === sent.from
      ? undefined
      : remove.state.latest
  const inFlight =
    remove.state.active.length > 0 || remove.state.queued.length > 0
  const awaitingGone =
    sent !== undefined &&
    outcome?._tag === "succeeded" &&
    triggerKeys.includes(sent.triggerKey)
  return (triggerKey) => {
    const mine = sent?.triggerKey === triggerKey
    return {
      pending: mine && (inFlight || awaitingGone),
      failure:
        mine && outcome?._tag === "expected-failure"
          ? outcome.presentation.label
          : undefined,
      execute: () => {
        setSent({ triggerKey, from: remove.state.latest })
        remove.execute({ version: 1, space, task, triggerKey })
      },
    }
  }
}

const SpaceTaskThreadTranscriptList = memo(
  function SpaceTaskThreadTranscriptList({
    label,
    space,
    rows,
    askRuns,
    latestReceipt,
    taskMessageIds,
    turnWriters,
    askedFor,
    reactableIds,
    reactionTask,
    senderColor,
    onOpenAttachment,
    onOpenReply,
  }: {
    readonly label: string
    readonly space: OuterSpaceThreadSurfaceInput["space"]
    readonly rows: ReadonlyArray<{
      readonly message: SpaceThreadMessage
      readonly error?: string
    }>
    readonly askRuns: ReturnType<typeof spaceThreadAskRuns>
    readonly latestReceipt:
      | { readonly index: number; readonly receipt: SpaceThreadMessageReceipt }
      | undefined
    readonly taskMessageIds: ReadonlySet<string>
    readonly turnWriters: ReadonlyMap<string, string | undefined>
    readonly askedFor: string
    readonly reactableIds: ReadonlySet<string>
    readonly reactionTask: string
    readonly senderColor?: string
    readonly onOpenAttachment: SpaceAttachmentOpenHandler
    readonly onOpenReply?: (
      message: SpaceThreadMessage,
      target?: SpaceThreadMessageTarget,
    ) => void
  }) {
    const transcriptRows = rows.flatMap(
      ({ message, error }, index): ReadonlyArray<TranscriptRowSpec> => {
        const spacing = spaceThreadMessageSpacing(
          message,
          rows[index - 1]?.message,
        )
        const run = askRunHolding(askRuns, index)
        if (run !== undefined) {
          if (index !== run.start) return []
          const held = rows.slice(run.start, run.end + 1)
          const members = held.map((row) => row.message)
          const after = rows[run.end + 1]?.message
          return [
            {
              rowId: spaceThreadMessageKey(message),
              messageIds: members.map((member) => member.id).join(" "),
              searchText: members.map(spaceThreadSearchText).join("\n"),
              estimatedHeight: members.reduce(
                (height, member) =>
                  height +
                  estimateSpaceThreadRowHeight(member, spacing, false, false),
                0,
              ),
              inputs: [
                ...members,
                ...held.map((row) => row.error),
                ...members.map((member) => reactableIds.has(member.id)),
                spacing,
                after,
                space,
                askedFor,
                reactionTask,
                senderColor,
                onOpenAttachment,
                onOpenReply,
              ],
              render: () => (
                <SpaceThreadAskRunView
                  messages={members}
                  renderMessage={(member, memberOffset) => (
                    <SpaceThreadMessageView
                      space={space}
                      message={member}
                      spacing={spacing}
                      endsRun={spaceThreadMessageEndsRun(member, after)}
                      outgoingColor={senderColor}
                      reactionColor={senderColor}
                      onOpenAttachment={onOpenAttachment}
                      onOpenReply={onOpenReply}
                      reactionsSupported={reactableIds.has(member.id)}
                      reactionTask={reactionTask}
                      askedFor={askedFor}
                      deferBody={false}
                      eagerVisible
                      error={held[memberOffset]?.error}
                    />
                  )}
                />
              ),
            },
          ]
        }
        if (taskMessageIds.has(message.id)) {
          const author = turnWriters.get(message.id) ?? askedFor
          const openContext = {
            fromSelf: message.sender.isSelf === true,
            sentAt: message.sentAt,
          }
          return [
            {
              rowId: message.id,
              messageIds: message.id,
              searchText: spaceThreadSearchText(message),
              estimatedHeight: estimateSpaceThreadRowHeight(
                message,
                spacing,
                false,
                false,
              ),
              inputs: [message, spacing, author, senderColor, onOpenAttachment],
              render: () => (
                <TaskBrief
                  author={author}
                  spacing={spacing}
                  attachments={
                    message.attachments.length === 0 &&
                    (message.links ?? []).length === 0 ? undefined : (
                      <>
                        {message.attachments.some(
                          (attachment) => attachment.fileKind !== "artifact",
                        ) ? (
                          <MessageAttachments
                            attachments={message.attachments.filter(
                              (attachment) =>
                                attachment.fileKind !== "artifact",
                            )}
                            onOpen={(attachment, gallery, thumbnail) =>
                              onOpenAttachment(
                                attachment,
                                gallery,
                                thumbnail,
                                openContext,
                              )
                            }
                            accentColor={senderColor}
                          />
                        ) : null}
                        <SpaceThreadArtifactCards
                          attachments={message.attachments.filter(
                            (attachment) => attachment.fileKind === "artifact",
                          )}
                          onOpen={(attachment, gallery, thumbnail) =>
                            onOpenAttachment(
                              attachment,
                              gallery,
                              thumbnail,
                              openContext,
                            )
                          }
                        />
                        {message.links === undefined ||
                        message.links.length === 0 ? null : (
                          <SpaceThreadLinkCards
                            links={message.links}
                            messageTaskId={message.taskId ?? reactionTask}
                          />
                        )}
                      </>
                    )
                  }
                >
                  {message.body}
                </TaskBrief>
              ),
            },
          ]
        }
        const after = rows[index + 1]?.message
        const endsRun = spaceThreadMessageEndsRun(message, after)
        const receipt =
          index === latestReceipt?.index ? latestReceipt.receipt : undefined
        const reactable = reactableIds.has(message.id)
        return [
          {
            rowId: spaceThreadMessageKey(message),
            messageIds: message.id,
            searchText: spaceThreadSearchText(message),
            estimatedHeight: estimateSpaceThreadRowHeight(
              message,
              spacing,
              endsRun,
              false,
            ),
            inputs: [
              message,
              error,
              spacing,
              endsRun,
              after,
              receipt,
              reactable,
              space,
              askedFor,
              reactionTask,
              senderColor,
              onOpenAttachment,
              onOpenReply,
            ],
            render: () => {
              const noteAuthor = message.forwardedNote?.author ?? askedFor
              return (
                <>
                  <SpaceThreadMessageView
                    space={space}
                    message={message}
                    spacing={spacing}
                    endsRun={endsRun}
                    forwardContinues={spaceThreadForwardContinues(
                      message,
                      after,
                    )}
                    receipt={receipt}
                    outgoingColor={senderColor}
                    reactionColor={senderColor}
                    onOpenAttachment={onOpenAttachment}
                    onOpenReply={onOpenReply}
                    reactionsSupported={reactable}
                    reactionTask={reactionTask}
                    askedFor={askedFor}
                    deferBody={false}
                    eagerVisible
                    error={error}
                  />
                  {message.forwardedNote === undefined ? null : (
                    <TaskBrief
                      author={noteAuthor}
                      label={`Note from ${noteAuthor}`}
                      spacing={4}
                    >
                      {message.forwardedNote.text}
                    </TaskBrief>
                  )}
                </>
              )
            },
          },
        ]
      },
    )
    return <WindowedTranscript label={label} rows={transcriptRows} />
  },
)

const SpaceTaskThreadPanel = ({
  space,
  spaceName,
  asks,
  spaceSpeaker,
  senderColor,
  root,
  width,
  onOpenAttachment,
  onClose,
  onBack,
  backLabel = "Back to tasks",
  settleable = true,
  onOpenChild,
  openWait,
  details,
  placeholder,
  quoted,
  onDismissQuote,
  emptyState,
  autoFocus,
}: {
  readonly space: OuterSpaceThreadSurfaceInput["space"]
  readonly spaceName: string
  readonly asks: ReadonlyArray<SpaceThreadMessage>
  readonly spaceSpeaker: SpaceThreadMessage["sender"]
  readonly senderColor?: string
  readonly root: SpaceThreadRoot
  readonly width: number
  readonly onOpenAttachment: SpaceAttachmentOpenHandler
  readonly onClose: () => void
  readonly onBack?: () => void
  readonly backLabel?: string
  readonly settleable?: boolean
  readonly onOpenChild?: (taskId: string) => void
  readonly openWait?: (opens: SpaceThreadWaitOpens) => (() => void) | undefined
  readonly details?: ReactNode
  readonly placeholder?: string
  readonly quoted?: SpaceDocumentQuote
  readonly onDismissQuote?: () => void
  readonly emptyState?: ReactNode
  readonly autoFocus?: boolean
}) => {
  const view = useViewState(
    OuterSpaceThreadViewState,
    selectView,
    sameApartFromDraft,
  )
  const send = useAction(SpaceThreadSendAction)
  const {
    mentions,
    loading: mentionsLoading,
    answered: mentionsQuery,
    onQuery: onMentionQuery,
  } = useContext(SpaceMentionsContext)
  const [attachments, setAttachments] = useState<
    ReadonlyArray<SpaceThreadAttachment>
  >([])
  const [followSignal, setFollowSignal] = useState(0)
  const [replyingTo, setReplyingTo] = useState<{
    readonly message: SpaceThreadMessage
    readonly target?: SpaceThreadMessageTarget
  }>()
  const [selectionQuotes, setSelectionQuotes] = useState<
    ReadonlyArray<SpaceSelectionQuote>
  >([])
  const taskTitles = useContext(SpaceTaskTitlesContext)
  const referenceNames = useContext(SpaceReferenceNamesContext)
  const title = root.title ?? `Task ${root.shortId}`
  const threadTasks = root.thread?.tasks ?? [root.id]
  const status = root.thread?.status ?? root.status
  const resolved = root.thread?.resolved ?? spaceThreadTaskFinished(root.status)
  const running = (status ?? "running") === "running"
  const newestInThread = (threadTasks.at(-1) ?? root.id) === root.id
  const statusLine = newestInThread ? root.statusLine : root.thread?.statusLine
  const awayHeadline = newestInThread
    ? root.awayHeadline
    : root.thread?.awayHeadline
  const awayReadiness = newestInThread
    ? root.awayReadiness
    : root.thread?.awayReadiness
  const waits = resolved ? [] : (root.waits ?? [])
  const waitLabel = spaceThreadWaitLabel(waits)
  const endsTask = {
    space,
    task: threadTasks.at(-1) ?? root.id,
    resolved,
  }
  const settle = useTaskEnd(SpaceThreadTaskSettleAction, endsTask)
  const cancel = useTaskEnd(SpaceThreadTaskCancelAction, endsTask)
  const removeWaitTrigger = useWaitTriggerRemoval({
    space,
    task: root.id,
    triggerKeys: waits.flatMap((wait) =>
      (wait.kind === "event" || wait.kind === "time") &&
      wait.triggerKey !== undefined
        ? [wait.triggerKey]
        : [],
    ),
  })
  const rootRef = useRef(root)
  rootRef.current = root
  const openTaskAttachment = useCallback<SpaceAttachmentOpenHandler>(
    (attachment, gallery, thumbnail, context) =>
      onOpenAttachment(attachment, gallery, thumbnail, {
        ...context,
        thread: {
          kind: "task",
          root: rootRef.current,
          space,
          spaceName,
          spaceSpeaker,
        },
      }),
    [onOpenAttachment, space, spaceName, spaceSpeaker],
  )
  const parentBrowserOpen = useContext(SpaceBrowserOpenContext)
  const taskBrowserOpen = useMemo<
    SpaceBrowserOpenContextValue | undefined
  >(() => {
    if (parentBrowserOpen === undefined) return undefined
    const scopeHandler =
      (handler: SpaceBrowserOpenHandler): SpaceBrowserOpenHandler =>
      (target, origin, onOpenExternal, context) =>
        handler(target, origin, onOpenExternal, {
          ...context,
          thread: {
            kind: "task",
            root: rootRef.current,
            space,
            spaceName,
            spaceSpeaker,
          },
        })
    return {
      openPort: scopeHandler(parentBrowserOpen.openPort),
      openWeb:
        parentBrowserOpen.openWeb === undefined
          ? undefined
          : scopeHandler(parentBrowserOpen.openWeb),
    }
  }, [parentBrowserOpen, space, spaceName, spaceSpeaker])
  const parentFolderOpen = useContext(SpaceFolderOpenContext)
  const taskFolderOpen = useMemo<
    SpaceFolderOpenContextValue | undefined
  >(() => {
    if (parentFolderOpen === undefined) return undefined
    return {
      hasFolder: parentFolderOpen.hasFolder,
      openFolder: (target, context) =>
        parentFolderOpen.openFolder(target, {
          ...context,
          thread: {
            kind: "task",
            root: rootRef.current,
            space,
            spaceName,
            spaceSpeaker,
          },
        }),
    }
  }, [parentFolderOpen, space, spaceName, spaceSpeaker])
  const taskMessageIds = useMemo(
    () =>
      new Set(
        (root.turns ?? [])
          .filter((turn) => !turn.fromPerson)
          .map((turn) => turn.id),
      ),
    [root.turns],
  )
  const turnWriters = useMemo(
    () =>
      new Map(
        (root.turns ?? []).map((turn) => [turn.id, turn.writer] as const),
      ),
    [root.turns],
  )
  const messages = useMemo(
    () =>
      projectSpaceThreadTaskThread({
        space,
        spaceName,
        spaceSpeaker,
        root,
        asks,
      }),
    [asks, root, space, spaceName, spaceSpeaker],
  )
  useOutboxResend({
    key: `${space}:${root.id}`,
    owns: (entry) =>
      entry.space === space &&
      entry.task !== undefined &&
      threadTasks.includes(entry.task),
    resend: (entry, now) =>
      send.execute(outboxResendInput(entry, sentByThisClient(messages), now)),
  })
  const threadTaskSet = useMemo(() => new Set(threadTasks), [threadTasks])
  const threadOptimisticSends = useMemo(
    () =>
      (view.state.optimisticSends ?? []).filter(
        (sent) =>
          sent.space === space &&
          sent.task !== undefined &&
          threadTaskSet.has(sent.task),
      ),
    [space, threadTaskSet, view.state.optimisticSends],
  )
  useReconcileOptimisticSends({
    space,
    messages,
    optimisticSends: threadOptimisticSends,
    dispatch: view.dispatch,
  })
  const rows = useMemo(
    () =>
      spaceThreadQuestionsAfterTheirMessages(
        projectSpaceThreadSendFailures(
          projectSpaceThreadOptimisticSends(
            messages,
            threadOptimisticSends.map((sent) => sent.message),
          ),
          (view.state.failedSends ?? []).filter(
            (sent) =>
              sent.space === space &&
              sent.task !== undefined &&
              threadTaskSet.has(sent.task),
          ),
        ),
      ),
    [
      messages,
      space,
      threadOptimisticSends,
      threadTaskSet,
      view.state.failedSends,
    ],
  )
  const latestReceipt = useMemo(
    () =>
      spaceThreadLatestReceipt({
        rows,
        notAnswers: taskMessageIds,
        responding: running,
        now: Date.now(),
      }),
    [rows, running, taskMessageIds],
  )
  const askRuns = useMemo(
    () => spaceThreadAskRuns(rows.map((row) => row.message)),
    [rows],
  )
  const lastSpoken = useMemo(
    () =>
      spaceThreadLastSpokenMessage(
        messages.filter((message) => !taskMessageIds.has(message.id)),
      ),
    [messages, taskMessageIds],
  )
  const responding =
    running &&
    root.attemptWaiting === undefined &&
    awayHeadline === undefined &&
    lastSpoken?.sender.isSelf === true
  const addAttachments = (files: ReadonlyArray<File>) =>
    addSizedAttachments(files, (added) =>
      setAttachments((current) => [...current, ...added]),
    )
  const composerLabel = `Message ${title}`
  const focusComposer = useCallback(
    () =>
      document
        .querySelector<HTMLTextAreaElement>(
          `textarea[aria-label="${CSS.escape(composerLabel)}"]`,
        )
        ?.focus({ preventScroll: true }),
    [composerLabel],
  )
  const replyTo = useCallback(
    (message: SpaceThreadMessage, target?: SpaceThreadMessageTarget) => {
      setReplyingTo({ message, target })
      focusComposer()
    },
    [focusComposer],
  )
  const openReply = resolved ? undefined : replyTo
  const reactableIds = useMemo(
    () =>
      new Set(
        [...(root.turns ?? []), ...(root.messages ?? [])].map(
          (said) => said.id,
        ),
      ),
    [root.messages, root.turns],
  )
  const quoteSelection = (quote: {
    readonly messageId: string
    readonly text: string
  }) => {
    const message = messages.find(
      (candidate) => candidate.id === quote.messageId,
    )
    setSelectionQuotes([
      ...selectionQuotes.filter((held) => held.text !== quote.text),
      {
        id: crypto.randomUUID(),
        messageId: quote.messageId,
        sender: message?.sender.name ?? title,
        text: quote.text,
      },
    ])
    focusComposer()
  }
  const panel = (
    <SettingsPanelSurface label="Task thread" width={width}>
      <SpaceThreadPane
        label={title}
        typingLabel={responding ? `${title} is responding` : undefined}
        onQuoteSelection={quoteSelection}
        leading={
          onBack === undefined ? undefined : (
            <IconButton
              icon="back"
              label={backLabel}
              round
              material
              onPress={onBack}
            />
          )
        }
        actions={
          settleable ? (
            <SpaceHeaderPill
              buttons={[
                ...(status === "canceled"
                  ? [
                      {
                        icon: "stop-circle-filled" as const,
                        label: "Canceled",
                        selected: { color: senderColor },
                        onPress: cancel.execute,
                      },
                    ]
                  : resolved
                    ? [
                        {
                          icon: "check-circle-filled" as const,
                          label: "Settled",
                          selected: { color: senderColor },
                          onPress: settle.execute,
                        },
                      ]
                    : [
                        {
                          icon: "check-circle" as const,
                          label: "Settle task",
                          pending: settle.pending,
                          onPress: settle.execute,
                        },
                        ...(spaceThreadTaskFinished(status) && !cancel.pending
                          ? []
                          : [
                              {
                                icon: "stop-circle" as const,
                                label: "Cancel task",
                                pending: cancel.pending,
                                onPress: cancel.execute,
                                confirm: {
                                  title: "Cancel this task?",
                                  detail:
                                    "Outer asks the computer running this Task to stop. If it’s offline, cancellation waits for it to reconnect. The conversation and history stay.",
                                  action: "Cancel task",
                                  dismiss: "Keep running",
                                },
                              },
                            ]),
                      ]),
                { icon: "close", label: "Close", onPress: onClose },
              ]}
            />
          ) : (
            <IconButton
              icon="close"
              label="Close"
              round
              material
              onPress={onClose}
            />
          )
        }
        header={
          <TitleTrigger
            label={title}
            showAvatar={false}
            status={
              awayHeadline !== undefined && !resolved
                ? awayHeadline
                : (waitLabel ??
                  (!running
                    ? spaceThreadTaskStatusLabel(status)
                    : root.attemptWaiting !== undefined
                      ? spaceThreadAttemptWaitingLabel(root.attemptWaiting)
                      : (statusLine ?? "is working")))
            }
            waits={
              waits.length === 0
                ? undefined
                : {
                    heading: "Waiting on",
                    items: taskWaitsOf(
                      spaceThreadWaitRows(waits),
                      openWait,
                      removeWaitTrigger,
                    ),
                  }
            }
            statusBusy={
              awayHeadline !== undefined &&
              !resolved &&
              computerReadinessTransitional(awayReadiness)
            }
            menu={{
              label: "Task actions",
              items: [
                {
                  id: "copy-name",
                  label: "Copy task name",
                  icon: "copy",
                  onPress: () => copyText(title),
                },
              ],
            }}
          />
        }
        followSignal={followSignal}
        composerAccessory={
          onOpenChild === undefined && details === undefined ? undefined : (
            <SpaceComposerPills>
              {onOpenChild === undefined ? null : (
                <SpaceChildTasksButton
                  parent={title}
                  tasks={(root.tasks ?? []).map((task) => ({
                    id: task.id,
                    title: task.title ?? `Task ${task.shortId}`,
                    status: task.status ?? "running",
                    statusLabel: spaceThreadTaskStatusLabel(task.status),
                  }))}
                  onSelect={(task) => onOpenChild(task.id)}
                />
              )}
              {details === undefined ? null : (
                <SpaceTaskDetailsButton parent={title}>
                  {details}
                </SpaceTaskDetailsButton>
              )}
            </SpaceComposerPills>
          )
        }
        onFilesDrop={addAttachments}
        composer={
          <SpaceTaskComposer
            space={space}
            label={composerLabel}
            autoFocus={autoFocus}
            placeholder={
              placeholder ??
              (resolved ? "Send a message to reopen this thread" : "Steer task")
            }
            senderColor={senderColor}
            mentions={mentions}
            mentionsLoading={mentionsLoading}
            mentionsQuery={mentionsQuery}
            onMentionQuery={onMentionQuery}
            onSubmit={(typed) => {
              const body = formatSelectionQuotes(
                selectionQuotes,
                formatDocumentQuote(quoted, typed),
              )
              if (body.length === 0 && attachments.length === 0) return
              const reply = resolved ? undefined : replyingTo
              setFollowSignal((signal) => signal + 1)
              send.execute({
                version: 1,
                space,
                task: resolved ? root.id : (threadTasks.at(-1) ?? root.id),
                body,
                attachments,
                reconciledMessageIds: messages.flatMap((message) =>
                  message.sender.isSelf && message.clientMessageId
                    ? [message.clientMessageId]
                    : [],
                ),
                ...(resolved
                  ? { reopen: `reopen:${root.id}:${threadTasks.length}` }
                  : {}),
                replyTo:
                  reply === undefined
                    ? undefined
                    : {
                        messageId: reply.message.id,
                        senderName: reply.message.sender.name,
                        sentAt: reply.message.sentAt,
                        target: reply.target,
                        excerpt: spaceThreadMessageExcerpt(
                          reply.message,
                          reply.target,
                        ),
                      },
              })
              if (quoted !== undefined) onDismissQuote?.()
              setReplyingTo(undefined)
              setSelectionQuotes([])
              setAttachments([])
            }}
            onAttach={() => pickAttachmentFiles(addAttachments)}
            hasAttachments={
              attachments.length > 0 ||
              quoted !== undefined ||
              selectionQuotes.length > 0
            }
            error={cancel.failure ?? settle.failure}
            clearOnSubmit
            attachments={
              quoted === undefined &&
              (replyingTo === undefined || resolved) &&
              selectionQuotes.length === 0 &&
              attachments.length === 0 ? undefined : (
                <>
                  {selectionQuotes.length === 0 ? null : (
                    <QuoteChips
                      items={selectionQuoteItems(selectionQuotes)}
                      onRemove={(id) =>
                        setSelectionQuotes((current) =>
                          current.filter((held) => held.id !== id),
                        )
                      }
                      onClear={(ids) => {
                        const dropped = new Set(ids)
                        setSelectionQuotes((current) =>
                          current.filter((held) => !dropped.has(held.id)),
                        )
                      }}
                    />
                  )}
                  {replyingTo === undefined || resolved ? null : (
                    <ReplyPreview
                      sender={replyingTo.message.sender.name}
                      timestamp={formatTime(replyingTo.message.sentAt)}
                      onDismiss={() => setReplyingTo(undefined)}
                    >
                      {citationPlainText(
                        spaceThreadMessageExcerpt(
                          replyingTo.message,
                          replyingTo.target,
                        ),
                        taskTitles,
                        referenceNames,
                        replyingTo.message.spaceLinks,
                      )}
                    </ReplyPreview>
                  )}
                  {quoted === undefined ? null : (
                    <ReplyPreview
                      kind="quote"
                      sender={quoted.title}
                      timestamp="document"
                      onDismiss={onDismissQuote}
                    >
                      {quoted.excerpt}
                    </ReplyPreview>
                  )}
                  {attachments.length === 0 ? null : (
                    <AttachmentTray
                      attachments={attachments}
                      onRemove={(id) =>
                        setAttachments((current) =>
                          current.filter((attachment) => attachment.id !== id),
                        )
                      }
                      onOpen={noop}
                    />
                  )}
                </>
              )
            }
          />
        }
      >
        {rows.length === 0 && emptyState !== undefined ? (
          emptyState
        ) : (
          <SpaceTaskThreadTranscriptList
            label={`${title} thread`}
            space={space}
            rows={rows}
            askRuns={askRuns}
            latestReceipt={latestReceipt}
            taskMessageIds={taskMessageIds}
            turnWriters={turnWriters}
            askedFor={spaceSpeaker.name}
            reactableIds={reactableIds}
            reactionTask={root.id}
            senderColor={senderColor}
            onOpenAttachment={openTaskAttachment}
            onOpenReply={openReply}
          />
        )}
      </SpaceThreadPane>
    </SettingsPanelSurface>
  )
  return (
    <SpaceMessageRevealContext value={undefined}>
      <SpaceBrowserOpenContext value={taskBrowserOpen}>
        <SpaceFolderOpenContext value={taskFolderOpen}>
          {panel}
        </SpaceFolderOpenContext>
      </SpaceBrowserOpenContext>
    </SpaceMessageRevealContext>
  )
}

const DocumentPreviewTaskOverlay = ({
  space,
  spaceName,
  spaceSpeaker,
  senderColor,
  asks,
  root,
  routine,
  content,
  meta,
  defaultThreadOpen,
  origin,
  onOpenAttachment,
  onClose,
}: {
  readonly space: OuterSpaceThreadSurfaceInput["space"]
  readonly spaceName: string
  readonly spaceSpeaker: SpaceThreadMessage["sender"]
  readonly senderColor?: string
  readonly asks: ReadonlyArray<SpaceThreadMessage>
  readonly root: SpaceThreadRoot
  readonly routine?: boolean
  readonly content: PreviewModalContent
  readonly meta?: string
  readonly defaultThreadOpen?: boolean
  readonly origin?: HTMLElement
  readonly onOpenAttachment: SpaceAttachmentOpenHandler
  readonly onClose: () => void
}) => {
  const view = useViewState(
    OuterSpaceThreadViewState,
    selectView,
    sameApartFromDraft,
  )
  const send = useAction(SpaceThreadSendAction)
  const {
    mentions,
    loading: mentionsLoading,
    answered: mentionsQuery,
    onQuery: onMentionQuery,
  } = useContext(SpaceMentionsContext)
  const [attachments, setAttachments] = useState<
    ReadonlyArray<SpaceThreadAttachment>
  >([])
  const [selectionQuotes, setSelectionQuotes] = useState<
    ReadonlyArray<SpaceSelectionQuote>
  >([])
  const title = root.title ?? `Task ${root.shortId}`
  const threadTasks = root.thread?.tasks ?? [root.id]
  const status = root.thread?.status ?? root.status
  const resolved = root.thread?.resolved ?? spaceThreadTaskFinished(root.status)
  const running = (status ?? "running") === "running"
  const openTaskAttachment = useCallback<SpaceAttachmentOpenHandler>(
    (nextAttachment, nextGallery, nextThumbnail, context) =>
      onOpenAttachment(nextAttachment, nextGallery, nextThumbnail, {
        ...context,
        thread: {
          kind: "task",
          root,
          space,
          spaceName,
          spaceSpeaker,
          ...(routine === true ? { routine: true } : {}),
        },
      }),
    [onOpenAttachment, root, routine, space, spaceName, spaceSpeaker],
  )
  const parentBrowserOpen = useContext(SpaceBrowserOpenContext)
  const taskBrowserOpen = useMemo<
    SpaceBrowserOpenContextValue | undefined
  >(() => {
    if (parentBrowserOpen === undefined) return undefined
    const scopeHandler =
      (handler: SpaceBrowserOpenHandler): SpaceBrowserOpenHandler =>
      (target, nextOrigin, onOpenExternal, context) =>
        handler(target, nextOrigin, onOpenExternal, {
          ...context,
          thread: {
            kind: "task",
            root,
            space,
            spaceName,
            spaceSpeaker,
            ...(routine === true ? { routine: true } : {}),
          },
        })
    return {
      openPort: scopeHandler(parentBrowserOpen.openPort),
      openWeb:
        parentBrowserOpen.openWeb === undefined
          ? undefined
          : scopeHandler(parentBrowserOpen.openWeb),
    }
  }, [parentBrowserOpen, root, routine, space, spaceName, spaceSpeaker])
  const parentFolderOpen = useContext(SpaceFolderOpenContext)
  const taskFolderOpen = useMemo<
    SpaceFolderOpenContextValue | undefined
  >(() => {
    if (parentFolderOpen === undefined) return undefined
    return {
      hasFolder: parentFolderOpen.hasFolder,
      openFolder: (target, context) =>
        parentFolderOpen.openFolder(target, {
          ...context,
          thread: {
            kind: "task",
            root,
            space,
            spaceName,
            spaceSpeaker,
            ...(routine === true ? { routine: true } : {}),
          },
        }),
    }
  }, [parentFolderOpen, root, routine, space, spaceName, spaceSpeaker])
  const taskMessageIds = new Set(
    (root.turns ?? [])
      .filter((turn) => !turn.fromPerson)
      .map((turn) => turn.id),
  )
  const turnWriters = new Map(
    (root.turns ?? []).map((turn) => [turn.id, turn.writer] as const),
  )
  const messages = projectSpaceThreadTaskThread({
    space,
    spaceName,
    spaceSpeaker,
    root,
    asks,
  })
  const inThread = (sent: { readonly space: string; readonly task?: string }) =>
    sent.space === space &&
    sent.task !== undefined &&
    threadTasks.includes(sent.task)
  const threadOptimisticSends = (view.state.optimisticSends ?? []).filter(
    inThread,
  )
  useReconcileOptimisticSends({
    space,
    messages,
    optimisticSends: threadOptimisticSends,
    dispatch: view.dispatch,
  })
  const rows = spaceThreadQuestionsAfterTheirMessages(
    projectSpaceThreadSendFailures(
      projectSpaceThreadOptimisticSends(
        messages,
        threadOptimisticSends.map((sent) => sent.message),
      ),
      (view.state.failedSends ?? []).filter(inThread),
    ),
  )
  const latestReceipt = spaceThreadLatestReceipt({
    rows,
    notAnswers: taskMessageIds,
    responding: running,
    now: Date.now(),
  })
  const askRuns = spaceThreadAskRuns(rows.map((row) => row.message))
  const reactableIds = new Set(
    messages
      .filter((message) => !taskMessageIds.has(message.id))
      .map((message) => message.id),
  )
  const addAttachments = (files: ReadonlyArray<File>) =>
    addSizedAttachments(files, (added) =>
      setAttachments((current) => [...current, ...added]),
    )

  const thread: DocumentPreviewThread = {
    title,
    content: (
      <SpaceBrowserOpenContext value={taskBrowserOpen}>
        <SpaceFolderOpenContext value={taskFolderOpen}>
          <SpaceTaskThreadTranscriptList
            label={`${title} thread`}
            space={space}
            rows={rows}
            askRuns={askRuns}
            latestReceipt={latestReceipt}
            taskMessageIds={taskMessageIds}
            turnWriters={turnWriters}
            askedFor={spaceSpeaker.name}
            reactableIds={reactableIds}
            reactionTask={root.id}
            senderColor={senderColor}
            onOpenAttachment={openTaskAttachment}
          />
        </SpaceFolderOpenContext>
      </SpaceBrowserOpenContext>
    ),
    composer: (
      <SpaceTaskComposer
        space={space}
        label={`Message ${title}`}
        placeholder={
          resolved
            ? "Send a message to reopen this thread"
            : "Steer this thread…"
        }
        senderColor={senderColor}
        mentions={mentions}
        mentionsLoading={mentionsLoading}
        mentionsQuery={mentionsQuery}
        onMentionQuery={onMentionQuery}
        onSubmit={(typed) => {
          const body = formatSelectionQuotes(selectionQuotes, typed)
          if (body.length === 0 && attachments.length === 0) return
          send.execute({
            version: 1,
            space,
            task: resolved ? root.id : (threadTasks.at(-1) ?? root.id),
            body,
            attachments,
            reconciledMessageIds: messages.flatMap((message) =>
              message.sender.isSelf && message.clientMessageId
                ? [message.clientMessageId]
                : [],
            ),
            ...(resolved
              ? { reopen: `reopen:${root.id}:${threadTasks.length}` }
              : {}),
          })
          setSelectionQuotes([])
          setAttachments([])
        }}
        onAttach={() => pickAttachmentFiles(addAttachments)}
        hasAttachments={attachments.length > 0 || selectionQuotes.length > 0}
        clearOnSubmit
        attachments={
          selectionQuotes.length === 0 &&
          attachments.length === 0 ? undefined : (
            <>
              {selectionQuotes.length === 0 ? null : (
                <QuoteChips
                  items={selectionQuoteItems(selectionQuotes)}
                  onRemove={(id) =>
                    setSelectionQuotes((current) =>
                      current.filter((held) => held.id !== id),
                    )
                  }
                  onClear={(ids) => {
                    const dropped = new Set(ids)
                    setSelectionQuotes((current) =>
                      current.filter((held) => !dropped.has(held.id)),
                    )
                  }}
                />
              )}
              {attachments.length === 0 ? null : (
                <AttachmentTray
                  attachments={attachments}
                  onRemove={(id) =>
                    setAttachments((current) => {
                      for (const item of current) {
                        if (item.id === id) forgetAttachmentBlobs(item)
                      }
                      return current.filter((item) => item.id !== id)
                    })
                  }
                  onOpen={(id, thumbnail) => {
                    const found = attachments.find((item) => item.id === id)
                    if (found !== undefined)
                      openTaskAttachment(found, undefined, thumbnail, {
                        fromSelf: true,
                      })
                  }}
                />
              )}
            </>
          )
        }
      />
    ),
  }

  if (content.kind === "browser") {
    return (
      <BrowserPreviewHost
        target={content.target}
        thread={thread}
        defaultThreadOpen={defaultThreadOpen}
        origin={origin}
        onOpenExternal={content.onOpenExternal}
        onAttachScreenshot={(attachment) =>
          setAttachments((current) => [...current, attachment])
        }
        onAddElementComment={(entry) =>
          setSelectionQuotes((current) => [
            ...current,
            {
              id: entry.id,
              messageId: entry.id,
              text: entry.comment,
              sender: entry.label,
              kind: "comment",
              groupTitle: content.target.title,
            },
          ])
        }
        onClose={onClose}
      />
    )
  }

  return content.attachment.fileKind === "artifact" ? (
    <ArtifactViewerHost
      attachment={content.attachment}
      meta={meta}
      thread={thread}
      defaultThreadOpen={defaultThreadOpen}
      origin={origin}
      onClose={onClose}
    />
  ) : (
    <DocumentPreviewHost
      attachment={content.attachment}
      gallery={content.gallery}
      meta={meta}
      thread={thread}
      defaultThreadOpen={defaultThreadOpen}
      origin={origin}
      onClose={onClose}
      onComment={(comment) =>
        setSelectionQuotes((current) => [
          ...current,
          {
            id: comment.id,
            messageId: comment.id,
            text: comment.text,
            sender: comment.label,
            kind: "comment",
            groupTitle: content.attachment.name,
          },
        ])
      }
      onQuote={(text) => {
        setSelectionQuotes((current) => [
          ...current.filter((held) => held.text !== text),
          fileSelectionQuote(content.attachment.name, text),
        ])
        focusPreviewComposer(`Message ${title}`)
      }}
    />
  )
}

const DocumentPreviewRoutineTaskOverlay = ({
  space,
  spaceName,
  spaceSpeaker,
  senderColor,
  asks,
  fallbackRoot,
  content,
  meta,
  defaultThreadOpen,
  origin,
  onOpenAttachment,
  onClose,
}: {
  readonly space: OuterSpaceThreadSurfaceInput["space"]
  readonly spaceName: string
  readonly spaceSpeaker: SpaceThreadMessage["sender"]
  readonly senderColor?: string
  readonly asks: ReadonlyArray<SpaceThreadMessage>
  readonly fallbackRoot: SpaceThreadRoot
  readonly content: PreviewModalContent
  readonly meta?: string
  readonly defaultThreadOpen?: boolean
  readonly origin?: HTMLElement
  readonly onOpenAttachment: SpaceAttachmentOpenHandler
  readonly onClose: () => void
}) => {
  const thread = useResource(SpaceRoutineThreadResource, {
    space,
    taskId: fallbackRoot.id,
  })
  const liveRoot =
    thread.status === "ready" || thread.status === "refreshing"
      ? thread.value
      : fallbackRoot
  return (
    <DocumentPreviewTaskOverlay
      space={space}
      spaceName={spaceName}
      spaceSpeaker={spaceSpeaker}
      senderColor={senderColor}
      asks={asks}
      root={liveRoot}
      routine
      content={content}
      meta={meta}
      defaultThreadOpen={defaultThreadOpen}
      origin={origin}
      onOpenAttachment={(nextAttachment, nextGallery, nextThumbnail, context) =>
        onOpenAttachment(nextAttachment, nextGallery, nextThumbnail, {
          ...context,
          thread:
            context?.thread?.kind === "task"
              ? { ...context.thread, routine: true }
              : context?.thread,
        })
      }
      onClose={onClose}
    />
  )
}

type SpaceThreadComposerProps = Omit<
  ComposerProps,
  "value" | "onValueChange" | "onVoice" | "onVoiceMount" | "recording"
> & { readonly space: OuterSpaceThreadSurfaceInput["space"] }

const DictatingComposer = ({
  space,
  draft,
  onDraftChange,
  error,
  ...composer
}: SpaceThreadComposerProps & {
  readonly draft: string
  readonly onDraftChange: (draft: string) => void
}) => {
  const recording = useComposerDictation({
    space,
    onText: (text, send) => {
      const next = text === "" ? draft : withDictatedText(draft, text)
      if (send) send(next)
      else onDraftChange(next)
    },
  })
  return (
    <Composer
      {...composer}
      value={draft}
      onValueChange={onDraftChange}
      onVoice={recording.available ? recording.start : undefined}
      onVoiceMount={recording.mount}
      recording={
        recording.phase === "idle"
          ? undefined
          : {
              phase: recording.phase,
              readLevels: recording.readLevels,
              onStop: recording.stop,
              onSend: recording.stopAndSend,
              onCancel: recording.cancel,
            }
      }
      error={recording.error ?? error}
    />
  )
}

const SpaceConversationComposer = ({
  clearSignal = 0,
  ...composer
}: SpaceThreadComposerProps & { readonly clearSignal?: number }) => {
  const [draftState, setDraftState] = useState(() => ({
    space: composer.space,
    clearSignal,
    draft: rememberedSpaceThreadComposer(composer.space)?.draft ?? "",
  }))
  const draft =
    draftState.space !== composer.space
      ? (rememberedSpaceThreadComposer(composer.space)?.draft ?? "")
      : draftState.clearSignal !== clearSignal
        ? ""
        : draftState.draft
  if (
    draftState.space !== composer.space ||
    draftState.clearSignal !== clearSignal
  ) {
    setDraftState({ space: composer.space, clearSignal, draft })
  }
  const changeDraft = useCallback(
    (next: string) => {
      setDraftState({ space: composer.space, clearSignal, draft: next })
      rememberSpaceThreadComposer(composer.space, { draft: next })
    },
    [clearSignal, composer.space],
  )
  return (
    <DictatingComposer
      {...composer}
      draft={draft}
      onDraftChange={changeDraft}
    />
  )
}

const useReconcileOptimisticSends = (input: {
  readonly space: string
  readonly messages: ReadonlyArray<SpaceThreadMessage>
  readonly optimisticSends: NonNullable<
    OuterSpaceThreadState["optimisticSends"]
  >
  readonly dispatch: (event: {
    readonly version: 1
    readonly _tag: "sends-reconciled"
    readonly space: string
    readonly task?: string | undefined
    readonly messageIds: ReadonlyArray<string>
  }) => void
}) => {
  const [dispatchedKey, setDispatchedKey] = useState("")
  const accepted = input.optimisticSends.filter(
    (sent) => sent.message.pending !== true,
  )
  if (accepted.length === 0) {
    if (dispatchedKey !== "") setDispatchedKey("")
    return
  }
  const present = new Set<string>()
  for (const message of input.messages) {
    present.add(message.id)
    if (message.clientMessageId !== undefined)
      present.add(message.clientMessageId)
  }
  const byTask = new Map<string | undefined, Array<string>>()
  const keys: Array<string> = []
  for (const sent of accepted) {
    const id = sent.message.clientMessageId ?? sent.message.id
    if (present.has(sent.message.id) || present.has(id)) {
      keys.push(`${sent.task ?? ""}\0${id}`)
      const list = byTask.get(sent.task)
      if (list === undefined) byTask.set(sent.task, [id])
      else list.push(id)
    }
  }
  if (keys.length === 0) return
  const nextKey = keys.join("\n")
  if (nextKey === dispatchedKey) return
  setDispatchedKey(nextKey)
  Effect.runFork(
    Effect.yieldNow.pipe(
      Effect.andThen(
        Effect.sync(() => {
          for (const [taskId, messageIds] of byTask) {
            input.dispatch({
              version: 1,
              _tag: "sends-reconciled",
              space: input.space,
              ...(taskId === undefined ? {} : { task: taskId }),
              messageIds,
            })
          }
        }),
      ),
    ),
  )
}

const outboxResendInput = (
  entry: SpaceThreadOutboxEntry,
  reconciledMessageIds: ReadonlyArray<string>,
  now: number,
) => ({
  version: 1 as const,
  space: entry.space,
  task: entry.task,
  reopen: entry.reopen,
  body: entry.body,
  attachments: entry.attachments,
  citations: entry.citations,
  replyTo: entry.replyTo,
  reconciledMessageIds,
  resend: {
    clientMessageId: entry.clientMessageId,
    sentAt: entry.sentAt,
    givenUp:
      entry.filesLeft === true || now >= spaceThreadSendGivesUpAt(entry.sentAt)
        ? (true as const)
        : undefined,
  },
})

const useOutboxResend = (input: {
  readonly key: string
  readonly owns: (entry: SpaceThreadOutboxEntry) => boolean
  readonly resend: (entry: SpaceThreadOutboxEntry, now: number) => void
}) => {
  const [claimedFor, setClaimedFor] = useState<string | undefined>(undefined)
  if (claimedFor !== input.key) {
    setClaimedFor(input.key)
    const now = Date.now()
    const claimed = claimSpaceThreadOutbox({ now, owns: input.owns })
    if (claimed.length > 0)
      Effect.runFork(
        Effect.yieldNow.pipe(
          Effect.andThen(
            Effect.sync(() => {
              for (const entry of claimed) input.resend(entry, now)
            }),
          ),
        ),
      )
  }
}

const sentByThisClient = (messages: ReadonlyArray<SpaceThreadMessage>) =>
  messages.flatMap((message) =>
    message.sender.isSelf && message.clientMessageId
      ? [message.clientMessageId]
      : [],
  )

const SpaceTaskComposer = (composer: SpaceThreadComposerProps) => {
  const [draft, setDraft] = useState("")
  return (
    <DictatingComposer {...composer} draft={draft} onDraftChange={setDraft} />
  )
}

const SpaceThreadTranscriptList = memo(function SpaceThreadTranscriptList({
  label,
  space,
  rows,
  askRuns,
  latestReceipt,
  group,
  reactionsSupported,
  senderColor,
  onOpenAttachment,
  onOpenReply,
  onOpenTasks,
}: {
  readonly label: string
  readonly space: OuterSpaceThreadSurfaceInput["space"]
  readonly rows: ReadonlyArray<{
    readonly message: SpaceThreadMessage
    readonly error?: string
  }>
  readonly askRuns: ReturnType<typeof spaceThreadAskRuns>
  readonly latestReceipt:
    | { readonly index: number; readonly receipt: SpaceThreadMessageReceipt }
    | undefined
  readonly group: boolean
  readonly reactionsSupported?: boolean
  readonly senderColor?: string
  readonly onOpenAttachment: SpaceAttachmentOpenHandler
  readonly onOpenReply?: (
    message: SpaceThreadMessage,
    target?: SpaceThreadMessageTarget,
  ) => void
  readonly onOpenTasks?: () => void
}) {
  const transcriptRows = rows.flatMap(
    ({ message, error }, index): ReadonlyArray<TranscriptRowSpec> => {
      const run = askRunHolding(askRuns, index)
      if (run !== undefined) {
        if (index !== run.start) return []
        const members = rows
          .slice(run.start, run.end + 1)
          .map((row) => row.message)
        const runSpacing = spaceThreadMessageSpacing(
          message,
          rows[index - 1]?.message,
        )
        return [
          {
            rowId: spaceThreadMessageKey(message),
            messageIds: members.map((member) => member.id).join(" "),
            searchText: members.map(spaceThreadSearchText).join("\n"),
            estimatedHeight: members.reduce(
              (height, member) =>
                height +
                estimateSpaceThreadRowHeight(member, runSpacing, false, false),
              0,
            ),
            inputs: [
              ...members,
              ...rows.slice(run.start, run.end + 1).map((row) => row.error),
              runSpacing,
              rows[run.end + 1]?.message,
              space,
              reactionsSupported,
              senderColor,
              onOpenAttachment,
              onOpenReply,
              onOpenTasks,
            ],
            render: () => (
              <SpaceThreadAskRunView
                messages={members}
                renderMessage={(member, memberOffset) => (
                  <SpaceThreadMessageView
                    space={space}
                    message={member}
                    spacing={runSpacing}
                    endsRun={spaceThreadMessageEndsRun(
                      member,
                      rows[run.end + 1]?.message,
                    )}
                    onOpenAttachment={onOpenAttachment}
                    onOpenReply={onOpenReply}
                    onOpenTasks={onOpenTasks}
                    reactionsSupported={reactionsSupported}
                    reactionColor={senderColor}
                    outgoingColor={senderColor}
                    deferBody={false}
                    eagerVisible
                    error={rows[run.start + memberOffset]?.error}
                  />
                )}
              />
            ),
          },
        ]
      }
      const spacing = spaceThreadMessageSpacing(
        message,
        rows[index - 1]?.message,
        group,
      )
      const endsRun = spaceThreadMessageEndsRun(
        message,
        rows[index + 1]?.message,
      )
      const receipt =
        index === latestReceipt?.index ? latestReceipt.receipt : undefined
      return [
        {
          rowId: spaceThreadMessageKey(message),
          messageIds: message.id,
          searchText: spaceThreadSearchText(message),
          estimatedHeight: estimateSpaceThreadRowHeight(
            message,
            spacing,
            endsRun,
            group,
          ),
          inputs: [
            message,
            error,
            spacing,
            endsRun,
            rows[index + 1]?.message,
            receipt,
            space,
            group,
            reactionsSupported,
            senderColor,
            onOpenAttachment,
            onOpenReply,
            onOpenTasks,
          ],
          render: () => (
            <SpaceThreadMessageView
              space={space}
              message={message}
              group={group}
              spacing={spacing}
              endsRun={endsRun}
              forwardContinues={spaceThreadForwardContinues(
                message,
                rows[index + 1]?.message,
              )}
              receipt={receipt}
              onOpenAttachment={onOpenAttachment}
              onOpenReply={onOpenReply}
              onOpenTasks={onOpenTasks}
              reactionsSupported={reactionsSupported}
              reactionColor={senderColor}
              outgoingColor={senderColor}
              deferBody={false}
              eagerVisible
              error={error}
            />
          ),
        },
      ]
    },
  )
  return <WindowedTranscript label={label} rows={transcriptRows} />
})

const SpaceThreadTranscriptView = ({
  transcript,
  space,
  task,
  connection,
}: {
  readonly transcript: SpaceThreadTranscript
  readonly space: OuterSpaceThreadSurfaceInput["space"]
  readonly task: OuterSpaceThreadSurfaceInput["task"]
  readonly connection: "connected" | "not-connected" | "disconnected"
}) => {
  const catalogBot = useContext(OuterBotIdentityContext)
  const mainResource = useResource(OuterSetupMainResource, {
    version: 1,
    refreshKey: "workspace",
    identityOnly: true,
  })
  const main =
    mainResource.status === "ready" || mainResource.status === "refreshing"
      ? mainResource.value
      : undefined
  const listedMain = useOuterClientSessionSpaceCatalog().find(
    (listed) => listed.id === main?.slug,
  )
  const bot =
    main === undefined
      ? catalogBot
      : (listedMain ?? {
          label: main.name,
          avatar: main.avatar ?? catalogBot?.avatar,
        })
  const mainSpace = main?.slug ?? "outer"
  const activeSpace = useOuterClientRouteSpace()
  const view = useViewState(
    OuterSpaceThreadViewState,
    selectView,
    sameApartFromDraft,
  )
  const call = useAction(SpaceThreadCallAction)
  const optimisticCall = useOptimisticSpaceThreadCall(
    transcript.call,
    call.state.latest,
  )
  const send = useAction(SpaceThreadSendAction)
  useOutboxResend({
    key: space,
    owns: (entry) => entry.space === space && entry.task === undefined,
    resend: (entry, now) =>
      send.execute(
        outboxResendInput(entry, sentByThisClient(transcript.messages), now),
      ),
  })
  const [draftClearSignal, setDraftClearSignal] = useState(0)
  const [replyingTo, setReplyingTo] = useState<{
    readonly message: SpaceThreadMessage
    readonly target?: SpaceThreadMessageTarget
  }>()
  const documentsResource = useResource(SpaceDocumentsResource, { space })
  const documents =
    (documentsResource.status === "ready" ||
      documentsResource.status === "refreshing") &&
    documentsResource.value.enabled
      ? documentsResource.value
      : undefined
  const [documentPlace, setDocumentPlaceState] = useState<
    SpaceDocumentPlace & { readonly space: string }
  >(() => ({
    space,
    ...(rememberedDocumentPlaces.get(space) ?? SPACE_DOCUMENT_HOME),
  }))
  const place =
    documentPlace.space === space
      ? documentPlace
      : {
          space,
          ...(rememberedDocumentPlaces.get(space) ?? SPACE_DOCUMENT_HOME),
        }
  const setDocumentPlace = (next: SpaceDocumentPlace) => {
    rememberedDocumentPlaces.set(space, next)
    if (next.open && documents?.versionId)
      seenDocumentVersions.set(space, documents.versionId)
    setDocumentPlaceState({ space, ...next })
  }
  const pluginViewsResource = useResource(SpacePluginViewsResource, { space })
  const pluginViewsRead =
    pluginViewsResource.status === "ready" ||
    pluginViewsResource.status === "refreshing"
  const pluginViews = pluginViewsRead ? pluginViewsResource.value.views : []
  const viewNavigation = useOuterRootViewNavigation()
  const spacePath = `/spaces/${encodeURIComponent(space)}`
  const routedView = useOuterClientRouteSpaceView()
  const routedPage = useOuterClientRouteSpaceViewPage()
  const shownPluginView =
    routedView === undefined
      ? undefined
      : pluginViews.find((view) => view.pluginId === routedView)
  const viewGone =
    routedView !== undefined &&
    routedPage === undefined &&
    pluginViewsRead &&
    shownPluginView === undefined
  const routedViewKey = JSON.stringify([space, routedView ?? null])
  const [leftView, setLeftView] = useState<string>()
  if (viewGone && leftView !== routedViewKey) {
    setLeftView(routedViewKey)
    viewNavigation.open(spacePath, "", { replace: true })
  }
  const documentOpen =
    place.open && documents !== undefined && routedView === undefined
  const documentsTaskId = documents?.taskId ?? null
  const documentBack = documentPlaceBack(place)
  const documentForward = documentPlaceForward(place)
  const [quoting, setQuoting] = useState<SpaceDocumentQuote>()
  const quoted = quoting?.space === space ? quoting : undefined
  const [selectionQuoting, setSelectionQuoting] = useState<{
    readonly space: string
    readonly quotes: ReadonlyArray<SpaceSelectionQuote>
  }>()
  const selectionQuotes =
    selectionQuoting?.space === space ? selectionQuoting.quotes : []
  const dropSelectionQuote = (id: string) =>
    setSelectionQuoting({
      space,
      quotes: selectionQuotes.filter((quote) => quote.id !== id),
    })
  const [quotingDocuments, setQuotingDocuments] = useState<SpaceDocumentQuote>()
  const [documentsFocusNonce, setDocumentsFocusNonce] = useState(0)
  const quotedDocuments =
    quotingDocuments?.space === space ? quotingDocuments : undefined
  const [talking, setTalking] = useState<SpaceTalkTarget>()
  const [talkFocusNonce, setTalkFocusNonce] = useState(0)
  const talkingHere = talking?.space === space ? talking : undefined
  const [quotingTask, setQuotingTask] = useState<SpaceTaskQuote>()
  const quotedTask =
    quotingTask?.space === space && quotingTask.taskId === talkingHere?.taskId
      ? quotingTask
      : undefined
  const focusDocumentsComposer = useCallback(() => {
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLTextAreaElement>(
          'textarea[aria-label="Message Documents"]',
        )
        ?.focus({ preventScroll: true }),
    )
  }, [])
  const [popoutSpace, setPopoutSpace] = useState<string>()
  const popoutOpen = documentOpen && popoutSpace === space
  const toggleDocument = () => {
    setPopoutSpace(undefined)
    if (routedView !== undefined) viewNavigation.open(spacePath, "")
    setDocumentPlace({ ...place, open: !documentOpen })
  }
  const togglePluginView = (pluginId: string) => {
    if (routedView === pluginId) {
      viewNavigation.open(spacePath, "")
      return
    }
    setPopoutSpace(undefined)
    if (place.open) setDocumentPlace({ ...place, open: false })
    viewNavigation.open(spacePath, viewSearch(pluginId))
  }
  useCommandRegistration(SpaceDocumentToggleCommand, {
    input: { version: 1, space },
    enabled: documents !== undefined,
    priority: 0,
  })
  const documentToggle = view.state.documentToggle
  const [answeredToggle, setAnsweredToggle] = useState(documentToggle?.sequence)
  if (documentToggle?.sequence !== answeredToggle) {
    setAnsweredToggle(documentToggle?.sequence)
    if (documentToggle?.space === space && documents !== undefined)
      toggleDocument()
  }
  const callAvailable =
    transcript.realtimeVoiceEnabled || optimisticCall.call !== undefined
  useCommandRegistration(SpaceThreadCallToggleCommand, {
    input: {
      space,
      operation: optimisticCall.call === undefined ? "start" : "hang-up",
    },
    enabled: callAvailable,
    priority: 0,
  })
  const currentLocation = useCurrentLocation(
    browserCurrentLocation,
    `${space}:conversation`,
  )
  useState(() => {
    const remembered = rememberedSpaceThreadComposer(space)
    if (remembered !== undefined && remembered.attachments.length > 0)
      Effect.runFork(
        Effect.yieldNow.pipe(
          Effect.andThen(
            Effect.sync(() =>
              view.dispatch({
                version: 1,
                _tag: "composer-restored",
                ...remembered,
              }),
            ),
          ),
        ),
      )
    return remembered
  })
  const senderColor = identityColorValue(spaceThreadOutgoingColor(transcript))
  // The composer hands over the draft as typed: the view state's copy can
  // trail a fast Enter by a keystroke.
  const submit = (typed: string) => {
    const body = formatSelectionQuotes(
      selectionQuotes,
      formatDocumentQuote(quoted, typed),
    )
    if (body.length === 0 && composerAttachments.length === 0) return
    send.execute({
      version: 1,
      space,
      body,
      attachments: composerAttachments,
      citations: spaceTaskCitations(body, space, transcript.taskTrees ?? []),
      reconciledMessageIds: transcript.messages
        .slice(-DRAWN_ROWS)
        .flatMap((message) =>
          message.sender.isSelf && message.clientMessageId
            ? [message.clientMessageId]
            : [],
        ),
      ...(replyingTo === undefined
        ? {}
        : {
            replyTo: {
              messageId: replyingTo.message.id,
              senderName: replyingTo.message.sender.name,
              sentAt: replyingTo.message.sentAt,
              target: replyingTo.target,
              excerpt: spaceThreadMessageExcerpt(
                replyingTo.message,
                replyingTo.target,
              ),
            },
          }),
    })
    setReplyingTo(undefined)
    if (quoted !== undefined) setQuoting(undefined)
    if (selectionQuotes.length > 0) setSelectionQuoting(undefined)
    if (documentOpen) setPopoutSpace(space)
    currentLocation.reset()
    setDraftClearSignal((count) => count + 1)
    if (composerAttachments.length > 0) {
      view.dispatch({ version: 1, _tag: "draft-cleared" })
    }
    rememberSpaceThreadComposer(space, { draft: "", attachments: [] })
  }
  // The panel's open state is a persisted preference, so it survives reloads
  // and Space switches rather than resetting with each Surface's view state.
  const {
    spaceSettingsPanelOpen: panelOpenPreference,
    spaceSettingsPanelWidthPx,
    setSpaceSettingsPanelOpen,
    setSpaceSettingsPanelWidth,
  } = useOuterClientPreparedAppearance()
  const [openedNarrow, setOpenedNarrow] = useState<boolean | undefined>(() =>
    narrowSpace() ? false : undefined,
  )
  const [openedForTask, setOpenedForTask] = useState(task !== undefined)
  const panelOpen = (openedNarrow ?? panelOpenPreference) || openedForTask
  const setPanelOpen = useCallback(
    (open: boolean) => {
      if (narrowSpace()) {
        setOpenedNarrow(open)
        return
      }
      setOpenedNarrow(undefined)
      setSpaceSettingsPanelOpen(open)
    },
    [setSpaceSettingsPanelOpen],
  )
  const togglePanel = (open: boolean) => {
    setOpenedForTask(false)
    setPanelOpen(open)
  }
  const [panelView, setPanelViewState] = useState<SpaceThreadPanelView>(() =>
    task === undefined
      ? (rememberedPanelViews.get(space) ?? "roots")
      : (taskPanelView(transcript.taskTrees ?? [], task) ?? {
          task,
          space,
          title: "Task",
        }),
  )
  const [awaitedTaskPanel, setAwaitedTaskPanel] = useState<
    AwaitedTaskPanel | undefined
  >(() =>
    task !== undefined &&
    transcript.taskTreesLoading === true &&
    taskPanelView(transcript.taskTrees ?? [], task) === undefined
      ? {
          taskId: task,
          otherwise: { task, space, title: "Task" },
          remembered: false,
        }
      : undefined,
  )
  const setPanelView = (next: SpaceThreadPanelView) => {
    setAwaitedTaskPanel(undefined)
    rememberedPanelViews.set(space, next)
    setPanelViewState(next)
  }
  const navigation = useOuterRootViewNavigation()
  const runningTaskCount =
    transcript.taskTrees === undefined || transcript.taskGroups !== undefined
      ? transcript.runningRoots
      : spaceThreadRunningTaskCount(transcript.taskTrees)
  const runningLabel = `${runningTaskCount} ${runningTaskCount === 1 ? "task" : "tasks"} running`
  const runningStatusLines =
    transcript.runningStatusLines ??
    spaceThreadRunningStatusLines(transcript.taskTrees ?? [])
  const blockedLabel =
    transcript.startup?.state !== "blocked"
      ? undefined
      : transcript.startup.reason === "setup"
        ? "needs setup"
        : transcript.startup.reason === "model_account"
          ? "needs a model"
          : transcript.startup.reason === "syncing"
            ? "is syncing"
            : "needs an agent"
  const gettingReady = transcript.startup?.state === "starting"
  const waitingLabel =
    transcript.conversationAway ??
    (transcript.conversationWaiting === undefined
      ? undefined
      : spaceThreadAttemptWaitingLabel(transcript.conversationWaiting))
  const lastSpoken = spaceThreadLastSpokenMessage(transcript.messages)
  const responding = Boolean(
    transcript.typing?.length ||
    ((lastSpoken === undefined || lastSpoken.sender.isSelf === true) &&
      transcript.conversationRunning),
  )
  const activityLabel =
    connection === "not-connected"
      ? "Not connected"
      : connection === "disconnected"
        ? "Disconnected"
        : blockedLabel !== undefined
          ? blockedLabel
          : waitingLabel !== undefined
            ? waitingLabel
            : responding
              ? "is responding"
              : transcript.conversationRunning
                ? "is working"
                : gettingReady
                  ? "is getting ready"
                  : runningTaskCount === 0
                    ? "Active"
                    : runningLabel
  const replyIndicatorVisible = activityLabel === "is responding"
  const [documentPreview, setDocumentPreview] = useState<{
    readonly content: PreviewModalContent
    readonly origin?: HTMLElement
    readonly fromSelf: boolean
    readonly sentAt?: string
    readonly forwardedTaskId?: string
    readonly explicitForwardedTaskId?: string
    readonly sourceThread: AttachmentOpenOriginThread
    readonly hideThread?: boolean
  }>()
  const [lightbox, setLightbox] = useState<SpaceThreadAttachment | undefined>(
    undefined,
  )
  // Stable across renders so memoized rows keep their identity check cheap.
  const [lightboxGallery, setLightboxGallery] =
    useState<ReadonlyArray<SpaceThreadAttachment>>()
  const [lightboxOrigin, setLightboxOrigin] = useState<HTMLElement>()
  const openAttachment = useCallback<SpaceAttachmentOpenHandler>(
    (attachment, gallery, thumbnail, context) => {
      if (attachment.location) {
        window.open(
          currentLocationMapsUrl(attachment.location),
          "_blank",
          "noopener,noreferrer",
        )
        return
      }
      if (attachment.audio) return
      const isMedia =
        attachment.preview !== undefined || attachment.video !== undefined
      if (isMedia && context?.fromSelf === true) {
        setLightbox(attachment)
        setLightboxGallery(gallery)
        setLightboxOrigin(thumbnail)
        return
      }
      setDocumentPreview((current) => ({
        content: { kind: "document", attachment, gallery },
        origin: current === undefined ? thumbnail : current.origin,
        fromSelf: context?.fromSelf === true,
        sentAt: context?.sentAt,
        forwardedTaskId:
          attachment.sourceTaskId ??
          attachment.stored?.taskId ??
          context?.messageTaskId,
        explicitForwardedTaskId: attachment.sourceTaskId,
        sourceThread: context?.thread ??
          current?.sourceThread ?? { kind: "space" },
        hideThread: context?.hideThread,
      }))
    },
    [],
  )
  const hasDesktopBrowserPreview =
    installedDesktopShellBridge()?.browserPreview !== undefined
  const openBrowser = useCallback<SpaceBrowserOpenHandler>(
    (target, originElement, onOpenExternal, context) => {
      setDocumentPreview((current) => ({
        content: { kind: "browser", target, onOpenExternal },
        origin: current === undefined ? originElement : current.origin,
        fromSelf: false,
        forwardedTaskId: context?.messageTaskId,
        sourceThread: context?.thread ??
          current?.sourceThread ?? { kind: "space" },
      }))
    },
    [],
  )
  const browserOpenContextValue = useMemo<SpaceBrowserOpenContextValue>(
    () => ({
      openPort: openBrowser,
      openWeb: hasDesktopBrowserPreview ? openBrowser : undefined,
    }),
    [hasDesktopBrowserPreview, openBrowser],
  )
  // The panel width follows the persisted preference between drags and the
  // live pointer during one, the way the app sidebar does.
  const [panelWidthState, setPanelWidthState] = useState({
    source: spaceSettingsPanelWidthPx,
    value: spaceSettingsPanelWidthPx,
  })
  const panelWidth =
    panelWidthState.source === spaceSettingsPanelWidthPx
      ? panelWidthState.value
      : spaceSettingsPanelWidthPx
  const setPanelWidth = (value: number) =>
    setPanelWidthState({ source: spaceSettingsPanelWidthPx, value })
  const addAttachments = (files: ReadonlyArray<File>) =>
    addSizedAttachments(files, (attachments) => {
      if (attachments.length === 0) return
      view.dispatch({ version: 1, _tag: "attachments-added", attachments })
      rememberSpaceThreadComposer(space, {
        attachments: [
          ...(rememberedSpaceThreadComposer(space)?.attachments ?? []),
          ...attachments,
        ],
      })
    })
  const attach = () => pickAttachmentFiles(addAttachments)
  // Every publication carries only the newest stretch of the record; the
  // Surface folds each into the messages it holds, so appends cost the
  // publication, not the session. A reader at the bottom lets the held list
  // trim and drops paged history; a reader who has scrolled up keeps every
  // row, and history pages in above them as they near the oldest on show.
  const [atBottom, setAtBottom] = useState(true)
  const [fold, setFold] = useState<{
    readonly space: typeof space
    readonly source: typeof transcript
    readonly held: ReadonlyArray<SpaceThreadMessage>
  }>(() => ({ space, source: transcript, held: transcript.messages }))
  let held = fold.held
  if (fold.space !== space) {
    held = transcript.messages
    setFold({ space, source: transcript, held })
  } else if (fold.source !== transcript) {
    held = foldSpaceThreadTail(fold.held, transcript.messages, {
      trim: atBottom,
    })
    setFold({ space, source: transcript, held })
  }
  const loadHistory = useAction(SpaceThreadHistoryLoadAction)
  const history =
    view.state.history?.space === space ? view.state.history : undefined
  // Before any page: whatever precedes the oldest held row; the record says
  // through the page's own cursor when it is exhausted.
  const earlier = history === undefined ? transcript.earlier : history.earlier
  const dropHistory = () => {
    if (history !== undefined) {
      view.dispatch({ version: 1, _tag: "history-cleared" })
    }
  }
  const loadingHistory = loadHistory.state.active.length > 0
  const [waitingAtStart, setWaitingAtStart] = useState(false)
  const [heldHistoryLoading, setHeldHistoryLoading] = useState(false)
  const [exhaustedHistoryCursor, setExhaustedHistoryCursor] = useState<string>()
  const requestedHistoryCursor = useRef<string>(undefined)
  const [historyScopeSpace, setHistoryScopeSpace] = useState(space)
  if (historyScopeSpace !== space) {
    setHistoryScopeSpace(space)
    setWaitingAtStart(false)
    setHeldHistoryLoading(false)
    setExhaustedHistoryCursor(undefined)
  }
  if (
    exhaustedHistoryCursor !== undefined &&
    earlier !== exhaustedHistoryCursor
  ) {
    setExhaustedHistoryCursor(undefined)
  }
  const historyCount = history?.messages.length ?? 0
  const [drawnHistory, setDrawnHistory] = useState(historyCount)
  if (historyCount !== drawnHistory) {
    setDrawnHistory(historyCount)
    if (historyCount > drawnHistory && waitingAtStart) setWaitingAtStart(false)
  }
  const [wasLoadingHistory, setWasLoadingHistory] = useState(loadingHistory)
  if (loadingHistory !== wasLoadingHistory) {
    setWasLoadingHistory(loadingHistory)
    if (!loadingHistory && waitingAtStart) {
      if (
        historyCount === drawnHistory &&
        earlier !== undefined &&
        earlier === requestedHistoryCursor.current
      ) {
        setExhaustedHistoryCursor(earlier)
      }
      setWaitingAtStart(false)
    }
  }
  const [followSignal, setFollowSignal] = useState(0)
  const shown = useMemo(() => {
    const merged =
      history === undefined
        ? held
        : (() => {
            const heldIds = new Set(held.map((message) => message.id))
            return [
              ...history.messages.filter((message) => !heldIds.has(message.id)),
              ...held,
            ]
          })()
    return [...dedupeSpaceThreadAskedCopies(merged)].sort(
      compareSpaceThreadMessages,
    )
  }, [history, held])
  const spaceOptimisticSends = useMemo(
    () =>
      (view.state.optimisticSends ?? []).filter(
        (sent) => sent.space === space && sent.task === undefined,
      ),
    [space, view.state.optimisticSends],
  )
  useReconcileOptimisticSends({
    space,
    messages: transcript.messages,
    optimisticSends: spaceOptimisticSends,
    dispatch: view.dispatch,
  })
  const failedSends = useMemo(
    () =>
      (view.state.failedSends ?? []).filter(
        (failure) => failure.space === space && failure.task === undefined,
      ),
    [space, view.state.failedSends],
  )
  const awaitingMessage = transcript.conversationRunning === true
  const folded = useMemo(
    () => foldSpaceThreadStartedTasks(shown, { awaitingMessage }),
    [shown, awaitingMessage],
  )
  const rows = useMemo(() => {
    const withOptimistic = projectSpaceThreadOptimisticSends(
      folded,
      spaceOptimisticSends.map((sent) => sent.message),
    )
    return spaceThreadQuestionsAfterTheirMessages(
      projectSpaceThreadSendFailures(withOptimistic, failedSends),
    )
  }, [failedSends, folded, spaceOptimisticSends])
  const latestReceipt = useMemo(
    () =>
      spaceThreadLatestReceipt({
        rows,
        responding:
          replyIndicatorVisible || transcript.conversationRunning === true,
        now: Date.now(),
      }),
    [replyIndicatorVisible, rows, transcript.conversationRunning],
  )
  const askRuns = useMemo(
    () => spaceThreadAskRuns(rows.map((row) => row.message)),
    [rows],
  )
  const lastRow = rows.at(-1)?.message
  const compactTypingSpacing =
    lastRow !== undefined &&
    transcript.groupConversation !== true &&
    ((lastRow.taskThreads?.length ?? 0) > 0 ||
      (lastRow.forwardedTo?.length ?? 0) > 0 ||
      spaceThreadStartedTasks(lastRow).length > 0)
  const settleAtBottom = (nowAtBottom: boolean) => {
    setAtBottom(nowAtBottom)
    if (!nowAtBottom) return
    requestedHistoryCursor.current = undefined
    setHeldHistoryLoading(false)
    setExhaustedHistoryCursor(undefined)
    if (historyCount > 400) dropHistory()
    setWaitingAtStart(false)
  }
  const syncHistoryScope = useCallback(
    (marker: HTMLSpanElement | null) => {
      if (marker === null) return undefined
      requestedHistoryCursor.current = undefined
      return () => {
        requestedHistoryCursor.current = undefined
      }
    },
    [space],
  )
  const reachStart = () => {
    if (
      earlier === undefined ||
      earlier === exhaustedHistoryCursor ||
      loadHistory.state.active.length > 0
    )
      return
    requestedHistoryCursor.current = earlier
    setWaitingAtStart(true)
    loadHistory.execute({
      version: 1,
      space,
      before: earlier,
      pages: 1,
      limit: CAUGHT_UP_ITEMS,
    })
  }
  const historyLoadingActive = !atBottom && (loadingHistory || waitingAtStart)
  if (historyLoadingActive && !heldHistoryLoading) {
    setHeldHistoryLoading(true)
  } else if (atBottom && heldHistoryLoading) {
    setHeldHistoryLoading(false)
  }
  const showingHistoryLoading =
    !atBottom && (historyLoadingActive || heldHistoryLoading)
  const releaseHistoryLoading = useCallback(
    (marker: HTMLSpanElement | null) => {
      if (marker === null) return undefined
      const timer = setTimeout(() => {
        setHeldHistoryLoading(false)
      }, HISTORY_LOADING_HOLD_MS)
      return () => clearTimeout(timer)
    },
    [],
  )
  const revealAtRef = useRef((_messageId: string) => {})
  revealAtRef.current = (messageId: string) => {
    if (
      earlier === undefined ||
      loadHistory.state.active.length > 0 ||
      rows.some(({ message }) => message.id === messageId)
    )
      return
    loadHistory.execute({
      version: 1,
      space,
      before: earlier,
      until: messageId,
      limit: REVEAL_ITEMS,
    })
  }
  const revealAt = useCallback((messageId: string) => {
    revealAtRef.current(messageId)
  }, [])
  const openTasks = useCallback(() => {
    setAwaitedTaskPanel(undefined)
    rememberedPanelViews.set(space, "roots")
    setPanelViewState("roots")
    setPanelOpen(true)
  }, [space, setPanelOpen])
  const [heldTaskTrees, setHeldTaskTrees] = useState(transcript.taskTrees)
  const taskTreesChanged =
    heldTaskTrees !== transcript.taskTrees &&
    !sameTaskTrees(heldTaskTrees, transcript.taskTrees)
  const taskTrees = taskTreesChanged ? transcript.taskTrees : heldTaskTrees
  if (taskTreesChanged) setHeldTaskTrees(taskTrees)
  const awaitingTask =
    awaitedTaskPanel !== undefined &&
    (transcript.taskTreesLoading === true ||
      (transcript.taskGroups !== undefined &&
        taskPanelView(taskTrees ?? [], awaitedTaskPanel.taskId) === undefined &&
        transcript.tasksOpened?.includes(awaitedTaskPanel.taskId) !== true))
  const awaitedPanelView =
    awaitedTaskPanel === undefined
      ? undefined
      : awaitingTask
        ? "roots"
        : (taskPanelView(taskTrees ?? [], awaitedTaskPanel.taskId) ??
          awaitedTaskPanel.otherwise)
  const shownPanelView = awaitedPanelView ?? panelView
  if (
    awaitedTaskPanel !== undefined &&
    awaitedPanelView !== undefined &&
    !awaitingTask
  ) {
    if (awaitedTaskPanel.remembered)
      rememberedPanelViews.set(space, awaitedPanelView)
    setPanelViewState(awaitedPanelView)
    setAwaitedTaskPanel(undefined)
  }
  const listedFolders = useResource(SpaceFoldersResource, {
    space,
    refreshKey: 0,
  })
  const listedComputers = useResource(SpaceExecutionSettingsResource, {
    space,
  })
  const spaceFolders = useMemo(
    () =>
      listedFolders.status === "ready" || listedFolders.status === "refreshing"
        ? listedFolders.value
        : [],
    [listedFolders],
  )
  const readFolderFile = useAction(FolderFileReadAction)
  const [pendingFolderRead, setPendingFolderRead] = useState<{
    readonly before: unknown
    readonly folderId: string
    readonly path: string
    readonly context?: SpaceFolderOpenContextOptions
  }>()
  const folderReadLatest = readFolderFile.state.latest
  const folderReadIdle =
    readFolderFile.state.active.length === 0 &&
    readFolderFile.state.queued.length === 0
  if (
    pendingFolderRead !== undefined &&
    folderReadLatest !== pendingFolderRead.before &&
    folderReadIdle
  ) {
    const handled = pendingFolderRead
    setPendingFolderRead(undefined)
    if (folderReadLatest._tag === "succeeded") {
      const value = folderReadLatest.value
      Effect.runFork(
        Effect.yieldNow.pipe(
          Effect.andThen(
            Effect.sync(() => {
              const attachment = buildFolderFileAttachment({
                folderId: handled.folderId,
                path: handled.path,
                src: value.src,
                mediaType: value.mediaType,
              })
              openAttachment(attachment, undefined, undefined, {
                fromSelf: false,
                messageTaskId: handled.context?.messageTaskId,
                thread: handled.context?.thread,
              })
            }),
          ),
        ),
      )
    } else if (folderReadLatest._tag === "expected-failure") {
      const label = folderReadLatest.presentation.label
      const looksLikeDir =
        label.includes("not a regular file") || !hasFileExtension(handled.path)
      const nextPath = looksLikeDir
        ? handled.path
        : folderLinkParentDir(handled.path)
      const nextNotice = looksLikeDir ? undefined : label
      Effect.runFork(
        Effect.yieldNow.pipe(
          Effect.andThen(
            Effect.sync(() => {
              setDocumentPreview(undefined)
              setPanelOpen(true)
              setAwaitedTaskPanel(undefined)
              rememberedPanelViews.set(space, "folders")
              const folderPanelTarget: Types.Mutable<SpaceFolderPanelTarget> = {
                folderId: handled.folderId,
                path: nextPath,
                nonce: Date.now(),
              }
              if (nextNotice !== undefined)
                folderPanelTarget.notice = nextNotice
              setPanelViewState({ folders: folderPanelTarget })
            }),
          ),
        ),
      )
    }
  }
  const folderReadLatestRef = useRef(folderReadLatest)
  folderReadLatestRef.current = folderReadLatest
  const spaceFoldersRef = useRef(spaceFolders)
  spaceFoldersRef.current = spaceFolders
  const openFolderReference = useCallback<SpaceFolderOpenHandler>(
    (target, context) => {
      const folder = resolveSpaceFolder(spaceFoldersRef.current, target.handle)
      if (folder === undefined) return
      const cleanPath = target.path ?? ""
      if (cleanPath === "" || target.directory === true) {
        setDocumentPreview(undefined)
        setPanelOpen(true)
        setAwaitedTaskPanel(undefined)
        rememberedPanelViews.set(space, "folders")
        setPanelViewState({
          folders: {
            folderId: folder.id,
            path: cleanPath,
            nonce: Date.now(),
          },
        })
        return
      }
      setPendingFolderRead({
        before: folderReadLatestRef.current,
        folderId: folder.id,
        path: cleanPath,
        context,
      })
      readFolderFile.execute({ folderId: folder.id, path: cleanPath })
    },
    [readFolderFile, setPanelOpen, space],
  )
  const folderOpenContextValue = useMemo<SpaceFolderOpenContextValue>(
    () => ({
      openFolder: openFolderReference,
      hasFolder: (handle) =>
        resolveSpaceFolder(spaceFolders, handle) !== undefined,
    }),
    [openFolderReference, spaceFolders],
  )
  const spaceCatalog = useOuterClientSessionSpaceCatalog()
  const spacePlaces =
    listedComputers.status === "ready" ||
    listedComputers.status === "refreshing"
      ? (listedComputers.value.places ?? [])
      : []
  const stableTaskTitlesRef = useRef<ReadonlyMap<string, string>>(new Map())
  const stableReferenceNamesRef = useRef<SpaceThreadReferenceNames>({
    folders: new Map(),
    places: new Map(),
  })
  const { referenceNames, mentions, taskTitles } = useMemo(() => {
    const spaceComputers =
      listedComputers.status === "ready" ||
      listedComputers.status === "refreshing"
        ? spaceThreadPlaces(listedComputers.value)
        : []
    const spaceFolders =
      listedFolders.status === "ready" || listedFolders.status === "refreshing"
        ? listedFolders.value
        : []
    const nextFolders = new Map(
      spaceFolders.map((folder) => [folder.handle, folder.name]),
    )
    const nextPlaces = new Map(
      (listedComputers.status === "ready" ||
      listedComputers.status === "refreshing"
        ? (listedComputers.value.places ?? [])
        : []
      ).map((place) => [
        place.name,
        place.name === place.placeId
          ? place.displayName
          : `${place.displayName} on ${place.computer.name}`,
      ]),
    )
    const prevNames = stableReferenceNamesRef.current
    const names =
      sameStringMap(prevNames.folders, nextFolders) &&
      sameStringMap(prevNames.places, nextPlaces)
        ? prevNames
        : { folders: nextFolders, places: nextPlaces }
    stableReferenceNamesRef.current = names
    const nextTaskTitles = spaceTaskTitles(taskTrees ?? [], transcript.messages)
    const stableTitles = sameStringMap(
      stableTaskTitlesRef.current,
      nextTaskTitles,
    )
      ? stableTaskTitlesRef.current
      : nextTaskTitles
    stableTaskTitlesRef.current = stableTitles
    return {
      referenceNames: names,
      mentions: spaceMentions({
        taskTrees: taskTrees ?? [],
        duplicates: new Set(
          (transcript.mentionedTasks?.duplicates ?? []).map(
            (taskId) => `task:${taskId}`,
          ),
        ),
        messages: transcript.messages,
        computers: spaceComputers,
        folders: spaceFolders.filter((folder) => folder.mode !== "volume"),
        spaces: spaceCatalog.filter((listed) => listed.id !== space),
      }),
      taskTitles: stableTitles,
    }
  }, [
    listedComputers,
    listedFolders,
    space,
    spaceCatalog,
    taskTrees,
    transcript.messages,
    transcript.mentionedTasks,
  ])
  const readOpenTasks = useAction(SpaceThreadOpenTasksAction)
  const threadOpened = useAction(SpaceThreadThreadOpenedAction)
  const mentionTasks = useAction(SpaceThreadMentionTasksAction)
  const windowedTasks = transcript.taskGroups !== undefined
  const [mentionQuery, setMentionQuery] = useState<string>()
  const onMentionQuery = useCallback(
    (query: string | undefined) => {
      if (query === mentionQuery) return
      setMentionQuery(query)
      if (windowedTasks) mentionTasks.execute({ space, query })
    },
    [mentionQuery, mentionTasks, space, windowedTasks],
  )
  const mentionsQuery = windowedTasks
    ? transcript.mentionedTasks?.query
    : undefined
  const mentionsLoading =
    transcript.taskTreesLoading === true ||
    (windowedTasks &&
      mentionQuery !== undefined &&
      transcript.mentionedTasks?.query !== mentionQuery)
  const openTask = useCallback(
    (link: SpaceThreadTaskLink) => {
      const title = link.title ?? `Task ${link.shortId}`
      const otherSpace =
        link.space === space
          ? undefined
          : Option.getOrUndefined(
              Schema.decodeUnknownOption(OuterNameSchema)(link.space),
            )
      const known =
        otherSpace === undefined
          ? taskPanelView(taskTrees ?? [], link.taskId)
          : undefined
      const otherwise: SpaceThreadPanelView =
        otherSpace !== undefined
          ? { task: link.taskId, space: otherSpace, title }
          : typeof panelView === "object" &&
              "routine" in panelView &&
              panelView.child === undefined &&
              panelView.routine !== link.taskId
            ? { ...panelView, child: { id: link.taskId, title } }
            : { routine: link.taskId, title }
      threadOpened.execute({ space, taskId: link.taskId })
      if (otherSpace === undefined && windowedTasks)
        readOpenTasks.execute({
          space,
          taskIds: taskWithItsParents(taskTrees ?? [], link.taskId),
        })
      if (
        otherSpace === undefined &&
        known === undefined &&
        (transcript.taskTreesLoading === true || windowedTasks)
      )
        setAwaitedTaskPanel({
          taskId: link.taskId,
          otherwise,
          remembered: true,
        })
      else {
        const view = known ?? otherwise
        setAwaitedTaskPanel(undefined)
        rememberedPanelViews.set(space, view)
        setPanelViewState(view)
      }
      setPanelOpen(true)
    },
    [
      space,
      setPanelOpen,
      taskTrees,
      panelView,
      transcript.taskTreesLoading,
      windowedTasks,
      readOpenTasks,
      threadOpened,
    ],
  )
  const composerLabel = `Message ${transcript.space.name}`
  const readCallLevels = useCallback(
    () => readSpaceThreadCallLevels(space),
    [space],
  )
  const focusComposer = useCallback(
    () =>
      document
        .querySelector<HTMLTextAreaElement>(
          `textarea[aria-label="${CSS.escape(composerLabel)}"]`,
        )
        ?.focus({ preventScroll: true }),
    [composerLabel],
  )
  const replyTo = useCallback(
    (message: SpaceThreadMessage, target?: SpaceThreadMessageTarget) => {
      setReplyingTo({ message, target })
      focusComposer()
    },
    [focusComposer],
  )
  const quoteSelection = (quote: {
    readonly messageId: string
    readonly text: string
  }) => {
    const message = transcript.messages.find(
      (candidate) => candidate.id === quote.messageId,
    )
    setSelectionQuoting({
      space,
      quotes: [
        ...selectionQuotes.filter((held) => held.text !== quote.text),
        {
          id: crypto.randomUUID(),
          messageId: quote.messageId,
          sender: message?.sender.name ?? transcript.space.name,
          text: quote.text,
        },
      ],
    })
    focusComposer()
  }
  const composerLocked =
    transcript.space.sharedRoom?.remote === true &&
    (transcript.space.sharedRoom.role === "viewer" ||
      transcript.space.sharedRoom.status !== "connected")
  const composerAttachments = [
    ...view.state.attachments,
    ...(currentLocation.location
      ? [currentLocationAttachment(currentLocation.location)]
      : []),
  ]
  const toggleRootsPanel = () => {
    if (!panelOpen) setPanelView("roots")
    togglePanel(!panelOpen)
  }
  const documentsThreadOpen =
    documentsTaskId !== null &&
    panelOpen &&
    typeof shownPanelView === "object" &&
    "routine" in shownPanelView &&
    shownPanelView.routine === documentsTaskId &&
    shownPanelView.child === undefined
  const openDocumentsThread = () => {
    if (documentsTaskId === null) return
    threadOpened.execute({ space, taskId: documentsTaskId })
    setDocumentsFocusNonce((count) => count + 1)
    setPanelView({ routine: documentsTaskId, title: "Documents" })
    togglePanel(true)
    focusDocumentsComposer()
  }
  const toggleDocumentsThread = () => {
    if (documentsThreadOpen) togglePanel(false)
    else openDocumentsThread()
  }
  const talkThreadOpen = (taskId: string) =>
    panelOpen && panelViewTaskId(shownPanelView) === taskId
  const openTalk = (task: SpaceThreadCitation) => {
    const title = viewTaskTitle(task)
    setTalking({ space, taskId: task.taskId, title })
    setTalkFocusNonce((count) => count + 1)
    openTask(task)
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLTextAreaElement>(
          `textarea[aria-label="${CSS.escape(`Message ${title}`)}"]`,
        )
        ?.focus({ preventScroll: true }),
    )
  }
  const toggleTalk = (task: SpaceThreadCitation) => {
    if (talkThreadOpen(task.taskId)) togglePanel(false)
    else openTalk(task)
  }
  const pane = (
    <SpaceThreadPane
      accentColor={senderColor}
      typingLabel={
        !replyIndicatorVisible
          ? undefined
          : transcript.typing?.length
            ? `${transcript.typing[0]?.participant.name ?? transcript.space.name} is typing`
            : `${transcript.space.name} is responding`
      }
      realtimeVoiceEnabled={transcript.realtimeVoiceEnabled}
      call={optimisticCall.call}
      callAvatar={transcript.space.avatar}
      callLevels={readCallLevels}
      callPending={call.state.active.length > 0 || call.state.queued.length > 0}
      callError={
        call.state.latest._tag === "expected-failure"
          ? call.state.latest.presentation.label
          : undefined
      }
      onCallOperation={(operation) => {
        optimisticCall.press(operation)
        call.execute({ space, operation })
      }}
      onCallPress={toggleRootsPanel}
      pluginViews={pluginViews.map((pluginView) => ({
        id: pluginView.pluginId,
        label: pluginView.label,
        icon: pluginView.icon,
        open: shownPluginView?.pluginId === pluginView.pluginId,
        onToggle: () => togglePluginView(pluginView.pluginId),
        accessory:
          routedPage !== undefined &&
          shownPluginView?.pluginId === pluginView.pluginId ? (
            <SpacePluginPageTalkToggle
              space={space}
              pluginId={pluginView.pluginId}
              pageId={routedPage}
              isOpen={talkThreadOpen}
              onToggle={toggleTalk}
            />
          ) : undefined,
        view:
          routedPage !== undefined &&
          shownPluginView?.pluginId === pluginView.pluginId ? (
            <SpacePluginViewPageContent
              space={space}
              spaceName={transcript.space.name}
              pluginId={pluginView.pluginId}
              pageId={routedPage}
              label={pluginView.label}
              onQuote={(quote) => {
                setQuoting(quote)
                focusComposer()
              }}
              onTalk={openTalk}
              onQuoteToTask={(task, quote) => {
                setQuotingTask({ ...quote, taskId: task.taskId })
                openTalk(task)
              }}
            />
          ) : (
            <SpacePluginViewContent
              view={pluginView}
              onOpenPage={(page) =>
                viewNavigation.open(
                  spacePath,
                  viewSearch(pluginView.pluginId, page),
                )
              }
            />
          ),
      }))}
      spaceDocument={
        documents === undefined
          ? undefined
          : {
              open: documentOpen,
              attention:
                mentionsViewer(documents) &&
                documents.versionId !== null &&
                seenDocumentVersions.get(space) !== documents.versionId,
              onToggle: toggleDocument,
              ...(documentsTaskId === null
                ? {}
                : {
                    sidebar: {
                      open: documentsThreadOpen,
                      onToggle: toggleDocumentsThread,
                    },
                  }),
              popout: {
                open: popoutOpen,
                onClose: () => setPopoutSpace(undefined),
                onExpand: () => {
                  setPopoutSpace(undefined)
                  setDocumentPlace({ ...place, open: false })
                },
              },
              view: (
                <SpaceDocumentView
                  documents={documents}
                  spaceName={transcript.space.name}
                  path={place.path}
                  onOpenPath={(path) =>
                    setDocumentPlace(documentPlaceAt(place, path))
                  }
                  onBack={
                    documentBack === undefined
                      ? undefined
                      : () => setDocumentPlace(documentBack)
                  }
                  onForward={
                    documentForward === undefined
                      ? undefined
                      : () => setDocumentPlace(documentForward)
                  }
                  onOpenSpaceDocument={(other, path) => {
                    if (other === space)
                      setDocumentPlace(documentPlaceAt(place, path))
                    else {
                      rememberedDocumentPlaces.set(
                        other,
                        documentPlaceAt(
                          rememberedDocumentPlaces.get(other) ??
                            SPACE_DOCUMENT_HOME,
                          path,
                        ),
                      )
                      navigation.open(
                        `/spaces/${encodeURIComponent(other)}`,
                        "",
                      )
                    }
                  }}
                  onQuote={(title, path, excerpt) => {
                    setQuoting({
                      space,
                      title,
                      path,
                      excerpt,
                      directory: documents.directory,
                    })
                    focusComposer()
                  }}
                  onQuoteToDocuments={
                    documentsTaskId === null
                      ? undefined
                      : (title, path, excerpt) => {
                          setQuotingDocuments({
                            space,
                            title,
                            path,
                            excerpt,
                            directory: documents.directory,
                          })
                          openDocumentsThread()
                        }
                  }
                />
              ),
            }
      }
      label={transcript.space.name}
      loadingHistory={loadingHistory}
      hasMoreHistory={
        earlier !== undefined && earlier !== exhaustedHistoryCursor
      }
      leadingItemId={
        rows[0] === undefined
          ? undefined
          : spaceThreadMessageKey(rows[0].message)
      }
      compactTypingSpacing={compactTypingSpacing}
      onReachStart={reachStart}
      onJumpToLatest={dropHistory}
      onAtBottomChange={settleAtBottom}
      onFilesDrop={
        transcript.attachmentsSupported === false ? undefined : addAttachments
      }
      header={
        <>
          <TitleTrigger
            key={activeSpace}
            agent={space === mainSpace ? undefined : bot}
            label={transcript.space.name}
            avatar={transcript.space.avatar}
            color={senderColor}
            status={
              showingHistoryLoading
                ? "Loading older messages..."
                : transcript.space.sharedRoom?.remote === true
                  ? transcript.space.sharedRoom.status === "offline"
                    ? "Offline · owner's computers are off"
                    : transcript.space.sharedRoom.status === "revoked"
                      ? "Access revoked"
                      : `Shared by ${transcript.space.sharedRoom.ownerName ?? "owner"} · ${transcript.space.sharedRoom.role === "viewer" ? "Viewer" : "Contributor"}`
                  : activityLabel === "Active" ||
                      (transcript.runningTasksLoading === true &&
                        activityLabel === runningLabel)
                    ? transcript.space.sharedRoom?.role === "owner"
                      ? "Shared"
                      : undefined
                    : activityLabel === runningLabel &&
                        runningStatusLines.length > 0
                      ? runningStatusLines
                      : activityLabel
            }
            statusLoading={
              !showingHistoryLoading &&
              transcript.runningTasksLoading === true &&
              (activityLabel === "Active" || activityLabel === runningLabel)
            }
            statusBusy={
              showingHistoryLoading ||
              (transcript.conversationAway !== undefined &&
                activityLabel === transcript.conversationAway &&
                computerReadinessTransitional(
                  transcript.conversationAwayReadiness,
                ))
            }
            onPress={toggleRootsPanel}
          />
        </>
      }
      followSignal={followSignal}
      {...(composerLocked ? {} : { onQuoteSelection: quoteSelection })}
      composer={
        composerLocked ? (
          <SharedSpaceComposerNotice
            sharedRoom={transcript.space.sharedRoom}
            onOpenSettings={() =>
              navigation.open(
                `/spaces/${encodeURIComponent(space)}/settings`,
                "",
              )
            }
          />
        ) : (
          <SpaceConversationComposer
            space={space}
            clearSignal={draftClearSignal}
            label={composerLabel}
            placeholder={composerLabel}
            senderColor={senderColor}
            call={
              transcript.realtimeVoiceEnabled &&
              optimisticCall.call === undefined
                ? {
                    label: `Call ${transcript.space.name}`,
                    pending:
                      call.state.active.length > 0 ||
                      call.state.queued.length > 0,
                    onStart: () => {
                      optimisticCall.press("start")
                      call.execute({ space, operation: "start" })
                    },
                  }
                : undefined
            }
            error={
              optimisticCall.call === undefined &&
              call.state.latest._tag === "expected-failure"
                ? call.state.latest.presentation.label
                : undefined
            }
            // A sent turn belongs at the bottom: sending drops paged history
            // and sets the pane following, so the turn and its reply land in
            // view without a jump.
            onSubmit={(typed) => {
              dropHistory()
              setFollowSignal((signal) => signal + 1)
              submit(typed)
            }}
            onAttach={transcript.attachmentsSupported === false ? noop : attach}
            onCurrentLocation={currentLocation.request}
            locationPending={currentLocation.pending}
            locationFailed={currentLocation.error !== undefined}
            hasAttachments={
              composerAttachments.length > 0 ||
              quoted !== undefined ||
              selectionQuotes.length > 0
            }
            filesSupported={transcript.attachmentsSupported !== false}
            autoFocus
            clearOnSubmit
            mentions={mentions}
            mentionsLoading={mentionsLoading}
            mentionsQuery={mentionsQuery}
            onMentionQuery={onMentionQuery}
            attachments={
              replyingTo === undefined &&
              quoted === undefined &&
              selectionQuotes.length === 0 &&
              composerAttachments.length === 0 ? undefined : (
                <>
                  {selectionQuotes.length === 0 ? null : (
                    <QuoteChips
                      items={selectionQuoteItems(selectionQuotes)}
                      onRemove={dropSelectionQuote}
                      onClear={(ids) => {
                        const dropped = new Set(ids)
                        setSelectionQuoting({
                          space,
                          quotes: selectionQuotes.filter(
                            (held) => !dropped.has(held.id),
                          ),
                        })
                      }}
                    />
                  )}
                  {quoted === undefined ? null : (
                    <ReplyPreview
                      kind="quote"
                      sender={quoted.title}
                      timestamp="document"
                      onDismiss={() => setQuoting(undefined)}
                    >
                      {quoted.excerpt}
                    </ReplyPreview>
                  )}
                  {replyingTo === undefined ? null : (
                    <ReplyPreview
                      sender={replyingTo.message.sender.name}
                      timestamp={formatTime(replyingTo.message.sentAt)}
                      onDismiss={() => setReplyingTo(undefined)}
                    >
                      {citationPlainText(
                        spaceThreadMessageExcerpt(
                          replyingTo.message,
                          replyingTo.target,
                        ),
                        taskTitles,
                        referenceNames,
                        replyingTo.message.spaceLinks,
                      )}
                    </ReplyPreview>
                  )}
                  {composerAttachments.length === 0 ? null : (
                    <AttachmentTray
                      attachments={composerAttachments}
                      onRemove={(id) => {
                        if (
                          currentLocation.location &&
                          id ===
                            currentLocationAttachment(currentLocation.location)
                              .id
                        ) {
                          currentLocation.reset()
                          return
                        }
                        const removed = view.state.attachments.find(
                          (attachment) => attachment.id === id,
                        )
                        if (removed !== undefined) {
                          forgetAttachmentBlobs(removed)
                        }
                        view.dispatch({
                          version: 1,
                          _tag: "attachment-removed",
                          id,
                        })
                        rememberSpaceThreadComposer(space, {
                          attachments: view.state.attachments.filter(
                            (attachment) => attachment.id !== id,
                          ),
                        })
                      }}
                      onOpen={(id, thumbnail) => {
                        const attachment = composerAttachments.find(
                          (candidate) => candidate.id === id,
                        )
                        if (attachment !== undefined)
                          openAttachment(attachment, undefined, thumbnail, {
                            fromSelf: true,
                          })
                      }}
                    />
                  )}
                </>
              )
            }
          />
        )
      }
      panel={
        panelOpen ? (
          <>
            {openedNarrow !== undefined ? null : (
              <SidebarResizeHandle
                edge="trailing"
                label="Resize Space panel"
                value={panelWidth}
                minimum={MINIMUM_SPACE_SETTINGS_PANEL_WIDTH_PX}
                maximum={MAXIMUM_SPACE_SETTINGS_PANEL_WIDTH_PX}
                onValueChange={setPanelWidth}
                onValueCommit={setSpaceSettingsPanelWidth}
              />
            )}
            <SpaceDetailsPanel
              transcript={
                awaitingTask && transcript.taskTreesLoading !== true
                  ? { ...transcript, taskTreesLoading: true }
                  : transcript
              }
              space={space}
              width={panelWidth}
              onClose={() => togglePanel(false)}
              panelView={shownPanelView}
              onPanelViewChange={(next) => {
                const openedTaskId = panelViewTaskId(next)
                if (openedTaskId !== undefined)
                  threadOpened.execute({ space, taskId: openedTaskId })
                if (
                  typeof next === "object" &&
                  "taskTree" in next &&
                  transcript.taskGroups !== undefined
                )
                  readOpenTasks.execute({
                    space,
                    taskIds: [
                      typeof next.child === "string"
                        ? next.child
                        : next.taskTree,
                    ],
                  })
                setPanelView(next)
              }}
              senderColor={senderColor}
              onOpenAttachment={openAttachment}
              onOpenSettings={() =>
                navigation.open(
                  `/spaces/${encodeURIComponent(space)}/settings`,
                  "",
                )
              }
              documentsTaskId={documentsTaskId}
              quotedDocuments={quotedDocuments}
              onDismissDocumentsQuote={() => setQuotingDocuments(undefined)}
              autoFocusDocuments={documentOpen && documentsFocusNonce > 0}
              talk={
                talkingHere === undefined
                  ? undefined
                  : {
                      taskId: talkingHere.taskId,
                      placeholder: `Message ${talkingHere.title}`,
                      quoted: quotedTask,
                      onDismissQuote: () => setQuotingTask(undefined),
                      autoFocus: talkFocusNonce > 0,
                    }
              }
            />
          </>
        ) : undefined
      }
      overlay={
        documentPreview !== undefined ? (
          (() => {
            const closeDocumentPreview = () => setDocumentPreview(undefined)
            const previewMeta = documentPreview.sentAt
              ? formatTime(documentPreview.sentAt)
              : undefined
            const defaultThreadOpen = documentPreview.fromSelf
              ? false
              : undefined
            const resolvedTaskThread = (() => {
              if (documentPreview.hideThread === true) return undefined
              if (documentPreview.sourceThread.kind === "task") {
                return documentPreview.sourceThread
              }
              const candidateTaskId = documentPreview.forwardedTaskId
              if (candidateTaskId === undefined) return undefined
              const spaceSpeaker = transcript.messages.find(
                (message) => !message.sender.isSelf,
              )?.sender ?? {
                id: space,
                name: transcript.space.name,
              }
              const matched = findSpaceThreadTaskRoot(
                taskTrees ?? [],
                candidateTaskId,
              )
              if (matched !== undefined) {
                return {
                  kind: "task" as const,
                  root: matched,
                  space,
                  spaceName: transcript.space.name,
                  spaceSpeaker,
                }
              }
              if (documentPreview.explicitForwardedTaskId !== undefined) {
                const stubRoot: SpaceThreadRoot = {
                  id: documentPreview.explicitForwardedTaskId,
                  shortId: documentPreview.explicitForwardedTaskId.slice(-4),
                  title:
                    taskTitles.get(documentPreview.explicitForwardedTaskId) ??
                    "Task",
                  detail: "",
                  elapsed: "",
                }
                return {
                  kind: "task" as const,
                  root: stubRoot,
                  space,
                  spaceName: transcript.space.name,
                  spaceSpeaker,
                  routine: true,
                }
              }
              return undefined
            })()
            if (resolvedTaskThread !== undefined) {
              const taskThread = resolvedTaskThread
              if (taskThread.routine === true) {
                return (
                  <DocumentPreviewRoutineTaskOverlay
                    space={taskThread.space}
                    spaceName={taskThread.spaceName}
                    spaceSpeaker={taskThread.spaceSpeaker}
                    senderColor={senderColor}
                    asks={[]}
                    fallbackRoot={taskThread.root}
                    content={documentPreview.content}
                    meta={previewMeta}
                    defaultThreadOpen={defaultThreadOpen}
                    origin={documentPreview.origin}
                    onOpenAttachment={openAttachment}
                    onClose={closeDocumentPreview}
                  />
                )
              }
              const liveRoot =
                (taskThread.space === space
                  ? findSpaceThreadTaskRoot(taskTrees ?? [], taskThread.root.id)
                  : undefined) ?? taskThread.root
              return (
                <DocumentPreviewTaskOverlay
                  space={taskThread.space}
                  spaceName={taskThread.spaceName}
                  spaceSpeaker={taskThread.spaceSpeaker}
                  senderColor={senderColor}
                  asks={
                    taskThread.space === space
                      ? transcript.messages.filter(
                          spaceThreadAsksHeldBy(
                            liveRoot.thread?.tasks ?? [liveRoot.id],
                            liveRoot.requestId,
                          ),
                        )
                      : []
                  }
                  root={liveRoot}
                  content={documentPreview.content}
                  meta={previewMeta}
                  defaultThreadOpen={defaultThreadOpen}
                  origin={documentPreview.origin}
                  onOpenAttachment={openAttachment}
                  onClose={closeDocumentPreview}
                />
              )
            }
            const sideThread: DocumentPreviewThread = {
              title: transcript.space.name,
              content: (
                <SpaceThreadTranscriptList
                  label={`${transcript.space.name} conversation`}
                  space={space}
                  rows={rows}
                  askRuns={askRuns}
                  latestReceipt={latestReceipt}
                  group={transcript.groupConversation === true}
                  reactionsSupported={transcript.reactionsSupported}
                  senderColor={senderColor}
                  onOpenAttachment={openAttachment}
                  onOpenReply={replyTo}
                  onOpenTasks={openTasks}
                />
              ),
              composer: composerLocked ? (
                <SharedSpaceComposerNotice
                  sharedRoom={transcript.space.sharedRoom}
                  onOpenSettings={() =>
                    navigation.open(
                      `/spaces/${encodeURIComponent(space)}/settings`,
                      "",
                    )
                  }
                />
              ) : (
                <SpaceConversationComposer
                  space={space}
                  clearSignal={draftClearSignal}
                  label={`Reply in ${transcript.space.name}`}
                  placeholder={`Message ${transcript.space.name}`}
                  senderColor={senderColor}
                  onSubmit={(typed) => {
                    dropHistory()
                    setFollowSignal((signal) => signal + 1)
                    submit(typed)
                  }}
                  onAttach={
                    transcript.attachmentsSupported === false ? noop : attach
                  }
                  onCurrentLocation={currentLocation.request}
                  locationPending={currentLocation.pending}
                  locationFailed={currentLocation.error !== undefined}
                  hasAttachments={
                    composerAttachments.length > 0 ||
                    quoted !== undefined ||
                    selectionQuotes.length > 0
                  }
                  attachments={
                    selectionQuotes.length === 0 &&
                    composerAttachments.length === 0 ? undefined : (
                      <>
                        {selectionQuotes.length === 0 ? null : (
                          <QuoteChips
                            items={selectionQuoteItems(selectionQuotes)}
                            onRemove={dropSelectionQuote}
                            onClear={(ids) => {
                              const dropped = new Set(ids)
                              setSelectionQuoting({
                                space,
                                quotes: selectionQuotes.filter(
                                  (held) => !dropped.has(held.id),
                                ),
                              })
                            }}
                          />
                        )}
                        {composerAttachments.length === 0 ? null : (
                          <AttachmentTray
                            attachments={composerAttachments}
                            onRemove={(id) => {
                              if (
                                currentLocation.location &&
                                id ===
                                  currentLocationAttachment(
                                    currentLocation.location,
                                  ).id
                              ) {
                                currentLocation.reset()
                                return
                              }
                              const removed = view.state.attachments.find(
                                (attachment) => attachment.id === id,
                              )
                              if (removed !== undefined) {
                                forgetAttachmentBlobs(removed)
                              }
                              view.dispatch({
                                version: 1,
                                _tag: "attachment-removed",
                                id,
                              })
                              rememberSpaceThreadComposer(space, {
                                attachments: view.state.attachments.filter(
                                  (attachment) => attachment.id !== id,
                                ),
                              })
                            }}
                            onOpen={(id, thumbnail) => {
                              const attachment = composerAttachments.find(
                                (candidate) => candidate.id === id,
                              )
                              if (attachment !== undefined)
                                openAttachment(
                                  attachment,
                                  undefined,
                                  thumbnail,
                                  { fromSelf: true },
                                )
                            }}
                          />
                        )}
                      </>
                    )
                  }
                  filesSupported={transcript.attachmentsSupported !== false}
                  clearOnSubmit
                  mentions={mentions}
                  mentionsLoading={mentionsLoading}
                  mentionsQuery={mentionsQuery}
                  onMentionQuery={onMentionQuery}
                />
              ),
            }
            if (documentPreview.content.kind === "browser") {
              const browserTarget = documentPreview.content.target
              return (
                <BrowserPreviewHost
                  target={browserTarget}
                  thread={
                    documentPreview.hideThread === true ? undefined : sideThread
                  }
                  defaultThreadOpen={defaultThreadOpen}
                  origin={documentPreview.origin}
                  onOpenExternal={documentPreview.content.onOpenExternal}
                  onAttachScreenshot={(attachment) => {
                    view.dispatch({
                      version: 1,
                      _tag: "attachments-added",
                      attachments: [attachment],
                    })
                    rememberSpaceThreadComposer(space, {
                      attachments: [...view.state.attachments, attachment],
                    })
                  }}
                  onAddElementComment={(entry) =>
                    setSelectionQuoting({
                      space,
                      quotes: [
                        ...selectionQuotes,
                        {
                          id: entry.id,
                          messageId: entry.id,
                          text: entry.comment,
                          sender: entry.label,
                          kind: "comment",
                          groupTitle: browserTarget.title,
                        },
                      ],
                    })
                  }
                  onClose={closeDocumentPreview}
                />
              )
            }
            const previewAttachmentName =
              documentPreview.content.attachment.name
            return documentPreview.content.attachment.fileKind ===
              "artifact" ? (
              <ArtifactViewerHost
                attachment={documentPreview.content.attachment}
                meta={previewMeta}
                thread={
                  documentPreview.hideThread === true ? undefined : sideThread
                }
                defaultThreadOpen={defaultThreadOpen}
                origin={documentPreview.origin}
                onClose={closeDocumentPreview}
              />
            ) : (
              <DocumentPreviewHost
                attachment={documentPreview.content.attachment}
                gallery={documentPreview.content.gallery}
                meta={previewMeta}
                thread={
                  documentPreview.hideThread === true ? undefined : sideThread
                }
                defaultThreadOpen={defaultThreadOpen}
                origin={documentPreview.origin}
                onClose={closeDocumentPreview}
                onComment={(comment) =>
                  setSelectionQuoting({
                    space,
                    quotes: [
                      ...selectionQuotes,
                      {
                        id: comment.id,
                        messageId: comment.id,
                        text: comment.text,
                        sender: comment.label,
                        kind: "comment",
                        groupTitle: previewAttachmentName,
                      },
                    ],
                  })
                }
                onQuote={(text) => {
                  setSelectionQuoting({
                    space,
                    quotes: [
                      ...selectionQuotes.filter((held) => held.text !== text),
                      fileSelectionQuote(previewAttachmentName, text),
                    ],
                  })
                  focusPreviewComposer(`Reply in ${transcript.space.name}`)
                }}
              />
            )
          })()
        ) : lightbox === undefined ? undefined : (
          <Lightbox
            src={lightbox.video?.src ?? lightbox.preview?.src ?? ""}
            kind={lightbox.video ? "video" : "image"}
            poster={lightbox.video?.poster}
            initialIndex={lightboxGallery?.findIndex(
              (attachment) => attachment.id === lightbox.id,
            )}
            gallery={lightboxGallery?.flatMap<LightboxMedia>((attachment) =>
              attachment.video
                ? [
                    {
                      src: attachment.video.src,
                      alt: attachment.name,
                      label: attachment.name,
                      kind: "video" as const,
                      poster: attachment.video.poster,
                    },
                  ]
                : attachment.preview
                  ? [
                      {
                        ...attachment.preview,
                        label: attachment.name,
                        kind: "image" as const,
                      },
                    ]
                  : [],
            )}
            alt={lightbox.preview?.alt ?? lightbox.name}
            label={lightbox.name}
            origin={lightboxOrigin}
            onClose={() => {
              setLightbox(undefined)
              setLightboxOrigin(undefined)
            }}
            onSave={(src, name) => {
              const link = document.createElement("a")
              link.href = src
              link.download = name ?? "attachment"
              link.click()
            }}
          />
        )
      }
    >
      <SpaceThreadTranscriptList
        label={`${transcript.space.name} conversation`}
        space={space}
        rows={rows}
        askRuns={askRuns}
        latestReceipt={latestReceipt}
        group={transcript.groupConversation === true}
        reactionsSupported={transcript.reactionsSupported}
        senderColor={senderColor}
        onOpenAttachment={openAttachment}
        onOpenReply={replyTo}
        onOpenTasks={openTasks}
      />
    </SpaceThreadPane>
  )
  const mentionsContextValue = useMemo(
    () => ({
      mentions,
      loading: mentionsLoading,
      answered: mentionsQuery,
      onQuery: onMentionQuery,
    }),
    [mentions, mentionsLoading, mentionsQuery, onMentionQuery],
  )
  return (
    <SpaceReactionStoreProvider>
      <SpaceTaskTreesContext value={taskTrees}>
        <SpaceMentionsContext value={mentionsContextValue}>
          <SpaceTaskTitlesContext value={taskTitles}>
            <SpaceReferenceNamesContext value={referenceNames}>
              <SpacePlacesContext value={spacePlaces}>
                <SpaceTaskOpenerContext value={openTask}>
                  <SpaceMessageRevealContext value={revealAt}>
                    <SpaceBrowserOpenContext value={browserOpenContextValue}>
                      <SpaceFolderOpenContext value={folderOpenContextValue}>
                        <MarkdownFilePathContext
                          value={
                            installedDesktopShellBridge()?.pathReveal ===
                            undefined
                              ? undefined
                              : localFileLink
                          }
                        >
                          {pane}
                          <span ref={syncHistoryScope} hidden />
                          {!historyLoadingActive && heldHistoryLoading ? (
                            <span ref={releaseHistoryLoading} hidden />
                          ) : null}
                        </MarkdownFilePathContext>
                      </SpaceFolderOpenContext>
                    </SpaceBrowserOpenContext>
                  </SpaceMessageRevealContext>
                </SpaceTaskOpenerContext>
              </SpacePlacesContext>
            </SpaceReferenceNamesContext>
          </SpaceTaskTitlesContext>
        </SpaceMentionsContext>
      </SpaceTaskTreesContext>
    </SpaceReactionStoreProvider>
  )
}

// Switching Spaces mounts the next Space's Surface beside the one leaving, and
// the leaving one stays until the replacement settles. The skeleton paints no
// backdrop of its own, so while it is up the leaving Space is hidden rather
// than drawn through it.
const LEAVING_SPACE_UNDER_SKELETON = `[data-outer-surface-root]:has(~ [data-outer-surface-root] [role="status"][aria-label="Loading Space"]) { visibility: hidden; }`

const NARROW_SPACE_QUERY = "(max-width: 720px)"

const narrowSpace = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia(NARROW_SPACE_QUERY).matches

const SpaceThreadLoading = () => {
  const appearance = useOuterClientPreparedAppearance()
  return (
    <>
      <style>{LEAVING_SPACE_UNDER_SKELETON}</style>
      <SpaceThreadSkeleton
        label="Loading Space"
        panelWidth={
          appearance.spaceSettingsPanelOpen && !narrowSpace()
            ? appearance.spaceSettingsPanelWidthPx
            : undefined
        }
      />
    </>
  )
}

export const OuterSpaceThreadPresentation = ({
  state,
  space,
  task,
}: {
  readonly state: ResourceState<
    typeof OuterSpaceThreadResource.value,
    typeof OuterSpaceThreadResource.failure
  >
  readonly space: OuterSpaceThreadSurfaceInput["space"]
  readonly task?: OuterSpaceThreadSurfaceInput["task"]
}) => {
  const [connectionHistory, setConnectionHistory] = useState({
    space,
    connected: false,
  })
  const connectedBefore =
    connectionHistory.space === space && connectionHistory.connected
  const connected = state.status === "ready" && state.freshness === "fresh"
  if (connectionHistory.space !== space || (connected && !connectedBefore)) {
    setConnectionHistory({ space, connected })
  }
  const connection = connected
    ? "connected"
    : connectedBefore
      ? "disconnected"
      : "not-connected"
  const [catchingUp, setCatchingUp] = useState<string>()
  if (state.status === "ready" || state.status === "refreshing") {
    rememberSpaceThreadTranscript(space, state.value)
    if (catchingUp === space) {
      markMessagesShown(state.value.messages.map((message) => message.id))
      setCatchingUp(undefined)
    }
  }
  // A Space shown a moment ago draws what it last published while its
  // observation reconnects; the fresh value replaces it in the same view.
  const remembered =
    state.status === "pending"
      ? rememberedSpaceThreadTranscript(space)
      : undefined
  if (remembered !== undefined && catchingUp !== space) setCatchingUp(space)
  switch (state.status) {
    case "ready":
    case "refreshing":
      // Keyed by Space so switching Spaces mounts a fresh view, which puts the
      // composer's focus back where a newly opened Space expects it.
      return (
        <SpaceThreadTranscriptView
          key={space}
          transcript={state.value}
          space={space}
          task={task}
          connection={connection}
        />
      )
    case "failed":
      if (
        state.previous !== undefined &&
        state.failure.reason !== "space-not-found"
      ) {
        return (
          <SpaceThreadTranscriptView
            key={space}
            transcript={state.previous}
            space={space}
            task={task}
            connection={connection}
          />
        )
      }
      return (
        <OuterThemeRegion as="main" surface="canvas" aria-label="Space">
          <p role="alert" aria-label="Space unavailable">
            {state.failure.reason === "space-not-found"
              ? "Space unavailable"
              : "Not connected"}
          </p>
        </OuterThemeRegion>
      )
    case "disabled":
    case "pending":
      if (remembered !== undefined) {
        return (
          <SpaceThreadTranscriptView
            key={space}
            transcript={remembered}
            space={space}
            task={task}
            connection="connected"
          />
        )
      }
      return (
        <OuterThemeRegion
          as="main"
          surface="canvas"
          aria-label="Space"
          data-testid="outer-space-thread"
        >
          <SpaceThreadLoading />
        </OuterThemeRegion>
      )
    default:
      return state satisfies never
  }
}

const SPACE_SETTINGS_NAVIGATION: ReadonlyArray<SettingsSidebarSection> = [
  {
    id: "general",
    label: "General",
    description: "Accent color and agent",
    icon: "settings",
  },
  {
    id: "places",
    label: "Places",
    description: "Machines that join this Space as places",
    icon: "cloud",
  },
  {
    id: "plugins",
    label: "Plugins",
    description: "Accounts and settings of this Space's plugins",
    icon: "store",
  },
  {
    id: "sharing",
    label: "Sharing",
    description: "People invited to this Space",
    icon: "person",
  },
  {
    id: "usage",
    label: "Usage",
    description: "Tokens and cost by task",
    icon: "activity",
  },
]

const GUEST_SPACE_SETTINGS_NAVIGATION: ReadonlyArray<SettingsSidebarSection> = [
  {
    id: "sharing",
    label: "Shared Space",
    description: "Role, your model accounts, and leave",
    icon: "person",
  },
]

const SPACE_SETTINGS_TITLE = {
  general: "General",
  agents: "Agents",
  places: "Places",
  plugins: "Plugins",
  sharing: "Sharing",
  usage: "Usage",
} satisfies Readonly<Record<SpaceSettingsSection, string>>

const SPACE_SETTINGS_SIDEBAR_WIDTH_PX = 280

export const OuterSpaceSettings = ({
  input: { space, section: initialSection, plugin },
}: {
  readonly input: OuterSpaceSettingsSurfaceInput
}) => {
  const navigation = useOuterRootViewNavigation()
  const state = useResource(OuterSpaceThreadResource, { version: 1, space })
  const readySpace =
    state.status === "ready" || state.status === "refreshing"
      ? state.value.space
      : undefined
  const name = readySpace?.name ?? space
  const sharedRoom = readySpace?.sharedRoom
  const isRemoteGuest = sharedRoom?.remote === true
  const [filter, setFilter] = useState("")
  const [section, setSection] = useState<SpaceSettingsSection>(
    isRemoteGuest ? "sharing" : initialSection,
  )
  const effectiveSection: SpaceSettingsSection = isRemoteGuest
    ? "sharing"
    : section
  const close = () => navigation.dismissOverlay()
  return (
    <SettingsDialog
      label="Space settings"
      onClose={close}
      sidebar={
        <SettingsSidebar
          dedicated
          title={`${name} space settings`}
          sections={
            isRemoteGuest
              ? GUEST_SPACE_SETTINGS_NAVIGATION
              : SPACE_SETTINGS_NAVIGATION
          }
          selectedId={effectiveSection}
          filter={filter}
          onFilterChange={setFilter}
          onSelect={(next) => {
            const chosen = SpaceSettingsSectionSchema.literals.find(
              (literal) => literal === next,
            )
            if (chosen !== undefined) setSection(chosen)
          }}
          onBack={close}
          width={SPACE_SETTINGS_SIDEBAR_WIDTH_PX}
        />
      }
    >
      <ManagedSpaceSettingsPages space={space}>
        {effectiveSection === "sharing" ? (
          <SpaceSharingSettings
            space={space}
            spaceId={readySpace?.id}
            name={name}
            sharedRoom={sharedRoom}
            onLeft={() => {
              close()
              navigation.open("/", "")
            }}
          />
        ) : effectiveSection === "usage" ? (
          <SpaceUsageSettingsPage space={space} name={name} />
        ) : effectiveSection === "places" ? (
          <SpacePlacesSettings space={space} name={name} />
        ) : effectiveSection === "plugins" ? (
          <SettingsPage
            title={SPACE_SETTINGS_TITLE[effectiveSection]}
            description={`The accounts and settings every Task in ${name} uses.`}
          >
            <SpacePluginsSettings space={space} plugin={plugin} />
          </SettingsPage>
        ) : (
          <SettingsPage
            title={SPACE_SETTINGS_TITLE[effectiveSection]}
            description={`Space settings for ${name}.`}
          >
            <SpacePolicySettings space={space} section={effectiveSection} />
          </SettingsPage>
        )}
      </ManagedSpaceSettingsPages>
    </SettingsDialog>
  )
}

const useSpaceRouteFollowsItsSpace = (space: string) => {
  const navigation = useOuterRootViewNavigation()
  const catalog = useResource(CreationCatalogResource, {
    refreshKey: "space-route",
  })
  const listed =
    catalog.status === "ready" || catalog.status === "refreshing"
      ? catalog.value.spaces
      : undefined
  const [routed, setRouted] = useState<{
    readonly slug: string
    readonly id: string
  }>()
  const named = listed?.find((listedSpace) => listedSpace.slug === space)
  if (named !== undefined && routed?.slug !== space)
    setRouted({ slug: space, id: named.id })
  const held =
    routed?.slug === space
      ? listed?.find((listedSpace) => listedSpace.id === routed.id)
      : undefined
  const movedTo =
    held !== undefined && held.slug !== space ? held.slug : undefined
  const [followed, setFollowed] = useState<string>()
  if (movedTo !== undefined && followed !== movedTo) {
    setFollowed(movedTo)
    navigation.openSpace(movedTo, { replace: true })
  }
  return movedTo !== undefined
}

export const OuterSpaceThread = ({
  input,
}: {
  readonly input: OuterSpaceThreadSurfaceInput
}) => {
  const state = useResource(OuterSpaceThreadResource, {
    version: 1,
    space: input.space,
  })
  if (useSpaceRouteFollowsItsSpace(input.space))
    return (
      <OuterThemeRegion
        as="main"
        surface="canvas"
        aria-label="Space"
        data-testid="outer-space-thread"
      >
        <SpaceThreadLoading />
      </OuterThemeRegion>
    )
  return (
    <OuterSpaceThreadPresentation
      state={state}
      space={input.space}
      task={input.task}
    />
  )
}
