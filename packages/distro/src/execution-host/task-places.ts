import type { AutomaticPlaceRequest } from "#outer/execution-host/surface-selection-service"
import { GATEWAY_STOPPING_MESSAGE } from "#outer/runtime/gateway-started"
import { activeOfflineBirth } from "#outer/lead/offline-task"
import { makePlacementEstimates } from "#outer/execution-host/capability-placement"
import { placeClosures } from "#outer/execution-host/place-closure"
import { folderOfCopyKey } from "#outer/execution-host/offline-place"
import { ComputerKeyService } from "#outer/computers/computer-key"
import {
  placeReceipts,
  placeReceiptId,
  ReceiptAttempt,
  samePlaceCaller,
} from "#outer/execution-host/place-receipt"
import { recordTaskContinuity } from "#outer/execution-host/task-continuity"
import { PREWARM_PLUGIN_ID } from "@outer/gate/contracts/space-declaration"
import { and, eq, inArray } from "drizzle-orm"
import { outerLearnedMcpTools } from "#outer/database/learned-mcp-tools-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { TaskPlaces } from "#outer/execution-host/task-places-service"
import { HandleService } from "#outer/handles/service"
import { resolveHandleDefaults } from "@outer/gate/contracts/handles"
import {
  folderBaseClassOf,
  folderDiskKey,
  type FolderBaseApplied,
  type FolderBaseHostAsk,
  type FolderBaseHostKept,
  type FolderBaseImageAsk,
  type FolderBaseImageSaved,
  type FolderBaseOutputsKeep,
  PREWARM_RUN_LIMIT_MS,
} from "#outer/folders/folder-bases"
import {
  TASK_HTTP_PORT_ENVIRONMENT,
  discoveredLocalListeningPorts,
  reserveTaskHttpPort,
  validHttpPort,
} from "#outer/execution-host/local-http-ports"
import {
  localPlacesStopSilently,
  onlyWhenQuitting,
  unlessStoppingSilently,
} from "@outer/services/host-process"
import type { TemporaryScratchScope } from "#outer/execution-host/command-permissions"
import nodePath from "node:path"
import { availableParallelism, totalmem } from "node:os"
import { mcpCallPattern } from "#outer/apps/mcp-call-pattern"
import {
  SHORT_TEMPORARY_IN_PLACE,
  type ShortTemporary,
  TASK_TEMPORARY_TARGET_ENVIRONMENT,
  shortTemporaryLink,
  shortTemporaryOfOutput,
  shortTemporaryRoot,
  temporaryLinkName,
} from "#outer/execution-host/short-temporary"
import { readPublishedPlaceVmFacts } from "#outer/execution-host/computer-vm-places"
import { PLUGIN_DATA_MCP_METHOD } from "@outer/gate/contracts/plugin-data"
import {
  RUNTIME_PACK_GUEST_COPY_ROOTS,
  RuntimePackGuestCopyRecordSchema,
  type RuntimePackGuestCopyRoots,
  runtimePackGuestCopyDirectory,
} from "@outer/gate/contracts/runtime-packs"
import {
  PLACE_JOB_MCP_METHOD,
  TASK_FILE_MCP_METHOD,
  TaskFileAskSchema,
  PLACE_JOB_STOP_MCP_METHOD,
  PLACE_OUTPUT_READ_MAX_BYTES,
  PLACE_OUTPUT_READ_MIN_BYTES,
  PLACE_FILES_AWAIT_CHECKOUT,
  placeFolderAwaitsCheckoutMessage,
  placeFolderAwaitsCheckoutNote,
  placeTextNamesFolder,
  PLACE_TASK_ENDED_MCP_METHOD,
  placeOutputFollowing,
  type PlaceJobAnswer,
  PlaceJobReportSchema,
  type PlaceOutputOffsets,
} from "@outer/gate/contracts/place-call"
import {
  DESCRIBE_CALL_MCP_METHOD,
  type DescribedCall,
  DescribedCallSchema,
  HAND_OVER_PERMISSION,
  OUTSIDE_SANDBOX_PERMISSION,
  PLACE_CALL_META,
  type PlaceCallMeta,
  PLACE_HOLDS_MCP_METHOD,
  PLACE_SERVER_HOLDER_PROVEN_MCP_METHOD,
  PLACE_SERVER_REPLACED_MCP_METHOD,
  PLACE_SERVER_STOP_HOLDER_MCP_METHOD,
  PLACE_SERVER_TAKEN_OVER_MCP_METHOD,
  PLACE_TASK_END_MCP_METHOD,
  PLACE_TASK_STOP_MCP_METHOD,
  PlaceTaskEndAnswerSchema,
  PLACE_SERVES_ENVIRONMENT,
  PlaceHoldsSchema,
  PlaceServerReplacedSchema,
  PLUGIN_RETIRED_MCP_METHOD,
  PLUGIN_STREAM_MCP_METHOD,
  PluginRetiredAnswerSchema,
  PluginStreamFrameSchema,
  SERVER_SECRET_MCP_METHOD,
  PLACE_SERVER_STATE_ENVIRONMENT,
  PLACE_SERVER_UNKEPT_ENVIRONMENT,
  PLACE_HANDLE_META,
  PLACE_LISTED_HANDLES_META,
  ListedPlaceHandlesSchema,
  type PlaceHandleMeta,
  PlaceHandleMetaSchema,
  type PlaceHandles,
} from "@outer/gate/contracts/place-server"
import {
  confirmKeptCommandStop,
  confirmKeptProcessStop,
  hostedCommandRecord,
  keptCallEnded,
  keptCommandRead,
  keptCommandStatus,
  type KeptCommandRead,
  type KeptRun,
} from "#outer/local-places/keeper"
import { holdPlaceCallQuiet } from "#outer/execution-host/place-call-quiet"
import {
  acknowledgePlaceOutput,
  type HeldPlaceOutput,
  holdPlaceOutput,
  keepPlaceOutput,
  type KeptPlaceOutput,
  keptPlaceOutputDue,
  keptPlaceOutputTail,
  makeHeldPlaceOutput,
  makeKeptPlaceOutput,
  placeOutputFull,
  placeOutputHeld,
  readPlaceOutput,
  takePlaceOutput,
} from "#outer/execution-host/place-output"
import type {
  PlaceError,
  PlaceMcpServerStart,
  PlaceServerKeep,
  PlaceCopies,
  PlaceCopyDiskUsed,
  PlaceCopyEntry,
  PlaceProcess,
  PlaceProcessOwner,
  PlaceProcessStart,
  PlaceResource,
  ExecutableStatus,
  PlaceAnswer,
  PlaceArgument,
  PlaceCallResult,
  PlaceJobNotice,
  PlaceLifecycleState,
  PlaceOperation,
  PlaceExit,
  PlacePortDialed,
  PlaceRuntimePack,
  PlaceToolServerSpec,
  WorkspaceLogicalFolderCapture,
} from "@outer/services/place"
import {
  IGNORE_FILE,
  type IgnoreScope,
  ignoreScope,
} from "@outer/gate/contracts/ignore-scope"
import {
  placeError,
  ingestLogicalWorkspaceContent,
  PLACE_OUTPUT_WAIT_MAX_MS,
  PLACE_WRITE_BLOCK_BYTES,
} from "@outer/services/place"
import {
  PARENT_PLACE_VM,
  type PlaceDeclaration,
  parsePlaceName,
  placeKey,
  printPlaceName,
  TASK_PLACE_SCHEMA_VERSION,
  UNPLACED_PLACE_ID,
  type TaskPlaceChoice,
} from "@outer/gate/contracts/place"
import { attemptEnding } from "#outer/task/persistence/task-stream"
import {
  FolderContentService,
  type FolderContentStore,
  receiveFolderContent,
} from "@outer/services/folder-content"
import {
  makeTaskCopyDirectory,
  readTaskCopyBytes,
  readTaskCopyText,
  removeTaskCopyEntry,
  writeTaskCopyFile,
  writeTaskCopyText,
} from "@outer/services/sandbox/task-copy-entry"
import {
  Cause,
  Clock,
  Config,
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  RcMap,
  Ref,
  Result,
  Schedule,
  Schema,
  Scope,
  Stream,
  Semaphore,
  type Types,
} from "effect"
import {
  SPARE_IDLE_RELEASE,
  TaskPlacePreparation,
} from "#outer/place/preparation"
import {
  taskOfPlaceSlot,
  taskPlaceSlot,
  vmPlaceSlot,
} from "#outer/place/place-slot"
import {
  type OpenPlaceEgress,
  type PreparedTaskPlace,
  TaskPlaceRuntime,
} from "#outer/place/runtime"
import {
  makeVmSetupHarnessInstallsDocumentSchema,
  VM_GUEST_ATTACHED_ROOT,
  VM_GUEST_RUNTIME_ROOT,
  VM_MACOS_GUEST_ATTACHED_ROOT,
  PLACE_RUNTIME_ENVIRONMENT,
  VM_SETUP_HARNESS_INSTALLS_PATH,
  VM_SETUP_HARNESS_ROOT,
} from "@outer/gate/contracts/vm-setup"
import {
  checkedPlaceComputer,
  launchCandidates,
  type PlaceSettingUp,
  OfflinePlace,
  TaskPlaceAuthority,
  type TaskPlaceCheck,
  taskRunsIsolatedOnly,
} from "#outer/execution-host/task-place"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { personRef } from "@outer/gate/contracts/context-identity"
import { leadOwnerId } from "@outer/gate/contracts/lead"
import { announceLeadLinked } from "#outer/lead/lead-intake-signals"
import { pullTaskOnDemand } from "#outer/lead/lead-sync-signals"
import { diagnoseTaskSyncLag } from "#outer/lead/task-sync-faults"
import { TaskCommandService } from "#outer/task/commands/service"
import { TaskQueryService } from "#outer/task/queries/service"
import { standingPlaceWait } from "#outer/vm-setup/attached-places"
import { taskHasLiveAttempt } from "#outer/task/triggers/task-triggers"
import { AppPlaces } from "#outer/app-places/app-places"
import { TaskCopyPlaces } from "#outer/folders/copy-on-edit/task-copy-places"
import { placeCopyListing } from "#outer/folders/copy-on-edit/place-copies"
import { withoutFolders } from "#outer/folders/account-copy-materialization"
import {
  makePlaceCopyReturn,
  type PlaceCopyPosition,
} from "#outer/place/place-copy-return"
import type { PlaceCopyCaptured } from "#outer/place/session-attach"
import {
  SpaceFolderRuntimeService,
  type SpaceFolderRuntimeServiceApi,
} from "#outer/folders/service"
import {
  BEFORE_CHECKOUT_SUFFIX,
  SpaceFolderIdSchema,
} from "@outer/gate/contracts/space-folders"
import {
  openPlaceToolServer,
  type PlacePluginPack,
  type PlacePluginServer,
  type PlaceToolServerClient,
  placeToolNameIs,
  placeToolOfServer,
} from "#outer/execution-host/place-tool-servers"
import {
  placeCallNotReached,
  placeNotReached,
} from "#outer/execution-host/place-not-reached"
import { forgetEndedTurns } from "#outer/execution-host/task-turns"
import { captureNativeExecutableWorkspaces } from "#outer/execution-host/native-executable-workspaces"
import {
  outerRuntimeRoots,
  runtimePackStoreRoot,
} from "#outer/runtime/storage-roots"
import { workspaceHasEnded } from "#outer/execution-host/task-ended"
import { readSpaceIdentity } from "#outer/spaces/space-identity"
import {
  hostedFolderRoot,
  hostedFoldersHeld,
} from "#outer/execution-host/hosted-place-folders"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  afterSqliteTransactionCommit,
  SqliteTransactionContext,
  withoutSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import {
  joinedPlaceLeftSentence,
  joinedPlaceStateIn,
} from "#outer/joined-places/place"
import { isJoinedPlaceProvider } from "#outer/joined-places/provider"
import {
  descendantsOf,
  endDescendantsOf,
  openProcessTable,
  type ProcessRow,
} from "@outer/process-environment/process-tree"
import {
  KEPT_COPY_STAGING_PREFIX,
  keptCopiesInUse,
  keptCopyOf,
  keptCopyStagingLeftBehind,
  keptCopyStagingName,
  openKeptCopyWindow,
  sweepingKeptCopies,
  observeLocalProcessBirth,
  observeLocalProcessCommand,
  terminateObservedLocalProcess,
  withProcessToolsEnvironment,
} from "@outer/services/host-process"
import {
  endPlaceHandlesOfServer,
  forgetPlaceHandlesIn,
  forgetPlaceServerHolder,
  forgetTaskPlaceServerHolders,
  livePlaceHandleHolders,
  markEndedPlaceHandlesListed,
  owedPlaceHandleStops,
  owePlaceHandleStops,
  type PlaceHandleRow,
  placeHandlesOfTask,
  placeHandleStopsDelivered,
  placeServerHolderOf,
  placeServerHolders,
  placeServerHolderExecutables,
  placeServerHoldersOfTaskPlace,
  type PlaceServerHolderKey,
  recordPlaceHandle,
  recordPlaceServerHolder,
  taskIdsWithPlaceHandles,
  liveHandlesNamed,
  liveHandlesOfServerInSpace,
  wakeablePlaceHandles,
} from "#outer/execution-host/place-handles"
import { placeHandleRoutes } from "#outer/execution-host/place-handle-routes"
import {
  askPluginServers,
  makeHostedPluginStreams,
  type PluginCommandInput,
  type PluginCommandOutcome,
  type PluginCommandServer,
  type PluginHandleHeld,
  type PluginHandlesFound,
  type PluginHandlesInput,
  remotePluginStream,
} from "#outer/execution-host/plugin-command-peer"
import {
  freshPlaceVmName,
  holdPlaceVm,
  holdsOfPlaceVm,
  livePlaceVms,
  placeVmGone,
  placeVmNamed,
  placeVmsHeldBy,
  placeVmsOfSpace,
  recordPlaceVm,
  releaseTaskPlaceVms,
  taskIdsHoldingPlaceVms,
  usedPlaceVm,
} from "#outer/execution-host/place-vms"
import { parentTaskIdOf } from "#outer/task/core/task-parent"
import { taskLabel } from "@outer/gate/contracts/task"
import type { SpacePlaceVm } from "@outer/gate/contracts/computer-setup"
import {
  type TaskPlaceCopyInput,
  taskCopyRescan,
  taskPlaceCopyInputs,
  taskPlaceDiskCopies,
} from "#outer/task/invocation/runtime/sandbox-run-input"
import { taskHolderCopy } from "#outer/task/invocation/runtime/runner-folder-edit"
import { takeUpCarriedTaskCopies } from "#outer/task/invocation/runtime/task-branch-take-up"
import {
  type CheckedOutPlaces,
  CheckoutMarksSchema,
  checkedOutPlacesOf,
  type CheckoutFolders,
  checkoutMarksOf,
  holdsAfter,
  leftOutOf,
  type PlaceHolds,
} from "#outer/folders/copy-on-edit/place-holds"
import {
  forgetCarriedPlaceState,
  keepCheckedOutMarks,
  learnCarriedBusy,
  readCarriedBusy,
  readCarriedCheckouts,
  readCheckedOutMarks,
  takeCarriedCheckouts,
  tasksUnknownOn,
  tasksWithCarriedPlaceState,
} from "#outer/fleet/harness-session-carry"
import {
  type TaskCopyEntryOnDisk,
  taskCopyEntriesAt,
} from "#outer/fleet/task-copy-entries"
import {
  callableAdmissionExposure,
  PROGRAM_RUN_ADDRESS,
} from "@outer/gate/contracts/callable-admission"
import { taskToolsAllow } from "#outer/spaces/callable-admission"
import {
  allowedJobGpu,
  jobGpuHostCheck,
  jobPlaceTarget,
} from "#outer/execution-host/job-gpu"
import { argvCommand } from "#outer/execution-host/command-wrappers"
import {
  keptInRealRoots,
  outsideRealRootsMessage,
  PLACE_HARD_LINKED,
  PLACE_OUTSIDE_REAL_ROOTS,
  hardLinkedMessage,
  PlaceFileOutsideRealRoots,
  realRootsCheckOf,
  realRootsFileScript,
  realRootsScript,
  PLACE_WRITE_TRUNCATE,
} from "#outer/execution-host/place-real-roots"
import type { PlaceJobNotices } from "#outer/execution-host/place-job-notices"
import {
  hostCopyRoot,
  type LocalPlaceCopies,
  makeHostPlaceCopies,
  placeTaskFolder,
} from "#outer/execution-host/host-place-copies"
import { layer as platformLayer } from "#outer/crypto/platform/bun-services"
import { removeSealedTree } from "#outer/folders/current-tree-files"
import { combineByLine } from "#outer/folders/copy-on-edit/combine-by-line"
import {
  copiedTaskHolder,
  FOLLOWING_OPERATIONS,
  type PlacePeerFailure,
  PlacesPeerLink,
  commandTransferOperation,
} from "#outer/execution-host/places-peer-link"
import type {
  PlacePeerAction,
  PlacePeerCopy,
  PlacePeerReply,
} from "@outer/gate/contracts/place-peer"
import {
  PLACE_PEER_CONTENT_BYTES,
  PLACE_PEER_HOLD_MS,
  PlacePeerPrewarmSchema,
} from "@outer/gate/contracts/place-peer"
import {
  type JoinedPlaceFacts,
  type PlaceAt,
  placeCannot,
  placeNameOf,
  resolvePlaceName,
  runsAsItsOwner,
  sharedPlaceRefusal,
  unknownPlaceRefusal,
} from "@outer/gate/contracts/space-places"
import { managedCap } from "@outer/gate/contracts/managed-policy"
import {
  type ManagedMcpServerTool,
  ManagedMcpServerToolSchema,
  RUNTIME_PACK_MCP_METHOD,
} from "@outer/gate/contracts/mcp"
import { MESSAGE_FILES_DIRECTORY } from "@outer/gate/contracts/message-send"
import {
  realFolderInTaskFolder,
  TASK_OUTER,
  TASK_TEMPORARY,
} from "#outer/folders/copy-on-edit/task-folder"
import {
  personHome,
  taskCacheEnvironment,
  taskCachesFolder,
} from "#outer/execution-host/task-caches"
import {
  commitEnvironment,
  commitSettingsFiles,
  saysNoCommitter,
} from "#outer/execution-host/commit-settings"
import { type CommitsInFolder, commitsMade } from "#outer/commits/commits-made"
import {
  FolderCommits,
  noCommitterSentences,
} from "#outer/commits/folder-commits"
import { makeShownEdits } from "#outer/execution-host/place-shown-edits"
import {
  listenServedPort,
  loopbackEntrance,
  relayServedConnection,
} from "#outer/execution-host/served-port-relay"
import {
  servedPortKey,
  type ServedPortExposureApi,
} from "#outer/network-options/served-ports"
import { spacePlacePermission } from "@outer/gate/contracts/space-rules"
import * as Crypto from "@outer/utils/crypto"
import { leadDigest } from "@outer/gate/contracts/lead"
import { canonicalJson } from "@outer/utils/canonical-json"
import { CellEgressBroker } from "#outer/egress/cell-egress-broker"
import {
  type HeldEgress,
  heldEgressTasks,
  holdEgress,
  proxyAuthorizationOf,
  releaseHeldEgress,
} from "#outer/egress/held-egress"
import { ownSourceFiles } from "#outer/task/invocation/runtime/own-task-files"
import * as Base64 from "effect/encoding/Base64"
import * as Base64Url from "effect/encoding/Base64Url"
import * as Hex from "effect/encoding/Hex"
import {
  type HostedToolsAsked,
  hostedToolsRefusal,
} from "#outer/execution-host/place-hosted-tools"
import type { OuterPermissionReview } from "#outer/runtime/services/permission-authorization"

export const PLACE_SESSION_IDLE = Duration.minutes(5)

const TASK_ENDED_HEARD_WITHIN = Duration.millis(200)
const CARRIED_JOB_UNSTOPPED =
  "; Outer could not stop it: no instance of its tool server could start, and it does not stop the process that holds other Tasks' and the person's terminals"
const PLUGIN_RETIRED_ANSWERED_WITHIN = Duration.seconds(10)

const TASK_SETTLED = "its Task settled"
const PLUGIN_HANDLES_ANSWERED_WITHIN = Duration.seconds(8)
const TOOL_CALL_ANSWERED_WITHIN = Duration.minutes(11)
const TASK_GONE = "its Task was deleted"
const PLACE_TASK_END_WITHIN = Duration.seconds(10)
const PLACE_COPY_DISK_FIELD = "/action/copies/*/disk"
const OWED_ENDING_RETRY_FIRST = Duration.millis(500)
const OWED_ENDING_RETRY_MOST = Duration.seconds(30)
const PLACE_SERVICES_WAITED_FOR = Duration.minutes(2)
const TASK_COMPUTER_CLOSED = "its Task's computer closed it"
const PLACE_KEPT_OUTPUT_WRITE_BOUND = Duration.seconds(5)
const HOSTED_PLACE_SESSION_IDLE = Duration.times(PLACE_SESSION_IDLE, 2)
const PLACE_SYNC_BEFORE_CLOSE_WITHIN = Duration.seconds(60)
const HOSTED_BASE_READS_AT_ONCE = 4
const HOSTED_BASE_OPEN_TRIES = 8
const PLACE_COPY_NOTE_KEY = "place-copy-note:"
const decodeNotedClash = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      placeId: Schema.String,
      computerId: Schema.String,
      paths: Schema.Array(Schema.String),
    }),
  ),
)
const PLACE_SWEEP_EVERY = Duration.seconds(15)
const HOSTED_HOLD_GRACE = Duration.minutes(1)
const HELD_ENDED_ON_QUIT_WITHIN = Duration.seconds(15)
const QUIT_WHY = "Outer quit"
const SHARED_SERVER_RETIRE_WAIT = Duration.seconds(30)
const CARRIED_JOBS_KEPT = Duration.seconds(10)
const PLACE_DETACHED = "its place was detached from the Task's Space"
const PLACE_RUNNING_ASK_WITHIN = Duration.seconds(5)
const BUSY_ASKED_AGAIN_AFTER_MS = 30_000
const REMOTE_JOBS_ASKED_EVERY = Duration.seconds(10)
const CARRY_SWEEP_EVERY_MS = 60_000
const PLACE_ROOM_CHECK_EVERY = Duration.millis(500)
const LET_GO_SESSION_CHECK_EVERY = Duration.millis(100)
const LET_GO_SESSION_CHECK_LATER = Duration.seconds(1)

const PLACE_SETUP_WAIT_MINUTES = 30
const PLACE_SETUP_WAIT = Duration.minutes(PLACE_SETUP_WAIT_MINUTES)
const PLACE_SETUP_CHECK_EVERY = Duration.seconds(1)
const SHARE_WAIT_SHOWN_AFTER = Duration.seconds(1)
const SHARE_WAIT_CHECK_EVERY = Duration.seconds(1)
const roomWaitStatement = (noRoom: string) =>
  `${noRoom} for this Task yet: the Tasks using it are in their turns or have commands running, so this Task starts there as soon as one of them ends.`
const CHECKOUT_CALLS_WAIT_MS = 10_000
const PLACE_RUN_OUTPUT_MAX_BYTES = 16 * 1_048_576
const FOLDER_TRAILER = "\u001eouter-place-folder:"
const FOLDER_TRAILER_END = "\u001e"
const PLACE_STAGED_FILES = ".outer-place-files"
const PLACE_OWN_FILE_WRITES = 32
const PLACE_OWN_FILE_IN_ONE_SCRIPT_BYTES = 96 * 1024
const PLACE_OWN_FILES_IN_ONE_SCRIPT_BYTES = 640 * 1024

type OwnFileToPlace = {
  readonly relative: string
  readonly content: Uint8Array
  readonly executable: boolean
}

const PLACE_OWN_FILES_PUT = [
  "set -f",
  "outer_nl='",
  "'",
  "outer_start=$1",
  "outer_count=$2",
  "shift 2",
  'for outer_entry in "$outer_start/.outer" "$outer_start/.outer/files" "$outer_start/temporary"; do',
  '  if [ -L "$outer_entry" ] || { [ -e "$outer_entry" ] && [ ! -d "$outer_entry" ]; }; then mv -f -- "$outer_entry" "$outer_entry.before-checkout-$$" || exit 1; fi',
  "done",
  'outer_make="$outer_start$outer_nl$outer_start/.outer$outer_nl$outer_start/.outer/files$outer_nl$outer_start/temporary"',
  "outer_bad=",
  "outer_refused=0",
  'while [ "$outer_count" -gt 0 ]; do',
  "  outer_dir=$outer_start/$1",
  "  shift",
  "  outer_count=$((outer_count - 1))",
  "  outer_skip=0",
  "  IFS=$outer_nl",
  '  for outer_held in $outer_bad; do case "$outer_dir/" in "$outer_held"/*) outer_skip=1 ;; esac; done',
  "  unset IFS",
  '  if [ "$outer_skip" -eq 0 ] && { [ -L "$outer_dir" ] || { [ -e "$outer_dir" ] && [ ! -d "$outer_dir" ]; }; }; then outer_skip=1; fi',
  '  if [ "$outer_skip" -eq 1 ]; then outer_bad="$outer_bad$outer_nl$outer_dir"; else outer_make="$outer_make$outer_nl$outer_dir"; fi',
  "done",
  "IFS=$outer_nl",
  "mkdir -p -- $outer_make || exit 1",
  "unset IFS",
  "outer_executable=",
  'while [ "$#" -ge 3 ]; do',
  "  outer_relative=$1",
  "  outer_mode=$2",
  "  outer_data=$3",
  "  shift 3",
  "  outer_target=$outer_start/$outer_relative",
  "  outer_skip=0",
  '  case "/$outer_relative/" in */../*|*/./*|//*) outer_skip=1 ;; esac',
  "  IFS=$outer_nl",
  '  for outer_held in $outer_bad; do case "$outer_target" in "$outer_held"/*) outer_skip=1 ;; esac; done',
  "  unset IFS",
  '  if [ -L "$outer_target" ] || [ -d "$outer_target" ]; then outer_skip=1; fi',
  '  if [ "$outer_skip" -eq 1 ]; then printf "%s was not put here: a link or folder is in its way\\n" "$outer_relative" >&2; outer_refused=1; continue; fi',
  '  printf "%b" "$outer_data" > "$outer_target" || { outer_refused=1; continue; }',
  '  if [ "$outer_mode" = 755 ]; then outer_executable="$outer_executable$outer_nl$outer_target"; fi',
  "done",
  'if [ -n "$outer_executable" ]; then',
  "  IFS=$outer_nl",
  "  chmod 755 $outer_executable || outer_refused=1",
  "  unset IFS",
  "fi",
  'exit "$outer_refused"',
].join("\n")

const PRINTF_PLAIN_BYTES = new Set([0x09, 0x0a])

function printfEscaped(content: Uint8Array) {
  const parts: Array<string> = []
  for (const byte of content)
    parts.push(
      byte === 0x5c
        ? "\\\\"
        : (byte >= 0x20 && byte <= 0x7e) || PRINTF_PLAIN_BYTES.has(byte)
          ? String.fromCharCode(byte)
          : `\\0${byte.toString(8).padStart(3, "0")}`,
    )
  return parts.join("")
}

function ownFileFolders(files: ReadonlyArray<{ readonly relative: string }>) {
  const folders = new Set<string>()
  for (const file of files) {
    const parts = file.relative.split("/").slice(0, -1)
    for (let depth = 3; depth <= parts.length; depth += 1)
      folders.add(parts.slice(0, depth).join("/"))
  }
  return [...folders].sort(
    (left, right) => left.split("/").length - right.split("/").length,
  )
}

function placeableOwnFile(relative: string) {
  return (
    !relative.includes("\n") &&
    relative
      .split("/")
      .every((part) => part !== "" && part !== "." && part !== "..")
  )
}

export type PlaceRef = {
  readonly placeId: string
  readonly computerId: string
  readonly name: string
  readonly spoken: string
  readonly shown: string
  readonly key: string
  readonly computer: string
  readonly vms?: boolean | undefined
  readonly vm?: string | undefined
}

export type PlaceHostJudge = {
  readonly authorize: (request: {
    readonly permission: string
    readonly patterns: ReadonlyArray<string>
    readonly place: PlaceRef
    readonly review?: OuterPermissionReview | undefined
    readonly scratch?: TemporaryScratchScope | undefined
  }) => Effect.Effect<{
    readonly allowed: boolean
    readonly message?: string
    readonly asks?: PlaceOwnerAsks
    readonly outsideSandbox?: true
  }>
}

export type PlaceHostedFolders = {
  readonly used: (folderIds: ReadonlyArray<string>) => Effect.Effect<void>
  readonly listed: (
    folderId: string,
    digests: ReadonlyArray<string>,
  ) => Effect.Effect<void>
  readonly hold: (
    holder: string,
    digests: ReadonlyArray<string>,
  ) => Effect.Effect<void>
  readonly release: (holder: string) => Effect.Effect<void>
}

export type PlaceHostRequest = {
  readonly fromComputer: string
  readonly personId: string
  readonly taskId: string
  readonly placeId: string
  readonly action: PlacePeerAction
  readonly holds: boolean
  readonly judge: PlaceHostJudge
  readonly content: FolderContentStore | null
  readonly hosted?: PlaceHostedFolders | null
  readonly bases: {
    readonly apply: SpaceFolderRuntimeServiceApi["applyHostedFolderBase"]
    readonly keep: SpaceFolderRuntimeServiceApi["keepHostedFolderBase"]
    readonly used: SpaceFolderRuntimeServiceApi["hostedFolderBasesUsed"]
  } | null
}

export type PlaceJudge = {
  readonly local: string | undefined
  readonly intend: (place: PlaceRef) => Effect.Effect<{
    readonly disposition: "recorded" | "interrupted" | "kept"
    readonly message?: string
    readonly kept?: KeptRun
  }>
  readonly authorize: (request: {
    readonly permission: string
    readonly patterns: ReadonlyArray<string>
    readonly place: PlaceRef
    readonly commandContext?: string
    readonly asks?: PlaceOwnerAsks
    readonly say?: string | undefined
    readonly review?: OuterPermissionReview | undefined
    readonly scratch?: TemporaryScratchScope | undefined
  }) => Effect.Effect<{
    readonly allowed: boolean
    readonly message?: string
    readonly outsideSandbox?: true
  }>
  readonly finish: (place: PlaceRef) => Effect.Effect<void>
}

export type PlaceOwnerAsks = "ask_for_approval" | "approve_for_me"

export type PlaceCopyServices =
  | Effect.Services<ReturnType<typeof taskPlaceCopyInputs>>
  | FolderCommits
  | SpaceFolderRuntimeService
  | FolderContentService

export type PlacePluginData = (
  callId: string,
  params: Schema.Json | undefined,
) => Effect.Effect<Schema.Json, Error>

export type PlaceCall = {
  readonly taskId: string
  readonly toolCallId: string
  readonly placeId: string
  readonly localOnly?: boolean | undefined
  readonly operation: PlaceOperation
  readonly pluginServer?: PlacePluginServer | undefined
  readonly pluginPack?: PlacePluginPack | undefined
  readonly pluginData?: PlacePluginData | undefined
  readonly judge: PlaceJudge
  readonly services?: Context.Context<PlaceCopyServices> | undefined
  readonly attemptId?: string
  readonly secret?: PlaceSecretSend | undefined
  readonly approvedBy?: string | undefined
  readonly context?: true | undefined
  readonly person?: string | undefined
  readonly waiting?:
    | ((statement: string | null) => Effect.Effect<void>)
    | undefined
}

export type PlaceHandleAsk = {
  readonly attemptId: string
  readonly taskId: string
  readonly server: { readonly tool: string } | { readonly serverId: string }
  readonly name: string
  readonly arguments: Readonly<Record<string, Schema.Json>>
  readonly named: string | undefined
  readonly today: string | undefined
}

export type PlaceHeldRecord = {
  readonly id: string
  readonly mode: string | undefined
}

export type PlaceEndedRecord = {
  readonly id: string
  readonly reason: string
}

export type PlaceHandleRoute =
  | { readonly kind: "none" }
  | {
      readonly kind: "held"
      readonly place: string
      readonly name: string
      readonly recorded: PlaceHeldRecord
    }
  | { readonly kind: "refused"; readonly message: string }
  | {
      readonly kind: "list"
      readonly places: ReadonlyArray<{
        readonly place: string
        readonly name: string
        readonly recorded: ReadonlyArray<PlaceHeldRecord>
      }>
      readonly ended: ReadonlyArray<PlaceEndedRecord>
    }

type HeldHandle = {
  readonly releaseOn: "attempt_stop" | "task_end"
  readonly key: string
  readonly vm: string | undefined
  readonly mode: string | undefined
  readonly spaceId: string
  ended: string | undefined
  endedListed: boolean
  stopOwed: boolean
}

type ServerHandles = {
  readonly handles: PlaceHandles
  readonly wake: string | undefined
  readonly ids: Map<string, HeldHandle>
}

const decodeHandleResult = Schema.decodeUnknownOption(
  Schema.Struct({
    _meta: Schema.Struct({
      [PLACE_HANDLE_META]: Schema.optionalKey(PlaceHandleMetaSchema),
      [PLACE_LISTED_HANDLES_META]: Schema.optionalKey(ListedPlaceHandlesSchema),
    }),
  }),
)

const NO_HANDLE_ROUTE: PlaceHandleRoute = { kind: "none" }

const decodeTaskEndAnswer = Schema.decodeUnknownOption(PlaceTaskEndAnswerSchema)

const decodeHolderWords = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
)

type HolderProgram = {
  readonly executable: string
  readonly entry: string
  readonly stateFolder: string
}

type HolderLook = {
  readonly executable: string
  readonly words: ReadonlyArray<string>
}

type ObservedHolder = HolderLook & {
  readonly processId: number
  readonly birthIdentity: string
}

const KeptBindsSchema = Schema.fromJsonString(
  Schema.Struct({
    binds: Schema.Array(Schema.String),
    needs: Schema.optional(Schema.Array(Schema.String)),
    init: Schema.optional(Schema.String),
  }),
)

const readProcessRows = Effect.acquireUseRelease(
  openProcessTable,
  (table) => Effect.sync(() => table.read() ?? []),
  (table) => table.close,
)

function ancestorsOf(rows: ReadonlyArray<ProcessRow>, processId: number) {
  const parents = new Map(rows.map((row) => [row.pid, row.ppid]))
  const found = new Set<number>()
  for (
    let at = parents.get(processId);
    at !== undefined && at > 1 && !found.has(at);
    at = parents.get(at)
  )
    found.add(at)
  return found
}

function birthOrder(birthIdentity: string) {
  const parts = birthIdentity.split(":")
  const last = parts.at(-1) ?? "0"
  return parts[0] === "darwin"
    ? BigInt(parts[1] ?? "0") * 1_000_000n + BigInt(last)
    : BigInt(last)
}

const runsHolderProgram = (look: HolderLook, program: HolderProgram) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const real = (path: string) =>
      fs.realPath(path).pipe(Effect.orElseSucceed(() => path))
    const entry = look.words[1]
    return (
      look.words.length >= 3 &&
      entry !== undefined &&
      look.words.at(-1) === program.stateFolder &&
      (yield* real(look.executable)) === (yield* real(program.executable)) &&
      (yield* real(entry)) === (yield* real(program.entry))
    )
  })

const holderAmongDescendants = (
  program: HolderProgram,
  instanceRoot: number | undefined,
) =>
  Effect.gen(function* () {
    const rows = yield* readProcessRows
    const found: Array<ObservedHolder> = []
    const ours = descendantsOf(rows, process.pid)
    const seen = new Set(ours.map((row) => row.pid))
    const instances =
      instanceRoot === undefined || seen.has(instanceRoot)
        ? []
        : descendantsOf(rows, instanceRoot).filter((row) => !seen.has(row.pid))
    for (const row of [...ours, ...instances]) {
      const look = yield* observeLocalProcessCommand(row.pid).pipe(
        Effect.orElseSucceed(() => null),
      )
      if (
        look?.kind !== "observed" ||
        !(yield* runsHolderProgram(look, program))
      )
        continue
      const birthIdentity = yield* observeLocalProcessBirth(row.pid).pipe(
        Effect.orElseSucceed(() => null),
      )
      if (birthIdentity !== null)
        found.push({
          processId: row.pid,
          birthIdentity,
          executable: look.executable,
          words: look.words,
        })
    }
    return found.toSorted((a, b) =>
      birthOrder(b.birthIdentity) > birthOrder(a.birthIdentity) ? 1 : -1,
    )[0]
  })

const sameWords = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left.length === right.length && left.every((word, at) => word === right[at])

const noHandleRows: ReadonlyArray<PlaceHandleRow> = []

const noEndedRows: ReadonlyArray<{
  readonly taskId: string
  readonly handleId: string
  readonly blocksSettle: boolean
}> = []

export type PlaceSecretSend = {
  readonly fill: (operation: PlaceOperation) => PlaceOperation
  readonly site?: (site: string | null) => Effect.Effect<string | null>
}

export type PlaceToolServerResolver = (input: {
  readonly taskId: string
  readonly placeId: string
  readonly serverId: string
  readonly name: string
}) => Effect.Effect<
  | {
      readonly kind: "plugin"
      readonly server: PlacePluginServer
      readonly pack: PlacePluginPack
      readonly turn: string | undefined
    }
  | { readonly kind: "refused"; readonly message: string }
>

export type PlaceToolListing = {
  readonly taskId: string
  readonly placeId: string
  readonly serverName: string
  readonly server:
    | {
        readonly kind: "spec"
        readonly spec: {
          readonly key: string
          readonly argv: ReadonlyArray<string>
          readonly environment: Readonly<Record<string, string>>
        }
      }
    | { readonly kind: "plugin"; readonly server: PlacePluginServer }
  readonly pluginPack?: PlacePluginPack | undefined
  readonly services?: Context.Context<PlaceCopyServices> | undefined
  readonly openOnly?: true
}

export const PLACE_NOT_OPEN_FOR_LISTING =
  "This Task has not opened the place for its work, so its tool servers are not listed there now."

const ListedPlaceToolsSchema = Schema.Struct({
  tools: Schema.Array(ManagedMcpServerToolSchema),
  nextCursor: Schema.optional(Schema.String),
})
const decodeListedPlaceTools = Schema.decodeUnknownOption(
  ListedPlaceToolsSchema,
)
const PLACE_TOOL_LIST_PAGES = 32

export type PlaceBeforeOperation = (input: {
  readonly taskId: string
  readonly own: string | undefined
  readonly place: PlaceRef
  readonly folder: string
  readonly operation: PlaceOperation
}) => Effect.Effect<void, PlaceFailure>

export type PlaceAdopted = {
  readonly processId: string
  readonly earlier: Uint8Array
  readonly from: PlaceOutputOffsets
}

type CommandHandOver = PlaceAdopted & {
  readonly key: string
  readonly attemptId: string
  readonly place: PlaceRef
  readonly command: string
}

type PlaceHandedOver = CommandHandOver & {
  readonly placed: TaskPlaceProcess
}

type RemoteHandedOver = CommandHandOver & {
  readonly holderSlot: string
  readonly process: RemoteProcess
}

export type PlaceRunningProcess = {
  readonly placeId: string
  readonly place: string
  readonly processId: string
  readonly command: string
  readonly startedAt: number
}

export type HeldTaskPlace = {
  readonly place: string
  readonly key: string
  readonly name: string
  readonly changedAt: number
  readonly inTaskFolder: boolean
  readonly elsewhere: boolean
  readonly folder: string
  readonly temporaryLinkName: string
  readonly temporaryTarget: string
}

export class TaskPlaceFileUnread extends Data.TaggedError(
  "TaskPlaceFileUnread",
)<{
  readonly reason: "absent" | "linked" | "failed"
  readonly message: string
}> {}

function placesSentence(names: ReadonlyArray<string>) {
  return names.length === 0
    ? ""
    : ` This Task's places are ${names.join(", ")}.`
}

function taskFileAbsentMessage(path: string, placeName: string) {
  return `${path} is not in this Task's folder in ${placeName}.`
}

function taskFileNotOrdinaryMessage(path: string, placeName: string) {
  return `${path} is not an ordinary file in this Task's folder in ${placeName} (a link is never followed).`
}

function taskFileRefusal(path: string, message: string) {
  if (message.startsWith(`${path} is not in this Task's folder in `))
    return "absent" as const
  return (message.startsWith(
    `${path} is not an ordinary file in this Task's folder in `,
  ) &&
    message.endsWith(" (a link is never followed).")) ||
    (message.startsWith("In ") &&
      (message.includes(
        `, ${path} is a file that also has a name outside this Task's folder (a hard link)`,
      ) ||
        message.includes(
          `, ${path} leads through a link out of this Task's folder to `,
        )))
    ? ("linked" as const)
    : ("failed" as const)
}

export type PlaceSessionView = {
  readonly taskId: string
  readonly placeId: string
  readonly folder: string
  readonly startedAt: number
  readonly lastCallAt: number
  readonly runningProcesses: number
}

export type PlaceDescription = {
  readonly placeId: string
  readonly jobGpu?: string
  readonly bareId: string
  readonly computerId: string
  readonly name: string
  readonly spoken: string
  readonly computer: string
  readonly os: string | null
  readonly architecture: string | null
  readonly shell: string
  readonly folder: string | null
  readonly state: "running" | "starting" | "idle" | "asleep" | "unreachable"
  readonly waiting?: string
  readonly default: boolean
  readonly inUse: boolean
  readonly permission: string
  readonly webAccess: boolean
  readonly refusal: string | null
  readonly app?: string
  readonly cannot?: ReadonlyArray<string>
  readonly notHosting?: string
  readonly tools?: ReadonlyArray<PlaceToolGroup>
  readonly toolsNotHere?: ReadonlyArray<PlaceToolAbsence>
  readonly joined?: JoinedPlaceFacts
  readonly size?: PlaceSizeView
}

export type PlaceSizeView = {
  readonly cpuCount: number
  readonly memoryBytes: number
  readonly of: "vm_chosen" | "vm_default" | "computer"
}

export type PlaceDescribeOptions = {
  readonly tools?: boolean
  readonly jobDevices?: boolean
  readonly only?: string
  readonly hosted?: HostedToolsAsked
  readonly commands?: boolean
  readonly machinesOnly?: boolean
}

export type PlaceToolGroup = {
  readonly name: string
  readonly tools: number | null
  readonly pending?: true
}

export type PlaceToolAbsence = {
  readonly name: string
  readonly reason: string
}

export type PlaceToolLister = {
  readonly places: (input: {
    readonly taskId: string
    readonly personId: string
    readonly spaceId: string
    readonly places: ReadonlyArray<{
      readonly placeId: string
      readonly declaration: PlaceDeclaration
      readonly off: ReadonlyArray<string>
      readonly webAccess: boolean
    }>
  }) => Effect.Effect<
    ReadonlyMap<
      string,
      {
        readonly groups: ReadonlyArray<PlaceToolGroup>
        readonly notHere: ReadonlyArray<PlaceToolAbsence>
      }
    >
  >
  readonly gateway: (input: {
    readonly taskId: string
    readonly personId: string
    readonly spaceId: string
  }) => Effect.Effect<ReadonlyArray<PlaceToolGroup>>
  readonly space: (input: {
    readonly personId: string
    readonly spaceId: string
    readonly declaration: PlaceDeclaration
  }) => Effect.Effect<ReadonlyArray<PlaceToolServerChoice>>
}

export type PlaceToolServerChoice = {
  readonly serverId: string
  readonly name: string
  readonly tools: number | null
  readonly cannot?: string
}

const PLACE_BASIC_TOOLS: ReadonlyArray<PlaceToolGroup> = [
  { name: "shell", tools: null },
  { name: "files", tools: null },
]

export class PlaceFailure extends Data.TaggedError("PlaceFailure")<{
  readonly code: "unreachable" | "refused" | "interrupted" | "failed"
  readonly message: string
  readonly notSent?: true
  readonly callUnknown?: true
  readonly hostedGone?: ReadonlyArray<string>
}> {}

class PlaceCallStarts extends Context.Reference<
  { started: number } | undefined
>("@outer/distro/PlaceCallStarts", { defaultValue: () => undefined }) {}

class PlaceUnopened extends Data.TaggedError("PlaceUnopened")<{
  readonly place: PlaceRef
}> {}

type PlaceProcessNotice = {
  readonly parts: PlaceJobNotice
  readonly key: string
}

type CollectedOutput = {
  readonly stdout: Array<Uint8Array>
  readonly stderr: Array<Uint8Array>
  readonly sizes: { stdout: number; stderr: number }
}

type KeptProcessOutput = {
  readonly output: KeptPlaceOutput
  readonly write: (tail: Uint8Array) => Effect.Effect<void, PlaceFailure>
}

type TaskPlaceProcess = {
  owner: PlaceSession
  readonly processId: string
  readonly toolServer: boolean
  readonly takenOver: boolean
  readonly process: PlaceProcess
  readonly scope: Scope.Closeable
  readonly output: HeldPlaceOutput
  kept: KeptProcessOutput | null
  readonly collected: CollectedOutput | null
  readonly notice: PlaceProcessNotice | null
  readonly startedAt: number
  command: string
  attemptId?: string | undefined
  adoptionKey?: string | undefined
  held: string
  exit: PlaceExit | null
  jobs: boolean
  readonly serverJobs: Map<string, PlaceServerJob>
  lost: string | null
  stopped: boolean
  refusedAtTop: boolean
  readAt: number
  reads: number
  endedUnread: string | null
  changed: Deferred.Deferred<void>
  freed: Deferred.Deferred<void>
  readonly toolCallId: string | null
  promised: boolean
}

type PlaceServerJob = {
  readonly taskId: string
  readonly job: string
  readonly command: string
  readonly startedAt: number
  readonly stop: Uint8Array
}

type PlaceCopy = {
  readonly key: string
  readonly holderTaskId: string
  readonly folderId: string
  readonly access: "read_only" | "read_write"
  readonly primary: boolean
  readonly root: string
  readonly given: TaskPlaceCopyInput["given"] | null
  readonly whole?: TaskPlaceCopyInput["given"]
  readonly leftOut?: ReadonlyArray<string>
  readonly prewarmed?: FolderBaseApplied
  readonly onDisk?: true
}

type GivenPlaceCopy = PlaceCopy & {
  readonly given: TaskPlaceCopyInput["given"]
}

const FolderImageLabelSchema = Schema.fromJsonString(PlacePeerPrewarmSchema)

function placeReplyTold(reply: PlacePeerReply) {
  switch (reply.kind) {
    case "unopened":
      return "it answered that this Task's place is not open there."
    case "closed":
      return "it answered that it had closed this Task's place there."
    case "refused":
      return `it refused: ${reply.message}`
    case "needs":
      return `it answered that it first needs ${reply.digests.length} of this Task's files.`
    case "clash":
      return `it answered that ${reply.paths.join(", ")} clashed there.`
    default:
      return `it answered with ${reply.kind} instead.`
  }
}

function prewarmedOfDisk(
  disk: PlaceCopyDiskUsed | undefined,
): FolderBaseApplied | undefined {
  if (disk === undefined || disk.label === null) return undefined
  return Option.getOrUndefined(
    Schema.decodeUnknownOption(FolderImageLabelSchema)(disk.label),
  )
}

const DISK_CACHE_FOLDER = ".visor-disk/cache/bun"

function diskCacheOf(
  copies: ReadonlyArray<Pick<PlaceCopy, "onDisk" | "primary" | "root">>,
): Readonly<Record<string, string>> {
  const onDisk = copies.filter((copy) => copy.onDisk === true)
  const chosen = onDisk.find((copy) => copy.primary) ?? onDisk[0]
  return chosen === undefined
    ? {}
    : { BUN_INSTALL_CACHE_DIR: `${chosen.root}/${DISK_CACHE_FOLDER}` }
}

function inTaskFolderOf(folder: string, root: string) {
  return root !== folder && insideFolder(folder, root)
}

function startsInTaskFolder(session: PlaceSession | RemoteSession) {
  if (session.copied?.copies.some((copy) => copy.primary) === true) return true
  return "laidOut" in session
    ? session.laidOut ||
        (session.taskFolder !== undefined &&
          session.folder === session.taskFolder)
    : true
}

function copiedFolderPaths(session: {
  readonly folder: string
  readonly copied: { readonly copies: ReadonlyArray<PlaceCopy> } | null
}) {
  return (session.copied?.copies ?? []).map((copy) => ({
    folderId: copy.folderId,
    path: copy.root,
    leftOut: copy.leftOut ?? [],
  }))
}

function checkedOutFolderPaths(
  session: {
    readonly folder: string
    readonly copied: { readonly copies: ReadonlyArray<PlaceCopy> } | null
  },
  told: WeakSet<PlaceCopy>,
) {
  return (session.copied?.copies ?? []).map((copy) => {
    const shown = {
      folderId: copy.folderId,
      path: copy.root,
      leftOut: copy.leftOut ?? [],
    }
    if (copy.prewarmed === undefined || told.has(copy)) return shown
    told.add(copy)
    return { ...shown, prewarmed: copy.prewarmed }
  })
}

function writableCopies(copies: ReadonlyArray<PlaceCopy>) {
  return copies.filter(
    (copy): copy is GivenPlaceCopy =>
      copy.access === "read_write" && copy.given !== null,
  )
}

type TaskPlaceCopies = {
  readonly copies: ReadonlyArray<PlaceCopy>
  readonly surface: LocalPlaceCopies
  listing: (folderId: string) => Map<string, HeldCopyEntry> | undefined
  position?: (folderId: string) => PlaceCopyPosition | undefined
  token: object | null
}

type HeldCopyEntry = PlaceCopyEntry

type PlaceCallNames = {
  readonly session: PlaceSession
  readonly toolCallId: string
  readonly strings: ReadonlySet<string>
}

type PlaceServer = {
  readonly key: string
  readonly name: string
  readonly label: string
  readonly client: PlaceToolServerClient
  readonly owner: PlaceSession
  readonly shared: boolean
  readonly calls: Map<string, PlacePluginData>
  readonly named: Map<string, PlaceCallNames>
  readonly tasks: Set<string>
  readonly turns: Map<string, string>
  readonly jobs: Map<string, PlaceServerJob>
  readonly streams: Map<
    string,
    (frame: Schema.Json | undefined) => Effect.Effect<void>
  >
  readonly describes: ReadonlySet<string>
  readonly forWork: boolean
  readonly egress: HeldEgress | undefined
  readonly processId: string
  readonly holder: ServerHolder | undefined
  holds: number
  replaced: boolean
  retiringSince: number | null
  inFlight: number
  lastCallAt: number
}

type ServerHolding = {
  count: number
  server: PlaceServer | null
  reported: boolean
}

type KeptServer = {
  readonly keep: PlaceServerKeep
  readonly runtime: string | undefined
  readonly packageRoot: string
}

type ServerHolder = {
  readonly key: PlaceServerHolderKey
  readonly program: HolderProgram | undefined
}

type CarriedServerJobs = {
  readonly name: string
  readonly spaceId: string
  readonly placeId: string
  readonly owner: PlaceSession
  readonly shared: boolean
  readonly holder: ServerHolder | undefined
  readonly jobs: Map<string, PlaceServerJob>
  reportedAt: number | null
}

type PlacePluginServerStart = {
  readonly build: string
  readonly own?: PlaceOwnServer
  readonly inGuest?: boolean
  readonly guestServesTask?: boolean
  readonly describes?: ReadonlyArray<string> | undefined
  readonly wake?: string | undefined
  readonly forWork?: boolean
}

type PreparedPlaceServer = {
  readonly spec: {
    readonly key: string
    readonly argv: ReadonlyArray<string>
    readonly environment: Readonly<Record<string, string>>
  }
  readonly plugin?: PlacePluginServerStart
}

type PreparedPluginServer = PreparedPlaceServer & {
  readonly plugin: PlacePluginServerStart
  readonly turn?: string | undefined
}

type PlacePackLocation = {
  readonly path: string
  readonly readPaths: ReadonlyArray<string>
  readonly version: string | null
}

type PlacePacks = {
  readonly host: boolean
  readonly packs: PreparedTaskPlace["packs"]
  readonly binding: PreparedTaskPlace["binding"]
  readonly copyRoots: RuntimePackGuestCopyRoots
  readonly located: Map<string, PlacePackLocation>
}

type LocatedPlacePack = PlaceRuntimePack & PlacePackLocation

type PlaceOwnServer = {
  readonly servesTask: boolean
  readonly start: Omit<PlaceMcpServerStart, "packs">
  readonly cwd: string
  readonly locatePacks: (
    use: Scope.Scope,
  ) => Effect.Effect<ReadonlyArray<LocatedPlacePack>, PlaceFailure>
}

type EndedPlaceProcess = {
  readonly stdout: number
  readonly stderr: number
  readonly exit: PlaceExit
  readonly reason: string | null
  readonly at: number
}

const PLACE_ENDED_KEPT_MS = 60_000
const PLACE_READER_RETURNS_WITHIN_MS = 120_000
const PLACE_UNREAD_ENDED =
  "The place ended this command because its output was full and nobody read it for 2 minutes, so it could not go on."

type PlaceSession = {
  readonly slot: string
  readonly taskId: string
  readonly spaceId: string
  services: Context.Context<PlaceCopyServices> | undefined
  readonly place: PlaceRef
  readonly physical: Pick<
    PlaceResource,
    | "startProcess"
    | "keptToolServer"
    | "instanceId"
    | "quietForMs"
    | "placeCopies"
    | "sharedHostFolder"
    | "connectPort"
    | "reach"
    | "lookupExecutable"
    | "prepareCommands"
    | "confinesCommands"
    | "leavesSandbox"
    | "processMounts"
    | "workspacePathBindings"
    | "processRoot"
  >
  readonly folder: string
  readonly taskFolder: string | undefined
  readonly messageFiles: { readonly holderTaskId: string } | undefined
  readonly files:
    | ((operation: PlaceOperation) => Effect.Effect<PlaceAnswer, Error>)
    | undefined
  readonly checkoutReady: Effect.Effect<void, PlaceFailure>
  filesReady: boolean
  copied: TaskPlaceCopies | null
  hostedFor: string | null
  hostedPersonId?: string | null
  readonly offlineBirthValid?: Effect.Effect<boolean> | undefined
  readonly hostedContent: FolderContentStore | null
  onDisk: object | null
  environment: Readonly<Record<string, string>>
  temporaryLink?: ShortTemporary
  readonly egressAuthority: string | undefined
  readonly confined: boolean
  readonly packs: PlacePacks
  readonly scope: Scope.Closeable
  readonly processes: Map<string, TaskPlaceProcess>
  readonly ended: Map<string, EndedPlaceProcess>
  readonly startedAt: number
  readonly tell?:
    | ((notice: {
        readonly key: string
        readonly text: string
      }) => Effect.Effect<void>)
    | undefined
  cwd: string
  cwdAttemptId?: string | undefined
  runsProgram?: boolean | undefined
  readonly realFolders: Set<string>
  readonly laidOut: boolean
  lastCallAt: number
  lastChangeAt: number
  inFlight: number
  leaving: boolean
  outputReads: number
  processCount: number
  watches: number
  readonly watching: Set<Fiber.Fiber<void>>
  readonly watchedJobs: Map<
    string,
    { readonly command: string; readonly startedAt: number }
  >
  readonly keptJobs: Map<string, TaskPlaceProcess>
  readonly host: PlaceSession | null
  readonly guests: Set<PlaceSession>
  claimedGuestPorts?: Set<number>
  readonly openEgress: OpenPlaceEgress | undefined
  readonly ports: Map<number, ServedPortOpen>
  vm?: string | undefined
  vmFolder?: string | undefined
  ownFiles?: boolean | undefined
}

type ServedPortOpen = {
  readonly port: number
  web: boolean
  readonly hostPort: number
  readonly scope: Scope.Closeable
  readonly openedAt: number
  readonly closed: Deferred.Deferred<void>
}

export type PeerPortDial = (input: {
  readonly computerId: string
  readonly personId: string
  readonly spaceId: string
  readonly taskId: string
  readonly placeId: string
  readonly port: number
}) => Effect.Effect<PlacePortDialed, PlaceError>

export type HostedPortStream =
  | { readonly kind: "refused"; readonly message: string }
  | {
      readonly kind: "open"
      readonly dialed: PlacePortDialed
      readonly closed: Effect.Effect<void>
    }

type PlaceCopyHolder = Pick<
  PlaceSession,
  "taskId" | "place" | "services" | "copied" | "cwd" | "folder"
>

type PlaceCommandRun = (
  command: string,
) => Effect.Effect<
  { readonly exitCode: number | null; readonly stderr: string },
  PlaceFailure
>

function placeShellQuoted(text: string) {
  return `'${text.replaceAll("'", "'\\''")}'`
}

function linkedTopsCommand(root: string, tops: ReadonlyArray<string>) {
  return [
    `cd -- ${placeShellQuoted(root)} || exit 1`,
    `set -- ${tops.map(placeShellQuoted).join(" ")}`,
    'for top do if [ -n "$(find "./$top" \\( -name .git -o -name .jj \\) -prune -o -type f -links +1 -print 2>/dev/null | head -n 1)" ]; then printf "%s\\n" "$top" >&2; fi; done',
    "exit 0",
  ].join("\n")
}

function linkedTopsIn(input: {
  readonly run: PlaceCommandRun
  readonly root: string
  readonly tops: ReadonlyArray<string>
  readonly placeName: string
}) {
  return input.run(linkedTopsCommand(input.root, input.tops)).pipe(
    Effect.mapError((cause) => new Error(cause.message)),
    Effect.flatMap((ran) => {
      if (ran.exitCode !== 0)
        return Effect.fail(
          new Error(
            `${input.placeName} could not say which of its prewarmed build's files also have a name outside the Folder${ran.stderr.trim().length > 0 ? `: ${ran.stderr.trim().slice(-400)}` : ""}`,
          ),
        )
      const asked = new Set(input.tops)
      return Effect.succeed(
        new Set(
          ran.stderr
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => asked.has(line)),
        ),
      )
    }),
  )
}

type RemoteProcess = {
  readonly toolCallId: string
  readonly attemptId: string | undefined
  readonly command: string
  readonly startedAt: number
  readonly toolServer: boolean
  readonly tracksFolder: boolean
}

type RemoteSession = {
  readonly slot: string
  readonly taskId: string
  readonly personId: string
  readonly services: Context.Context<PlaceCopyServices> | undefined
  readonly place: PlaceRef
  readonly folder: string
  copied: TaskPlaceCopies | null
  readonly startedAt: number
  readonly running: Map<string, RemoteProcess>
  readonly ports: Map<number, ServedPortOpen>
  cwd: string
  runsProgram?: boolean | undefined
  programAttemptId?: string | undefined
  lastCallAt: number
  lastChangeAt: number
  inFlight: number
  outputReads: number
}

type MadeHere = Effect.Success<ReturnType<NonNullable<PlaceCopies["madeHere"]>>>

function samePlaceEntry(
  left: HeldCopyEntry | undefined,
  right: HeldCopyEntry | undefined,
) {
  if (left === undefined || right === undefined) return left === right
  if (left.kind !== right.kind) return false
  if (left.kind === "file" && right.kind === "file")
    return left.contentDigest === right.contentDigest
  if (left.kind === "symlink" && right.kind === "symlink")
    return left.target === right.target
  return true
}

type ClashesFound = { clashes: ReadonlyArray<string> }

type HostedName = Extract<
  PlacePeerAction,
  { readonly kind: "open" }
>["names"][number]

type HostedOpening = Pick<
  PlaceHostRequest,
  "taskId" | "personId" | "fromComputer" | "content" | "bases"
> & {
  readonly copies: ReadonlyArray<PlacePeerCopy>
  readonly names: ReadonlyMap<string, HostedName>
  readonly madeHere?: ReadonlyMap<string, MadeHere>
  readonly remembered?: boolean
  readonly tell: (notice: {
    readonly key: string
    readonly text: string
  }) => Effect.Effect<void>
}

type RemoteAttempt = { programAttemptId?: string; receiptAttemptId?: string }

type HostedCall = {
  readonly caller: Pick<
    PlaceHostRequest,
    "taskId" | "placeId" | "fromComputer" | "personId"
  >
  readonly digest?: string
  readonly done: Deferred.Deferred<PlaceCallResult>
  readonly startedAt: number
}

const latin1 = new TextDecoder("latin1")
const utf8 = new TextDecoder()
const TASK_FILE_NOT_ORDINARY = 3
const TASK_FILE_CHANGED = 4
const TASK_FILE_ABSENT = 5
const TASK_FILE_PRESENT = '[ -e "$1" ] || [ -L "$1" ] || exit 5'
const TASK_FILE_READ = [
  'held() { stat -c "%s:%i:%Y:%Z:%h" -- "$1" 2>/dev/null || stat -f "%z:%i:%m:%c:%l" -- "$1" 2>/dev/null; }',
  '[ -f "$1" ] && [ ! -L "$1" ] || exit 3',
  'before=$(held "$1") || exit 3',
  'case "$before" in *:1) ;; *) exit 3 ;; esac',
  'if [ "$2" -gt 0 ]; then tail -c +"$(($2 + 1))" <&3; else cat <&3; fi | if [ -n "$3" ]; then head -c "$3"; else cat; fi',
  '[ "$(held "$1")" = "$before" ] || exit 4',
  'printf "%s" "$before" >&2',
].join("\n")

function bytesOfLatin1(text: string) {
  const bytes = new Uint8Array(text.length)
  for (let index = 0; index < text.length; index += 1)
    bytes[index] = text.charCodeAt(index)
  return bytes
}

function decodeBase64(text: string) {
  return Base64.decode(text).pipe(
    Result.mapError(
      () =>
        new PlaceFailure({
          code: "refused",
          message: "The data given for this place is not base64.",
        }),
    ),
  )
}

const PLACE_TASK_FOLDER_MADE = [
  'mkdir -p -- "$1" || exit 1',
  "shift",
  'for entry in "$@"; do',
  '  if [ -L "$entry" ] || { [ -e "$entry" ] && [ ! -d "$entry" ]; }; then mv -f -- "$entry" "$entry.before-checkout-$$" || exit 1; fi',
  '  mkdir -p -- "$entry" || exit 1',
  "done",
].join("\n")

const laidOutEntries = (folder: string, checkedOut: boolean) => [
  folder,
  ...(checkedOut
    ? [`${folder}/${TASK_OUTER}`, `${folder}/${MESSAGE_FILES_DIRECTORY}`]
    : []),
  `${folder}/${TASK_TEMPORARY}`,
]

const IN_BASH_WHERE_PRESENT =
  'if command -v bash >/dev/null 2>&1; then exec bash -c "$0" "$@"; fi; exec /bin/sh -c "$0" "$@"'

function temporaryEnvironment(
  folder: string | undefined,
): Readonly<Record<string, string>> {
  return folder === undefined
    ? {}
    : {
        TMPDIR: folder,
        TMP: folder,
        TEMP: folder,
        TMPPREFIX: `${folder}/zsh`,
      }
}

const ContextFolderSchema = Schema.Struct({
  folder: Schema.String,
})

const McpWorkdirArgumentsSchema = Schema.Struct({
  input: Schema.Struct({
    workdir: Schema.optional(Schema.String),
  }),
})

const McpTextResultSchema = Schema.Struct({
  content: Schema.optional(
    Schema.Array(
      Schema.Struct({
        type: Schema.optional(Schema.String),
        text: Schema.optional(Schema.String),
      }),
    ),
  ),
})

const McpBashStreamResultSchema = Schema.fromJsonString(
  Schema.Struct({
    stdout: Schema.optional(Schema.String),
    stderr: Schema.optional(Schema.String),
  }),
)

const PLACED_FOLDER_TRAILER = /\n?\u001e([^\u001e\n]+)\u001e\s*$/u

function placedBashResultFolder(result: unknown): string | undefined {
  const decoded = Schema.decodeUnknownOption(McpTextResultSchema)(result)
  if (Option.isNone(decoded)) return undefined
  const text = (decoded.value.content ?? [])
    .map((part) => part.text ?? "")
    .join("\n")
  if (text.length === 0) return undefined
  const parsed = Schema.decodeUnknownOption(McpBashStreamResultSchema)(text)
  if (Option.isSome(parsed)) {
    const stderrMatch = PLACED_FOLDER_TRAILER.exec(parsed.value.stderr ?? "")
    if (stderrMatch?.[1]) return stderrMatch[1]
    const stdoutMatch = PLACED_FOLDER_TRAILER.exec(parsed.value.stdout ?? "")
    if (stdoutMatch?.[1]) return stdoutMatch[1]
  }
  const rawMatch = PLACED_FOLDER_TRAILER.exec(text)
  return rawMatch?.[1]
}

const PLACED_BASH_PREFIX = "exec </dev/null; { cd -- "
const PLACED_BASH_MID = " 2>/dev/null || cd -- "
const PLACED_BASH_END = " || exit 125; }"
const PLACED_BASH_TRAP = 'trap \'printf "\\036%s\\036" "$(pwd -P)" >&2\' EXIT'
const PLACED_BASH_CLAUDE_ENV =
  'export CLAUDECODE=1 CLAUDE_CONFIG_DIR="${TMPDIR:-/tmp}/outer-claude-tools-$(id -u)/config"'
const PLACED_BASH_CLAUDE_TRAILER =
  'trap \'printf "\\036%s\\036" "$(pwd -P)"; printf "\\036outer-place-folder:%s\\036" "$(pwd -P)" >&2\' EXIT'
const PLACED_EXPORT_NAME = /^export ([A-Za-z_][A-Za-z0-9_]*)=/u

function parseSingleQuotedWord(
  command: string,
  start: number,
): { readonly value: string; readonly next: number } | undefined {
  if (command[start] !== "'") return undefined
  let index = start + 1
  let value = ""
  while (index < command.length) {
    if (command.startsWith("'\\''", index)) {
      value += "'"
      index += 4
      continue
    }
    const ch = command[index]!
    if (ch === "'") return { value, next: index + 1 }
    value += ch
    index += 1
  }
  return undefined
}

function verifiedPlacedBash(
  session: Pick<PlaceSession, "folder" | "environment">,
  command: string,
): { readonly cwd: string; readonly command: string } | undefined {
  if (!command.startsWith(PLACED_BASH_PREFIX)) return undefined
  const cwd = parseSingleQuotedWord(command, PLACED_BASH_PREFIX.length)
  if (cwd === undefined || cwd.value.length === 0) return undefined
  if (!command.startsWith(PLACED_BASH_MID, cwd.next)) return undefined
  const folder = parseSingleQuotedWord(
    command,
    cwd.next + PLACED_BASH_MID.length,
  )
  if (folder === undefined || folder.value !== session.folder) return undefined
  if (!command.startsWith(PLACED_BASH_END, folder.next)) return undefined
  let cursor = folder.next + PLACED_BASH_END.length
  let sawTrackTrap = false
  let sawClaudeEnv = false
  let sawClaudeTrailer = false
  while (command.startsWith("; ", cursor)) {
    const segmentStart = cursor + 2
    if (!sawTrackTrap && command.startsWith(PLACED_BASH_TRAP, segmentStart)) {
      const afterTrap = segmentStart + PLACED_BASH_TRAP.length
      if (command.startsWith("; ", afterTrap)) {
        sawTrackTrap = true
        cursor = afterTrap
        continue
      }
    }
    if (
      !sawClaudeEnv &&
      command.startsWith(PLACED_BASH_CLAUDE_ENV, segmentStart)
    ) {
      const afterEnv = segmentStart + PLACED_BASH_CLAUDE_ENV.length
      if (command.startsWith("; ", afterEnv)) {
        sawClaudeEnv = true
        cursor = afterEnv
        continue
      }
    }
    if (
      !sawClaudeTrailer &&
      command.startsWith(PLACED_BASH_CLAUDE_TRAILER, segmentStart)
    ) {
      const afterTrailer = segmentStart + PLACED_BASH_CLAUDE_TRAILER.length
      if (command.startsWith("; ", afterTrailer)) {
        sawClaudeTrailer = true
        cursor = afterTrailer
        continue
      }
    }
    const exported = PLACED_EXPORT_NAME.exec(command.slice(segmentStart))
    if (exported?.[1] !== undefined) {
      const name = exported[1]
      const value = parseSingleQuotedWord(
        command,
        segmentStart + exported[0].length,
      )
      if (
        value !== undefined &&
        Object.hasOwn(session.environment, name) &&
        session.environment[name] === value.value &&
        command.startsWith("; ", value.next)
      ) {
        cursor = value.next
        continue
      }
    }
    break
  }
  if (!command.startsWith("; ", cursor)) return undefined
  const inner = command.slice(cursor + 2)
  return inner.length === 0 ? undefined : { cwd: cwd.value, command: inner }
}

function placedScriptOfOperation(
  session: Pick<PlaceSession, "folder" | "environment">,
  operation: PlaceOperation | undefined,
) {
  if (operation === undefined) return undefined
  if (operation.kind === "process.start") {
    if (
      operation.command !== undefined ||
      operation.judge !== undefined ||
      operation.argv === undefined ||
      operation.argv.length !== 3 ||
      operation.argv[0] !== "/bin/bash" ||
      operation.argv[1] !== "-c" ||
      typeof operation.argv[2] !== "string"
    )
      return undefined
    return verifiedPlacedBash(session, operation.argv[2])
  }
  if (
    operation.kind === "mcp.call" &&
    "spec" in operation.server &&
    operation.judge?.permission === "bash"
  )
    return verifiedPlacedBash(session, operation.judge.command)
  return undefined
}

function operationForJudging(
  session: Pick<PlaceSession, "folder" | "environment">,
  operation: PlaceOperation,
): PlaceOperation {
  const placed = placedScriptOfOperation(session, operation)
  if (placed === undefined) return operation
  if (operation.kind === "process.start")
    return {
      ...operation,
      judge: { permission: "bash", command: placed.command },
    }
  if (operation.kind === "mcp.call")
    return {
      ...operation,
      judge: { permission: "bash", command: placed.command },
    }
  return operation
}

function contextFolderOf(
  session: Pick<PlaceSession, "folder" | "environment">,
  review: OuterPermissionReview | undefined,
  operation?: PlaceOperation,
) {
  const fromReview = Option.getOrUndefined(
    Schema.decodeUnknownOption(ContextFolderSchema)(review?.context),
  )?.folder
  if (fromReview !== undefined) return fromReview
  if (
    operation?.kind === "run" ||
    (operation?.kind === "process.start" &&
      operation.command !== undefined &&
      operation.shell !== "bash")
  )
    return session.folder
  const placed = placedScriptOfOperation(session, operation)
  if (placed !== undefined) return placed.cwd
  if (operation?.kind !== "mcp.call") return undefined
  return Option.getOrUndefined(
    Schema.decodeUnknownOption(McpWorkdirArgumentsSchema)(operation.arguments),
  )?.input.workdir
}

function scratchScopeOf(
  session: PlaceSession,
  contextFolder?: string,
): TemporaryScratchScope | undefined {
  const cwd =
    contextFolder !== undefined &&
    contextFolder.length > 0 &&
    nodePath.isAbsolute(contextFolder)
      ? contextFolder
      : session.cwd
  const home =
    session.environment.HOME !== undefined &&
    session.environment.HOME.length > 0
      ? session.environment.HOME
      : undefined
  if (!session.confined || session.folder === "" || session.folder === "/") {
    return home === undefined
      ? undefined
      : {
          cwd,
          home,
          scratchDirs: [],
          protectedPaths: [],
          envValues: {},
        }
  }
  const taskScratch = nodePath.resolve(session.folder, TASK_TEMPORARY)
  const scratchDirs = [
    taskScratch,
    session.temporaryLink?.target,
    session.temporaryLink?.link,
  ].filter(
    (entry): entry is string =>
      entry !== undefined && entry.length > 0 && entry !== "/",
  )
  if (scratchDirs.length === 0) {
    return home === undefined
      ? undefined
      : {
          cwd,
          home,
          scratchDirs: [],
          protectedPaths: [],
          envValues: {},
        }
  }
  const protectedPaths = [
    ...scratchDirs,
    session.folder,
    session.taskFolder,
    session.environment.HOME,
    nodePath.resolve(session.folder, TASK_HOME),
    nodePath.join(taskScratch, "commits"),
  ].filter((entry): entry is string => entry !== undefined && entry.length > 0)
  const envValues: Record<string, string> = {}
  for (const key of [
    "TMPDIR",
    TASK_TEMPORARY_TARGET_ENVIRONMENT,
    "OUTER_TASK_TEMPORARY_TARGET",
    "TMP",
    "TEMP",
  ] as const) {
    const value = session.environment[key]
    if (value !== undefined && value.length > 0) envValues[key] = value
  }
  return home === undefined
    ? {
        cwd,
        scratchDirs,
        protectedPaths,
        envValues,
      }
    : {
        cwd,
        home,
        scratchDirs,
        protectedPaths,
        envValues,
      }
}

const TASK_HOME = `${TASK_TEMPORARY}/home`
const TASK_FOLDER_ENVIRONMENT = "OUTER_TASK_FOLDER"

const outputText = (answer: PlaceAnswer) =>
  answer.kind === "run"
    ? `${answer.stdout}\n${answer.stderr}`
    : answer.kind === "process.output"
      ? answer.output
          .map(({ data }) => Buffer.from(data, "base64").toString("utf8"))
          .join("")
      : ""

const missingCommitters = (
  read: ReadonlyArray<{
    readonly folderId: string
    readonly folderName: string
    readonly commits: CommitsInFolder
  }>,
) =>
  read.flatMap(({ folderId, folderName, commits }) =>
    commits.missingBecause === null
      ? []
      : [{ folderId, folderName, because: commits.missingBecause }],
  )

const settingsFolderOf = (
  session: Pick<PlaceSession, "folder" | "environment">,
) => session.environment[TASK_FOLDER_ENVIRONMENT] ?? session.folder

function ownShellEnvironment(home: string | undefined, caches: string | null) {
  const environment: Record<string, string> = {}
  if (home !== undefined) environment.HOME = home
  if (caches !== null) Object.assign(environment, taskCacheEnvironment(caches))
  return environment
}

function folderScript(command: string) {
  return [
    'cd -- "$1" 2>/dev/null || cd -- "$2" || exit 125',
    `trap 'printf "${FOLDER_TRAILER.replace("\u001e", "\\036")}%s\\036" "$(pwd -P)" >&2' EXIT`,
    command,
  ].join("\n")
}

function plainFolderScript(command: string) {
  return ['cd -- "$1" 2>/dev/null || cd -- "$2" || exit 125', command].join(
    "\n",
  )
}

function heldTrailerStart(text: string) {
  for (
    let index = text.indexOf(FOLDER_TRAILER_END);
    index >= 0;
    index = text.indexOf(FOLDER_TRAILER_END, index + 1)
  ) {
    const rest = text.slice(index)
    if (FOLDER_TRAILER.startsWith(rest)) return index
    if (!rest.startsWith(FOLDER_TRAILER)) continue
    const end = rest.indexOf(FOLDER_TRAILER_END, FOLDER_TRAILER.length)
    if (end < 0 || end === rest.length - 1) return index
  }
  return -1
}

function trailerFolder(held: string) {
  if (!held.startsWith(FOLDER_TRAILER) || !held.endsWith(FOLDER_TRAILER_END))
    return null
  const folderPath = held.slice(
    FOLDER_TRAILER.length,
    -FOLDER_TRAILER_END.length,
  )
  return folderPath.length > 0 && !folderPath.includes(FOLDER_TRAILER_END)
    ? utf8.decode(bytesOfLatin1(folderPath))
    : null
}

const WatchAnswerSchema = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({ pending: Schema.Literal(true) }),
    Schema.Struct({ notice: Schema.String }),
  ]),
)

const WatchResultSchema = Schema.Struct({
  content: Schema.Array(
    Schema.Struct({
      type: Schema.String,
      text: Schema.optional(Schema.String),
    }),
  ),
})

function watchAnswer(result: unknown) {
  return Schema.decodeUnknownOption(WatchResultSchema)(result).pipe(
    Option.map((decoded) =>
      decoded.content.flatMap((part) =>
        part.type === "text" && part.text !== undefined ? [part.text] : [],
      ),
    ),
    Option.flatMap((texts) =>
      Schema.decodeUnknownOption(WatchAnswerSchema)(texts.join("")),
    ),
  )
}

function fileKind(
  type: string | undefined,
): "file" | "directory" | "symlink" | "other" {
  return type === "file" || type === "directory" || type === "symlink"
    ? type
    : "other"
}

function noticeText(
  parts: PlaceJobNotice,
  exitCode: number | null | undefined,
) {
  return parts
    .map((part) =>
      "text" in part
        ? part.text
        : part.fill === "status"
          ? exitCode === 0
            ? "completed"
            : "failed"
          : exitCode === null || exitCode === undefined
            ? "unknown"
            : String(exitCode),
    )
    .join("")
}

const TASK_SERVICES_HELD = 512
const CHECKOUT_LINKS_SUFFIX = ".outer-links"
const CheckoutRecordSchema = Schema.fromJsonString(
  Schema.Struct({
    holderTaskId: Schema.String,
    folder: Schema.String,
    roots: Schema.Array(Schema.String),
  }),
)
type CheckoutRecord = {
  readonly holderTaskId: string
  readonly folder: string
  readonly roots: ReadonlyArray<string>
}
const CHECKOUTS_FILE = "checkouts.json"
const CHECKOUT_LINKS_FILE = `checkout${CHECKOUT_LINKS_SUFFIX}`

function normalizedPlacePath(path: string) {
  const kept: Array<string> = []
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue
    if (part === "..") kept.pop()
    else kept.push(part)
  }
  return `/${kept.join("/")}`
}

function insideFolder(folderPath: string, path: string) {
  return path === folderPath || path.startsWith(`${folderPath}/`)
}

const HOST_SYSTEM_LINKS = ["/tmp", "/var", "/etc"]

function hostPathForms(path: string) {
  return HOST_SYSTEM_LINKS.some((link) => insideFolder(link, path))
    ? [path, `/private${path}`]
    : [path]
}

function withinReach(
  roots: ReadonlyArray<string>,
  path: string,
  ancestors: boolean,
) {
  const forms = hostPathForms(path)
  return roots
    .flatMap(hostPathForms)
    .some((root) =>
      forms.some(
        (form) =>
          insideFolder(root, form) ||
          (ancestors && (form === "/" || insideFolder(form, root))),
      ),
    )
}

function nameOnSameComputer(place: PlaceRef, placeId: string) {
  return place.name.startsWith(`${place.placeId}@`)
    ? `${placeId}${place.name.slice(place.placeId.length)}`
    : placeId
}

function beyondReachSentence(input: {
  readonly place: string
  readonly widerPlace: string | undefined
  readonly path: string
  readonly reading: boolean
}) {
  return input.reading
    ? `${input.place} can only read inside its folder, the places it was given and the system's own files, so ${input.path} was not read. ${
        input.widerPlace === undefined
          ? "Read inside the Task folder instead."
          : `Use ${input.widerPlace} to read there.`
      }`
    : `${input.place} can only write inside its folder and the places it was given, so ${input.path} was not changed. ${
        input.widerPlace === undefined
          ? "Write inside the Task folder instead."
          : `Use ${input.widerPlace} to write there, or write inside the Task folder.`
      }`
}

function withNote(text: string, note: string | undefined) {
  return note === undefined
    ? text
    : `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${note}`
}

function notesOf(notes: ReadonlyArray<string | undefined>) {
  const given = notes.filter((note) => note !== undefined)
  return given.length === 0 ? undefined : given.join("\n")
}

function resolvedIn(cwd: string, path: string) {
  const parts: Array<string> = []
  for (const part of (path.startsWith("/") ? path : `${cwd}/${path}`).split(
    "/",
  )) {
    if (part === "" || part === ".") continue
    if (part === "..") parts.pop()
    else parts.push(part)
  }
  return `/${parts.join("/")}`
}

function guestFolderOf(
  physical: Pick<PlaceResource, "workspacePathBindings">,
  folderPath: string,
) {
  for (const binding of physical.workspacePathBindings ?? [])
    if (insideFolder(binding.from, folderPath))
      return `${binding.to}${folderPath.slice(binding.from.length)}`
  return folderPath
}

function atCapacity(place: PlaceRef, reason: string) {
  return new PlaceFailure({
    code: "refused",
    message: `${place.name} did not start this command: ${reason}`,
  })
}

const HELD_SERVER_REVIVE_TRIES = 30
const HELD_SERVER_REVIVE_RETRY = Duration.seconds(1)
const REMOTE_VM_ANSWER_WITHIN = Duration.seconds(1)
const REMOTE_VM_LIST_WITHIN = Duration.seconds(30)

function unreachable(place: PlaceRef, reason: string) {
  return new PlaceFailure({
    code: "unreachable",
    message: placeNotReached(place.name, reason),
  })
}

function notSent(place: PlaceRef, reason: string) {
  return new PlaceFailure({
    code: "unreachable",
    message: placeNotReached(place.name, reason),
    notSent: true,
  })
}

function neverRan(
  failure: PlaceFailure,
  operation: PlaceOperation,
  starts: { readonly started: number },
) {
  return (
    failure.notSent === true &&
    (starts.started === 0 || operation.kind === "mcp.call")
  )
}

type PlaceCallReach = { place: PlaceRef | undefined; handed: boolean }

function slowed(place: PlaceRef, reason: string) {
  return new PlaceFailure({
    code: "interrupted",
    message: `interrupted: ${place.name} is slow, not away: ${reason.replace(/\.+$/u, "")}. This call may have run there; it is not run again.`,
  })
}

class PlaceReadLinkLost extends Data.TaggedError("PlaceReadLinkLost")<{
  readonly failure: PlaceFailure
}> {}

const PLACE_READ_RESUME_WITHIN = Duration.seconds(60)
const PLACE_READ_RESUME_PAUSE = Duration.millis(500)

function cutOff(place: PlaceRef, reason: string) {
  return new PlaceFailure({
    code: "interrupted",
    message: `interrupted: ${place.name} was cut off while this call ran, so it may have run there; it is not run again. ${reason}`,
  })
}

const MessageOf = Schema.Struct({ message: Schema.String })

function reasonOf(cause: unknown) {
  return Option.match(Schema.decodeUnknownOption(MessageOf)(cause), {
    onNone: () => String(cause),
    onSome: (carried) => carried.message,
  })
}

const GUEST_PLACE_SERVER_STATE_ROOT = "/var/lib/outer/place-servers"

function guestServerStateRoot(roots: RuntimePackGuestCopyRoots) {
  return roots.copies === RUNTIME_PACK_GUEST_COPY_ROOTS.copies
    ? GUEST_PLACE_SERVER_STATE_ROOT
    : `${roots.copies.slice(0, roots.copies.lastIndexOf("/"))}/place-servers`
}

const PLUGIN_SERVER_SCRIPT = [
  'root="$1" entry="$2"',
  "shift 2",
  'cd "$root" || exit 126',
  `if [ -n "\${${PLACE_RUNTIME_ENVIRONMENT}:-}" ] && [ -f "\$${PLACE_RUNTIME_ENVIRONMENT}" ] && [ -x "\$${PLACE_RUNTIME_ENVIRONMENT}" ]; then`,
  `  BUN_BE_BUN=1 exec "\$${PLACE_RUNTIME_ENVIRONMENT}" "$root/$entry" "$@"`,
  "fi",
  `for candidate in "${VM_GUEST_ATTACHED_ROOT}"/*/runtime/* "${VM_MACOS_GUEST_ATTACHED_ROOT}"/runtime/*; do`,
  '  if [ -f "$candidate" ] && [ -x "$candidate" ]; then',
  '    BUN_BE_BUN=1 exec "$candidate" "$root/$entry" "$@"',
  "  fi",
  "done",
  `for runtime in $(ls -t "${VM_GUEST_RUNTIME_ROOT}" 2>/dev/null); do`,
  `  candidate="${VM_GUEST_RUNTIME_ROOT}/$runtime"`,
  '  if [ -f "$candidate" ] && [ -x "$candidate" ]; then',
  '    BUN_BE_BUN=1 exec "$candidate" "$root/$entry" "$@"',
  "  fi",
  "done",
  "echo \"Outer's runtime is not in this place yet, so its plugin's server cannot start.\" >&2",
  "exit 127",
].join("\n")

const RuntimePackAskSchema = Schema.Struct({
  packId: Schema.String,
  entrypoint: Schema.String,
})

const PluginDataAskSchema = Schema.Struct({ callId: Schema.String })

const TASK_FILE_MAX_BYTES = 50 * 1024 * 1024
const RETURNED_FILES_FOLDER = "tool-files"

const ReturnedFileSchema = Schema.Struct({
  type: Schema.Literal("resource"),
  resource: Schema.Struct({
    uri: Schema.String,
    blob: Schema.NonEmptyString,
    mimeType: Schema.Trim.check(
      Schema.isPattern(/^(?!image\/)[a-z]+\/[\w.+-]+/iu),
    ),
  }),
})
const decodeReturnedFile = Schema.decodeUnknownOption(ReturnedFileSchema)

const ContentRecordSchema = Schema.StructWithRest(
  Schema.Struct({ content: Schema.Array(Schema.Json) }),
  [Schema.Record(Schema.String, Schema.Json)],
)
const decodeContentRecord = Schema.decodeUnknownOption(ContentRecordSchema)

function mediaTypeOf(mimeType: string) {
  return (mimeType.split(";")[0] ?? mimeType).trim().toLowerCase()
}

function returnedFileName(input: {
  readonly uri: string
  readonly mimeType: string
  readonly toolCallId: string
  readonly index: number
}) {
  const named = (
    input.uri.split(/[/?#]/u).findLast((part) => part.length > 0) ?? ""
  )
    .replace(/[^A-Za-z0-9._-]/gu, "_")
    .slice(-120)
  if (/^[A-Za-z0-9_-][A-Za-z0-9._-]*\.[A-Za-z0-9]{1,8}$/u.test(named))
    return named
  const subtype =
    /^[^/]+\/([A-Za-z0-9]{1,8})/u.exec(mediaTypeOf(input.mimeType))?.[1] ??
    "bin"
  const call = input.toolCallId.replace(/[^A-Za-z0-9_-]/gu, "_").slice(-40)
  return `${call}-${String(input.index)}.${subtype}`
}

function stringsOf(value: Schema.Json): ReadonlyArray<string> {
  if (typeof value === "string") return [value]
  if (Array.isArray(value)) return value.flatMap(stringsOf)
  if (value !== null && typeof value === "object")
    return Object.values(value).flatMap(stringsOf)
  return []
}

function pluginDataAnswer(
  calls: ReadonlyMap<string, PlacePluginData>,
  params: Schema.Json | undefined,
) {
  const asked = Schema.decodeUnknownOption(PluginDataAskSchema)(params)
  const answer = Option.isNone(asked)
    ? undefined
    : calls.get(asked.value.callId)
  return answer === undefined || Option.isNone(asked)
    ? Effect.fail(
        new Error(
          "A plugin's data is reached only during one of its own tool calls.",
        ),
      )
    : answer(asked.value.callId, params)
}

function placeServerPart(part: string) {
  return part.replaceAll(/[^A-Za-z0-9._-]/gu, "_")
}

function taskServerStateRoot(path: Path.Path, taskId: string, placeId: string) {
  return path.join(
    outerRuntimeRoots(path).dataRoot,
    "place-servers",
    "tasks",
    ...[taskId, placeId].map(placeServerPart),
  )
}

function describedReview(
  described: DescribedCall | null,
): OuterPermissionReview | undefined {
  if (described?.kind === "runs") {
    const runs: Types.Mutable<OuterPermissionReview> = {}
    if (described.review === "full") runs.full = true
    if (described.say !== undefined) runs.note = described.say
    if (described.context !== undefined) runs.context = described.context
    return Object.keys(runs).length === 0 ? undefined : runs
  }
  if (described?.kind !== "acts") return undefined
  const review: Types.Mutable<OuterPermissionReview> = {}
  if (described.review === "full") review.full = true
  if (described.reuseLag !== undefined) review.reuseLag = described.reuseLag
  if (described.context !== undefined) review.context = described.context
  if (described.approval !== undefined) {
    review.taskApproval = described.approval.label
    review.approvalScope = described.approval.scope
  }
  return Object.keys(review).length === 0 ? undefined : review
}

function runtimePackAnswer(packs: ReadonlyArray<LocatedPlacePack>) {
  return (method: string, params: Schema.Json | undefined) => {
    if (method !== RUNTIME_PACK_MCP_METHOD) return undefined
    const asked = Schema.decodeUnknownOption(RuntimePackAskSchema)(params)
    const found = Option.isNone(asked)
      ? undefined
      : packs.find(
          (pack) =>
            pack.packId === asked.value.packId &&
            pack.entrypoint === asked.value.entrypoint,
        )
    return found === undefined || found.version === null
      ? Effect.fail(
          new Error(
            "This server declared no such runtime pack, so its place holds none for it.",
          ),
        )
      : Effect.succeed<Schema.Json>({
          path: found.path,
          version: found.version,
          readPaths: [...found.readPaths],
        })
  }
}

const CODEX_PLACE_HOME_SCRIPT =
  'CODEX_HOME="${TMPDIR:-/tmp}/outer-codex-place" exec "$@"'
const CODEX_PLACE_OUTSIDE_HOME_SCRIPT =
  'CODEX_HOME="${TMPDIR:-/tmp}/outer-codex-place-outside" exec "$@"'

export function codexExecServerArgv(argv: ReadonlyArray<PlaceArgument>) {
  const packAt = argv.findIndex((argument) => typeof argument !== "string")
  if (packAt < 0) return false
  const pack = argv[packAt]
  if (
    pack === undefined ||
    typeof pack === "string" ||
    pack.runtimePack.packId !== "openai.codex" ||
    pack.runtimePack.entrypoint !== "codex"
  )
    return false
  const wrapped =
    packAt === 0 ||
    (packAt === 4 &&
      argv[0] === "/bin/sh" &&
      argv[1] === "-c" &&
      (argv[2] === CODEX_PLACE_HOME_SCRIPT ||
        argv[2] === CODEX_PLACE_OUTSIDE_HOME_SCRIPT) &&
      (argv[3] === "outer-codex-place" || argv[3] === "_"))
  return (
    wrapped &&
    argv.length === packAt + 4 &&
    argv[packAt + 1] === "exec-server" &&
    argv[packAt + 2] === "--listen" &&
    argv[packAt + 3] === "stdio"
  )
}

function argumentText(argument: PlaceArgument) {
  return typeof argument === "string"
    ? argument
    : `${argument.runtimePack.packId}/${argument.runtimePack.entrypoint}`
}

const decodeGuestCopyRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(RuntimePackGuestCopyRecordSchema),
)

const decodeHarnessInstalls = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    makeVmSetupHarnessInstallsDocumentSchema(VM_SETUP_HARNESS_ROOT),
  ),
)

function placeApiClientFolder(client: string) {
  return client.slice(0, client.lastIndexOf("/"))
}

function withoutPlaceApiClient(environment: Readonly<Record<string, string>>) {
  const client = environment.OUTER_API_CLIENT
  const kept = Object.fromEntries(
    Object.entries(environment).filter(
      ([name]) => name !== "OUTER_API_CLIENT" && name !== "OUTER_CLIENT_CONFIG",
    ),
  )
  if (client === undefined || kept.PATH === undefined) return kept
  const folder = placeApiClientFolder(client)
  return {
    ...kept,
    PATH: kept.PATH.split(":")
      .filter((entry) => entry !== folder)
      .join(":"),
  }
}

function withPlaceApiClient(environment: Readonly<Record<string, string>>) {
  const client = environment.OUTER_API_CLIENT
  if (client === undefined || environment.OUTER_CLIENT_CONFIG === undefined)
    return withoutPlaceApiClient(environment)
  const folder = placeApiClientFolder(client)
  return {
    ...environment,
    PATH: [
      folder,
      ...(environment.PATH ?? "")
        .split(":")
        .filter((entry) => entry.length > 0 && entry !== folder),
    ].join(":"),
  }
}

const BASH_PROCESS_TOOLS_PROFILE = [
  'if [ -n "${OUTER_PROCESS_TOOLS-}" ]; then',
  '  case ":$PATH:" in',
  '    ":$OUTER_PROCESS_TOOLS:"*) ;;',
  '    *) PATH="$OUTER_PROCESS_TOOLS:$PATH"; export PATH ;;',
  "  esac",
  "fi",
  'if [ -n "${BASH_VERSION-}" ] && [ -r "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi',
  "",
].join("\n")

const BASH_PROCESS_TOOLS_PROFILES = [".bash_profile", ".profile"] as const

function withProcessTools(
  tools: string | undefined,
  environment: Readonly<Record<string, string>>,
) {
  return withProcessToolsEnvironment(tools, environment)
}

function placeEgressMeta(
  session: Pick<PlaceSession, "environment" | "egressAuthority">,
) {
  const environment = session.environment
  const proxy = environment.HTTPS_PROXY ?? environment.https_proxy ?? ""
  const egress: Schema.JsonObject =
    session.egressAuthority === undefined
      ? { proxy }
      : { proxy, authority: session.egressAuthority }
  return Object.fromEntries(
    proxy.length === 0 ? [] : [["outer/egress", egress]],
  )
}

function placeToolListParams(
  session: Pick<PlaceSession, "environment" | "egressAuthority">,
  cursor: string | undefined,
): Schema.JsonObject {
  const meta = placeEgressMeta(session)
  if (Object.keys(meta).length === 0)
    return cursor === undefined ? {} : { cursor }
  return cursor === undefined ? { _meta: meta } : { cursor, _meta: meta }
}

function inOwnFolder(
  session: {
    readonly folder: string
    readonly realFolders?: ReadonlySet<string> | undefined
  },
  path: string,
) {
  return (
    insideFolder(session.folder, path) ||
    [...(session.realFolders ?? [])].some((folderPath) =>
      insideFolder(folderPath, path),
    )
  )
}

function permissionFor(
  session: {
    readonly cwd: string
    readonly folder: string
    readonly realFolders?: ReadonlySet<string> | undefined
    readonly taskFolder?: string | undefined
  },
  operation: PlaceOperation,
): { readonly permission: string; readonly patterns: Array<string> } | null {
  switch (operation.kind) {
    case "run":
      return { permission: "bash", patterns: [operation.command] }
    case "process.start":
      return operation.toolServer === "codex-exec-server" &&
        operation.command === undefined &&
        codexExecServerArgv(operation.argv ?? [])
        ? null
        : {
            permission:
              operation.outsideSandbox === true
                ? OUTSIDE_SANDBOX_PERMISSION
                : "bash",
            patterns: [
              operation.judge?.permission === "bash"
                ? operation.judge.command
                : (operation.command ??
                  argvCommand((operation.argv ?? []).map(argumentText))),
            ],
          }
    case "file.read":
    case "file.stat":
    case "file.realpath":
    case "file.list": {
      const path = resolvedIn(
        operation.kind === "file.read" && operation.taskFile === true
          ? session.folder
          : session.cwd,
        operation.path,
      )
      return inOwnFolder(session, path) ||
        (session.taskFolder !== undefined &&
          insideFolder(session.taskFolder, path))
        ? null
        : { permission: "read", patterns: [path] }
    }
    case "file.write":
    case "file.mkdir":
    case "file.remove": {
      const path = resolvedIn(session.cwd, operation.path)
      return inOwnFolder(session, path)
        ? null
        : { permission: "edit", patterns: [path] }
    }
    case "mcp.call": {
      const judged = operation.judge
      if (judged?.permission === "bash")
        return { permission: "bash", patterns: [judged.command] }
      if (judged !== undefined) {
        const path = resolvedIn(session.cwd, judged.path)
        return inOwnFolder(session, path)
          ? null
          : { permission: judged.permission, patterns: [path] }
      }
      return {
        permission: "mcp",
        patterns: [
          JSON.stringify({
            serverId: toolServerIdOf(operation.server),
            operation: operation.name,
          }),
        ],
      }
    }
    default:
      return null
  }
}

function outsideSandboxRefusal(
  session: {
    readonly place: PlaceRef
    readonly physical: Pick<PlaceResource, "leavesSandbox">
  },
  operation: PlaceOperation,
) {
  return operation.kind === "process.start" &&
    operation.outsideSandbox === true &&
    session.physical.leavesSandbox !== true
    ? `${session.place.name} keeps every command inside its sandbox, so this command did not run. Only a place on the person's own computer that is not read-only, such as Local Computer, runs a command outside its sandbox.`
    : null
}

function toolServerIdOf(
  server: Extract<PlaceOperation, { readonly kind: "mcp.call" }>["server"],
) {
  if ("spec" in server) return server.spec.key
  return "serverId" in server ? server.serverId : server.tool
}

function askingWithArguments(input: PlaceCall): PlaceCall {
  const operation = input.operation
  if (operation.kind !== "mcp.call" || operation.judge !== undefined)
    return input
  const judge = input.judge
  return {
    ...input,
    judge: {
      ...judge,
      authorize: (asked) =>
        judge.authorize(
          asked.permission === "mcp"
            ? {
                ...asked,
                patterns: [
                  mcpCallPattern({
                    serverId: toolServerIdOf(operation.server),
                    toolName: operation.name,
                    arguments: operation.arguments ?? {},
                    scope: asked.review?.approvalScope,
                  }),
                ],
              }
            : asked,
        ),
    },
  }
}

const TOP_OF_TASK_FOLDER_REFUSED = [
  "Operation not permitted",
  "Read-only file system",
]

function whereToWriteDue(
  session: Pick<
    PlaceSession,
    "taskFolder" | "cwd" | "realFolders" | "physical"
  >,
  ran: {
    readonly exitCode: number | null
    readonly refused: boolean
    readonly output: string
  },
) {
  const taskFolder = session.taskFolder
  return (
    ran.exitCode !== 0 &&
    taskFolder !== undefined &&
    session.physical.reach !== undefined &&
    ran.refused &&
    (session.cwd === taskFolder ||
      [taskFolder, ...session.realFolders].some((folderPath) =>
        ran.output.includes(folderPath),
      ))
  )
}

function whereToWriteNote(taskFolder: string, ownFilesHere: boolean) {
  const temporary = `${taskFolder}/${TASK_TEMPORARY}`
  return ownFilesHere
    ? `The top of your Task folder takes no new files here; write inside one of your Folders, in ${MESSAGE_FILES_DIRECTORY} or in your temporary folder (${temporary}).`
    : `The top of your Task folder takes no new files here; write in your temporary folder (${temporary}) or, after tools.files.task action checkout, in a Folder.`
}

function refusedAtTop(output: string) {
  return TOP_OF_TASK_FOLDER_REFUSED.some((refusal) => output.includes(refusal))
}

function messageFileBytes(root: string, relative: string) {
  return readTaskCopyBytes({ root, relative }).pipe(
    Effect.flatMap((bytes) =>
      bytes === null
        ? Effect.fail(
            new Error(
              `${relative} is not a file of this Task's own, so it was not read.`,
            ),
          )
        : Effect.succeed(bytes),
    ),
  )
}

function intoOuterFiles(
  session: { readonly cwd: string; readonly folder: string },
  operation: PlaceOperation,
) {
  return (
    (operation.kind === "file.write" || operation.kind === "file.mkdir") &&
    insideFolder(
      `${session.folder}/${MESSAGE_FILES_DIRECTORY}`,
      resolvedIn(session.cwd, operation.path),
    )
  )
}

function recorded(operation: PlaceOperation) {
  return (
    operation.kind === "run" ||
    operation.kind === "mcp.call" ||
    operation.kind === "process.start" ||
    operation.kind === "file.write" ||
    operation.kind === "file.mkdir" ||
    operation.kind === "file.remove"
  )
}

function changesFiles(operation: PlaceOperation) {
  return (
    recorded(operation) ||
    operation.kind === "process.write" ||
    operation.kind === "process.job"
  )
}

type ToolServerStart = Extract<PlaceOperation, { readonly kind: "mcp.call" }>

function readiedToolServer(input: Pick<PlaceCall, "context" | "operation">) {
  return input.context === true && input.operation.kind === "mcp.call"
    ? input.operation
    : null
}

const TOOL_SERVER_START_WITHIN = Duration.seconds(30)

const TOOL_SERVER_STARTS_AT_ONCE = 2

const TOOL_SERVER_STARTING = {
  ok: true,
  answer: { kind: "mcp.call", result: null },
} satisfies PlaceCallResult

function rewritable(operation: PlaceOperation) {
  return (
    operation.kind === "file.write" ||
    operation.kind === "file.mkdir" ||
    operation.kind === "file.remove"
  )
}

export type TaskStopReach = "everywhere" | "this_computer"

type HeldPlaceServer = {
  readonly taskId: string
  readonly placeId: string
  readonly serverId: string
  readonly wake: string
}

const SERVER_SECRETS_FOLDER = "secrets"
const SERVER_SECRET_BYTES = 32

export type PluginRetirement = {
  readonly spaceId: string | null
  readonly reason: string
  readonly servers: ReadonlyArray<{
    readonly serverId: string
    readonly wake?: string | undefined
  }>
  readonly wakeAs: ReadonlyArray<{
    readonly taskId: string
    readonly personId: string
  }>
}

export type PlaceCheckout = {
  readonly taskId: string
  readonly placeId: string | undefined
  readonly directory: string | undefined
  readonly folders: CheckoutFolders
  readonly make: Effect.Effect<unknown, Error>
  readonly declared?: true
}

export type PlaceCheckedOut = {
  readonly kind: "same_disk" | "copied_in"
  readonly placeId: string
  readonly folder: string
  readonly folders: ReadonlyArray<{
    readonly folderId: string
    readonly path: string
    readonly leftOut: ReadonlyArray<string>
    readonly prewarmed?: FolderBaseApplied
  }>
  readonly linkedAt: string | null
  readonly sent: number
  readonly movedAside: ReadonlyArray<string>
  readonly noCommitter: ReadonlyArray<{
    readonly folderId: string
    readonly folderName: string
    readonly because: string
  }>
}

export type ServedPortRequest = {
  readonly taskId: string
  readonly placeId: string | undefined
  readonly port: number
}

export type ServedPortState = {
  readonly taskId: string
  readonly placeId: string | null
  readonly port: number
  readonly web: boolean
  readonly state: "open" | "waiting" | "closed"
  readonly hostPort: number | null
  readonly listening: boolean | null
  readonly openedAt: number | null
}

export type PlaceVmView = {
  readonly name: string
  readonly vm: string
  readonly placeId: string
  readonly state: "running" | "stopped"
  readonly holders: ReadonlyArray<{
    readonly taskId: string
    readonly label: string
    readonly kind: "use" | "claim" | "call"
  }>
  readonly running: ReadonlyArray<{
    readonly taskId: string
    readonly command: string
    readonly minutes: number
  }>
  readonly ports: ReadonlyArray<number>
  readonly checkedOut: ReadonlyArray<string>
  readonly keptFor: PlaceVmKeptFor | null
}

export type PlaceVmKeptFor = {
  readonly servers: ReadonlyArray<string>
  readonly while: ReadonlyArray<"holds" | "jobs" | "connections" | "calls">
  readonly goneInMinutes: number | null
}

type PlaceSpareVms = {
  readonly name: string
  readonly count: number
}

type PlaceVmKeptReason = PlaceVmKeptFor["while"][number]

const KEPT_WHILE_REASONS: ReadonlyArray<PlaceVmKeptReason> = [
  "holds",
  "jobs",
  "connections",
  "calls",
]

const keptWhile = {
  holds: {
    text: "they hold a terminal or something else open",
    keeps: (server) => server.holds > 0,
  },
  jobs: {
    text: "a job started through them runs",
    keeps: (server) => server.jobs.size > 0,
  },
  connections: {
    text: "someone is connected to them, as a terminal view is",
    keeps: (server) => server.streams.size > 0,
  },
  calls: {
    text: "a call to them is being answered",
    keeps: (server) => server.inFlight > 0,
  },
} satisfies Record<
  PlaceVmKeptReason,
  {
    readonly text: string
    readonly keeps: (server: PlaceServer) => boolean
  }
>

function toolServerLabel(key: string) {
  return (key.split("\u0000")[0] ?? key).replace(/^plugin:/u, "")
}

function namesInWords(names: ReadonlyArray<string>) {
  return names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`
}

function keptForText(kept: PlaceVmKeptFor) {
  const servers = `its tool server${kept.servers.length === 1 ? "" : "s"} ${namesInWords(kept.servers)}`
  const idleMinutes = String(Duration.toMinutes(PLACE_SESSION_IDLE))
  if (kept.goneInMinutes === null)
    return `kept for ${servers} while ${namesInWords(kept.while.map((reason) => keptWhile[reason].text))}; once they then go ${idleMinutes} minutes without a call, Outer stops them and throws the VM away`
  return `kept only for ${servers}, which stop after ${idleMinutes} minutes without a call; Outer then throws the VM away, ${kept.goneInMinutes <= 1 ? "within about a minute" : `in about ${String(kept.goneInMinutes)} min`}`
}

export function placeVmLines(vms: ReadonlyArray<PlaceVmView>) {
  const kinds = { use: "its life", claim: "claim", call: "this call" }
  return vms.map((vm) =>
    [
      vm.state === "running"
        ? `${vm.name}: running`
        : `${vm.name}: stopped, and the next call to it boots it again`,
      vm.holders.length === 0
        ? "held by nobody"
        : `held by ${vm.holders.map((holder) => `${holder.label} (${kinds[holder.kind]})`).join(", ")}`,
      vm.running.length === 0
        ? "nothing running"
        : vm.running
            .map((run) => `${run.command} (${String(run.minutes)} min)`)
            .join(", "),
      ...(vm.ports.length === 0
        ? []
        : [`port ${vm.ports.map(String).join(", ")}`]),
      ...(vm.checkedOut.length === 0
        ? []
        : [`files of ${vm.checkedOut.join(", ")} checked out`]),
      ...(vm.keptFor === null ? [] : [keptForText(vm.keptFor)]),
    ].join("; "),
  )
}

function sparePlaceLines(spares: ReadonlyArray<PlaceSpareVms>) {
  return spares.map(
    (spare) =>
      `${spare.name}: ${spare.count === 1 ? "a spare VM" : `${String(spare.count)} spare VMs`} booted ahead for the next fresh Task here; held by nobody and no Task's until one starts in it; Outer lets spares go after ${String(Duration.toMinutes(SPARE_IDLE_RELEASE))} minutes without a visit or VM Task in this Space`,
  )
}

export function otherSpaceVmLines(
  vms: ReadonlyArray<PlaceVmView & { readonly space: string }>,
) {
  return placeVmLines(vms).map(
    (line, index) =>
      `${line} (a VM of your Space ${vms[index]?.space ?? ""}, not this one)`,
  )
}

type BusyPlaces = {
  readonly places: ReadonlyArray<string>
  readonly unknownOn: ReadonlyArray<string>
}

export type ProgramPlaceInstead =
  | { readonly kind: "awake" }
  | {
      readonly kind: "up"
      readonly place: { readonly placeId: string; readonly computerId: string }
    }
  | { readonly kind: "waits"; readonly note: string }

export type TaskPlacesApi = {
  readonly automaticPlace: (
    request: AutomaticPlaceRequest,
  ) => Effect.Effect<TaskPlaceChoice | undefined>
  readonly busyPlaces: (taskId: string) => Effect.Effect<BusyPlaces | undefined>
  readonly call: (input: PlaceCall) => Effect.Effect<PlaceCallResult>
  readonly handleOf: (ask: PlaceHandleAsk) => Effect.Effect<PlaceHandleRoute>
  readonly showingRunnerRoomWait: <A, E, R>(
    input: { readonly taskId: string; readonly computerName: string },
    ready: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
  readonly openPort: (
    input: ServedPortRequest & {
      readonly web: boolean
      readonly refused: ReadonlyArray<number>
    },
  ) => Effect.Effect<ServedPortState, PlaceFailure>
  readonly discoverListeningPort: (input: {
    readonly taskId: string
    readonly placeId: string | undefined
    readonly refused: ReadonlyArray<number>
  }) => Effect.Effect<number | null, PlaceFailure>
  readonly closePort: (
    input: ServedPortRequest,
  ) => Effect.Effect<ServedPortState, PlaceFailure>
  readonly portsOf: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<ServedPortState>>
  readonly servedPort: (input: {
    readonly taskId: string
    readonly placeId: string
    readonly port: number
  }) => Effect.Effect<ServedPortState | null>
  readonly exposePortsWith: (
    exposure: ServedPortExposureApi,
  ) => Effect.Effect<void>
  readonly dialPeerPortsWith: (dial: PeerPortDial) => Effect.Effect<void>
  readonly hostedPort: (input: {
    readonly taskId: string
    readonly placeId: string
    readonly port: number
    readonly asking: string
  }) => Effect.Effect<HostedPortStream, never, Scope.Scope>
  readonly scratchScope: (input: {
    readonly taskId: string
    readonly placeId: string
  }) => Effect.Effect<TemporaryScratchScope | undefined>
  readonly checkoutIn: (
    input: PlaceCheckout,
  ) => Effect.Effect<PlaceCheckedOut, PlaceFailure | Error>
  readonly checkedOutPlaces: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<string>>
  readonly syncsSettled: (taskId: string) => Effect.Effect<void>
  readonly takeNotes: (taskId: string) => Effect.Effect<ReadonlyArray<string>>
  readonly takeDetachedTold: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<string>>
  readonly agentDefault: (
    taskId: string,
    preferred?: TaskPlaceChoice,
  ) => Effect.Effect<PlaceAt | undefined>
  readonly upInsteadOfAsleep: (
    taskId: string,
    place: { readonly placeId: string; readonly computerId: string },
  ) => Effect.Effect<ProgramPlaceInstead>
  readonly copyChanged: (taskId: string) => Effect.Effect<void>
  readonly holdServices: (
    taskId: string,
    services: Context.Context<PlaceCopyServices>,
  ) => Effect.Effect<void>
  readonly admitShown: (input: {
    readonly taskId: string
    readonly toolCallId: string
    readonly placeId: string
    readonly patterns: ReadonlyArray<string>
  }) => Effect.Effect<void>
  readonly forgetShown: (
    taskId: string,
    toolCallId: string,
  ) => Effect.Effect<void>
  readonly warm: (input: {
    readonly existingMachineOnly?: boolean
    readonly taskId: string
    readonly placeId: string
    readonly services: Context.Context<PlaceCopyServices> | undefined
  }) => Effect.Effect<void>
  readonly listTools: (
    input: PlaceToolListing,
  ) => Effect.Effect<ReadonlyArray<ManagedMcpServerTool>, PlaceFailure>
  readonly cachedTools: (input: {
    readonly taskId: string
    readonly placeId: string
    readonly target: string
    readonly serverKeys: ReadonlyArray<string>
  }) => Effect.Effect<
    ReadonlyArray<{
      readonly serverKey: string
      readonly tools: ReadonlyArray<ManagedMcpServerTool>
    }>
  >
  readonly openForWork: (
    taskId: string,
    placeId: string,
  ) => Effect.Effect<boolean>
  readonly whenOpenedForWork: (
    taskId: string,
    hook: (placeId: string) => Effect.Effect<void>,
  ) => Effect.Effect<void, never, Scope.Scope>
  readonly sessions: Effect.Effect<ReadonlyArray<PlaceSessionView>>
  readonly heldPlaces: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<HeldTaskPlace>>
  readonly runningOf: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<PlaceRunningProcess>>
  readonly handOver: (input: {
    readonly key: string
    readonly place: PlaceAt
    readonly attemptId: string
    readonly toolCallId: string
    readonly taskId: string
    readonly processId: string
    readonly command: string
    readonly earlier: Uint8Array
    readonly from: PlaceOutputOffsets
  }) => Effect.Effect<string | undefined>
  readonly confirmCommandStop: (input: {
    readonly key: string
    readonly holderTaskId: string
    readonly taskId: string
    readonly place: PlaceAt
    readonly spaceId: string
    readonly personId: string
  }) => Effect.Effect<boolean>
  readonly adopt: (input: {
    readonly key: string
    readonly taskId: string
    readonly holderTaskId: string
    readonly command: string
  }) => Effect.Effect<Option.Option<PlaceAdopted>>
  readonly adoptionPlace: (input: {
    readonly key: string
    readonly attemptId: string
    readonly holderTaskId: string
    readonly command: string
  }) => Effect.Effect<PlaceAt | undefined>
  readonly stopTask: (
    taskId: string,
    why: string,
    reach: TaskStopReach,
  ) => Effect.Effect<void>
  readonly prepareProgramCommands: (input: {
    readonly taskId: string
    readonly placeId: string
    readonly computerId: string
  }) => Effect.Effect<boolean>
  readonly lookupExecutable: (input: {
    readonly worker?: {
      readonly discoveryScope: string
      readonly spaceId: string
      readonly personId: string
      readonly holder: string
    }
    readonly taskId: string
    readonly placeId: string
    readonly computerId: string
    readonly name: string
  }) => Effect.Effect<ExecutableStatus>
  readonly beyondReach: (input: {
    readonly taskId: string
    readonly placeId: string
    readonly computerId: string
    readonly permission: string
    readonly patterns: ReadonlyArray<string>
  }) => Effect.Effect<string | null>
  readonly describe: (
    taskId: string,
    options?: PlaceDescribeOptions,
  ) => Effect.Effect<ReadonlyArray<PlaceDescription>, Error>
  readonly describeSpace: (input: {
    readonly spaceId: string
    readonly personId: string
  }) => Effect.Effect<ReadonlyArray<PlaceDescription>, Error>
  readonly noteHostedTools: (
    taskId: string,
    hosted: HostedToolsAsked | undefined,
  ) => Effect.Effect<void>
  readonly gatewayTools: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<PlaceToolGroup>, Error>
  readonly toolsWith: (lister: PlaceToolLister) => Effect.Effect<void>
  readonly toolServersIn: (input: {
    readonly personId: string
    readonly spaceId: string
    readonly declaration: PlaceDeclaration
  }) => Effect.Effect<ReadonlyArray<PlaceToolServerChoice> | undefined>
  readonly beforeOperation: (hook: PlaceBeforeOperation) => Effect.Effect<void>
  readonly tellJobsWith: (notices: PlaceJobNotices) => Effect.Effect<void>
  readonly keepPromise: (call: {
    readonly taskId: string
    readonly toolCallId: string
  }) => Effect.Effect<boolean>
  readonly serveToolServersWith: (
    resolver: PlaceToolServerResolver,
  ) => Effect.Effect<void>
  readonly wakeServersWith: (
    services: Context.Context<PlaceCopyServices>,
  ) => Effect.Effect<void>
  readonly placeCameBack: (placeId: string) => Effect.Effect<void>
  readonly takeBackHosted: (
    taskId: string,
    services: Context.Context<PlaceCopyServices>,
  ) => Effect.Effect<void>
  readonly declarationOf: (
    taskId: string,
    placeId: string,
    options?: { readonly refusedToo?: boolean },
  ) => Effect.Effect<PlaceDeclaration | null>
  readonly toolServersOffIn: (
    taskId: string,
    placeId: string,
  ) => Effect.Effect<ReadonlyArray<string>>
  readonly webAccessIn: (
    taskId: string,
    placeId: string,
  ) => Effect.Effect<boolean | undefined>
  readonly appPlace: (taskId: string, placeId: string) => Effect.Effect<boolean>
  readonly ownPlace: (placeId: string) => string
  readonly keyOf: (
    taskId: string,
    named: string,
  ) => Effect.Effect<string, PlaceFailure>
  readonly nameOf: (taskId: string, key: string) => Effect.Effect<string>
  readonly giveName: (taskId: string, key: string) => Effect.Effect<string>
  readonly defaultPlace: (taskId: string) => Effect.Effect<string | undefined>
  readonly inUse: (taskId: string) => Effect.Effect<string | undefined>
  readonly spaceVms: (input: {
    readonly spaceId: string
    readonly placeId: string
  }) => Effect.Effect<ReadonlyArray<SpacePlaceVm>>
  readonly namedVmRefusal: (input: {
    readonly creatorTaskId: string
    readonly named: string
    readonly restricted: boolean
  }) => Effect.Effect<string | undefined>
  readonly vms: (
    taskId: string,
    only?: { readonly task?: string | undefined },
  ) => Effect.Effect<ReadonlyArray<PlaceVmView>, PlaceFailure>
  readonly vmsOfOtherSpaces: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<PlaceVmView & { readonly space: string }>>
  readonly claim: (
    taskId: string,
    named: string,
  ) => Effect.Effect<string, PlaceFailure>
  readonly release: (
    taskId: string,
    named: string,
  ) => Effect.Effect<ReadonlyArray<string>, PlaceFailure>
  readonly closeTaskSessions: (
    taskId: string,
    why: string,
  ) => Effect.Effect<void>
  readonly remoteVmLines: (
    taskId: string,
    only?: { readonly task?: string | undefined },
  ) => Effect.Effect<ReadonlyArray<string>>
  readonly spareVmLines: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<string>>
  readonly host: (request: PlaceHostRequest) => Effect.Effect<PlacePeerReply>
  readonly pluginCommand: (
    input: PluginCommandInput,
  ) => Effect.Effect<PluginCommandOutcome>
  readonly pluginHandles: (
    input: PluginHandlesInput,
  ) => Effect.Effect<PluginHandlesFound>
  readonly retirePlugin: (input: PluginRetirement) => Effect.Effect<void>
  readonly notice: (input: {
    readonly taskId: string
    readonly key: string
    readonly text: string
  }) => Effect.Effect<boolean>
}

const personJudge: PlaceJudge = {
  local: undefined,
  intend: () => Effect.succeed({ disposition: "recorded" }),
  authorize: () => Effect.succeed({ allowed: true }),
  finish: () => Effect.void,
}

const taskFileJudge = (use: string): PlaceJudge => ({
  local: undefined,
  intend: () => Effect.succeed({ disposition: "recorded" }),
  authorize: (asked) =>
    Effect.succeed({
      allowed: false,
      message: `${asked.patterns.join(", ")} is not in this Task's folder in ${asked.place.name}; only a file in the Task's folder is ${use}.`,
    }),
  finish: () => Effect.void,
})

export function taskPlaceFiles(
  places: TaskPlacesApi,
  taskId: string,
  use = "read for its messages",
) {
  const judge = taskFileJudge(use)
  return {
    held: places.heldPlaces(taskId),
    keyOf: (named: string) => places.keyOf(taskId, named),
    defaultPlace: places.defaultPlace(taskId),
    read: (input: {
      readonly place: string
      readonly path: string
      readonly offset: number
    }) =>
      places
        .call({
          taskId,
          toolCallId: `task-file:${input.place}:${input.path}:${String(input.offset)}`,
          placeId: input.place,
          operation: {
            kind: "file.read",
            path: input.path,
            offset: input.offset,
            length: PLACE_WRITE_BLOCK_BYTES,
            taskFile: true,
          },
          judge,
        })
        .pipe(
          Effect.flatMap((result) =>
            Effect.gen(function* () {
              if (!result.ok)
                return yield* new TaskPlaceFileUnread({
                  reason:
                    result.code !== "refused"
                      ? "failed"
                      : taskFileRefusal(input.path, result.message),
                  message: result.message,
                })
              const answer = result.answer
              if (answer.kind !== "file.read" || answer.revision === undefined)
                return yield* new TaskPlaceFileUnread({
                  reason: "failed",
                  message: "The place did not answer with the file's revision.",
                })
              const bytes = yield* Effect.fromResult(
                decodeBase64(answer.content),
              ).pipe(
                Effect.mapError(
                  () =>
                    new TaskPlaceFileUnread({
                      reason: "failed",
                      message:
                        "The place answered with bytes Outer cannot read.",
                    }),
                ),
              )
              return {
                bytes,
                sizeBytes: answer.size,
                revision: answer.revision,
              }
            }),
          ),
        ),
  }
}

export const taskPlacesLayer = Layer.effect(
  TaskPlaces,
  Effect.gen(function* () {
    const ownerScope = yield* Effect.scope
    const preparation = yield* TaskPlacePreparation
    const runtime = yield* TaskPlaceRuntime
    const authority = yield* TaskPlaceAuthority
    const queries = yield* TaskQueryService
    const commands = yield* TaskCommandService
    const egressBroker = yield* Effect.serviceOption(CellEgressBroker)
    const localComputer = (yield* (yield* LocalComputerIdentity).current())
      .computerId
    const gpuHostReady = yield* jobGpuHostCheck(localComputer)
    const appPlaces = yield* Effect.serviceOption(AppPlaces)
    const handleService = yield* Effect.serviceOption(HandleService)
    const appPlaceNamed = (taskId: string, placeId: string) =>
      Option.isNone(appPlaces)
        ? Effect.succeed(false)
        : appPlaces.value.holds(taskId, placeId)
    const opening = new Map<
      string,
      Deferred.Deferred<PlaceSession, PlaceFailure>
    >()
    const sessions = new Map<string, PlaceSession>()
    const closing = new Map<Deferred.Deferred<void>, string>()
    const trackClosing =
      (slot: string) =>
      <E, R>(close: Effect.Effect<void, E, R>) =>
        Effect.acquireUseRelease(
          Deferred.make<void>(),
          (done) => {
            closing.set(done, slot)
            return close
          },
          (done) => {
            closing.delete(done)
            return Deferred.succeed(done, undefined)
          },
        )
    const stoppingCommands = new Map<string, TaskPlaceProcess>()
    const processStamp = (processId: string, startedAt: number) =>
      leadDigest(canonicalJson([processId, startedAt])).slice(7)
    const handedOver = new Map<string, Array<PlaceHandedOver>>()
    const handedOverRemote = new Map<string, Array<RemoteHandedOver>>()
    type AdoptedRemote = {
      readonly holder: RemoteSession
      readonly key: string
    }
    const adoptedRemote = new Map<string, Map<string, AdoptedRemote>>()
    const setupWaits = new Map<string, string>()
    const shareWaits = new Map<string, string>()
    const slotWait = (slot: string) =>
      setupWaits.get(slot) ?? shareWaits.get(slot) ?? null
    const servicesByTask = new Map<string, Context.Context<PlaceCopyServices>>()
    const heldServices = (
      taskId: string,
      services: Context.Context<PlaceCopyServices> | undefined,
    ) => {
      if (services === undefined) return
      servicesByTask.delete(taskId)
      servicesByTask.set(taskId, services)
      if (servicesByTask.size <= TASK_SERVICES_HELD) return
      const oldest = servicesByTask.keys().next()
      if (oldest.done !== true) servicesByTask.delete(oldest.value)
    }
    const shown = makeShownEdits(resolvedIn)
    const ambient = yield* Effect.context()
    const captureServices = yield* Effect.context<
      FileSystem.FileSystem | Path.Path | Crypto.Crypto
    >()
    const copies = yield* Effect.serviceOption(TaskCopyPlaces)
    const hostFiles = yield* Effect.serviceOption(FileSystem.FileSystem)
    const hostPath = yield* Effect.serviceOption(Path.Path)
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const computerKeys = yield* ComputerKeyService
    const receipts = Option.isSome(database)
      ? placeReceipts(database.value, computerKeys, localComputer)
      : undefined
    const noteContinuity = (
      taskId: string,
      change: Parameters<typeof recordTaskContinuity>[2],
    ) =>
      Effect.gen(function* () {
        if (Option.isNone(database)) return
        const task = yield* queries
          .getTask(taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(task)) return
        yield* recordTaskContinuity(
          database.value,
          {
            ownerId: task.value.identity.personId,
            spaceId: task.value.spaceRef.spaceId,
            taskId,
          },
          change,
        ).pipe(Effect.ignore)
      })
    const keptWith = <A>(
      effect: (
        store: SqliteGatewayDatabaseService,
      ) => Effect.Effect<A, never, FileSystem.FileSystem | Path.Path>,
      none: A,
    ) =>
      Option.isNone(database) ||
      Option.isNone(hostFiles) ||
      Option.isNone(hostPath)
        ? Effect.succeed(none)
        : effect(database.value).pipe(
            Effect.provideService(FileSystem.FileSystem, hostFiles.value),
            Effect.provideService(Path.Path, hostPath.value),
          )
    const readKept = (
      session: Pick<PlaceSession, "taskId" | "place">,
      toolCallId: string,
      read: {
        readonly from: PlaceOutputOffsets
        readonly maximumBytes: number
        readonly waitMs: number
      },
    ) =>
      keptWith(
        (store) =>
          keptCommandRead(store, {
            taskId: session.taskId,
            toolCallId,
            placeId: session.place.placeId,
            ...read,
          }),
        Option.none<KeptCommandRead>(),
      )
    const keptStatus = (
      session: Pick<PlaceSession, "taskId" | "place">,
      toolCallId: string,
    ) =>
      keptWith(
        (store) =>
          keptCommandStatus(store, {
            taskId: session.taskId,
            toolCallId,
            placeId: session.place.placeId,
          }),
        Option.none<KeptCommandRead>(),
      )
    const link = yield* Effect.serviceOption(PlacesPeerLink)
    const closures =
      Option.isSome(link) && Option.isSome(database)
        ? placeClosures(database.value, link.value)
        : undefined
    const timing = makePlacementEstimates()
    const automatic = yield* Config.Boolean("OUTER_AUTOMATIC_PLACEMENT").pipe(
      Config.withDefault(true),
      Effect.orElseSucceed(() => false),
    )
    const hostedPluginStreams = yield* makeHostedPluginStreams(ownerScope)
    const contentStore = yield* Effect.serviceOption(FolderContentService)
    const pulledInto = (
      pulling: Pick<Parameters<PlaceBeforeOperation>[0], "taskId" | "place">,
    ) =>
      Option.isNone(copies)
        ? Effect.void
        : copies.value
            .pull({
              taskId: pulling.taskId,
              placeId: pulling.place.key,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new PlaceFailure({
                    code: "refused",
                    message: `This Task's changed files could not be brought into ${pulling.place.name} before the call, so nothing ran: ${cause.message}`,
                  }),
              ),
              Effect.flatMap((pull) =>
                (pull.kind === "clash" && pull.told.length > 0) ||
                pull.kind === "undeliverable"
                  ? Effect.sync(() => {
                      if (pull.kind === "clash") {
                        const slot = taskPlaceSlot(
                          pulling.taskId,
                          pulling.place.key,
                        )
                        pullTold.set(
                          slot,
                          new Set([
                            ...(pullTold.get(slot) ?? []),
                            ...pull.told,
                          ]),
                        )
                      }
                      placeNotes.set(pulling.taskId, [
                        ...(placeNotes.get(pulling.taskId) ?? []),
                        pull.kind === "clash"
                          ? `Outer: ${pull.told.join(", ")} changed both in ${pulling.place.name} and in this Task's version, so this call sees ${pulling.place.name}'s own copy of ${pull.told.length === 1 ? "it" : "them"}. When it ends, what ${pulling.place.name} changed comes back and is combined line by line with this Task's version; where both changed the same lines, this Task's version keeps its own and ${pulling.place.name} keeps its own.`
                          : `Outer: ${pull.paths.join(", ")} of this Task's version could not be brought into ${pulling.place.name} yet.`,
                      ])
                    })
                  : Effect.void,
              ),
            )
    const before = yield* Ref.make<PlaceBeforeOperation>(pulledInto)
    const jobNotices = yield* Ref.make<PlaceJobNotices | undefined>(undefined)
    const toolServers = yield* Ref.make<PlaceToolServerResolver | undefined>(
      undefined,
    )
    const wakeServices = yield* Ref.make<
      Context.Context<PlaceCopyServices> | undefined
    >(undefined)
    const toolLister = yield* Ref.make<PlaceToolLister | undefined>(undefined)
    const hostedByTask = new Map<string, HostedToolsAsked>()
    const copyServicesOf = (
      services: Context.Context<PlaceCopyServices> | undefined,
    ) => {
      if (services === undefined) return null
      const folders = Context.getOption(services, SpaceFolderRuntimeService)
      const content = Context.getOption(services, FolderContentService)
      return Option.isNone(folders) || Option.isNone(content)
        ? null
        : { folders: folders.value, content: content.value }
    }

    const withFolderBases = (
      inputs: ReadonlyArray<TaskPlaceCopyInput>,
      place: PlaceRef,
      services: Context.Context<PlaceCopyServices> | undefined,
    ) =>
      Effect.forEach(inputs, (copy) =>
        Effect.gen(function* () {
          const given = copy.given.flatMap((page) => page.entries)
          const folders = copyServicesOf(services)?.folders
          if (folders === undefined || copy.access !== "read_write")
            return {
              copy,
              entries: given,
              prewarmed: undefined,
              disk: undefined,
              hosted: undefined,
            }
          const disk = Option.getOrUndefined(
            yield* folders.execFolderDisk({
              holderTaskId: copy.holderTaskId,
              folderId: copy.folderId,
              place,
            }),
          )
          if (disk !== undefined && disk.want !== "image")
            return {
              copy,
              entries: given,
              prewarmed: undefined,
              disk,
              hosted: undefined,
            }
          const layer = yield* folders.execFolderBaseLayer({
            holderTaskId: copy.holderTaskId,
            folderId: copy.folderId,
            place,
            given,
            leftOut: copy.leftOut,
          })
          if (Option.isSome(layer))
            return {
              copy,
              entries: [...given, ...layer.value.entries],
              prewarmed: layer.value.applied,
              disk: undefined,
              hosted:
                layer.value.heldOn === undefined
                  ? undefined
                  : {
                      versionId: layer.value.applied.versionId,
                      digests: new Set(
                        layer.value.entries.flatMap((entry) =>
                          entry.kind === "file" ? [entry.contentDigest] : [],
                        ),
                      ),
                    },
            }
          return {
            copy,
            entries: given,
            prewarmed: undefined,
            disk,
            hosted: undefined,
          }
        }),
      )

    const takeUpCarriedCopies = (
      taskId: string,
      services: Context.Context<PlaceCopyServices> | undefined,
    ) =>
      services === undefined || copyServicesOf(services) === null
        ? Effect.void
        : takeUpCarriedTaskCopies(taskId).pipe(
            Effect.andThen(takeUpCarriedCheckouts(taskId, services)),
            Effect.provide(services),
          )
    const takeUpCarriedCheckouts = (
      taskId: string,
      services: Context.Context<PlaceCopyServices> | undefined,
    ) =>
      Effect.gen(function* () {
        if (copyServicesOf(services) === null) return
        const carried = yield* takeCarriedCheckouts(taskId)
        if (carried.length === 0) return
        const holderTaskId = yield* holderTaskIdOf(taskId)
        for (const [key, holds] of checkedOutPlacesOf(carried))
          yield* markCheckedOut(holderTaskId, key, services, () =>
            Effect.succeed(holds),
          )
        yield* Effect.logInfo(
          "This computer took up the places a Task had checked out on the computer that handed it its seat.",
          { taskId, checkouts: carried },
        )
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "The places a Task had checked out on the computer that handed it its seat could not be taken up here.",
            { taskId, cause },
          ),
        ),
      )

    const copyKey = (slot: string, folderId: string) =>
      `folder_workspace:place:${encodeURIComponent(slot)}:${encodeURIComponent(folderId)}`

    const openCopies = (input: {
      readonly taskId: string
      readonly slot: string
      readonly place: PlaceRef
      readonly folder: string
      readonly binding: Parameters<typeof taskPlaceCopyInputs>[0]["place"]
      readonly holds: PlaceHolds
      readonly surface: PlaceCopies
      readonly services: Context.Context<PlaceCopyServices>
    }) =>
      Effect.gen(function* () {
        const inputs = yield* taskPlaceCopyInputs({
          taskId: input.taskId,
          place: input.binding,
          holds: input.holds,
        }).pipe(
          Effect.provide(input.services),
          Effect.mapError((cause) =>
            unreachable(
              input.place,
              `this Task's folder could not be read to copy it there: ${reasonOf(cause)}`,
            ),
          ),
        )
        const layered = yield* withFolderBases(
          inputs,
          input.place,
          input.services,
        )
        const copies = yield* Effect.forEach(layered, (laid) =>
          Effect.gen(function* () {
            const copy = laid.copy
            const key = copyKey(input.slot, copy.folderId)
            const opened = yield* input.surface
              .open({
                key,
                logicalTarget: copy.logicalTarget,
                entries: laid.entries,
                at: { folder: input.folder, name: copy.folderName },
                ...(laid.disk === undefined ? {} : { disk: laid.disk }),
              })
              .pipe(
                Effect.mapError((cause) =>
                  unreachable(
                    input.place,
                    `this Task's folder could not be copied there: ${cause.message}`,
                  ),
                ),
              )
            const made: Types.Mutable<PlaceCopy> = {
              key,
              holderTaskId: copy.holderTaskId,
              folderId: copy.folderId,
              access: copy.access,
              primary: copy.primary,
              root: opened.root,
              given: copy.given,
              whole: copy.whole,
              leftOut: copy.leftOut,
            }
            if (opened.disk !== undefined) made.onDisk = true
            const prewarmed = laid.prewarmed ?? prewarmedOfDisk(opened.disk)
            if (prewarmed !== undefined) made.prewarmed = prewarmed
            return made
          }),
        )
        const held: TaskPlaceCopies = {
          copies,
          surface: input.surface,
          listing: () => undefined,
          token: null,
        }
        return { copies, held }
      })

    const ignoredByCopy = (root: string | null) => {
      const scopes = new Map<string, IgnoreScope>()
      const parentOf = (path: string) =>
        path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ""
      const scopeOf = (directory: string): Effect.Effect<IgnoreScope> =>
        Effect.gen(function* () {
          const known = scopes.get(directory)
          if (known !== undefined) return known
          const parent =
            directory === ""
              ? ignoreScope()
              : yield* scopeOf(parentOf(directory))
          const rules =
            root === null || Option.isNone(hostFiles)
              ? Option.none<string>()
              : yield* hostFiles.value
                  .readFileString(
                    `${root}/${directory === "" ? "" : `${directory}/`}${IGNORE_FILE}`,
                  )
                  .pipe(Effect.option)
          const scope = Option.isSome(rules)
            ? parent.including(directory, rules.value)
            : parent
          scopes.set(directory, scope)
          return scope
        })
      const ignoredHere = (path: string, directory: boolean) =>
        scopeOf(parentOf(path)).pipe(
          Effect.map((scope) => scope.ignores(path, directory)),
        )
      return (path: string, directory: boolean) =>
        Effect.gen(function* () {
          const parts = path.split("/")
          for (let depth = 1; depth < parts.length; depth++)
            if (yield* ignoredHere(parts.slice(0, depth).join("/"), true))
              return true
          return yield* ignoredHere(path, directory)
        })
    }

    const withoutIgnored = (
      workspace: WorkspaceLogicalFolderCapture,
      root: string | null,
    ) =>
      Effect.gen(function* () {
        if (root === null) return workspace
        const ignored = ignoredByCopy(root)
        const materializations = yield* Effect.forEach(
          workspace.materializations,
          (page) =>
            Effect.gen(function* () {
              const flags = yield* Effect.forEach(page.entries, (entry) =>
                ignored(entry.path, entry.kind === "directory"),
              )
              return {
                ...page,
                entries: page.entries.filter((_, index) => !flags[index]),
              }
            }),
        )
        const changes = workspace.changes
        if (changes === undefined) return { ...workspace, materializations }
        const flags = yield* Effect.forEach(changes.removed, (path) =>
          ignored(path, false),
        )
        return {
          ...workspace,
          materializations,
          changes: {
            ...changes,
            removed: changes.removed.filter((_, index) => !flags[index]),
          },
        }
      })

    const ignoredIn = (
      root: string | null,
      paths: ReadonlyArray<{
        readonly path: string
        readonly directory: boolean
      }>,
    ) =>
      Effect.gen(function* () {
        if (root === null || paths.length === 0) return new Set<string>()
        const ignored = ignoredByCopy(root)
        const flags = yield* Effect.forEach(paths, (entry) =>
          ignored(entry.path, entry.directory),
        )
        return new Set(
          paths.flatMap((entry, index) => (flags[index] ? [entry.path] : [])),
        )
      })

    const capturedCopies = (
      copied: TaskPlaceCopies,
      content: FolderContentStore,
      since: (folderId: string) => string | null | undefined,
      taskRoot: (folderId: string) => Effect.Effect<string | null>,
      whole?: (
        folderId: string,
        workspace: WorkspaceLogicalFolderCapture,
      ) => void,
    ) =>
      Effect.gen(function* () {
        const writable = writableCopies(copied.copies)
        const asked = writable.map((copy) => ({
          copy,
          since: since(copy.folderId),
        }))
        const captured = yield* Effect.forEach(asked, (ask) =>
          copied.surface.capture(ask.copy.key, ask.since).pipe(
            Effect.tap((workspace) =>
              Effect.sync(() => {
                if (workspace.changes === undefined)
                  whole?.(ask.copy.folderId, workspace)
              }),
            ),
            Effect.flatMap((workspace) =>
              taskRoot(ask.copy.folderId).pipe(
                Effect.flatMap((root) => withoutIgnored(workspace, root)),
              ),
            ),
          ),
        )
        yield* ingestLogicalWorkspaceContent({
          workspaces: captured,
          read: (read) =>
            copied.surface.read({
              key: read.workspaceId,
              path: read.path,
              contentDigest: read.contentDigest,
              offset: read.offset,
            }),
          content,
        })
        return yield* Effect.forEach(captured, (workspace, index) =>
          Effect.gen(function* () {
            const ask = asked[index]!
            if (
              workspace.changes !== undefined &&
              workspace.changes.since !== (ask.since ?? null)
            )
              return yield* Effect.fail(
                new Error(
                  "The place answered with changes since a capture this session did not take.",
                ),
              )
            const entries = workspace.materializations.flatMap(
              (page) => page.entries,
            )
            const captured: PlaceCopyCaptured = {
              folderId: ask.copy.folderId,
              given: ask.copy.given,
              cursor: workspace.cursor,
              returned:
                workspace.changes === undefined
                  ? { kind: "full", entries }
                  : {
                      kind: "changes",
                      entries,
                      removed: workspace.changes.removed,
                    },
            }
            return captured
          }),
        )
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof Error ? cause : new Error(reasonOf(cause)),
        ),
      )

    const positionHeldBeside = (
      session: PlaceCopyHolder,
      key: string,
      folderId: string,
    ) => {
      for (const other of [...remotes.values(), ...sessions.values()]) {
        const copied = other.copied
        if (
          copied === null ||
          copied === session.copied ||
          copied.position === undefined ||
          !copied.copies.some((copy) => copy.key === key)
        )
          continue
        const position = copied.position(folderId)
        if (position !== undefined) return position
      }
      return undefined
    }

    const registerCopies = (
      session: PlaceCopyHolder,
      run: PlaceCommandRun,
      added?: ReadonlyArray<PlaceCopy>,
    ) =>
      Effect.gen(function* () {
        const copied = session.copied
        const services = copyServicesOf(session.services)
        if (copied === null || Option.isNone(copies) || services === null)
          return
        const registering =
          added === undefined || copied.token === null ? copied.copies : added
        const writable = writableCopies(registering)
        const holderTaskId = writable[0]?.holderTaskId
        if (holderTaskId === undefined) return
        const taskCopies = copies.value
        const folders = services.folders
        const content = services.content
        const given = writable.map((copy) => ({
          folderId: copy.folderId,
          given: placeCopyListing(copy.given),
          whole: placeCopyListing(copy.whole ?? copy.given),
          leftOut: copy.leftOut ?? [],
        }))
        const wanting = new Set<string>()
        const wholes = new Map<string, WorkspaceLogicalFolderCapture>()
        const taskRoot = (folderId: string) =>
          Schema.decodeUnknownEffect(SpaceFolderIdSchema)(folderId).pipe(
            Effect.flatMap((id) =>
              folders.taskCopyPath({
                taskId: holderTaskId,
                folderId: id,
              }),
            ),
            Effect.orElseSucceed(() => null),
          )
        const copyReturn = yield* makePlaceCopyReturn<Error>({
          given: given.map((copy, index) => ({
            ...copy,
            from: positionHeldBeside(
              session,
              writable[index]!.key,
              copy.folderId,
            ),
          })),
          fold: (copy) =>
            taskCopies.fold({
              taskId: session.taskId,
              placeId: session.place.key,
              ...copy,
              combine: combineByLine(content),
            }),
          capture: (since) =>
            capturedCopies(
              { ...copied, copies: registering },
              content,
              since,
              taskRoot,
              (folderId, workspace) => {
                if (wanting.has(folderId)) wholes.set(folderId, workspace)
              },
            ),
          ignored: (copy) =>
            taskRoot(copy.folderId).pipe(
              Effect.flatMap((root) => ignoredIn(root, copy.paths)),
            ),
          copyBack: (copy) =>
            folders
              .copyBackFromPlace({
                taskId: holderTaskId,
                folderId: copy.folderId,
                changes: copy.changes,
              })
              .pipe(
                Effect.andThen(
                  taskCopies.landed({
                    holderTaskId,
                    folderId: copy.folderId,
                    changes: copy.changes,
                  }),
                ),
              ),
          placeBase: (copy) => {
            const heldIn = writable.find(
              (candidate) => candidate.folderId === copy.folderId,
            )
            return heldIn === undefined
              ? Effect.void
              : copied.surface
                  .hold(heldIn.key, {
                    entries: copy.changes.changed,
                    removed: copy.changes.removed,
                  })
                  .pipe(Effect.mapError((cause) => new Error(cause.message)))
          },
          unheld: (copy) =>
            taskCopies.unheldRemovals({
              taskId: session.taskId,
              placeId: session.place.key,
              ...copy,
            }),
          refused: (message) => new Error(message),
        })
        const sync = copyReturn.syncNow.pipe(
          Effect.mapError(
            (cause) =>
              new Error(
                `What ${session.place.name} changed could not be taken into the Task's copy: ${cause.message}`,
              ),
          ),
        )
        const savedImage = (
          copy: (typeof writable)[number],
          image: FolderBaseImageAsk,
        ) =>
          Effect.gen(function* () {
            const surface = copied.surface
            if (
              copy.onDisk !== true ||
              surface.surveyOutputs === undefined ||
              surface.saveDisk === undefined
            )
              return null
            const startedAt = yield* Clock.currentTimeMillis
            const tops = (yield* surface.surveyOutputs(copy.key)).filter(
              (top) =>
                top.path !== ".visor-disk" &&
                !top.path.startsWith(".visor-disk/"),
            )
            const ignored = yield* ignoredIn(
              yield* taskRoot(copy.folderId),
              tops,
            )
            const paths = tops
              .flatMap((top) => (ignored.has(top.path) ? [top.path] : []))
              .sort()
            const drop = tops.flatMap((top) =>
              ignored.has(top.path) ? [] : [top.path],
            )
            const place = {
              placeId: session.place.placeId,
              computerId: session.place.computerId,
            }
            const saved = yield* surface.saveDisk(copy.key, {
              folderKey: yield* image.folderKeyOf(place),
              label: image.label(paths),
              drop,
            })
            if (saved === null) return null
            yield* Effect.logInfo(
              "A Folder's prewarmed disk was saved as an image on the place's computer.",
              {
                code: "folder_image_saved",
                imageId: saved.imageId,
                allocatedBytes: saved.allocatedBytes,
                ms: (yield* Clock.currentTimeMillis) - startedAt,
              },
            )
            if (drop.length > 0)
              yield* Effect.logInfo(
                "Files a prewarm run left in its Folder that the Folder does not ignore were left out of its disk image.",
                { code: "folder_image_left_out", paths: drop.slice(0, 20) },
              )
            return {
              kind: "image" as const,
              imageId: saved.imageId,
              allocatedBytes: saved.allocatedBytes,
              paths,
              place,
            } satisfies FolderBaseImageSaved
          }).pipe(
            Effect.mapError((cause) =>
              cause instanceof Error ? cause : new Error(reasonOf(cause)),
            ),
          )
        const keptOnHost = (
          remote: RemoteSession,
          key: string,
          host: FolderBaseHostAsk,
          kept: ReadonlyArray<
            | {
                readonly kind: "file"
                readonly path: string
                readonly contentDigest: string
                readonly byteLength: number
              }
            | { readonly kind: "directory" | "symlink" }
          >,
        ) =>
          Effect.gen(function* () {
            const startedAt = yield* Clock.currentTimeMillis
            const place = {
              placeId: remote.place.placeId,
              computerId: remote.place.computerId,
            }
            const reply = yield* sendTo(remote, {
              kind: "copy.keep",
              key,
              base: {
                folderKey: yield* host.folderKeyOf(place),
                version: host.version,
                keeps: [...(yield* host.versionsKept(place))].filter(
                  (version) => version !== host.version,
                ),
                files: kept.flatMap((entry) =>
                  entry.kind === "file"
                    ? [
                        {
                          path: entry.path,
                          contentDigest: entry.contentDigest,
                          byteLength: entry.byteLength,
                        },
                      ]
                    : [],
                ),
              },
            }).pipe(Effect.result)
            if (Result.isFailure(reply)) {
              yield* reply.failure.callUnknown === true
                ? Effect.logInfo(
                    "A place's computer runs an Outer that cannot keep a prewarmed build itself, so the build is brought to this computer file by file.",
                    {
                      code: "folder_base_host_too_old",
                      placeId: place.placeId,
                      computerId: place.computerId,
                    },
                  )
                : Effect.logInfo(
                    "A place's computer did not keep a prewarmed build itself, so the build is brought to this computer file by file.",
                    {
                      code: "folder_base_not_kept_on_host",
                      placeId: place.placeId,
                      computerId: place.computerId,
                      reason: reply.failure.message,
                    },
                  )
              return null
            }
            if (reply.success.kind !== "copy.keep") {
              yield* Effect.logInfo(
                "A place's computer did not keep a prewarmed build itself, so the build is brought to this computer file by file.",
                {
                  code: "folder_base_not_kept_on_host",
                  placeId: place.placeId,
                  computerId: place.computerId,
                  reason: answeredInstead(
                    remote,
                    "its kept build",
                    reply.success,
                  ).message,
                },
              )
              return null
            }
            yield* Effect.logInfo(
              "A Folder's prewarmed build was kept on its place's computer, so only its list came to this computer.",
              {
                code: "folder_base_kept_on_host",
                placeId: place.placeId,
                computerId: place.computerId,
                files: reply.success.kept.files,
                bytes: reply.success.kept.bytes,
                read: reply.success.kept.read,
                ms: (yield* Clock.currentTimeMillis) - startedAt,
              },
            )
            return {
              kind: "hosted" as const,
              computerId: place.computerId,
            } satisfies FolderBaseHostKept
          })
        const outputs = ({
          folderId,
          keep,
          image,
          host,
        }: {
          readonly folderId: string
          readonly keep: FolderBaseOutputsKeep
          readonly image?: FolderBaseImageAsk | undefined
          readonly host?: FolderBaseHostAsk | undefined
        }) =>
          Effect.gen(function* () {
            const copy = writable.find(
              (candidate) => candidate.folderId === folderId,
            )
            if (copy === undefined) return false
            if (image !== undefined) {
              const saved = yield* savedImage(copy, image).pipe(
                Effect.catch((cause) =>
                  Effect.logInfo(
                    "A Folder's prewarmed disk was not saved, so its build is brought back file by file instead.",
                    { code: "folder_image_not_kept", reason: cause.message },
                  ).pipe(Effect.as(null)),
                ),
              )
              if (saved !== null) return saved
            }
            wanting.add(folderId)
            yield* copyReturn
              .wholeNow(folderId)
              .pipe(
                Effect.ensuring(Effect.sync(() => wanting.delete(folderId))),
              )
            const workspace = wholes.get(folderId)
            wholes.delete(folderId)
            const [page] = workspace?.materializations ?? []
            if (workspace === undefined || page === undefined) return false
            const kept = yield* keep({
              placeId: session.place.placeId,
              computerId: session.place.computerId,
              entries: workspace.materializations.flatMap(
                (page) => page.entries,
              ),
              linkedIn: (tops) =>
                linkedTopsIn({
                  run,
                  root: copy.root,
                  tops,
                  placeName: session.place.name,
                }),
            })
            const remote = remotes.get(
              taskPlaceSlot(session.taskId, session.place.key),
            )
            if (
              host !== undefined &&
              remote !== undefined &&
              remote === session
            ) {
              const hosted = yield* keptOnHost(remote, copy.key, host, kept)
              if (hosted !== null) return hosted
            }
            yield* ingestLogicalWorkspaceContent({
              workspaces: [
                {
                  workspaceId: workspace.workspaceId,
                  materializations: [{ ...page, entries: kept }],
                },
              ],
              read: (read) =>
                copied.surface.read({
                  key: read.workspaceId,
                  path: read.path,
                  contentDigest: read.contentDigest,
                  offset: read.offset,
                }),
              content,
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new Error(
                    `The prewarmed build in ${session.place.name} could not be brought to this computer: ${reasonOf(cause)}`,
                  ),
              ),
            )
            return true
          }).pipe((outputsNow) => whileTransferring(session, outputsNow))
        const earlier = copied.listing
        const earlierPosition = copied.position
        copied.position = (folderId) =>
          copyReturn.position(folderId) ?? earlierPosition?.(folderId)
        if (copied.token !== null) {
          copied.listing = (folderId) =>
            copyReturn.listing(folderId) ?? earlier(folderId)
          yield* taskCopies.joined({
            taskId: session.taskId,
            placeId: session.place.key,
            copies: given,
            listing: copied.listing,
            sync,
            outputs,
          })
          return
        }
        copied.listing = copyReturn.listing
        copied.token = yield* taskCopies.open({
          taskId: session.taskId,
          holderTaskId,
          placeId: session.place.key,
          kind: "copied_in",
          copies: given,
          listing: copyReturn.listing,
          sync,
          outputs,
          hold: (held) => {
            const copy = writable.find(
              (candidate) => candidate.folderId === held.folderId,
            )
            return copy === undefined
              ? Effect.void
              : copied.surface
                  .hold(copy.key, {
                    entries: held.entries,
                    removed: held.removed,
                  })
                  .pipe(Effect.mapError((cause) => new Error(cause.message)))
          },
          deliver: (delivery) =>
            Effect.gen(function* () {
              const copy = writableCopies(session.copied?.copies ?? []).find(
                (candidate) => candidate.folderId === delivery.folderId,
              )
              if (copy === undefined)
                return yield* Effect.fail(
                  new Error(
                    `${session.place.name} holds no copy of Folder ${delivery.folderId}.`,
                  ),
                )
              return yield* copied.surface
                .update(copy.key, {
                  entries: delivery.entries,
                  removed: delivery.removed,
                })
                .pipe(Effect.mapError((cause) => new Error(cause.message)))
            }),
        })
      })

    const prewarmTold = new WeakSet<PlaceCopy>()
    const hosting = new Set<PlaceSession>()
    const vmHosts = new Map<string, PlaceSession>()
    const parkedGuests = new Map<string, PlaceSession>()
    const parkKey = (slot: string, vm: string) => `${slot}\u0000${vm}`
    const filesOwnerOf = (session: PlaceSession) =>
      session.host === null || session.ownFiles === true
        ? session
        : session.host
    const registered = (session: PlaceSession) =>
      session.vm !== undefined && session.host === null
        ? vmHosts.get(session.vm) === session
        : sessions.get(session.slot) === session ||
          (session.vm !== undefined &&
            parkedGuests.get(parkKey(session.slot, session.vm)) === session)
    const live = (session: PlaceSession) =>
      registered(session) || hosting.has(session)

    const servesLive = (session: PlaceSession) =>
      [...runningServers.values(), ...retiringServers].some(
        (server) => server.owner === session && server.client.alive(),
      )

    const slotIsOpening = (slot: string) =>
      opening.has(slot) ||
      [...opening.keys()].some((key) => key.startsWith(`${slot}\u0000`))

    const slotHeldBeside = (session: PlaceSession, reopening: boolean) =>
      (sessions.get(session.slot) ?? session) !== session ||
      (!reopening && slotIsOpening(session.slot)) ||
      [...hosting].some(
        (other) => other !== session && other.slot === session.slot,
      )

    const endSession = (
      session: PlaceSession,
      why: string,
      reopening = false,
    ) =>
      Effect.gen(function* () {
        hosting.delete(session)
        for (const server of [...(yield* serversOf), ...retiringServers])
          if (server.owner === session) {
            retiringServers.delete(server)
            yield* stopServer(server, `its place session closed: ${why}`)
          }
        yield* Scope.close(session.scope, Exit.void)
        if (
          filesOwnerOf(session) === session &&
          !slotHeldBeside(session, reopening)
        )
          yield* runtime.close(session.slot).pipe(Effect.ignore)
      }).pipe(trackClosing(session.slot))

    let exposure: ServedPortExposureApi | undefined
    let peerPortDial: PeerPortDial | undefined
    type PortHolder = Pick<PlaceSession, "taskId" | "place" | "ports">
    type PortDial = (
      port: number,
    ) => Effect.Effect<PlacePortDialed, PlaceError, Scope.Scope>
    const exposePort = (
      holder: PortHolder,
      open: ServedPortOpen,
      dial: PortDial,
    ) =>
      Effect.gen(function* () {
        if (exposure === undefined || open.hostPort === 0) return
        const task = yield* queries
          .getTask(holder.taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(task)) return
        yield* exposure.open({
          key: servedPortKey({
            taskId: holder.taskId,
            placeId: holder.place.name,
            port: open.port,
          }),
          personId: task.value.identity.personId,
          hostPort: open.hostPort,
          web: open.web,
          serve: (socket, entrance) =>
            relayServedConnection(socket, {
              port: open.port,
              web: open.web,
              dial,
              entrance,
            }),
        })
      })
    const unexposePort = (holder: PortHolder, port: number) =>
      exposure === undefined
        ? Effect.void
        : exposure.close(
            servedPortKey({
              taskId: holder.taskId,
              placeId: holder.place.name,
              port,
            }),
          )
    const waitingPorts = new Map<
      string,
      Map<
        string,
        {
          readonly placeId: string | undefined
          readonly exact: string | undefined
          readonly port: number
          readonly web: boolean
          readonly refused: ReadonlyArray<number>
        }
      >
    >()
    const portKey = (placeId: string | undefined, port: number) =>
      `${placeId ?? ""}:${String(port)}`
    const placeMatches = (
      holder: Pick<PlaceSession, "place">,
      placeId: string | undefined,
    ) =>
      placeId === undefined ||
      holder.place.placeId === placeId ||
      holder.place.name === placeId ||
      [holder.place.computerId, holder.place.computer].some(
        (computer) => placeKey(holder.place.placeId, computer) === placeId,
      )
    const portState = (
      holder: PortHolder,
      open: ServedPortOpen,
      listening: boolean | null,
    ): ServedPortState => ({
      taskId: holder.taskId,
      placeId: holder.place.name,
      port: open.port,
      web: open.web,
      state: "open",
      hostPort: open.hostPort === 0 ? null : open.hostPort,
      listening,
      openedAt: open.openedAt,
    })
    const portListens = (dial: PortDial | undefined, port: number) => {
      if (dial === undefined) return Effect.succeed(null)
      return Effect.scoped(
        dial(port).pipe(
          Effect.tap((dialed) =>
            dialed.kind === "open" ? dialed.connection.close : Effect.void,
          ),
        ),
      ).pipe(
        Effect.map((dialed) => dialed.kind === "open"),
        Effect.timeoutOption("6 seconds"),
        Effect.map((answer) => (answer._tag === "Some" ? answer.value : null)),
        Effect.orElseSucceed(() => null),
      )
    }
    const portPlace = (input: {
      readonly taskId: string
      readonly placeId?: string | undefined
    }) =>
      Effect.gen(function* () {
        if (input.placeId === undefined) return undefined
        const found = yield* placeNamed(input.taskId, input.placeId)
        if (found.place === undefined && found.places.length > 0)
          return yield* new PlaceFailure({
            code: "refused",
            message: unknownPlaceRefusal(
              input.placeId,
              found.places.map((place) => placeNameOf({ ...found, place })),
            ),
          })
        return found.place === undefined
          ? { exact: input.placeId, name: input.placeId }
          : {
              exact: placeKey(found.place.placeId, found.place.computerId),
              name: placeNameOf({ ...found, place: found.place }),
            }
      })
    const portPlaceAt = (taskId: string, place: PlaceAt) =>
      namesFor(taskId).pipe(
        Effect.map((names) => ({
          exact: placeKey(place.placeId, place.computerId),
          name: names(place),
        })),
      )
    const sessionsOfTask = (taskId: string, placeId: string | undefined) =>
      [...sessions.values(), ...parkedGuests.values()].filter(
        (session) =>
          session.taskId === taskId &&
          session.hostedFor === null &&
          placeMatches(session, placeId),
      )
    const remotesOfTask = (taskId: string, placeId: string | undefined) =>
      [...remotes.values()].filter(
        (session) =>
          session.taskId === taskId && placeMatches(session, placeId),
      )
    const portOpening = new WeakMap<
      PortHolder,
      Map<number, Deferred.Deferred<ServedPortOpen, PlaceFailure>>
    >()
    const listenPort = (input: {
      readonly holder: PortHolder
      readonly parent: Scope.Scope
      readonly port: number
      readonly web: boolean
      readonly dial: PortDial
    }) =>
      Effect.gen(function* () {
        const openingForHolder =
          portOpening.get(input.holder) ??
          new Map<number, Deferred.Deferred<ServedPortOpen, PlaceFailure>>()
        portOpening.set(input.holder, openingForHolder)
        for (;;) {
          const existing = input.holder.ports.get(input.port)
          if (existing !== undefined) {
            if (existing.web !== input.web) {
              existing.web = input.web
              yield* exposePort(input.holder, existing, input.dial)
            }
            return existing
          }
          const inFlight = openingForHolder.get(input.port)
          if (inFlight === undefined) break
          const awaited = yield* Deferred.await(inFlight)
          if (input.holder.ports.get(input.port) === awaited) {
            if (awaited.web !== input.web) {
              awaited.web = input.web
              yield* exposePort(input.holder, awaited, input.dial)
            }
            return awaited
          }
        }
        const made = yield* Deferred.make<ServedPortOpen, PlaceFailure>()
        openingForHolder.set(input.port, made)
        return yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const scope = yield* Scope.fork(input.parent)
            const record = { web: input.web, hostPort: 0 }
            const open = yield* restore(
              Effect.gen(function* () {
                const listened = yield* listenServedPort({
                  hosts: ["127.0.0.1", "::1"],
                  port: 0,
                  serve: (socket) =>
                    relayServedConnection(socket, {
                      port: input.port,
                      web: record.web,
                      dial: input.dial,
                      entrance: record.web
                        ? loopbackEntrance({
                            port: record.hostPort,
                            names: exposure?.tailnetHosts ?? Effect.succeed([]),
                          })
                        : undefined,
                    }),
                }).pipe(
                  Scope.provide(scope),
                  Effect.mapError(
                    (cause) =>
                      new PlaceFailure({
                        code: "failed",
                        message: `Port ${String(input.port)} of ${input.holder.place.name} could not be served on this computer: ${cause.message}`,
                      }),
                  ),
                )
                record.hostPort = listened.port
                return {
                  port: input.port,
                  get web() {
                    return record.web
                  },
                  set web(value) {
                    record.web = value
                  },
                  hostPort: listened.port,
                  scope,
                  openedAt: yield* Clock.currentTimeMillis,
                  closed: yield* Deferred.make<void>(),
                } satisfies ServedPortOpen
              }),
            ).pipe(Effect.onError(() => Scope.close(scope, Exit.void)))
            input.holder.ports.set(input.port, open)
            yield* restore(exposePort(input.holder, open, input.dial)).pipe(
              Effect.onError(() =>
                Effect.gen(function* () {
                  if (input.holder.ports.get(input.port) === open)
                    input.holder.ports.delete(input.port)
                  yield* Scope.close(scope, Exit.void)
                }),
              ),
            )
            yield* Effect.logInfo("A Task opened a port of its place.", {
              taskId: input.holder.taskId,
              placeId: input.holder.place.placeId,
              computerId: input.holder.place.computerId,
              port: input.port,
              web: input.web,
              hostPort: open.hostPort,
            })
            return open
          }).pipe(
            Effect.onExit((exit) =>
              Effect.gen(function* () {
                if (openingForHolder.get(input.port) === made)
                  openingForHolder.delete(input.port)
                yield* Deferred.done(
                  made,
                  Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
                    ? Exit.fail(
                        new PlaceFailure({
                          code: "interrupted",
                          message: `Opening port ${String(input.port)} of ${input.holder.place.name} was stopped; try again.`,
                        }),
                      )
                    : exit,
                )
              }),
            ),
          ),
        )
      })
    const openSessionPort = (
      session: PlaceSession,
      port: number,
      web: boolean,
      refused: ReadonlyArray<number>,
    ) =>
      Effect.gen(function* () {
        const dial = session.physical.connectPort
        if (dial === undefined)
          return yield* new PlaceFailure({
            code: "refused",
            message: `${session.place.name} cannot open a port to its inside: its place does not carry connections in yet.`,
          })
        const hostPorts = [...sessions.values(), ...remotes.values()].flatMap(
          (other) => [...other.ports.values()].map((open) => open.hostPort),
        )
        if (
          refused.includes(port) ||
          (session.confined && hostPorts.includes(port))
        )
          return yield* new PlaceFailure({
            code: "refused",
            message: `Port ${String(port)} is this computer's Outer Gateway, which a Task's port never serves.`,
          })
        const existing = session.ports.get(port)
        if (existing !== undefined) {
          if (existing.web !== web) {
            existing.web = web
            yield* exposePort(session, existing, dial)
          }
          return portState(session, existing, yield* portListens(dial, port))
        }
        const open = yield* listenPort({
          holder: session,
          parent: session.scope,
          port,
          web,
          dial,
        })
        if (Option.isSome(handleService)) {
          const ownerTask = yield* queries
            .getTask(session.taskId)
            .pipe(Effect.orElseSucceed(() => Option.none()))
          if (Option.isSome(ownerTask))
            yield* handleService.value.registerBuiltInPort({
              taskId: session.taskId,
              spaceId: session.spaceId,
              personId: ownerTask.value.identity.personId,
              placeKey: session.place.key,
              vm: session.place.vm,
              port,
              web,
              hostPort: open.hostPort,
            })
        }
        return yield* openedPortState(session, open, dial)
      })
    const remoteDial = (session: RemoteSession) =>
      Effect.gen(function* () {
        const dial = peerPortDial
        if (dial === undefined)
          return yield* new PlaceFailure({
            code: "refused",
            message: `This computer cannot carry a port of ${session.place.name}.`,
          })
        const task = yield* queries
          .getTask(session.taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(task))
          return yield* new PlaceFailure({
            code: "refused",
            message: `Task ${session.taskId} is not held on this computer.`,
          })
        const spaceId = task.value.spaceRef.spaceId
        return (port: number) =>
          dial({
            computerId: session.place.computerId,
            personId: task.value.identity.personId,
            spaceId,
            taskId: session.taskId,
            placeId: session.place.placeId,
            port,
          })
      })
    const openRemotePort = (
      session: RemoteSession,
      port: number,
      web: boolean,
    ) =>
      Effect.gen(function* () {
        const dial = yield* remoteDial(session)
        const reply = yield* sendTo(session, {
          kind: "port",
          port,
          web,
          open: true,
        })
        if (reply.kind !== "port" || !reply.open)
          return yield* new PlaceFailure({
            code: "refused",
            message: `${session.place.name} has no place session open for this Task, so its port cannot be opened there.`,
          })
        const existing = session.ports.get(port)
        if (existing !== undefined) {
          if (existing.web !== web) {
            existing.web = web
            yield* exposePort(session, existing, dial)
          }
          return portState(session, existing, yield* portListens(dial, port))
        }
        const open = yield* listenPort({
          holder: session,
          parent: ownerScope,
          port,
          web,
          dial,
        })
        if (Option.isSome(handleService)) {
          const ownerTask = yield* queries
            .getTask(session.taskId)
            .pipe(Effect.orElseSucceed(() => Option.none()))
          if (Option.isSome(ownerTask))
            yield* handleService.value.registerBuiltInPort({
              taskId: session.taskId,
              spaceId: ownerTask.value.spaceRef.spaceId,
              personId: session.personId,
              placeKey: session.place.key,
              vm: session.place.vm,
              port,
              web,
              hostPort: open.hostPort,
            })
        }
        return yield* openedPortState(session, open, dial)
      })
    const closePortRecord = (
      holder: PortHolder,
      open: ServedPortOpen,
      why: string,
    ) =>
      Effect.gen(function* () {
        if (holder.ports.get(open.port) === open) {
          holder.ports.delete(open.port)
          yield* unexposePort(holder, open.port)
          if (Option.isSome(handleService))
            yield* handleService.value.closeBuiltInPort({
              taskId: holder.taskId,
              placeKey: holder.place.key,
              port: open.port,
              reason: why,
            })
        }
        yield* Deferred.succeed(open.closed, undefined)
        yield* Scope.close(open.scope, Exit.void)
        yield* Effect.logInfo("A Task's port closed.", {
          taskId: holder.taskId,
          placeId: holder.place.placeId,
          computerId: holder.place.computerId,
          port: open.port,
          hostPort: open.hostPort,
          why,
        })
      })
    const closeSessionPorts = (holder: PortHolder, why: string) =>
      Effect.forEach(
        [...holder.ports.values()],
        (open) => closePortRecord(holder, open, why),
        { discard: true },
      )
    const openedPortState = (
      holder: PortHolder,
      open: ServedPortOpen,
      dial: PortDial,
    ) =>
      Effect.gen(function* () {
        const listening = yield* portListens(dial, open.port)
        if (yield* taskEnded(holder.taskId)) {
          yield* closePortRecord(holder, open, TASK_SETTLED)
          return yield* new PlaceFailure({
            code: "refused",
            message: "The Task ended while its port was opening.",
          })
        }
        return portState(holder, open, listening)
      })
    const recordHostedPort = (
      session: PlaceSession,
      port: number,
      web: boolean,
    ) =>
      Effect.gen(function* () {
        const existing = session.ports.get(port)
        if (existing !== undefined) {
          existing.web = web
          return
        }
        const record = { web }
        session.ports.set(port, {
          port,
          get web() {
            return record.web
          },
          set web(value) {
            record.web = value
          },
          hostPort: 0,
          scope: yield* Scope.fork(session.scope),
          openedAt: yield* Clock.currentTimeMillis,
          closed: yield* Deferred.make<void>(),
        })
        yield* Effect.logInfo(
          "A Task on another computer opened a port of its place here.",
          {
            taskId: session.taskId,
            placeId: session.place.placeId,
            port,
            web,
            forComputer: session.hostedFor,
          },
        )
      })
    const openWaitingPorts = (holder: PlaceSession | RemoteSession) =>
      Effect.gen(function* () {
        const waiting = waitingPorts.get(holder.taskId)
        if (waiting === undefined) return
        for (const [key, entry] of waiting) {
          if (!placeMatches(holder, entry.exact ?? entry.placeId)) continue
          waiting.delete(key)
          yield* (
            "running" in holder
              ? openRemotePort(holder, entry.port, entry.web)
              : openSessionPort(holder, entry.port, entry.web, entry.refused)
          ).pipe(
            Effect.catch((failure) =>
              Effect.logWarning(
                "A port a Task asked for could not be opened when its place session opened.",
                {
                  taskId: holder.taskId,
                  placeId: holder.place.placeId,
                  port: entry.port,
                  message: failure.message,
                },
              ),
            ),
          )
        }
        if (waiting.size === 0) waitingPorts.delete(holder.taskId)
      })

    const closedHosted = new Map<
      string,
      {
        readonly taskId: string
        readonly place: PlaceRef
        readonly hostedFor: string
        readonly copied: TaskPlaceCopies
      }
    >()

    const closeSession = (
      session: PlaceSession,
      why: string,
      servers: "kept" | "stopped" = "kept",
      madeHere: "kept" | "dropped" = "kept",
    ) =>
      Effect.gen(function* () {
        if (!registered(session)) return
        for (const guest of session.guests)
          yield* closeOneSession(
            guest,
            `the place session of Task ${session.taskId}, whose workspace it works in, closed: ${why}`,
            servers,
            madeHere,
          )
        yield* closeOneSession(session, why, servers, madeHere)
      })

    const closeOneSession = (
      session: PlaceSession,
      why: string,
      servers: "kept" | "stopped",
      madeHere: "kept" | "dropped",
    ) =>
      Effect.gen(function* () {
        if (!registered(session)) return
        if (session.vm !== undefined && session.host === null)
          vmHosts.delete(session.vm)
        else if (sessions.get(session.slot) === session)
          sessions.delete(session.slot)
        else if (session.vm !== undefined)
          parkedGuests.delete(parkKey(session.slot, session.vm))
        pullTold.delete(session.slot)
        if (
          madeHere === "kept" &&
          session.hostedFor !== null &&
          filesOwnerOf(session) === session &&
          session.copied !== null
        )
          closedHosted.set(session.slot, {
            taskId: session.taskId,
            place: session.place,
            hostedFor: session.hostedFor,
            copied: session.copied,
          })
        else closedHosted.delete(session.slot)
        yield* closeSessionPorts(session, why)
        yield* owedSettled(filesOwnerOf(session))
        yield* endKeptJobs(session)
        const now = yield* Clock.currentTimeMillis
        const told =
          why === TASK_SETTLED
            ? yield* tellTaskEnded(session.taskId, why)
            : new Set<PlaceServer>()
        const stopping = (yield* serversOf).filter(
          (server) =>
            server.owner === session &&
            (!server.shared || servers === "stopped"),
        )
        const owed = stopping.filter(
          (server) =>
            why === TASK_SETTLED &&
            server.forWork &&
            !server.shared &&
            !told.has(server) &&
            server.client.alive(),
        )
        for (const server of owed)
          yield* server.client.notify(PLACE_TASK_ENDED_MCP_METHOD, {
            task: session.taskId,
            why,
          })
        if (
          owed.length > 0 ||
          stopping.some((server) => told.has(server) && server.client.alive())
        )
          yield* Effect.sleep(TASK_ENDED_HEARD_WITHIN)
        for (const server of stopping)
          yield* stopServer(server, `its place session closed: ${why}`)
        if (
          why === TASK_SETTLED ||
          (why === TASK_COMPUTER_CLOSED && madeHere === "dropped")
        ) {
          if (!owedEndings.has(session.taskId))
            yield* forgetTaskServerSecrets(session.taskId)
          yield* removeTaskServerState(session)
        }
        if (filesOwnerOf(session) === session)
          for (const token of [session.copied?.token ?? null, session.onDisk])
            if (token !== null && Option.isSome(copies))
              yield* copies.value.close({
                taskId: session.taskId,
                placeId: session.place.key,
                token,
              })
        const serving = [...(yield* serversOf), ...retiringServers].filter(
          (server) => server.owner === session && server.client.alive(),
        )
        if (serving.length > 0) {
          for (const placed of session.processes.values())
            if (!placed.toolServer) yield* drop(session, placed)
          hosting.add(session)
        } else yield* endSession(session, why)
        yield* Effect.logInfo("A Task's place session closed.", {
          taskId: session.taskId,
          placeId: session.place.placeId,
          why,
          idleMs: now - session.lastCallAt,
          openMs: now - session.startedAt,
          keptForServers: serving.map((server) => server.key),
        })
      }).pipe(trackClosing(session.slot))

    const attachedPlaces = (taskId: string) =>
      Effect.gen(function* () {
        const found = yield* queries
          .getTask(taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(found)) return []
        const space = yield* authority
          .space(found.value.spaceRef.spaceId)
          .pipe(Effect.orElseSucceed(() => null))
        return (space?.places?.attached ?? []).map(
          (entry): PlaceAt => ({
            placeId: entry.placeId,
            computerId: entry.computer.computerId,
          }),
        )
      })

    const computersNow = authority.computers.pipe(
      Effect.orElseSucceed(
        (): ReadonlyArray<{
          readonly computerId: string
          readonly name: string
        }> => [],
      ),
    )

    const keyOf = (place: PlaceAt) =>
      place.computerId === localComputer
        ? place.placeId
        : placeKey(place.placeId, place.computerId)

    const atKeyOn = (key: string, computerId: string): PlaceAt => {
      const at = key.lastIndexOf("@")
      return at > 0
        ? { placeId: key.slice(0, at), computerId: key.slice(at + 1) }
        : { placeId: key, computerId }
    }

    const atKey = (key: string) => atKeyOn(key, localComputer)

    const exactPlaceName = (key: string) => {
      const at = atKey(key)
      return placeKey(at.placeId, at.computerId)
    }

    const namesFor = (taskId: string) =>
      Effect.gen(function* () {
        const places = yield* attachedPlaces(taskId)
        const computers = yield* computersNow
        return (place: PlaceAt) => placeNameOf({ place, places, computers })
      })

    if (Option.isSome(copies))
      yield* copies.value.nameWith((taskId, key) =>
        namesFor(taskId).pipe(Effect.map((nameOf) => nameOf(atKey(key)))),
      )

    const bareNamesGiven = new Map<string, Map<string, PlaceAt>>()

    const giveName = (taskId: string, place: PlaceAt) =>
      Effect.gen(function* () {
        const name = (yield* namesFor(taskId))(place)
        if (name === place.placeId) {
          const given = bareNamesGiven.get(taskId) ?? new Map()
          given.set(name, place)
          bareNamesGiven.set(taskId, given)
        }
        return name
      })

    const placeNamed = (taskId: string, asked: string) =>
      Effect.gen(function* () {
        const places = yield* attachedPlaces(taskId)
        const computers = yield* computersNow
        const listed = { places, computers }
        const { place: named } = parsePlaceName(asked)
        const exact = atKey(named)
        if (named.includes("@") && exact.computerId === localComputer)
          return { ...listed, place: exact }
        const resolved = resolvePlaceName({ named, places, computers })
        if (resolved.kind === "found")
          return { ...listed, place: resolved.place }
        const given = bareNamesGiven.get(taskId)?.get(named.trim())
        if (resolved.kind === "unknown") return { ...listed, place: given }
        if (resolved.kind === "shared" && given !== undefined)
          return { ...listed, place: given }
        return yield* new PlaceFailure({
          code: "refused",
          message:
            resolved.kind === "shared"
              ? `${sharedPlaceRefusal(named, resolved.names)} Nothing was done.`
              : resolved.kind === "computer_ambiguous"
                ? `${resolved.asked} names more than one of your computers (${resolved.candidates.map((computer) => computer.computerId).join(", ")}), so nothing ran: name ${resolved.placeId} with the computer's id after @.${placesSentence(resolved.names)}`
                : `${resolved.asked} is not one of your computers, so nothing ran in ${resolved.placeId} there.${placesSentence(resolved.names)}`,
        })
      })

    const placeChoiceOf = (session: PlaceSession) =>
      authority
        .checkTask(session.taskId, {
          placeId: session.place.placeId,
          host: { computerId: session.place.computerId },
          source: "chosen",
        })
        .pipe(
          Effect.map((check) =>
            check === null
              ? undefined
              : spacePlacePermission({
                  rules: check.space.rules,
                  placeId: session.place.placeId,
                  computer: session.place.computerId,
                  declared: check.declaration ?? undefined,
                  cap: managedCap(check.managedPolicy, check.declaration),
                }).choice,
          ),
          Effect.orElseSucceed(() => undefined),
        )

    const resolvePlace = (taskId: string, named: string) =>
      Effect.gen(function* () {
        const found = yield* placeNamed(taskId, named)
        const { computers, places } = found
        const { place: bare, vm } = parsePlaceName(named)
        const placeId = found.place?.placeId ?? bare
        const choice: TaskPlaceChoice =
          found.place === undefined
            ? { placeId, source: "chosen" }
            : {
                placeId,
                host: { computerId: found.place.computerId },
                source: "chosen",
              }
        const check = yield* authority.checkTask(taskId, choice).pipe(
          Effect.mapError(
            (cause) =>
              new PlaceFailure({
                code: "refused",
                message: `The ${named} place could not be checked for this Task: ${reasonOf(cause)}`,
              }),
          ),
        )
        if (check === null)
          return yield* new PlaceFailure({
            code: "refused",
            message: `This Task could not be read to reach the ${named} place.`,
          })
        if (check.refusal !== null)
          return yield* new PlaceFailure({
            code: "refused",
            message: places.some(
              (place) =>
                place.placeId === found.place?.placeId &&
                place.computerId === found.place.computerId,
            )
              ? check.refusal.message
              : `${check.refusal.message}${placesSentence(
                  places.map((place) =>
                    placeNameOf({ place, places, computers }),
                  ),
                )}`,
          })
        const computerId = yield* checkedPlaceComputer(authority, check).pipe(
          Effect.mapError(
            (cause) =>
              new PlaceFailure({
                code: "refused",
                message: `The computer of ${named} could not be read: ${reasonOf(cause)}`,
              }),
          ),
        )
        const computer =
          computers.find((candidate) => candidate.computerId === computerId)
            ?.name ??
          check.declaration?.hostName ??
          computerId
        const shown = check.declaration?.displayName ?? placeId
        const at = { placeId, computerId }
        const place: PlaceRef = {
          ...at,
          name: placeNameOf({ place: at, places, computers }),
          spoken:
            computerId === localComputer && computers.length < 2
              ? shown
              : `${shown} on ${computer}`,
          shown,
          key: keyOf(at),
          computer,
          vms:
            check.declaration?.sharesInstance === false &&
            check.declaration.standing !== true,
          ...(vm === undefined ? {} : { vm }),
        }
        if (vm !== undefined && place.vms !== true)
          return yield* new PlaceFailure({
            code: "refused",
            message: `${place.name} does not create VMs. Name ${place.name} itself to run a command there.`,
          })
        return { place, check }
      })

    const atOfChoice = (
      taskId: string,
      chosen: Pick<TaskPlaceChoice, "placeId" | "host">,
    ) =>
      Effect.gen(function* () {
        const same = (yield* attachedPlaces(taskId)).filter(
          (place) => place.placeId === chosen.placeId,
        )
        return {
          placeId: chosen.placeId,
          computerId:
            chosen.host?.computerId ??
            same.find((place) => place.computerId === localComputer)
              ?.computerId ??
            same[0]?.computerId ??
            localComputer,
        } satisfies PlaceAt
      })

    const liveAttemptOf = (taskId: string) =>
      queries.getTask(taskId).pipe(
        Effect.map((found) =>
          Option.isNone(found)
            ? undefined
            : found.value.attempts.findLast(
                (attempt) => attemptEnding(attempt) === null,
              ),
        ),
        Effect.orElseSucceed(() => undefined),
      )

    const automaticPlace: TaskPlacesApi["automaticPlace"] = (request) =>
      Effect.gen(function* () {
        if (!automatic || request.candidates.length < 2 || Option.isNone(link))
          return undefined
        const { taskId, personId, spaceId } = request
        const first = request.candidates[0]
        if (
          !first?.declaration ||
          runsAsItsOwner(first.declaration) ||
          first.declaration.joined
        )
          return undefined
        const person = personRef(personId)
        const now = yield* Clock.currentTimeMillis
        const eligible = Array<{
          choice: TaskPlaceChoice
          expectedMs: number
          local: boolean
        }>()
        const peers = link.value
        const birth = Option.isSome(database)
          ? yield* activeOfflineBirth(
              database.value,
              personId,
              taskId,
              localComputer,
            ).pipe(Effect.orElseSucceed(() => undefined))
          : undefined
        if (!birth && request.order === "ordered") return undefined
        const grants = birth ? yield* peers.offline(person) : undefined
        for (const candidate of request.candidates) {
          const host = candidate.declaration
          if (
            !host?.available ||
            candidate.refusal ||
            candidate.waitsForSetup ||
            host.joined ||
            runsAsItsOwner(host) ||
            host.placeId !== first.choice.placeId ||
            host.confinement !== first.declaration.confinement ||
            candidate.network !== first.network ||
            candidate.commandNetwork !== first.commandNetwork
          )
            continue
          const computerId = host.host.computerId
          const local = computerId === localComputer
          const route = local ? undefined : peers.quality(person, computerId)
          if (
            !local &&
            grants &&
            !grants.some(
              (grant) =>
                grant.state === "active" &&
                grant.spaceId === spaceId &&
                grant.host === computerId &&
                grant.peer === localComputer &&
                grant.placeIds.includes(host.placeId),
            )
          )
            continue
          if (!local && (yield* peers.away(computerId))) continue
          if (request.order === "ordered")
            return candidate === first ? undefined : candidate.choice
          const active = local ? sessions.values() : remotes.values()
          let running = 0
          for (const session of active)
            if (
              session.place.computerId === computerId &&
              session.place.placeId === host.placeId &&
              session.taskId !== taskId &&
              session.inFlight > 0
            )
              running++
          const cost = timing.estimate(
            { personId, spaceId, computerId, placeId: host.placeId },
            now,
            local,
            running,
            route,
          )
          eligible.push({
            choice: candidate.choice,
            expectedMs: cost.expectedMs,
            local,
          })
        }
        return eligible.sort(
          (a, b) =>
            a.expectedMs - b.expectedMs || Number(b.local) - Number(a.local),
        )[0]?.choice
      })
    const firstUpAt = (taskId: string) =>
      Effect.gen(function* () {
        const order = yield* authority
          .launchOrder(taskId)
          .pipe(Effect.orElseSucceed(() => null))
        const chosen =
          launchCandidates(order?.entries ?? [])[0]?.choice ??
          order?.pinned ??
          order?.entries[0]?.choice
        return chosen === undefined || chosen === null
          ? undefined
          : yield* atOfChoice(taskId, chosen)
      })

    const samePlace = (left: PlaceAt, right: PlaceAt) =>
      left.placeId === right.placeId && left.computerId === right.computerId

    const placeAsleep = (place: PlaceAt) =>
      place.computerId === localComputer || Option.isNone(link)
        ? Effect.succeed(false)
        : link.value.away(place.computerId)

    const remoteJobsLeft = new Map<string, Set<string>>()

    const noteRemoteJobs = (taskId: string, key: string, left: boolean) => {
      const held = remoteJobsLeft.get(taskId) ?? new Set<string>()
      if (left) held.add(key)
      else held.delete(key)
      if (held.size === 0) remoteJobsLeft.delete(taskId)
      else remoteJobsLeft.set(taskId, held)
    }

    const jobsWatched = new Set<string>()

    const watchRemoteJobs = (session: RemoteSession) =>
      Effect.gen(function* () {
        const key = placeKey(session.place.placeId, session.place.computerId)
        const slot = `${session.taskId}|${key}`
        if (Option.isNone(link) || jobsWatched.has(slot)) return
        jobsWatched.add(slot)
        const peers = link.value
        yield* Effect.gen(function* () {
          for (;;) {
            yield* Effect.sleep(REMOTE_JOBS_ASKED_EVERY)
            if (remoteJobsLeft.get(session.taskId)?.has(key) !== true) return
            if (yield* peers.away(session.place.computerId)) continue
            const reply = yield* peers
              .send({
                computerId: session.place.computerId,
                computer: session.place.computer,
                personId: session.personId,
                taskId: session.taskId,
                placeId: session.place.placeId,
                action: { kind: "running" },
              })
              .pipe(
                Effect.timeoutOption(PLACE_RUNNING_ASK_WITHIN),
                Effect.orElseSucceed(() => Option.none<PlacePeerReply>()),
              )
            if (
              Option.isSome(reply) &&
              reply.value.kind === "running" &&
              reply.value.processes.length === 0
            ) {
              noteRemoteJobs(session.taskId, key, false)
              return
            }
          }
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              jobsWatched.delete(slot)
            }),
          ),
          Effect.forkIn(ownerScope),
        )
      })

    const busyHere = (taskId: string) =>
      Effect.gen(function* () {
        const keys = new Set<string>(remoteJobsLeft.get(taskId) ?? [])
        for (const session of sessionsOfTask(taskId, undefined))
          if ((yield* runningIn(session)).length > 0)
            keys.add(placeKey(session.place.placeId, session.place.computerId))
        for (const session of remotesOfTask(taskId, undefined))
          if ([...session.running.values()].some((known) => !known.toolServer))
            keys.add(placeKey(session.place.placeId, session.place.computerId))
        for (const adopted of adoptedRemote.get(taskId)?.values() ?? []) {
          const { place } = adopted.holder
          keys.add(placeKey(place.placeId, place.computerId))
        }
        for (const server of (yield* loadHandles(taskId))?.values() ?? [])
          for (const handle of server.ids.values())
            if (handle.ended === undefined) keys.add(exactPlaceName(handle.key))
        return keys
      })

    const busyAskedAt = new Map<string, number>()

    const learnBusyOn = (taskId: string, computerId: string) =>
      Effect.gen(function* () {
        if (Option.isNone(link) || computerId === localComputer) return
        if (
          !(yield* link.value.heard(computerId)) ||
          (yield* link.value.away(computerId))
        )
          return
        const found = yield* queries
          .getTask(taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(found)) return
        const places = (yield* attachedPlaces(taskId)).filter(
          (place) => place.computerId === computerId,
        )
        const computer = yield* computerNameOf(computerId)
        const generation = (yield* readCarriedBusy(taskId)).generation
        const busy: Array<string> = []
        for (const place of places) {
          const reply = yield* link.value
            .send({
              computerId,
              computer,
              personId: found.value.identity.personId,
              taskId,
              placeId: place.placeId,
              action: { kind: "running" },
            })
            .pipe(
              Effect.timeoutOption(PLACE_RUNNING_ASK_WITHIN),
              Effect.orElseSucceed(() => Option.none<PlacePeerReply>()),
            )
          if (
            Option.isNone(reply) ||
            reply.value.kind !== "running" ||
            reply.value.holds === undefined
          )
            return
          if (reply.value.holds || reply.value.processes.length > 0)
            busy.push(placeKey(place.placeId, computerId))
        }
        const cleared = yield* learnCarriedBusy({
          taskId,
          computerId,
          asked: places.map((place) => placeKey(place.placeId, computerId)),
          busy,
          whole: true,
          generation,
        })
        if (cleared)
          yield* Effect.logInfo(
            "What a Task runs on another computer is known again: that computer answered which of its places still run something of the Task.",
            { event: "place_busy_known", taskId, computerId, busy },
          )
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "What a Task runs on another computer could not be asked; Outer asks again when that computer is heard or the Task's next turn starts.",
            { taskId, computerId, cause: Cause.pretty(cause) },
          ),
        ),
      )

    const learnBusyIfUnknown = (taskId: string) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        if (now - (busyAskedAt.get(taskId) ?? 0) < BUSY_ASKED_AGAIN_AFTER_MS)
          return
        busyAskedAt.set(taskId, now)
        const carried = yield* readCarriedBusy(taskId).pipe(
          Effect.orElseSucceed(
            (): BusyPlaces => ({ places: [], unknownOn: [] }),
          ),
        )
        yield* Effect.forEach(
          carried.unknownOn,
          (computerId) => learnBusyOn(taskId, computerId),
          { discard: true },
        )
      })

    const busyPlaces = (
      taskId: string,
    ): Effect.Effect<BusyPlaces | undefined> =>
      Effect.gen(function* () {
        const keys = yield* busyHere(taskId)
        const carried = yield* readCarriedBusy(taskId)
        for (const key of carried.places)
          if (atKey(key).computerId !== localComputer) keys.add(key)
        return {
          places: [...keys],
          unknownOn: carried.unknownOn.filter(
            (computerId) => computerId !== localComputer,
          ),
        }
      }).pipe(Effect.orElseSucceed(() => undefined))

    type WorkThere = {
      readonly held: ReadonlyArray<string>
      readonly checkedOut: boolean
      readonly unread: boolean
      readonly unknown: boolean
    }

    const workIn = (taskId: string, place: PlaceAt): Effect.Effect<WorkThere> =>
      Effect.gen(function* () {
        const exact = placeKey(place.placeId, place.computerId)
        const holderTaskId = yield* holderTaskIdOf(taskId)
        const carriedMarks = checkedOutPlacesOf(
          yield* readCarriedCheckouts(taskId),
        )
        const marks = yield* checkoutsOf(
          holderTaskId,
          servicesByTask.get(taskId),
        )
        const carried = yield* readCarriedBusy(taskId)
        const checkedOut = carriedMarks.has(exact) || marks.has(exact)
        const busy =
          (yield* busyHere(taskId)).has(exact) || carried.places.includes(exact)
        return {
          held: [
            ...(checkedOut ? ["checkout"] : []),
            ...(busy ? ["running processes or terminals"] : []),
          ],
          checkedOut,
          unread: false,
          unknown:
            place.computerId !== localComputer &&
            carried.unknownOn.includes(place.computerId),
        }
      }).pipe(
        Effect.orElseSucceed(
          (): WorkThere => ({
            held: [],
            checkedOut: false,
            unread: true,
            unknown: false,
          }),
        ),
      )

    const holdsThere = (work: WorkThere) =>
      work.held.length > 0 || work.unread || work.unknown

    const programKeepsThere = (work: WorkThere) =>
      work.unread
        ? "what Outer could not read"
        : work.checkedOut
          ? "its checkout"
          : undefined

    const heldSentence = (work: WorkThere, computer: string) =>
      work.held.length > 0
        ? `This Task's ${work.held.join(" and ")} ${work.held.length === 1 && work.held[0] === "checkout" ? "is" : "are"} there`
        : work.unknown
          ? `Outer cannot tell what this Task has on ${computer}, since its seat came to this computer without word of it`
          : `Outer could not read what this Task holds there`

    const nextUpAfter = (
      taskId: string,
      asleep: PlaceAt,
      options?: {
        readonly ownOnly?: boolean
        readonly attachedOnly?: boolean
      },
    ) =>
      Effect.gen(function* () {
        const own = yield* authority
          .launchOrder(taskId)
          .pipe(Effect.orElseSucceed(() => null))
        const spaceList =
          options?.ownOnly === true
            ? null
            : yield* authority
                .launchOrder(taskId, { spaceList: true })
                .pipe(Effect.orElseSucceed(() => null))
        for (const entry of [
          ...launchCandidates(own?.entries ?? []),
          ...launchCandidates(spaceList?.entries ?? []),
        ]) {
          if (options?.attachedOnly === true && entry.attachment === null)
            continue
          const at = yield* atOfChoice(taskId, entry.choice)
          if (!samePlace(at, asleep) && !(yield* placeAsleep(at))) return at
        }
        return undefined
      })

    const computerNameOf = (computerId: string) =>
      computersNow.pipe(
        Effect.map(
          (computers) =>
            computers.find((candidate) => candidate.computerId === computerId)
              ?.name ?? computerId,
        ),
      )

    const sandboxOn = (
      taskId: string,
    ): Effect.Effect<{
      readonly attached: PlaceAt | undefined
      readonly offered: string | undefined
    }> =>
      Effect.gen(function* () {
        const order = yield* authority
          .launchOrder(taskId, { spaceList: true })
          .pipe(Effect.orElseSucceed(() => null))
        const confinedHere = [...(order?.offered.values() ?? [])].filter(
          (offered) =>
            offered.host.computerId === localComputer &&
            offered.available &&
            offered.joined === undefined &&
            !runsAsItsOwner(offered),
        )
        for (const place of yield* attachedPlaces(taskId)) {
          if (
            place.computerId !== localComputer ||
            !confinedHere.some((offered) => offered.placeId === place.placeId)
          )
            continue
          const check = yield* authority
            .checkTask(taskId, {
              placeId: place.placeId,
              host: { computerId: localComputer },
              source: "chosen",
            })
            .pipe(Effect.orElseSucceed(() => null))
          if (check !== null && check.refusal === null)
            return { attached: place, offered: undefined }
        }
        return {
          attached: undefined,
          offered: confinedHere[0]?.displayName,
        }
      })

    const agentDefault: TaskPlacesApi["agentDefault"] = (taskId, preferred) =>
      Effect.gen(function* () {
        const first =
          preferred === undefined
            ? yield* firstUpAt(taskId)
            : yield* atOfChoice(taskId, preferred)
        if (!first || !(yield* placeAsleep(first))) return first
        const task = yield* queries
          .getTask(taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(task)) return first
        const pin = task.value.place
        if (pin?.vm || pin?.parentWorkspace || pin?.list?.length === 1)
          return first
        const remote = remotes.get(taskPlaceSlot(taskId, keyOf(first)))
        if (remote?.place.vms || holdsThere(yield* workIn(taskId, first)))
          return first
        if (pin?.list)
          return (yield* nextUpAfter(taskId, first, { ownOnly: true })) ?? first
        return (
          (yield* nextUpAfter(taskId, first, { attachedOnly: true })) ??
          (yield* sandboxOn(taskId)).attached ??
          first
        )
      })

    const programToldMoved = new Map<string, string>()

    const programUpInstead = (
      taskId: string,
      place: PlaceAt,
    ): Effect.Effect<ProgramPlaceInstead> =>
      Effect.gen(function* () {
        if (!(yield* placeAsleep(place))) return { kind: "awake" }
        const computer = yield* computerNameOf(place.computerId)
        const task = Option.getOrUndefined(
          yield* queries
            .getTask(taskId)
            .pipe(Effect.orElseSucceed(() => Option.none())),
        )
        if (task?.declaration?.plugin === PREWARM_PLUGIN_ID)
          return {
            kind: "waits",
            note: `it is asleep or cannot be reached, and this prewarm builds for that place, so it waits for ${computer}; waking ${computer} lets it start.`,
          }
        const kept = programKeepsThere(yield* workIn(taskId, place))
        if (kept !== undefined)
          return {
            kind: "waits",
            note: `it is asleep or cannot be reached, and this program keeps ${kept} there, so it waits for ${computer}; waking ${computer} lets it start.`,
          }
        const pinned = task?.place?.list !== undefined
        const sandbox = pinned ? undefined : yield* sandboxOn(taskId)
        const up = pinned
          ? yield* nextUpAfter(taskId, place, { ownOnly: true })
          : ((yield* nextUpAfter(taskId, place, { attachedOnly: true })) ??
            sandbox?.attached)
        if (up === undefined)
          return {
            kind: "waits",
            note: pinned
              ? `it is asleep or cannot be reached, and no other place named for this program is up; waking ${computer} lets it start.`
              : sandbox?.offered === undefined
                ? `it is asleep or cannot be reached, and no other place this Space attaches is up; waking ${computer} lets this program start.`
                : `it is asleep or cannot be reached, and no other place this Space attaches is up; waking ${computer}, or attaching ${sandbox.offered} on this computer to the Space, lets this program start.`,
          }
        const told = `${placeKey(place.placeId, place.computerId)}>${placeKey(up.placeId, up.computerId)}`
        if (programToldMoved.get(taskId) !== told) {
          programToldMoved.set(taskId, told)
          const names = yield* namesFor(taskId)
          yield* Effect.logInfo(
            `A program's place, ${names(place)}, is on ${computer}, which is asleep or cannot be reached, and the program keeps nothing there, so it starts in ${names(up)} until ${computer} is back.`,
            {
              event: "program_place_moved_off_asleep",
              taskId,
              from: placeKey(place.placeId, place.computerId),
              to: placeKey(up.placeId, up.computerId),
            },
          )
        }
        return { kind: "up", place: up }
      })

    const defaultPlaceAt = (
      taskId: string,
    ): Effect.Effect<PlaceAt | undefined> =>
      Effect.gen(function* () {
        yield* learnBusyIfUnknown(taskId).pipe(Effect.forkIn(ownerScope))
        const live = yield* liveAttemptOf(taskId)
        if (!live) return yield* firstUpAt(taskId)
        if (!live.place || live.place.placeId === UNPLACED_PLACE_ID)
          return undefined
        return yield* atOfChoice(taskId, {
          ...live.place,
          host: live.placeHost ??
            live.place.host ?? { computerId: localComputer },
        })
      })

    const resolvePortTarget = (taskId: string, placeId: string | undefined) =>
      Effect.gen(function* () {
        const asked =
          placeId !== undefined
            ? yield* portPlace({ taskId, placeId })
            : yield* defaultPlaceAt(taskId).pipe(
                Effect.flatMap((inUse) =>
                  inUse === undefined
                    ? Effect.succeed(undefined)
                    : portPlaceAt(taskId, inUse),
                ),
              )
        const found = sessionsOfTask(taskId, asked?.exact)
        const far = remotesOfTask(taskId, asked?.exact)
        if (found.length + far.length > 1)
          return yield* new PlaceFailure({
            code: "refused",
            message: `This Task has ${String(found.length + far.length)} places open (${[...found, ...far].map((session) => session.place.name).join(", ")}); name the place the port is in.`,
          })
        return {
          asked,
          session: found[0],
          remote: far[0],
        }
      })

    const forgetTaskPlaceState = (taskId: string) =>
      Effect.gen(function* () {
        programToldMoved.delete(taskId)
        remoteJobsLeft.delete(taskId)
        adoptedRemote.delete(taskId)
        busyAskedAt.delete(taskId)
        for (const slot of vmEntered.keys())
          if (taskOfPlaceSlot(slot)?.taskId === taskId) vmEntered.delete(slot)
        yield* forgetCarriedPlaceState(taskId).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "What an ended Task kept about its work could not all be removed.",
              { taskId, cause: Cause.pretty(cause) },
            ),
          ),
        )
      })

    const holdNamedVm = (taskId: string, named: string) =>
      Effect.gen(function* () {
        const { place } = yield* resolvePlace(taskId, named)
        if (place.vms !== true || Option.isNone(database))
          return yield* new PlaceFailure({
            code: "refused",
            message: `${place.name} is one place that is always there and makes no VMs, so there is nothing to hold: name ${place.name} itself.`,
          })
        if (place.computerId !== localComputer) {
          const held = yield* askVm(taskId, place, "claim", place.vm)
          return { place, vm: held[0] ?? place.vm ?? "" }
        }
        const choice = yield* vmChoice(taskId, place, database.value)
        yield* holdPlaceVm(database.value, {
          vmName: choice.name,
          taskId,
          kind: "claim",
          at: choice.at,
        }).pipe(
          Effect.mapError(
            (cause) =>
              new PlaceFailure({
                code: "failed",
                message: `${vmNameIn(place, choice.name)} could not be held: ${reasonOf(cause)}`,
              }),
          ),
        )
        vmBooting.delete(choice.name)
        return { place, vm: choice.name }
      })

    const namedVmRefusal = (input: {
      readonly creatorTaskId: string
      readonly named: string
      readonly restricted: boolean
    }) =>
      Effect.gen(function* () {
        const { place } = yield* resolvePlace(input.creatorTaskId, input.named)
        if (place.vm === undefined || place.vm === PARENT_PLACE_VM)
          return undefined
        if (place.computerId !== localComputer || Option.isNone(database))
          return undefined
        const db = database.value
        const creator = yield* queries
          .getTask(input.creatorTaskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(creator))
          return `Task ${input.creatorTaskId} could not be read, so ${input.named} was not checked.`
        const spaceId = creator.value.spaceRef.spaceId
        const record = yield* placeVmNamed(db, place.vm)
        if (
          record === undefined ||
          record.placeId !== place.placeId ||
          record.spaceId !== spaceId ||
          record.personId !== creator.value.identity.personId
        )
          return `There is no VM ${place.vm} of ${place.name} in this Space.${yield* vmsUpSentence(db, spaceId, place)}`
        if (record.goneAtMillis !== null)
          return `${vmNameIn(place, place.vm)} is gone: nobody held it any more, so it was thrown away, and no VM is made under its name again.${yield* vmsUpSentence(db, spaceId, place)}`
        if (input.restricted)
          return `Its network reach or tools are narrowed, so it never joins a VM another Task made: name ${place.name} to have it work in a VM of its own, made with its own limits.`
        return undefined
      }).pipe(
        Effect.catchTag("PlaceFailure", (failure) =>
          Effect.succeed(failure.message),
        ),
        Effect.catchTag("EffectDrizzleQueryError", (cause) =>
          Effect.succeed(
            `The VMs of ${input.named} could not be read: ${reasonOf(cause)}`,
          ),
        ),
      )

    const sameOwner = (taskId: string, other: string) =>
      Effect.gen(function* () {
        const mine = yield* queries
          .getTask(taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        const theirs = yield* queries
          .getTask(other)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        return (
          Option.isSome(mine) &&
          Option.isSome(theirs) &&
          mine.value.spaceRef.spaceId === theirs.value.spaceRef.spaceId &&
          mine.value.identity.personId === theirs.value.identity.personId
        )
      })

    const labelOf = (taskId: string) =>
      queries.getTask(taskId).pipe(
        Effect.map((found) =>
          Option.isSome(found) ? taskLabel(found.value) : `Task ${taskId}`,
        ),
        Effect.orElseSucceed(() => `Task ${taskId}`),
      )

    const vmViewOf = (
      db: SqliteGatewayDatabaseService,
      input: {
        readonly vm: { readonly name: string; readonly placeId: string }
        readonly name: string
        readonly now: number
      },
    ) =>
      Effect.gen(function* () {
        const { vm, now } = input
        const host = vmHosts.get(vm.name)
        const holds = yield* holdsOfPlaceVm(db, vm.name).pipe(
          Effect.orElseSucceed(() => []),
        )
        const guests = host === undefined ? [] : [...host.guests]
        const holders: Array<PlaceVmView["holders"][number]> = []
        for (const hold of holds)
          holders.push({
            taskId: hold.taskId,
            label: yield* labelOf(hold.taskId),
            kind: hold.kind,
          })
        for (const guest of guests)
          if (
            !holders.some((holder) => holder.taskId === guest.taskId) &&
            (yield* sessionBusy(guest))
          )
            holders.push({
              taskId: guest.taskId,
              label: yield* labelOf(guest.taskId),
              kind: "call",
            })
        const serving =
          host === undefined || holders.length > 0
            ? []
            : [...runningServers.values()].filter(
                (server) =>
                  server.owner.vm === vm.name &&
                  server.owner.place.placeId === vm.placeId &&
                  server.client.alive(),
              )
        const keptWhileReasons = KEPT_WHILE_REASONS.filter((reason) =>
          serving.some(keptWhile[reason].keeps),
        )
        const lastServerCallAt = Math.max(
          ...serving.map((server) => server.lastCallAt),
        )
        const view: PlaceVmView = {
          name: input.name,
          vm: vm.name,
          placeId: vm.placeId,
          state: host === undefined ? "stopped" : "running",
          holders,
          keptFor:
            serving.length === 0
              ? null
              : {
                  servers: [...new Set(serving.map((server) => server.label))],
                  while: keptWhileReasons,
                  goneInMinutes:
                    keptWhileReasons.length > 0
                      ? null
                      : Math.max(
                          0,
                          Math.ceil(
                            (lastServerCallAt +
                              Duration.toMillis(PLACE_SESSION_IDLE) -
                              now) /
                              60_000,
                          ),
                        ),
                },
          running: guests.flatMap((guest) =>
            [...guest.processes.values()]
              .filter(
                (placed) =>
                  placed.exit === null &&
                  placed.lost === null &&
                  !placed.stopped &&
                  !placed.toolServer,
              )
              .map((placed) => ({
                taskId: guest.taskId,
                command: placed.command.slice(0, 120),
                minutes: Math.floor((now - placed.startedAt) / 60_000),
              })),
          ),
          ports: guests.flatMap((guest) => [...guest.ports.keys()]),
          checkedOut:
            host === undefined || host.copied === null
              ? []
              : [yield* labelOf(host.taskId)],
        }
        return view
      })

    const otherSpacesVmViews = (taskId: string) =>
      Effect.gen(function* () {
        if (Option.isNone(database)) return []
        const db = database.value
        const found = yield* queries
          .getTask(taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(found)) return []
        const names = yield* namesFor(taskId)
        const now = yield* Clock.currentTimeMillis
        const rows = (yield* livePlaceVms(db).pipe(
          Effect.orElseSucceed(() => []),
        )).filter(
          (vm) =>
            vm.spaceId !== found.value.spaceRef.spaceId &&
            vm.personId === found.value.identity.personId &&
            vmHosts.has(vm.name),
        )
        const views: Array<PlaceVmView & { readonly space: string }> = []
        for (const vm of rows) {
          const space = yield* readSpaceIdentity(db, vm.spaceId).pipe(
            Effect.map((identity) => identity?.slug ?? vm.spaceId),
            Effect.orElseSucceed(() => vm.spaceId),
          )
          views.push({
            ...(yield* vmViewOf(db, {
              vm,
              name: `${names({ placeId: vm.placeId, computerId: localComputer })}:${vm.name}`,
              now,
            })),
            space,
          })
        }
        return views
      })

    const readySpareVmLines = (taskId: string, placeId?: string) =>
      Effect.gen(function* () {
        const found = yield* queries
          .getTask(taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(found)) return []
        const names = yield* namesFor(taskId)
        const counts = new Map<string, number>()
        for (const spare of yield* preparation.readyVmSpares(
          found.value.spaceRef.spaceId,
        ))
          if (placeId === undefined || spare.placeId === placeId)
            counts.set(spare.placeId, (counts.get(spare.placeId) ?? 0) + 1)
        return sparePlaceLines(
          [...counts].map(([spared, count]) => ({
            name: names({ placeId: spared, computerId: localComputer }),
            count,
          })),
        )
      })

    const vmViews = (
      taskId: string,
      only?: { readonly task?: string | undefined },
    ) =>
      Effect.gen(function* () {
        if (Option.isNone(database)) return []
        const db = database.value
        const found = yield* queries
          .getTask(taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(found)) return []
        if (
          only?.task !== undefined &&
          only.task !== taskId &&
          !(yield* sameOwner(taskId, only.task))
        )
          return yield* new PlaceFailure({
            code: "refused",
            message: `${only.task} is not a Task this Task can see the VMs of: only the same person's Tasks in the same Space.`,
          })
        const names = yield* namesFor(taskId)
        const now = yield* Clock.currentTimeMillis
        const rows = (yield* placeVmsOfSpace(
          db,
          found.value.spaceRef.spaceId,
        ).pipe(Effect.orElseSucceed(() => []))).filter(
          (vm) => vm.personId === found.value.identity.personId,
        )
        const views: Array<PlaceVmView> = []
        for (const vm of rows) {
          const view = yield* vmViewOf(db, {
            vm,
            name: `${names({ placeId: vm.placeId, computerId: localComputer })}:${vm.name}`,
            now,
          })
          if (
            only?.task !== undefined &&
            !view.holders.some((holder) => holder.taskId === only.task)
          )
            continue
          views.push(view)
        }
        return views
      })

    const placesUpSentence = (taskId: string, failed: string) =>
      Effect.gen(function* () {
        const nameOf = yield* namesFor(taskId)
        const up: Array<string> = []
        for (const at of yield* attachedPlaces(taskId)) {
          const name = nameOf(at)
          if (failed.startsWith(`${name} `)) continue
          const away =
            at.computerId !== localComputer &&
            (Option.isNone(link) || (yield* link.value.away(at.computerId)))
          if (!away) up.push(name)
        }
        const listed =
          up.length === 0
            ? " No other place of this Space is up now."
            : ` Up now: ${up.join(", ")}.`
        return `${listed} You can still use the Task’s files. Name an available Place on the call or wait for the requested Place to return.`
      }).pipe(Effect.orElseSucceed(() => ""))

    const spaceVms = (input: {
      readonly spaceId: string
      readonly placeId: string
    }) =>
      Effect.gen(function* () {
        if (Option.isNone(database)) return []
        const db = database.value
        const vms: Array<SpacePlaceVm> = []
        for (const vm of yield* placeVmsOfSpace(db, input.spaceId)) {
          if (vm.placeId !== input.placeId) continue
          const holders: Array<SpacePlaceVm["holders"][number]> = []
          for (const hold of yield* holdsOfPlaceVm(db, vm.name))
            holders.push({
              taskId: hold.taskId,
              title: yield* labelOf(hold.taskId),
              kind: hold.kind,
            })
          vms.push({
            vm: vm.name,
            state: vmHosts.has(vm.name) ? "running" : "stopped",
            holders,
          })
        }
        return vms
      }).pipe(Effect.orElseSucceed((): ReadonlyArray<SpacePlaceVm> => []))

    const remoteVmsKnown = new Map<
      string,
      { readonly lines: ReadonlyArray<string>; readonly at: number }
    >()

    const remoteVmLines = (
      taskId: string,
      only?: { readonly task?: string | undefined },
    ) =>
      Effect.gen(function* () {
        const elsewhere = (yield* attachedPlaces(taskId)).filter(
          (at) => at.computerId !== localComputer,
        )
        const asked: Array<{ readonly place: PlaceRef; readonly key: string }> =
          []
        for (const at of elsewhere) {
          const resolved = yield* resolvePlace(
            taskId,
            placeKey(at.placeId, at.computerId),
          ).pipe(Effect.option)
          if (Option.isNone(resolved) || resolved.value.place.vms !== true)
            continue
          const place = resolved.value.place
          const found = yield* queries
            .getTask(taskId)
            .pipe(Effect.orElseSucceed(() => Option.none()))
          const reader = Option.isSome(found)
            ? `${found.value.spaceRef.spaceId}\u0000${found.value.identity.personId}`
            : taskId
          asked.push({
            place,
            key: `${reader}\u0000${place.key}\u0000${only?.task ?? ""}`,
          })
        }
        const lines = yield* Effect.forEach(
          asked,
          ({ place, key }) =>
            Effect.gen(function* () {
              const listing = yield* askVm(
                taskId,
                place,
                "list",
                only?.task,
              ).pipe(
                Effect.timeout(REMOTE_VM_LIST_WITHIN),
                Effect.tap((listed) =>
                  Clock.currentTimeMillis.pipe(
                    Effect.map((at) =>
                      remoteVmsKnown.set(key, { lines: listed, at }),
                    ),
                  ),
                ),
                Effect.forkIn(ownerScope),
              )
              const answered = yield* Fiber.await(listing).pipe(
                Effect.timeoutOption(REMOTE_VM_ANSWER_WITHIN),
              )
              if (Option.isSome(answered))
                return Exit.isSuccess(answered.value)
                  ? answered.value.value
                  : [
                      `${place.name}: its VMs could not be listed from here now: ${reasonOf(Cause.squash(answered.value.cause))}`,
                    ]
              const known = remoteVmsKnown.get(key)
              if (known === undefined)
                return [
                  `${place.name}: ${place.computer} has not answered yet, so its VMs are not listed; ask again in a moment`,
                ]
              const minutes = Math.floor(
                ((yield* Clock.currentTimeMillis) - known.at) / 60_000,
              )
              const since =
                minutes < 1
                  ? "under a minute ago"
                  : `${String(minutes)} min ago`
              return [
                `${place.name}: ${place.computer} has not answered now, so these are its VMs as last known, ${since}`,
                ...known.lines.map((line) => `${line} (last known)`),
              ]
            }),
          { concurrency: "unbounded" },
        )
        return lines.flat()
      })

    const claimVm = (taskId: string, named: string) =>
      Effect.gen(function* () {
        const { place } = yield* resolvePlace(taskId, named)
        if (place.vm !== undefined || place.vms !== true)
          return (yield* holdNamedVm(taskId, named)).vm
        if (place.computerId !== localComputer)
          return (yield* askVm(taskId, place, "claim", undefined))[0] ?? ""
        if (Option.isNone(database))
          return yield* new PlaceFailure({
            code: "refused",
            message: `This computer keeps no VMs, so no VM of ${place.name} could be held.`,
          })
        const db = database.value
        const found = yield* queries
          .getTask(taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(found))
          return yield* new PlaceFailure({
            code: "refused",
            message: `Task ${taskId} could not be read, so it holds no new VM.`,
          })
        const now = yield* Clock.currentTimeMillis
        const name = yield* withSqliteTransaction(
          Effect.gen(function* () {
            const made = yield* freshPlaceVmName(db)
            yield* recordPlaceVm(db, {
              name: made,
              placeId: place.placeId,
              spaceId: found.value.spaceRef.spaceId,
              personId: found.value.identity.personId,
              madeBy: taskId,
              restricted: restrictedTask(found.value),
              madeAtMillis: now,
            })
            yield* holdPlaceVm(db, {
              vmName: made,
              taskId,
              kind: "claim",
              at: now,
            })
            return made
          }),
          db,
        ).pipe(
          Effect.mapError(
            (cause) =>
              new PlaceFailure({
                code: "failed",
                message: `No VM of ${place.name} could be held: ${reasonOf(cause)}`,
              }),
          ),
        )
        return name
      })

    const releaseVm = (taskId: string, named: string) =>
      Effect.gen(function* () {
        const { place } = yield* resolvePlace(taskId, named)
        if (place.vms === true && place.computerId !== localComputer)
          return (yield* askVm(taskId, place, "release", place.vm)).map((vm) =>
            vmNameIn(place, vm),
          )
        if (place.vms !== true || Option.isNone(database))
          return yield* new PlaceFailure({
            code: "refused",
            message: `${place.name} is one place that is always there and makes no VMs, so this Task holds nothing there.`,
          })
        const db = database.value
        const held = yield* releaseTaskPlaceVms(
          db,
          taskId,
          yield* Clock.currentTimeMillis,
          place,
        ).pipe(
          Effect.mapError(
            () =>
              new PlaceFailure({
                code: "failed",
                message: "The VM holds could not be released.",
              }),
          ),
        )
        if (held.length === 0)
          return yield* new PlaceFailure({
            code: "refused",
            message: `This Task holds no VM ${place.vm === undefined ? `of ${place.name}` : vmNameIn(place, place.vm)}, so nothing was let go.`,
          })
        for (const name of held)
          yield* dropVmIfFree(db, name, taskId, "this Task let go of it").pipe(
            Effect.ignore,
          )
        return held.map((name) => vmNameIn(place, name))
      })

    const keepMadeHere = (
      surface: PlaceCopies,
      copy: PlacePeerCopy,
      made: MadeHere,
      place: PlaceRef,
      tell: HostedOpening["tell"],
    ) =>
      Effect.gen(function* () {
        const given = new Map(copy.entries.map((entry) => [entry.path, entry]))
        const unchanged = (path: string) =>
          samePlaceEntry(made.was.get(path), given.get(path))
        const entries = made.entries.filter((entry) => unchanged(entry.path))
        const removed = made.removed.filter(unchanged)
        const clashes = [
          ...made.entries
            .filter((entry) => !samePlaceEntry(entry, given.get(entry.path)))
            .map((entry) => entry.path),
          ...made.removed.filter((path) => given.has(path)),
        ].filter((path) => !unchanged(path))
        const touched = [...entries.map((entry) => entry.path), ...removed]
        if (touched.length > 0) {
          yield* surface.update(copy.key, { entries, removed })
          yield* surface.hold(copy.key, {
            entries: touched.flatMap((path) => {
              const entry = given.get(path)
              return entry === undefined ? [] : [entry]
            }),
            removed: touched.filter((path) => !given.has(path)),
          })
        }
        if (clashes.length > 0) {
          yield* tell({
            key: `${PLACE_COPY_NOTE_KEY}${JSON.stringify({
              placeId: place.placeId,
              computerId: localComputer,
              paths: clashes,
            })}`,
            text: `Outer: ${clashes.join(", ")} changed both in ${place.name} after its last sync and in this Task's version while that place was closed, so it was opened again with this Task's version; the place's own change to ${clashes.length === 1 ? "it" : "them"} was not kept.`,
          })
        }
        yield* Effect.logInfo(
          "A place opened again for its Task kept the files its shell commands made there before, so the Task can still sync them.",
          {
            placeId: place.placeId,
            kept: touched.length,
            keptPaths: touched.slice(0, 20),
            clashes,
          },
        )
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "The files a Task's shell commands made in a place before it was opened again could not be kept there.",
            { placeId: place.placeId, cause },
          ),
        ),
      )

    const hostedRootsOf = (copied: TaskPlaceCopies | null | undefined) =>
      (copied?.copies ?? []).map((copy) => {
        const disk = copied?.surface.diskOf?.(copy.key)
        const root: Types.Mutable<
          Extract<PlacePeerReply, { readonly kind: "opened" }>["roots"][number]
        > = {
          key: copy.key,
          root: copy.root,
        }
        if (copy.prewarmed !== undefined) root.prewarmed = copy.prewarmed
        if (disk !== undefined) root.disk = disk
        return root
      })

    const hostedTaskIsPrewarm = (taskId: string) =>
      queries.getTask(taskId).pipe(
        Effect.map((task) =>
          Option.exists(
            task,
            (found) => found.declaration?.plugin === PREWARM_PLUGIN_ID,
          ),
        ),
        Effect.orElseSucceed(() => false),
      )

    const hostedDiskOf = (
      taskId: string,
      copy: HostedOpening["copies"][number],
      place: PlaceRef,
    ) =>
      Effect.gen(function* () {
        const disk = copy.disk
        if (disk === undefined) return undefined
        const folderId = folderOfCopyKey(copy.key)
        const folderKey =
          folderId === null
            ? null
            : yield* folderDiskKey({
                folderId,
                baseClass: folderBaseClassOf({
                  placeId: place.placeId,
                  computerId: place.computerId,
                  onDisk: false,
                }),
              }).pipe(Effect.provide(captureServices))
        if (folderKey !== disk.folderKey) {
          yield* Effect.logWarning(
            "A Task's copy was laid out file by file: the disk it asked for is not its own Folder's in this place.",
            { code: "folder_image_unavailable", reason: "folder_key", taskId },
          )
          return undefined
        }
        if (disk.want === "image" || (yield* hostedTaskIsPrewarm(taskId)))
          return disk
        yield* Effect.logWarning(
          "A Task that is not its Folder's prewarm asked for a disk it could save; it gets a clone of the newest image instead.",
          { code: "folder_image_not_prewarm", taskId },
        )
        return { folderKey: disk.folderKey, want: "image" as const }
      })

    const hostedCopiesOf = (
      hosted: HostedOpening,
      surface: LocalPlaceCopies,
      place: PlaceRef,
      folder: string,
    ) =>
      Effect.forEach(hosted.copies, (copy) =>
        Effect.gen(function* () {
          const named = hosted.names.get(copy.key)
          if (named === undefined)
            return yield* new PlaceFailure({
              code: "refused",
              message: `${place.name} was asked to hold a copy of this Task's files without its Folder's name, so nothing was opened.`,
            })
          const at = { folder, name: named.name }
          const made =
            copy.access === "read_only"
              ? null
              : (hosted.madeHere?.get(copy.key) ??
                (hosted.remembered === true || surface.madeBefore === undefined
                  ? null
                  : yield* surface
                      .madeBefore(copy.key, at)
                      .pipe(
                        Effect.catch((cause) =>
                          Effect.logWarning(
                            "What a Task's commands made in a place before this computer's Gateway started again could not be read, so the place opens with the Task's version.",
                            { placeId: place.placeId, cause },
                          ).pipe(Effect.as(null)),
                        ),
                      )))
          const disk = yield* hostedDiskOf(hosted.taskId, copy, place)
          const opened = yield* surface.open({
            key: copy.key,
            logicalTarget: copy.logicalTarget,
            entries: copy.entries,
            at,
            ...(disk === undefined ? {} : { disk }),
          })
          const localRoot = surface[hostCopyRoot]
          let prewarmed: FolderBaseApplied | undefined
          if (
            named.prewarm !== undefined &&
            opened.disk === undefined &&
            !opened.reused &&
            copy.access === "read_write" &&
            localRoot !== undefined &&
            hosted.bases !== null
          ) {
            const folderId = folderOfCopyKey(copy.key)
            if (
              folderId !== null &&
              copy.key ===
                copyKey(
                  taskPlaceSlot(hosted.taskId, exactPlaceName(place.key)),
                  folderId,
                )
            )
              prewarmed = yield* hosted.bases.apply({
                leftOut: named.prewarm.leftOut,
                folderId,
                taskId: hosted.taskId,
                personId: hosted.personId,
                placeId: place.placeId,
                root: localRoot(copy.key),
              })
          }
          if (made !== null && made.entries.length + made.removed.length > 0)
            yield* keepMadeHere(surface, copy, made, place, hosted.tell)
          const placed: Types.Mutable<PlaceCopy> = {
            key: copy.key,
            holderTaskId: hosted.taskId,
            folderId: copy.key,
            access: copy.access,
            primary: copy.primary,
            root: opened.root,
            given: null,
          }
          if (prewarmed !== undefined) placed.prewarmed = prewarmed
          if (opened.disk !== undefined) placed.onDisk = true
          return placed
        }).pipe(
          Effect.mapError((cause) =>
            unreachable(
              place,
              `this Task's folder could not be copied there: ${cause.message}`,
            ),
          ),
        ),
      )

    let openHolder: (
      holderTaskId: string,
      place: PlaceRef,
      services: Context.Context<PlaceCopyServices> | undefined,
    ) => Effect.Effect<PlaceSession, PlaceFailure> = (holderTaskId, place) =>
      Effect.fail(
        unreachable(
          place,
          `the place session of Task ${holderTaskId}, whose workspace this Task works in, could not be opened yet`,
        ),
      )

    const workspaceHostOf = (
      taskId: string,
      place: PlaceRef,
      services: Context.Context<PlaceCopyServices> | undefined,
      hosted: HostedOpening | undefined,
    ) =>
      Effect.gen(function* () {
        const holderTaskId = yield* holderTaskIdOf(taskId)
        if (holderTaskId === taskId) return null
        const held = sessions.get(taskPlaceSlot(holderTaskId, place.key))
        if (held !== undefined) return filesOwnerOf(held)
        if (hosted !== undefined) return null
        const opened = yield* openHolder(holderTaskId, place, services)
        return filesOwnerOf(opened)
      })

    const openGuest = (input: {
      readonly taskId: string
      readonly slot: string
      readonly place: PlaceRef
      readonly host: PlaceSession
      readonly services: Context.Context<PlaceCopyServices> | undefined
      readonly hosted: HostedOpening | undefined
      readonly joining?: string | undefined
    }) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const host = input.host
          const joining = input.joining
          const scope = yield* Scope.fork(host.scope)
          let registeredGuest: PlaceSession | undefined
          return yield* restore(
            Effect.gen(function* () {
              const egress =
                host.openEgress === undefined
                  ? undefined
                  : yield* host
                      .openEgress({ taskId: input.taskId, key: input.slot })
                      .pipe(
                        Scope.provide(scope),
                        Effect.mapError((cause) =>
                          unreachable(
                            input.place,
                            `its web access could not be opened for this Task: ${cause.message}`,
                          ),
                        ),
                      )
              const now = yield* Clock.currentTimeMillis
              const own =
                joining === undefined
                  ? undefined
                  : { copied: null, onDisk: null }
              const guestEgressPort = validHttpPort(
                egress?.environment?.[TASK_HTTP_PORT_ENVIRONMENT],
              )
              const claimHostPoolPort = Effect.gen(function* () {
                const claimed =
                  host.claimedGuestPorts ?? (host.claimedGuestPorts = new Set())
                const hostTaskPort = validHttpPort(
                  host.environment[TASK_HTTP_PORT_ENVIRONMENT],
                )
                const pool = (host.environment.OUTER_PLACE_HTTP_PORTS ?? "")
                  .split(",")
                  .map((part) => validHttpPort(part))
                  .filter((port): port is number => port !== undefined)
                const ordered = [
                  ...pool.filter((port) => port !== hostTaskPort),
                  ...(hostTaskPort === undefined ? [] : [hostTaskPort]),
                ]
                for (const candidate of ordered) {
                  if (claimed.has(candidate)) continue
                  if (
                    (yield* portListens(
                      host.physical.connectPort,
                      candidate,
                    )) === true
                  )
                    continue
                  if (claimed.has(candidate)) continue
                  claimed.add(candidate)
                  return {
                    port: candidate,
                    remainingPool: pool.filter((port) => port !== candidate),
                    release: Effect.sync(() => {
                      claimed.delete(candidate)
                    }),
                  }
                }
                return undefined
              })
              const ownGuestPort:
                | {
                    readonly port: number
                    readonly release: Effect.Effect<void>
                    readonly remainingPool?: ReadonlyArray<number>
                  }
                | undefined =
                guestEgressPort !== undefined
                  ? undefined
                  : host.physical.confinesCommands === true &&
                      host.vm === undefined
                    ? yield* claimHostPoolPort
                    : yield* reserveTaskHttpPort().pipe(
                        Effect.map((reserved) => ({
                          port: reserved.port,
                          release: reserved.release,
                        })),
                        Effect.orElseSucceed(() => undefined),
                      )
              if (ownGuestPort !== undefined)
                yield* Scope.addFinalizer(scope, ownGuestPort.release)
              const guestEnvironment = {
                ...withoutPlaceApiClient(host.environment),
              }
              if (joining !== undefined) {
                Object.assign(
                  guestEnvironment,
                  { HOME: joining },
                  temporaryEnvironment(joining),
                  commitEnvironment(joining, joining),
                  { [TASK_FOLDER_ENVIRONMENT]: joining },
                )
              }
              if (egress?.environment !== undefined)
                Object.assign(guestEnvironment, egress.environment)
              if (ownGuestPort !== undefined) {
                guestEnvironment[TASK_HTTP_PORT_ENVIRONMENT] = String(
                  ownGuestPort.port,
                )
                if (ownGuestPort.remainingPool !== undefined) {
                  if (ownGuestPort.remainingPool.length > 0)
                    guestEnvironment.OUTER_PLACE_HTTP_PORTS =
                      ownGuestPort.remainingPool.join(",")
                  else delete guestEnvironment.OUTER_PLACE_HTTP_PORTS
                }
              } else if (guestEgressPort === undefined)
                delete guestEnvironment[TASK_HTTP_PORT_ENVIRONMENT]
              const guest: PlaceSession = {
                slot: input.slot,
                taskId: input.taskId,
                spaceId: host.spaceId,
                services: input.services ?? host.services,
                place: input.place,
                physical: host.physical,
                folder: joining ?? host.folder,
                taskFolder: joining === undefined ? host.taskFolder : undefined,
                messageFiles:
                  joining === undefined ? host.messageFiles : undefined,
                files: host.files,
                checkoutReady: host.checkoutReady,
                get filesReady() {
                  return host.filesReady
                },
                set filesReady(ready) {
                  host.filesReady = ready
                },
                get copied() {
                  return own === undefined ? host.copied : own.copied
                },
                set copied(copied) {
                  if (own === undefined) host.copied = copied
                },
                hostedFor: input.hosted?.fromComputer ?? host.hostedFor,
                hostedPersonId: input.hosted?.personId ?? host.hostedPersonId,
                hostedContent: input.hosted?.content ?? host.hostedContent,
                get onDisk() {
                  return own === undefined ? host.onDisk : own.onDisk
                },
                set onDisk(onDisk) {
                  if (own === undefined) host.onDisk = onDisk
                },
                environment: withPlaceApiClient(guestEnvironment),
                egressAuthority: egress?.authority ?? host.egressAuthority,
                confined: host.confined,
                packs: host.packs,
                scope,
                processes: new Map(),
                ended: new Map(),
                startedAt: now,
                tell: input.hosted?.tell ?? host.tell,
                cwd: joining ?? host.folder,
                realFolders: host.realFolders,
                laidOut: joining === undefined && host.laidOut,
                lastCallAt: now,
                lastChangeAt: 0,
                inFlight: 0,
                leaving: false,
                outputReads: 0,
                get processCount() {
                  return host.processCount
                },
                set processCount(count) {
                  host.processCount = count
                },
                watches: 0,
                watching: new Set(),
                watchedJobs: new Map(),
                keptJobs: new Map(),
                host,
                guests: new Set(),
                openEgress: host.openEgress,
                ports: new Map(),
                vm: host.vm,
                vmFolder: host.vmFolder,
              }
              const guestTarget = joining ?? host.temporaryLink?.target
              if (guestTarget !== undefined)
                yield* useShortTemporary(
                  guest,
                  host.packs.host
                    ? yield* shortTemporaryLink({
                        target: guestTarget,
                        taskId: input.taskId,
                        placeId: input.place.placeId,
                      }).pipe(Effect.provide(captureServices))
                    : yield* linkInPlace(guest, guestTarget),
                )
              host.guests.add(guest)
              yield* Scope.addFinalizer(
                scope,
                Effect.sync(() => {
                  host.guests.delete(guest)
                }),
              )
              registeredGuest = guest
              sessions.set(input.slot, guest)
              yield* openedForWork(guest)
              yield* openWaitingPorts(guest)
              yield* Effect.logInfo(
                host.vm === undefined
                  ? "A Task in its parent's workspace joined its parent's place session, so its commands and its parent's reach the same processes there."
                  : "A Task's session opened in a VM, so its commands reach the same processes as every other Task's there.",
                {
                  taskId: input.taskId,
                  holderTaskId: host.taskId,
                  placeId: input.place.placeId,
                  folder: host.folder,
                },
              )
              return guest
            }),
          ).pipe(
            Effect.onError(() =>
              Effect.gen(function* () {
                if (
                  registeredGuest !== undefined &&
                  sessions.get(input.slot) === registeredGuest
                )
                  sessions.delete(input.slot)
                yield* Scope.close(scope, Exit.void)
              }),
            ),
          )
        }),
      )

    const vmBooting = new Set<string>()
    const vmEntered = new Map<
      string,
      { readonly holder: string; readonly name: string }
    >()

    const restrictedTask = (task: {
      readonly tools?: ReadonlyArray<string> | undefined
      readonly replyOnly?: boolean | undefined
    }) => task.tools !== undefined || task.replyOnly === true

    const vmNameIn = (place: Pick<PlaceRef, "name">, vm: string) =>
      `${place.name}:${vm}`

    const vmsUpSentence = (
      db: SqliteGatewayDatabaseService,
      spaceId: string,
      place: Pick<PlaceRef, "name" | "placeId">,
    ) =>
      placeVmsOfSpace(db, spaceId).pipe(
        Effect.map((vms) => {
          const up = vms
            .filter(
              (vm) => vm.placeId === place.placeId && vmHosts.has(vm.name),
            )
            .map((vm) => vmNameIn(place, vm.name))
          return up.length === 0
            ? ` No VM of ${place.name} is up now.`
            : ` VMs of ${place.name} up now: ${up.join(", ")}.`
        }),
        Effect.orElseSucceed(() => ""),
      )

    const sessionBusyBy = (session: PlaceSession) =>
      Effect.gen(function* () {
        const running = [...session.processes.entries()]
          .filter(
            ([, placed]) =>
              placed.exit === null &&
              placed.lost === null &&
              !placed.stopped &&
              !placed.toolServer,
          )
          .map(([processId]) => processId)
        if (running.length > 0)
          return `its processes ${running.join(", ")} still run`
        if (session.inFlight > 0)
          return `${String(session.inFlight)} of its calls are still in flight`
        if (session.watches > 0)
          return `${String(session.watches)} of its watches are open`
        const serverJobs = serverJobsOf(session).length
        if (serverJobs > 0)
          return `${String(serverJobs)} of its place servers' jobs run`
        if (
          (yield* serversOf).some(
            (server) => server.owner === session && serverHolds(server),
          )
        )
          return "a place server it owns holds it"
        const jobs = (yield* jobsStillRunning(session)).length
        if (jobs > 0) return `${String(jobs)} of its jobs still run`
        return null
      })

    const sessionBusy = (session: PlaceSession) =>
      sessionBusyBy(session).pipe(Effect.map((busy) => busy !== null))

    const hostedSessionKept = (session: PlaceSession) =>
      session.guests.size > 0 ? Effect.succeed(true) : sessionBusy(session)

    const vmChoice = (
      taskId: string,
      place: PlaceRef,
      db: SqliteGatewayDatabaseService,
    ) =>
      Effect.gen(function* () {
        const found = yield* queries
          .getTask(taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(found))
          return yield* new PlaceFailure({
            code: "refused",
            message: `Task ${taskId} could not be read, so no VM of ${place.name} was chosen for it and nothing ran.`,
          })
        const task = found.value
        const spaceId = task.spaceRef.spaceId
        const personId = task.identity.personId
        const now = yield* Clock.currentTimeMillis
        const [preference] = task.place?.list ?? []
        const pinnedVm =
          preference?.placeId === place.placeId &&
          (!preference.host || preference.host.computerId === place.computerId)
            ? task.place?.vm
            : undefined
        const heldHere = (yield* placeVmsHeldBy(db, taskId)).filter(
          (row) => row.vm.placeId === place.placeId,
        )
        const holder = yield* holderTaskIdOf(taskId)
        const parentId = parentTaskIdOf(task)
        const vmOfTask = (other: string) =>
          Effect.gen(function* () {
            const open = sessions.get(taskPlaceSlot(other, place.key))?.vm
            if (open !== undefined) return open
            return (yield* placeVmsHeldBy(db, other)).find(
              (row) => row.vm.placeId === place.placeId,
            )?.vm.name
          })
        const named =
          place.vm === PARENT_PLACE_VM
            ? parentId === undefined
              ? undefined
              : yield* vmOfTask(parentId)
            : (place.vm ?? pinnedVm)
        if (place.vm === PARENT_PLACE_VM && named === undefined)
          return yield* new PlaceFailure({
            code: "refused",
            message: `${vmNameIn(place, PARENT_PLACE_VM)} names the VM the Task that created this one holds in ${place.name}, and it holds none there, so nothing ran: name ${place.name} to work in a VM of this Task's own.${yield* vmsUpSentence(db, spaceId, place)}`,
          })
        if (named !== undefined) {
          const record = yield* placeVmNamed(db, named)
          if (
            record === undefined ||
            record.placeId !== place.placeId ||
            record.spaceId !== spaceId ||
            record.personId !== personId
          )
            return yield* new PlaceFailure({
              code: "refused",
              message: `There is no VM ${named} of ${place.name} in this Space, so nothing ran.${yield* vmsUpSentence(db, spaceId, place)}`,
            })
          if (record.goneAtMillis !== null)
            return yield* new PlaceFailure({
              code: "refused",
              message: `${vmNameIn(place, named)} is gone: nobody held it any more, so it was thrown away, and no VM is made under its name again. Nothing ran.${yield* vmsUpSentence(db, spaceId, place)}`,
            })
          const holds = yield* holdsOfPlaceVm(db, named)
          const own =
            holds.some((hold) => hold.taskId === taskId) ||
            (holds.length === 0 && record.madeBy === taskId)
          const parentsOwn =
            holder !== taskId &&
            (holds.some((hold) => hold.taskId === holder) ||
              record.madeBy === holder)
          if (!own && !parentsOwn && restrictedTask(task))
            return yield* new PlaceFailure({
              code: "refused",
              message: `This Task's network reach or tools are narrowed, so it never joins a VM another Task made, and nothing ran in ${vmNameIn(place, named)}: name ${place.name} to work in a VM of its own, made with its own limits.`,
            })
          return {
            name: named,
            hold: "use" as const,
            at: now,
          }
        }
        const current = sessions.get(taskPlaceSlot(taskId, place.key))
        const kept = (
          heldHere.find((row) => row.vm.name === current?.vm) ??
          heldHere.find((row) => row.hold.kind === "use") ??
          heldHere[0]
        )?.vm.name
        if (kept !== undefined)
          return {
            name: kept,
            hold: "touch" as const,
            at: now,
          }
        if (
          current?.vm !== undefined &&
          vmHosts.has(current.vm) &&
          !closingWhenFree.has(current) &&
          (yield* vmLive(db, current.vm))
        )
          return {
            name: current.vm,
            hold: "use" as const,
            at: now,
          }
        if (holder !== taskId) {
          const parents = yield* vmOfTask(holder)
          if (parents !== undefined && (yield* vmLive(db, parents)))
            return { name: parents, hold: null, at: now }
        }
        const name = yield* freshPlaceVmName(db)
        vmBooting.add(name)
        yield* recordPlaceVm(db, {
          name,
          placeId: place.placeId,
          spaceId,
          personId,
          madeBy: taskId,
          restricted: restrictedTask(task),
          madeAtMillis: now,
        }).pipe(Effect.onError(() => Effect.sync(() => vmBooting.delete(name))))
        return {
          name,
          hold: "use" as const,
          at: now,
        }
      }).pipe(
        Effect.catchTag("EffectDrizzleQueryError", (cause) =>
          Effect.fail(
            new PlaceFailure({
              code: "failed",
              message: `The VMs of ${place.name} could not be read, so nothing ran: ${reasonOf(cause)}`,
            }),
          ),
        ),
      )

    const vmOpening = new Map<
      string,
      Deferred.Deferred<PlaceSession, PlaceFailure>
    >()

    const vmHostOf = (
      name: string,
      place: PlaceRef,
      boot: Effect.Effect<PlaceSession, PlaceFailure>,
    ) =>
      Effect.gen(function* () {
        const up = vmHosts.get(name)
        if (up !== undefined) return up
        const pending = vmOpening.get(name)
        if (pending !== undefined) return yield* Deferred.await(pending)
        const made = yield* Deferred.make<PlaceSession, PlaceFailure>()
        vmOpening.set(name, made)
        return yield* boot.pipe(
          Effect.onExit((exit) =>
            Effect.gen(function* () {
              if (vmOpening.get(name) === made) vmOpening.delete(name)
              yield* Deferred.done(
                made,
                Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
                  ? Exit.fail(
                      unreachable(
                        place,
                        "the call that was opening it for this Task was stopped first; call it again",
                      ),
                    )
                  : exit,
              )
            }),
          ),
        )
      })

    const vmOpenings = yield* RcMap.make({
      lookup: (_slot: string) => Semaphore.make(1),
    })
    const inVmSlot = <A, E>(
      taskId: string,
      place: PlaceRef,
      action: Effect.Effect<A, E>,
    ) =>
      RcMap.get(vmOpenings, taskPlaceSlot(taskId, place.key)).pipe(
        Effect.flatMap((gate) => gate.withPermits(1)(action)),
        Effect.scoped,
      )

    const openInVm = (
      taskId: string,
      place: PlaceRef,
      given: Context.Context<PlaceCopyServices> | undefined,
      hosted: HostedOpening | undefined,
      db: SqliteGatewayDatabaseService,
    ): Effect.Effect<PlaceSession, PlaceFailure> =>
      inVmSlot(
        taskId,
        place,
        Effect.gen(function* () {
          if (yield* taskSettled(taskId))
            return yield* unreachable(
              place,
              "it could not be prepared for this Task",
            )
          const slot = taskPlaceSlot(taskId, place.key)
          const entered = vmEntered.get(slot)
          if (entered) vmEntered.delete(slot)
          const chosen = yield* vmChoice(
            taskId,
            entered &&
              entered.holder === hosted?.fromComputer &&
              place.vm === undefined
              ? { ...place, vm: entered.name }
              : place,
            db,
          )

          if (chosen.hold === "use")
            yield* holdPlaceVm(db, {
              vmName: chosen.name,
              taskId,
              kind: "use",
              at: chosen.at,
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new PlaceFailure({
                    code: "failed",
                    message:
                      "The Task could not retain this VM. " + reasonOf(cause),
                  }),
              ),
              Effect.onError(() =>
                Effect.sync(() => vmBooting.delete(chosen.name)),
              ),
            )
          if (chosen.hold === "touch")
            yield* usedPlaceVm(db, {
              vmName: chosen.name,
              taskId,
              at: chosen.at,
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new PlaceFailure({
                    code: "failed",
                    message:
                      "The Task's VM hold could not be renewed. " +
                      reasonOf(cause),
                  }),
              ),
            )
          return yield* openChosenVm(
            taskId,
            place,
            given,
            hosted,
            db,
            chosen,
          ).pipe(
            Effect.ensuring(Effect.sync(() => vmBooting.delete(chosen.name))),
          )
        }),
      )

    const holdersBackInVm = (input: {
      readonly taskId: string
      readonly place: PlaceRef
      readonly db: SqliteGatewayDatabaseService
      readonly vm: string
      readonly at: number
    }) =>
      Effect.gen(function* () {
        const holds = yield* holdsOfPlaceVm(input.db, input.vm).pipe(
          Effect.orElseSucceed(() => []),
        )
        for (const hold of holds) {
          if (hold.taskId === input.taskId) continue
          yield* inVmSlot(
            hold.taskId,
            input.place,
            Effect.gen(function* () {
              if (sessions.has(taskPlaceSlot(hold.taskId, input.place.key)))
                return
              const services = servicesByTask.get(hold.taskId)
              if (!services || (yield* taskSettled(hold.taskId))) return
              if (
                !(yield* placeVmsHeldBy(input.db, hold.taskId)).some(
                  (entry) => entry.vm.name === input.vm,
                )
              )
                return
              yield* openChosenVm(
                hold.taskId,
                input.place,
                services,
                undefined,
                input.db,
                { name: input.vm, at: input.at },
              )
              yield* Effect.logInfo(
                "A VM booted fresh under its name has a holding Task's checkouts back.",
                { taskId: hold.taskId, vm: input.vm },
              )
            }),
          ).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "A holding Task's checkouts could not be put back in a VM booted fresh; they come back at its next call there.",
                { taskId: hold.taskId, vm: input.vm, cause },
              ),
            ),
          )
        }
      })

    const parkVmGuest = (guest: PlaceSession) => {
      if (
        guest.host === null ||
        guest.vm === undefined ||
        sessions.get(guest.slot) !== guest
      )
        return false
      sessions.delete(guest.slot)
      parkedGuests.set(parkKey(guest.slot, guest.vm), guest)
      return true
    }

    const openChosenVm = (
      taskId: string,
      place: PlaceRef,
      given: Context.Context<PlaceCopyServices> | undefined,
      hosted: HostedOpening | undefined,
      db: SqliteGatewayDatabaseService,
      choice: {
        readonly name: string
        readonly at: number
      },
    ): Effect.Effect<PlaceSession, PlaceFailure> =>
      Effect.gen(function* () {
        const slot = taskPlaceSlot(taskId, place.key)
        const current = sessions.get(slot)
        if (current !== undefined && current.vm === choice.name) return current
        if (current !== undefined && !parkVmGuest(current))
          yield* closeSession(
            current,
            `this Task's calls in ${place.name} went to its VM ${choice.name}`,
          )
        const back = parkedGuests.get(parkKey(slot, choice.name))
        if (back !== undefined) {
          parkedGuests.delete(parkKey(slot, choice.name))
          if (back.host !== null && vmHosts.get(choice.name) === back.host) {
            sessions.set(slot, back)
            return back
          }
          yield* closeOneSession(
            back,
            `the VM ${choice.name} it was in stopped`,
            "kept",
            "kept",
          )
        }
        const openKey = parkKey(slot, choice.name)
        const pending = opening.get(openKey)
        if (pending !== undefined) return yield* Deferred.await(pending)
        const made = yield* Deferred.make<PlaceSession, PlaceFailure>()
        opening.set(openKey, made)
        const services =
          given ??
          (hosted === undefined ? servicesByTask.get(taskId) : undefined)
        const booted = !vmHosts.has(choice.name)
        return yield* Effect.gen(function* () {
          const host = yield* vmHostOf(
            choice.name,
            place,
            openPlaceSession(taskId, place, services, hosted, choice.name),
          )
          const holder = yield* holderTaskIdOf(taskId)
          const sameFiles = host.taskId === taskId || host.taskId === holder
          const holderJoined =
            sameFiles || holder === taskId
              ? undefined
              : sessions.get(taskPlaceSlot(holder, place.key))
          const filesHost =
            holderJoined !== undefined && holderJoined.vm === choice.name
              ? holderJoined
              : sameFiles
                ? host
                : undefined
          const guest =
            filesHost !== undefined
              ? yield* openGuest({
                  taskId,
                  slot,
                  place,
                  host: filesHost,
                  services,
                  hosted,
                })
              : yield* openPlaceSession(
                  taskId,
                  place,
                  services,
                  hosted,
                  choice.name,
                  host,
                )
          if (booted)
            yield* holdersBackInVm({
              taskId,
              place,
              db,
              vm: choice.name,
              at: choice.at,
            }).pipe(Effect.forkIn(host.scope))
          yield* Effect.logInfo("A Task's calls in a place go to a VM.", {
            taskId,
            placeId: place.placeId,
            vm: choice.name,
            bootedBy: host.taskId,
            ownFiles: sameFiles,
          })
          return guest
        }).pipe(
          Effect.onExit((exit) =>
            Effect.gen(function* () {
              if (opening.get(openKey) === made) opening.delete(openKey)
              yield* Deferred.done(
                made,
                Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
                  ? Exit.fail(
                      unreachable(
                        place,
                        "the call that was opening it for this Task was stopped first; call it again",
                      ),
                    )
                  : exit,
              )
            }),
          ),
        )
      })

    const closingWhenFree = new Set<PlaceSession>()

    const parkedProcess = (
      taskId: string,
      placeId: string,
      operation: PlaceOperation,
    ) => {
      if (!("processId" in operation)) return undefined
      for (const guest of parkedGuests.values()) {
        if (guest.taskId !== taskId || guest.place.placeId !== placeId) continue
        if (
          guest.processes.has(operation.processId) ||
          guest.ended.has(operation.processId) ||
          guest.keptJobs.has(operation.processId)
        )
          return guest
      }
      return undefined
    }

    const letGoSessionOf = (
      taskId: string,
      place: PlaceRef,
      operation: PlaceOperation,
    ) =>
      "processId" in operation
        ? Array.from(closingWhenFree).find(
            (session) =>
              session.taskId === taskId &&
              session.place.key === place.key &&
              registered(session) &&
              (session.processes.has(operation.processId) ||
                session.ended.has(operation.processId) ||
                session.keptJobs.has(operation.processId)),
          )
        : undefined

    const vmLive = (db: SqliteGatewayDatabaseService, name: string) =>
      placeVmNamed(db, name).pipe(
        Effect.map(
          (record) => record !== undefined && record.goneAtMillis === null,
        ),
      )

    const dropVmIfFree = (
      db: SqliteGatewayDatabaseService,
      name: string,
      leaving: string | undefined,
      why: string,
    ) =>
      Effect.gen(function* () {
        const host = vmHosts.get(name)
        if (host !== undefined && leaving !== undefined)
          for (const guest of Array.from(host.guests)) {
            if (guest.taskId !== leaving) continue
            const busy = yield* sessionBusyBy(guest)
            if (busy === null) {
              yield* closeOneSession(guest, why, "kept", "kept")
              continue
            }
            yield* Effect.logInfo(
              "A Task let go of a VM while its session there was busy, so the session closes as soon as it is free.",
              { vm: name, taskId: leaving, busy },
            )
            yield* closeWhenFree(db, name, guest, why)
          }
        if ((yield* holdsOfPlaceVm(db, name)).length > 0) return
        if (host !== undefined) {
          const liveGuests = Array.from(host.guests).filter(
            (guest) => !hosting.has(guest),
          )
          const busy = yield* sessionBusyBy(host)
          if (liveGuests.length > 0 || busy !== null) {
            yield* Effect.logInfo(
              "A VM nobody holds stays up while a session in it is open or busy.",
              {
                vm: name,
                guests: liveGuests.map((guest) => guest.taskId),
                busy,
              },
            )
            return
          }
        }
        if (vmBooting.has(name)) return
        if (
          !(yield* placeVmGone(db, {
            name,
            at: yield* Clock.currentTimeMillis,
          }))
        )
          return
        if (!host) return
        for (const guest of Array.from(host.guests))
          yield* endSession(guest, "nobody holds it")
        yield* closeSession(host, "nobody holds it", "stopped").pipe(
          Effect.andThen(
            Effect.logInfo("A VM nobody held was thrown away.", {
              vm: name,
              why,
            }),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("Closing a retired VM failed.", {
              vm: name,
              cause: Cause.pretty(cause),
            }),
          ),
          Effect.forkIn(ownerScope, { startImmediately: true }),
        )
      })

    const closeWhenFree = (
      db: SqliteGatewayDatabaseService,
      name: string,
      guest: PlaceSession,
      why: string,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (closingWhenFree.has(guest)) return
        closingWhenFree.add(guest)
        yield* Effect.gen(function* () {
          const since = yield* Clock.currentTimeMillis
          while (registered(guest) && (yield* sessionBusy(guest)))
            yield* Effect.sleep(
              (yield* Clock.currentTimeMillis) - since <
                Duration.toMillis(PLACE_SWEEP_EVERY)
                ? LET_GO_SESSION_CHECK_EVERY
                : LET_GO_SESSION_CHECK_LATER,
            )
          if (!registered(guest)) return
          yield* closeOneSession(guest, why, "kept", "kept")
          yield* dropVmIfFree(db, name, undefined, why)
        }).pipe(
          Effect.ensuring(Effect.sync(() => closingWhenFree.delete(guest))),
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "A VM session a Task let go of could not be closed once it was free; the sweep closes it.",
              { vm: name, taskId: guest.taskId, cause: Cause.pretty(cause) },
            ),
          ),
          Effect.forkIn(ownerScope),
        )
      })

    const releaseTaskHolds = (taskId: string, why: string) =>
      Option.isNone(database)
        ? Effect.void
        : Effect.gen(function* () {
            const db = database.value
            const released = yield* releaseTaskPlaceVms(
              db,
              taskId,
              yield* Clock.currentTimeMillis,
            )
            for (const name of released)
              yield* dropVmIfFree(db, name, taskId, why)
            if (released.length > 0)
              yield* Effect.logInfo("A Task let go of the VMs it held.", {
                taskId,
                vms: released,
                why,
              })
          }).pipe(Effect.ignore)

    const taskSettled = (taskId: string) =>
      queries.getTask(taskId).pipe(
        Effect.map(
          (task) =>
            Option.isSome(task) &&
            task.value.settlement?.lifecycle === "terminal",
        ),
        Effect.orElseSucceed(() => false),
      )

    const sweepVms = Effect.gen(function* () {
      if (Option.isNone(database)) return
      const db = database.value
      const now = yield* Clock.currentTimeMillis
      for (const taskId of yield* taskIdsHoldingPlaceVms(db)) {
        const task = yield* queries
          .getTask(taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (
          Option.isSome(task) &&
          task.value.settlement?.lifecycle === "terminal"
        )
          yield* releaseTaskHolds(taskId, "its Task settled or was cancelled")
      }
      for (const [name, host] of Array.from(vmHosts)) {
        const holders = new Set(
          (yield* holdsOfPlaceVm(db, name)).map((hold) => hold.taskId),
        )
        for (const guest of Array.from(host.guests)) {
          if (holders.has(guest.taskId)) continue
          if (holders.has(yield* holderTaskIdOf(guest.taskId))) continue
          if (
            now - guest.lastCallAt < Duration.toMillis(PLACE_SWEEP_EVERY) &&
            !(yield* taskSettled(guest.taskId))
          )
            continue
          if (yield* sessionBusy(guest)) continue
          yield* closeOneSession(
            guest,
            "the call that used this VM ended, and this Task does not hold it",
            "kept",
            "kept",
          )
        }
        const busy = yield* sessionBusy(host)
        for (const guest of host.guests)
          host.lastCallAt = Math.max(
            host.lastCallAt,
            (yield* sessionBusy(guest)) ? now : Math.min(guest.lastCallAt, now),
          )
        if (busy) host.lastCallAt = now
        if (busy || (host.guests.size > 0 && holders.size === 0)) continue
        if (host.guests.size > 0) {
          if (now - host.lastCallAt >= Duration.toMillis(PLACE_SESSION_IDLE))
            for (const guest of Array.from(host.guests))
              yield* closeOneSession(
                guest,
                "nothing ran in its VM for five minutes",
                "kept",
                "kept",
              )
          if (host.guests.size > 0) continue
        }
        if (holders.size === 0) {
          yield* dropVmIfFree(db, name, undefined, "nobody holds it")
          continue
        }
        if (now - host.lastCallAt >= Duration.toMillis(PLACE_SESSION_IDLE)) {
          yield* closeSession(host, "nothing ran in it for five minutes")
          yield* Effect.logInfo(
            "A held VM with nothing running for five minutes stopped; the next call boots it again under its name.",
            { vm: name, holders: [...holders] },
          )
        }
      }
      for (const parked of Array.from(parkedGuests.values()))
        if (
          now - parked.lastCallAt >= Duration.toMillis(PLACE_SWEEP_EVERY) &&
          !(yield* sessionBusy(parked))
        )
          yield* closeOneSession(
            parked,
            "this Task works in another VM of the place now, and nothing it started runs here",
            "kept",
            "kept",
          )
      for (const vm of yield* livePlaceVms(db))
        if (!vmHosts.has(vm.name) && !vmBooting.has(vm.name))
          yield* dropVmIfFree(db, vm.name, undefined, "nobody holds it")
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("The VMs of this computer could not be swept.", {
          cause,
        }),
      ),
    )

    const settingUp = (taskId: string, place: PlaceRef) =>
      place.computerId !== localComputer
        ? Effect.succeed<PlaceSettingUp>({ kind: "ready" })
        : authority
            .settingUp(taskId, {
              placeId: place.placeId,
              host: { computerId: place.computerId },
              source: "chosen",
            })
            .pipe(Effect.provide(ambient))

    const setupWaitStatement = (
      place: PlaceRef,
      waits: Extract<PlaceSettingUp, { readonly kind: "waits" }>,
    ) =>
      waits.building === "setup"
        ? `This Space's VM setup for ${place.shown} is being built${waits.progress === null ? "" : `: ${waits.progress}`}, and this call runs there once it is ready.`
        : `${place.shown} is being set up on this computer${waits.progress === null ? "" : ` (${waits.progress})`}, and this call runs there once it is ready.`

    const setUpFirst = (taskId: string, place: PlaceRef) =>
      Effect.gen(function* () {
        const slot = taskPlaceSlot(taskId, place.key)
        const shown = yield* Ref.make<string | null>(null)
        const settled = yield* settingUp(taskId, place).pipe(
          Effect.tap((now) => {
            if (now.kind !== "waits") return Effect.void
            const statement = setupWaitStatement(place, now)
            setupWaits.set(slot, statement)
            return showWaitStatement(
              taskId,
              { reason: "setup", statement },
              shown,
            )
          }),
          Effect.repeat({
            until: (now) => now.kind !== "waits",
            schedule: Schedule.spaced(PLACE_SETUP_CHECK_EVERY),
          }),
          Effect.timeoutOrElse({
            duration: PLACE_SETUP_WAIT,
            orElse: () =>
              unreachable(
                place,
                `it is still being set up on this computer and was not ready within ${PLACE_SETUP_WAIT_MINUTES} minutes; call it again once its setup reads ready`,
              ),
          }),
          Effect.ensuring(
            Effect.sync(() => setupWaits.delete(slot)).pipe(
              Effect.andThen(clearShareWait(taskId, shown)),
            ),
          ),
        )
        if (settled.kind === "failed")
          yield* unreachable(place, settled.failure.replace(/[.\s]+$/u, ""))
      })

    const tellingSetupWait = <A, E, R>(
      slot: string,
      waiting: PlaceCall["waiting"],
      opened: Effect.Effect<A, E, R>,
    ) =>
      waiting === undefined
        ? opened
        : Effect.gen(function* () {
            const told = yield* Ref.make<string | null>(null)
            const tell = Effect.gen(function* () {
              const now = slotWait(slot)
              if (now === (yield* Ref.get(told))) return
              yield* Ref.set(told, now)
              yield* waiting(now)
            })
            const watching = yield* tell.pipe(
              Effect.repeat(Schedule.spaced(PLACE_SETUP_CHECK_EVERY)),
              Effect.forkChild,
            )
            return yield* opened.pipe(
              Effect.ensuring(
                Fiber.interrupt(watching).pipe(
                  Effect.andThen(
                    Ref.get(told).pipe(
                      Effect.flatMap((last) =>
                        last === null ? Effect.void : waiting(null),
                      ),
                    ),
                  ),
                ),
              ),
            )
          })

    const runningAttemptOf = (taskId: string) =>
      queries
        .getTask(taskId)
        .pipe(
          Effect.map((found) =>
            Option.getOrUndefined(found)?.attempts.findLast(
              (attempt) => attempt.status === "running",
            ),
          ),
        )
    const roomWaitOf = (slot: string, statement: string) =>
      runtime.snapshot.pipe(
        Effect.map((hosts) =>
          hosts.some((host) =>
            host.capacity.queued.some(
              (request) =>
                request.taskId === slot && request.priority === "work",
            ),
          )
            ? {
                reason: "room" as const,
                statement,
              }
            : null,
        ),
      )
    const showShareWait = (
      taskId: string,
      place: PlaceRef,
      shown: Ref.Ref<string | null>,
    ) =>
      Effect.gen(function* () {
        const found = yield* queries.getTask(taskId)
        if (Option.isNone(found)) return
        const slot = taskPlaceSlot(taskId, place.placeId)
        const waitSlot = taskPlaceSlot(taskId, place.key)
        const standing = yield* standingPlaceWait({
          spaceId: found.value.spaceRef.spaceId,
          placeId: place.placeId,
          taskId: slot,
        }).pipe(Effect.provide(ambient))
        const waited =
          standing === null
            ? yield* roomWaitOf(
                slot,
                roomWaitStatement(
                  `${place.shown} has no room on this computer`,
                ),
              )
            : { reason: "setup" as const, statement: standing }
        if (waited === null) {
          shareWaits.delete(waitSlot)
          return
        }
        shareWaits.set(waitSlot, waited.statement)
        yield* showWaitStatement(taskId, waited, shown)
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "The Task does not show why its place is not ready yet.",
            { taskId, placeId: place.placeId, cause: Cause.pretty(cause) },
          ),
        ),
      )
    const showWaitStatement = (
      taskId: string,
      waited: { readonly reason: "setup" | "room"; readonly statement: string },
      shown: Ref.Ref<string | null>,
    ) =>
      Effect.gen(function* () {
        const { statement } = waited
        const ours = yield* Ref.get(shown)
        yield* Effect.uninterruptible(
          commands
            .withTaskTransaction(
              taskId,
              Effect.gen(function* () {
                const attempt = yield* runningAttemptOf(taskId)
                if (
                  attempt === undefined ||
                  attempt.waiting?.statement === statement ||
                  (attempt.waiting !== undefined &&
                    attempt.waiting.statement !== ours)
                )
                  return false
                yield* commands.recordAttempt({ ...attempt, waiting: waited })
                return true
              }),
            )
            .pipe(
              Effect.flatMap((wrote) =>
                wrote ? Ref.set(shown, statement) : Effect.void,
              ),
            ),
        )
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "The Task does not show why its place is not ready yet.",
            { taskId, statement: waited.statement, cause: Cause.pretty(cause) },
          ),
        ),
      )
    const clearShareWait = (taskId: string, shown: Ref.Ref<string | null>) =>
      Effect.gen(function* () {
        const statement = yield* Ref.get(shown)
        if (statement === null) return
        yield* commands.withTaskTransaction(
          taskId,
          Effect.gen(function* () {
            const attempt = yield* runningAttemptOf(taskId)
            if (attempt?.waiting?.statement !== statement) return
            const { waiting: _waiting, ...cleared } = attempt
            yield* commands.recordAttempt(cleared)
          }),
        )
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "The Task still shows why its place was not ready.",
            { taskId, cause: Cause.pretty(cause) },
          ),
        ),
      )
    const showingWait = <A, E, R>(
      taskId: string,
      show: (shown: Ref.Ref<string | null>) => Effect.Effect<void>,
      ready: Effect.Effect<A, E, R>,
    ) =>
      Effect.gen(function* () {
        const shown = yield* Ref.make<string | null>(null)
        const watching = yield* Effect.sleep(SHARE_WAIT_SHOWN_AFTER).pipe(
          Effect.andThen(
            show(shown).pipe(
              Effect.repeat(Schedule.spaced(SHARE_WAIT_CHECK_EVERY)),
            ),
          ),
          Effect.forkChild,
        )
        return yield* ready.pipe(
          Effect.ensuring(
            Fiber.interrupt(watching).pipe(
              Effect.andThen(clearShareWait(taskId, shown)),
            ),
          ),
        )
      })
    const showingShareWait = <A, E, R>(
      taskId: string,
      place: PlaceRef,
      ready: Effect.Effect<A, E, R>,
    ) =>
      place.computerId !== localComputer
        ? ready
        : showingWait(
            taskId,
            (shown) => showShareWait(taskId, place, shown),
            ready,
          ).pipe(
            Effect.ensuring(
              Effect.sync(() =>
                shareWaits.delete(taskPlaceSlot(taskId, place.key)),
              ),
            ),
          )
    const showRunnerRoomWait = (
      taskId: string,
      computerName: string,
      shown: Ref.Ref<string | null>,
    ) =>
      roomWaitOf(taskId, roomWaitStatement(`${computerName} has no room`)).pipe(
        Effect.flatMap((waited) =>
          waited === null
            ? clearShareWait(taskId, shown).pipe(
                Effect.andThen(Ref.set(shown, null)),
              )
            : showWaitStatement(taskId, waited, shown),
        ),
      )

    const open = (
      taskId: string,
      place: PlaceRef,
      given: Context.Context<PlaceCopyServices> | undefined,
      hosted?: HostedOpening,
    ): Effect.Effect<PlaceSession, PlaceFailure> =>
      place.vms === true && Option.isSome(database)
        ? openInVm(taskId, place, given, hosted, database.value)
        : openPlaceSession(taskId, place, given, hosted, undefined)

    const openPlaceSession = (
      taskId: string,
      place: PlaceRef,
      given: Context.Context<PlaceCopyServices> | undefined,
      hosted: HostedOpening | undefined,
      vm: string | undefined,
      joinedHost?: PlaceSession,
    ) =>
      Effect.gen(function* () {
        const services =
          given ??
          (hosted === undefined ? servicesByTask.get(taskId) : undefined)
        const slot =
          vm === undefined || joinedHost !== undefined
            ? taskPlaceSlot(taskId, place.key)
            : vmPlaceSlot(vm, place.key, taskId)
        for (const [done, key] of closing)
          if (key === slot) yield* Deferred.await(done)
        const current =
          vm === undefined || joinedHost !== undefined
            ? sessions.get(slot)
            : vmHosts.get(vm)
        if (current !== undefined) {
          if (
            hosted !== undefined ||
            current.hostedFor === null ||
            !(yield* claimedHere(taskId))
          )
            return current
          if (services !== undefined) yield* takeBackHosted(taskId, services)
          yield* closeSession(
            current,
            "its Task thinks on this computer now",
            "kept",
            services === undefined ? "kept" : "dropped",
          )
        }
        const pending = joinedHost === undefined ? opening.get(slot) : undefined
        if (pending !== undefined) return yield* Deferred.await(pending)
        const made = Deferred.makeUnsafe<PlaceSession, PlaceFailure>()
        if (joinedHost === undefined) opening.set(slot, made)
        let openedScope: Scope.Closeable | undefined
        let openedSession: PlaceSession | undefined
        let closeFailedPlace: Effect.Effect<void> = Effect.void
        const body = Effect.gen(function* () {
          for (const held of hosting)
            if (held.slot === slot && !servesLive(held))
              yield* endSession(held, "its Task came back to the place", true)
          const workspaceHost =
            vm === undefined
              ? yield* workspaceHostOf(taskId, place, services, hosted)
              : null
          if (workspaceHost !== null)
            return yield* openGuest({
              taskId,
              slot,
              place,
              host: workspaceHost,
              services,
              hosted,
            })
          if (hosted === undefined) yield* takeUpCarriedCopies(taskId, services)
          yield* setUpFirst(taskId, place)
          const handle = yield* preparation
            .ensurePlace(
              taskId,
              {
                placeId: place.placeId,
                host: { computerId: place.computerId },
                source: "chosen",
              },
              vm,
            )
            .pipe(Effect.mapError((cause) => unreachable(place, cause.message)))
          if (handle === null)
            return yield* unreachable(
              place,
              "it could not be prepared for this Task",
            )
          const prepared = yield* showingShareWait(
            taskId,
            place,
            handle.ready.pipe(
              Effect.mapError((cause) => unreachable(place, cause.message)),
            ),
          )
          const scope = yield* Scope.make()
          openedScope = scope
          const runningNow = yield* prepared.execution
          const running =
            joinedHost !== undefined && prepared.openPlace !== undefined
              ? null
              : runningNow
          const onDisk =
            hosted !== undefined ||
            running !== null ||
            prepared.openPlace === undefined ||
            services === undefined ||
            copyServicesOf(services) === null
              ? []
              : yield* taskPlaceDiskCopies({
                  taskId,
                  place: prepared.binding,
                  checkedOut: "when_asked",
                }).pipe(
                  Effect.provide(services),
                  Effect.mapError((cause) =>
                    unreachable(
                      place,
                      `this Task's copy could not be opened there: ${reasonOf(cause)}`,
                    ),
                  ),
                  Effect.onError(() => Scope.close(scope, Exit.void)),
                )
          const shared =
            hosted === undefined || hosted.copies.length === 0
              ? undefined
              : yield* parentCopiesHere(taskId, place.key, hosted.copies)
          const hostSurface =
            shared?.held.surface ??
            (hosted === undefined ||
            hosted.copies.length === 0 ||
            running !== null ||
            prepared.openPlace === undefined ||
            hosted.content === null
              ? null
              : makeHostPlaceCopies({
                  folder: `${prepared.workspace.primaryDir}-copies`,
                  content: hosted.content,
                }))
          const hostLaidOut =
            hosted !== undefined &&
            prepared.native === undefined &&
            running === null &&
            prepared.openPlace !== undefined
          if (hostLaidOut && shared === undefined)
            yield* recordHostedFolder(
              taskId,
              prepared.workspace.primaryDir,
            ).pipe(
              Effect.andThen(placeTaskFolder(prepared.workspace.primaryDir)),
              Effect.provide(captureServices),
              Effect.mapError((cause) =>
                unreachable(
                  place,
                  `its Task folder could not be made there: ${reasonOf(cause)}`,
                ),
              ),
              Effect.onError(() => Scope.close(scope, Exit.void)),
            )
          const hostCopies =
            shared?.held.copies ??
            (hosted === undefined || hostSurface === null
              ? null
              : yield* hostedCopiesOf(
                  hosted,
                  hostSurface,
                  place,
                  prepared.workspace.primaryDir,
                ).pipe(Effect.onError(() => Scope.close(scope, Exit.void))))
          const ownFolder =
            onDisk.length > 0 ||
            hosted !== undefined ||
            prepared.openPlace === undefined ||
            copyServicesOf(services) === null
              ? undefined
              : yield* ownTaskFolderOf(taskId)
          const diskHolderTaskId =
            onDisk[0]?.holderTaskId ?? ownFolder?.holderTaskId
          const holder =
            diskHolderTaskId === undefined
              ? undefined
              : yield* (
                  copyServicesOf(services)
                    ?.folders.taskFolder(diskHolderTaskId)
                    .pipe(Effect.option, Effect.map(Option.getOrUndefined)) ??
                    Effect.succeed(undefined)
                )
          const holderFolder = holder?.folder
          const inHolderFolder = (relative: string) =>
            holder === undefined
              ? Effect.succeed(undefined)
              : realFolderInTaskFolder({
                  taskFolder: holder.folder,
                  privateFolder: holder.privateFolder,
                  relative,
                }).pipe(
                  Effect.provide(captureServices),
                  Effect.map((made): string | undefined => made),
                  Effect.orElseSucceed(() => undefined),
                )
          const temporaryFolder = yield* inHolderFolder(TASK_TEMPORARY)
          const temporaryRoot =
            prepared.native === undefined
              ? yield* shortTemporaryRoot.pipe(Effect.provide(captureServices))
              : undefined
          const shortTemporary =
            temporaryRoot !== undefined && temporaryFolder !== undefined
              ? yield* shortTemporaryLink({
                  target: temporaryFolder,
                  taskId,
                  placeId: place.placeId,
                }).pipe(Effect.provide(captureServices))
              : undefined
          const editsOnDisk = onDisk.some(
            (copy) => copy.access === "read_write" && copy.writable !== null,
          )
          if (runningNow === null && prepared.openPlace !== undefined)
            closeFailedPlace = handle.close.pipe(Effect.ignore)
          const opened =
            running !== null || prepared.openPlace === undefined
              ? null
              : yield* prepared
                  .openPlace({
                    taskId,
                    key: slot,
                    readPaths: [
                      ...(holderFolder === undefined ? [] : [holderFolder]),
                      ...(temporaryRoot === undefined ? [] : [temporaryRoot]),
                      ...(shared === undefined ? [] : [shared.folder]),
                      ...onDisk.flatMap((copy) =>
                        copy.access === "read_only" && copy.folder !== null
                          ? [copy.folder]
                          : [],
                      ),
                      ...(hostCopies ?? [])
                        .filter((copy) => copy.access === "read_only")
                        .map((copy) => copy.root),
                    ],
                    writePaths: [
                      ...(holderFolder !== undefined &&
                      (editsOnDisk || ownFolder?.writes === true)
                        ? [holderFolder]
                        : temporaryFolder === undefined
                          ? []
                          : [temporaryFolder]),
                      ...(shared === undefined ? [] : [shared.folder]),
                      ...(hostCopies ?? [])
                        .filter((copy) => copy.access === "read_write")
                        .map((copy) => copy.root),
                    ],
                    ...(holderFolder === undefined
                      ? {}
                      : { taskFolder: holderFolder }),
                  })
                  .pipe(
                    Scope.provide(scope),
                    Effect.mapError((cause) =>
                      unreachable(place, cause.message),
                    ),
                    Effect.onError(() => Scope.close(scope, Exit.void)),
                  )
          const ownShell = opened?.ownShell === true
          const shellPersonHome = ownShell ? personHome() : undefined
          const homeOnDisk =
            shellPersonHome !== undefined ||
            (!ownShell && ownFolder === undefined) ||
            temporaryFolder === undefined
              ? undefined
              : yield* inHolderFolder(TASK_HOME)
          const taskCaches =
            !ownShell || Option.isNone(hostFiles) || Option.isNone(hostPath)
              ? null
              : Option.getOrNull(
                  yield* taskCachesFolder(prepared.spaceId).pipe(
                    Effect.provideService(
                      FileSystem.FileSystem,
                      hostFiles.value,
                    ),
                    Effect.provideService(Path.Path, hostPath.value),
                  ),
                )
          const execution = running ?? opened?.execution ?? runningNow ?? null
          if (execution === null)
            return yield* unreachable(place, "it has no running instance")
          const physical = execution.physical
          if (physical.startProcess === undefined)
            return yield* new PlaceFailure({
              code: "refused",
              message: `${place.name} cannot run this Task's calls from outside its runner, so nothing ran.`,
            })
          const startFolder = guestFolderOf(
            physical,
            prepared.workspace.primaryDir,
          )
          const vmHosted =
            hosted === undefined ||
            hostCopies !== null ||
            hosted.copies.length === 0
              ? null
              : physical.placeCopies === undefined
                ? yield* new PlaceFailure({
                    code: "refused",
                    message: `${place.name} cannot hold a copy of this Task's files for a Task on another computer, so nothing ran.`,
                  })
                : {
                    surface: physical.placeCopies,
                    copies: yield* hostedCopiesOf(
                      hosted,
                      physical.placeCopies,
                      place,
                      startFolder,
                    ).pipe(Effect.onError(() => Scope.close(scope, Exit.void))),
                  }
          const holds =
            hosted !== undefined ||
            physical.placeCopies === undefined ||
            copyServicesOf(services) === null
              ? undefined
              : yield* placeHoldsAt(
                  yield* holderTaskIdOf(taskId),
                  placeMark(place),
                  services,
                )
          const copied =
            hostCopies !== null && hostSurface !== null
              ? {
                  copies: hostCopies,
                  held: {
                    copies: hostCopies,
                    surface: hostSurface,
                    listing: () => undefined,
                    token: null,
                  } satisfies TaskPlaceCopies,
                }
              : vmHosted !== null
                ? {
                    copies: vmHosted.copies,
                    held: {
                      copies: vmHosted.copies,
                      surface: vmHosted.surface,
                      listing: () => undefined,
                      token: null,
                    } satisfies TaskPlaceCopies,
                  }
                : physical.placeCopies === undefined ||
                    services === undefined ||
                    holds === undefined
                  ? null
                  : yield* openCopies({
                      taskId,
                      slot,
                      place,
                      folder: startFolder,
                      binding: prepared.binding,
                      holds,
                      surface: physical.placeCopies,
                      services,
                    })
          const startsInHolderFolder =
            copied === null &&
            (ownFolder !== undefined || (opened !== null && onDisk.length > 0))
          const folderPath =
            (startsInHolderFolder ? holderFolder : undefined) ??
            shared?.folder ??
            startFolder
          const host = prepared.native === undefined
          const laidOut =
            shared?.laidOut ??
            (folderPath === startFolder &&
              (hosted === undefined
                ? onDisk.length === 0 &&
                  physical.placeCopies?.laysOutIn?.(startFolder) === true
                : hostLaidOut ||
                  physical.placeCopies?.laysOutIn?.(startFolder) === true))
          const laidOutTemporary = laidOut
            ? `${folderPath}/${TASK_TEMPORARY}`
            : undefined
          const laidOutEnvironment = temporaryEnvironment(laidOutTemporary)
          const hostTemporary = laidOutTemporary ?? temporaryFolder
          const homeLaidOut =
            ownShell && laidOut && shellPersonHome === undefined
          const taskHome =
            shellPersonHome ??
            homeOnDisk ??
            (homeLaidOut ? `${folderPath}/${TASK_HOME}` : undefined)
          const egress =
            prepared.openPlaceEgress === undefined
              ? undefined
              : yield* prepared.openPlaceEgress({ taskId, key: slot }).pipe(
                  Scope.provide(scope),
                  Effect.mapError((cause) =>
                    unreachable(
                      place,
                      `its web access could not be opened for this Task: ${cause.message}`,
                    ),
                  ),
                  Effect.onError(() => Scope.close(scope, Exit.void)),
                )
          const sessionTaskPort =
            validHttpPort(
              host
                ? opened?.environment?.[TASK_HTTP_PORT_ENVIRONMENT]
                : egress?.environment?.[TASK_HTTP_PORT_ENVIRONMENT],
            ) !== undefined
              ? undefined
              : yield* reserveTaskHttpPort().pipe(
                  Effect.orElseSucceed(() => undefined),
                )
          if (sessionTaskPort !== undefined)
            yield* Scope.addFinalizer(scope, sessionTaskPort.release)
          const approved = yield* OfflinePlace
          const session: PlaceSession = {
            slot,
            taskId,
            spaceId: prepared.spaceId,
            offlineBirthValid:
              approved?.fresh &&
              approved.taskId === taskId &&
              approved.placeId === place.placeId &&
              approved.spaceId === prepared.spaceId &&
              approved.fromComputer === hosted?.fromComputer &&
              approved.personId === hosted.personId
                ? approved.valid
                : undefined,
            services,
            place,
            physical,
            folder: folderPath,
            taskFolder: holderFolder,
            messageFiles:
              diskHolderTaskId === undefined ||
              holder === undefined ||
              copied !== null
                ? undefined
                : { holderTaskId: diskHolderTaskId },
            files: execution.worker.placeFile,
            checkoutReady: Deferred.await(made).pipe(Effect.asVoid),
            filesReady: false,
            copied: copied?.held ?? null,
            hostedFor: hosted?.fromComputer ?? null,
            hostedPersonId: hosted?.personId ?? null,
            hostedContent: hosted?.content ?? null,
            onDisk: null,
            environment: host
              ? withProcessTools(
                  physical.processTools,
                  withPlaceApiClient({
                    PATH:
                      execution.commandPath ??
                      process.env.PATH ??
                      "/usr/bin:/bin:/usr/sbin:/sbin",
                    HOME: folderPath,
                    LANG: "C.UTF-8",
                    ...opened?.environment,
                    ...temporaryEnvironment(hostTemporary),
                    ...ownShellEnvironment(taskHome, taskCaches),
                    ...commitEnvironment(
                      holderFolder ?? folderPath,
                      taskHome ?? opened?.environment?.HOME ?? folderPath,
                    ),
                    [TASK_FOLDER_ENVIRONMENT]: holderFolder ?? folderPath,
                    ...(sessionTaskPort === undefined
                      ? {}
                      : {
                          [TASK_HTTP_PORT_ENVIRONMENT]: String(
                            sessionTaskPort.port,
                          ),
                        }),
                  }),
                )
              : {
                  ...egress?.environment,
                  ...laidOutEnvironment,
                  ...commitEnvironment(folderPath, undefined),
                  [TASK_FOLDER_ENVIRONMENT]: folderPath,
                  ...(sessionTaskPort === undefined
                    ? {}
                    : {
                        [TASK_HTTP_PORT_ENVIRONMENT]: String(
                          sessionTaskPort.port,
                        ),
                      }),
                },
            egressAuthority: host ? opened?.egressAuthority : egress?.authority,
            confined: host,
            packs: {
              host,
              packs: prepared.packs,
              binding: prepared.binding,
              copyRoots:
                prepared.profile.runtimePackGuestCopyRoots ??
                RUNTIME_PACK_GUEST_COPY_ROOTS,
              located: new Map(),
            },
            scope,
            processes: new Map(),
            ended: new Map(),
            startedAt: yield* Clock.currentTimeMillis,
            tell: hosted?.tell,
            cwd: folderPath,
            realFolders: new Set(),
            laidOut,
            lastCallAt: yield* Clock.currentTimeMillis,
            lastChangeAt: 0,
            inFlight: 0,
            leaving: false,
            outputReads: 0,
            processCount: 0,
            watches: 0,
            watching: new Set(),
            watchedJobs: new Map(),
            keptJobs: new Map(),
            host: joinedHost ?? null,
            ownFiles: joinedHost !== undefined,
            guests: new Set(),
            openEgress: host ? opened?.openEgress : prepared.openPlaceEgress,
            ports: new Map(),
            ...(vm === undefined ? {} : { vm, vmFolder: startFolder }),
          }
          if (host && laidOutTemporary === undefined)
            yield* useShortTemporary(session, shortTemporary)
          if (!(yield* folderMade(session)))
            yield* script(
              session,
              laidOut ? PLACE_TASK_FOLDER_MADE : 'mkdir -p -- "$1"',
              laidOut
                ? laidOutEntries(folderPath, copied !== null)
                : [folderPath],
              undefined,
              "/",
            ).pipe(
              Effect.mapError((cause) => unreachable(place, cause.message)),
            )
          else if (laidOut)
            yield* realFolderInTaskFolder({
              taskFolder: folderPath,
              privateFolder: `${prepared.workspace.primaryDir}-copies`,
              relative: homeLaidOut ? TASK_HOME : TASK_TEMPORARY,
            }).pipe(
              Effect.provide(captureServices),
              Effect.mapError((cause) =>
                unreachable(
                  place,
                  `its temporary folder could not be made there: ${reasonOf(cause)}`,
                ),
              ),
            )
          const sandboxHome = session.environment.HOME
          if (
            process.platform === "darwin" &&
            host &&
            !ownShell &&
            shellPersonHome === undefined &&
            sandboxHome !== undefined &&
            sandboxHome !== folderPath &&
            physical.processTools !== undefined &&
            Option.isSome(hostFiles) &&
            Option.isSome(hostPath)
          ) {
            const fs = hostFiles.value
            const paths = hostPath.value
            yield* fs
              .makeDirectory(sandboxHome, { recursive: true })
              .pipe(Effect.ignore)
            yield* Effect.forEach(BASH_PROCESS_TOOLS_PROFILES, (file) => {
              const target = paths.join(sandboxHome, file)
              return fs.exists(target).pipe(
                Effect.flatMap((present) =>
                  present
                    ? Effect.void
                    : fs.writeFileString(target, BASH_PROCESS_TOOLS_PROFILE),
                ),
                Effect.ignore,
              )
            })
          }
          if (laidOutTemporary !== undefined)
            yield* useShortTemporary(
              session,
              host
                ? temporaryRoot === undefined
                  ? undefined
                  : yield* shortTemporaryLink({
                      target: laidOutTemporary,
                      taskId,
                      placeId: place.placeId,
                    }).pipe(Effect.provide(captureServices))
                : yield* linkInPlace(session, laidOutTemporary),
            )
          yield* checkoutRecorded(session).pipe(
            Effect.mapError((cause) => unreachable(place, cause.message)),
          )
          yield* sealReadOnlyCopies(session)
          openedSession = session
          if (vm === undefined || joinedHost !== undefined)
            sessions.set(slot, session)
          else vmHosts.set(vm, session)
          yield* openedForWork(session)
          if (joinedHost !== undefined) {
            joinedHost.guests.add(session)
            yield* Scope.addFinalizer(
              scope,
              Effect.sync(() => {
                joinedHost.guests.delete(session)
              }),
            )
          }
          if (prepared.leaving !== undefined)
            yield* prepared.leaving.pipe(
              Effect.andThen(
                Effect.sync(() => {
                  session.leaving = true
                }),
              ),
              Effect.forkIn(session.scope),
            )
          yield* handle.closed.pipe(
            Effect.exit,
            Effect.andThen(
              closeSession(session, "its place closed").pipe(
                Effect.forkIn(ownerScope),
              ),
            ),
            Effect.forkIn(session.scope),
          )
          yield* forgetCloseTold(taskId, place)
          yield* openWaitingPorts(session)
          yield* knowRealFolder(session)
          yield* execution.worker
            .placeFile({ kind: "file.stat", path: folderPath })
            .pipe(
              Effect.andThen(
                Effect.sync(() => {
                  session.filesReady = true
                }),
              ),
              Effect.ignore,
              Effect.forkIn(scope),
            )
          const holderTaskId = onDisk.find(
            (copy) => copy.access === "read_write",
          )?.holderTaskId
          const onDiskServices = copyServicesOf(services)
          if (holderTaskId !== undefined && onDiskServices !== null)
            yield* onDiskServices.folders
              .holdTaskCopies(holderTaskId)
              .pipe(Scope.provide(scope))
          if (
            opened !== null &&
            holderTaskId !== undefined &&
            onDiskServices !== null &&
            Option.isSome(copies)
          )
            session.onDisk = yield* copies.value.open({
              taskId,
              holderTaskId,
              placeId: place.key,
              kind: "same_disk",
              copies: [],
              listing: () => undefined,
              rescan: taskCopyRescan({
                holderTaskId,
                folders: onDiskServices.folders,
              }),
            })
          if (session.onDisk !== null && holderTaskId !== undefined) {
            yield* holdSameDisk(session, holderTaskId, scope)
            if (
              onDiskServices !== null &&
              (yield* checkedOut(onDiskServices.folders, {
                holderTaskId,
                folderId:
                  onDisk.find((copy) => copy.access === "read_write")
                    ?.folderId ?? "",
              }))
            )
              yield* markCheckedOut(
                holderTaskId,
                placeMark(place),
                services,
              ).pipe(
                Effect.andThen(
                  ownFilesIntoTaskFolder(taskId, holderTaskId, services),
                ),
              )
          }
          if (session.copied !== null && hosted === undefined) {
            yield* registerCopies(session, commandsIn(session)).pipe(
              Effect.catch((cause) =>
                Effect.logWarning(
                  "A place's copy of the Task's folder could not be joined to the Task's copy, so it neither pulls nor syncs.",
                  { taskId, placeId: place.placeId, cause },
                ),
              ),
            )
            yield* ownFilesWhenReopened(taskId, place.key, folderPath)
            yield* commitSettingsWhenReopened(session)
          }
          if (
            session.onDisk !== null ||
            (session.copied === null && hosted === undefined)
          )
            yield* commitSettingsWhenReopened(session).pipe(
              Effect.forkIn(session.scope),
            )
          yield* Effect.logInfo("A Task's place session opened.", {
            taskId,
            placeId: place.placeId,
            folder: folderPath,
            ...(hosted === undefined
              ? {}
              : { forComputer: hosted.fromComputer }),
          })
          return session
        })
        const started = yield* Effect.uninterruptibleMask((restore) =>
          restore(body).pipe(
            Effect.exit,
            Effect.tap((exit) =>
              Effect.gen(function* () {
                if (Exit.isFailure(exit)) {
                  if (openedSession !== undefined) {
                    if (vm === undefined || joinedHost !== undefined) {
                      if (sessions.get(slot) === openedSession)
                        sessions.delete(slot)
                    } else if (vmHosts.get(vm) === openedSession) {
                      vmHosts.delete(vm)
                    }
                  }
                  if (openedScope !== undefined)
                    yield* Scope.close(openedScope, Exit.void)
                  yield* closeFailedPlace
                }
                if (joinedHost === undefined && opening.get(slot) === made)
                  opening.delete(slot)
                yield* Deferred.done(
                  made,
                  Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
                    ? Exit.fail(
                        unreachable(
                          place,
                          "the call that was opening it for this Task was stopped first; call it again",
                        ),
                      )
                    : exit,
                )
              }),
            ),
          ),
        )
        return yield* started
      })
    openHolder = (holderTaskId, place, services) =>
      open(holderTaskId, place, services)

    const checkouts = new Map<string, CheckedOutPlaces>()
    const checkoutsFile = (
      holderTaskId: string,
      services: Context.Context<PlaceCopyServices> | undefined,
    ) =>
      Effect.gen(function* () {
        const held = copyServicesOf(services)
        if (held === null) return null
        const folderPath = yield* held.folders
          .taskFolder(holderTaskId)
          .pipe(Effect.option)
        return Option.isNone(folderPath)
          ? null
          : `${folderPath.value.privateFolder}/${CHECKOUTS_FILE}`
      })
    const checkoutsOf = (
      holderTaskId: string,
      services: Context.Context<PlaceCopyServices> | undefined,
    ) =>
      Effect.gen(function* () {
        const known = checkouts.get(holderTaskId)
        if (known !== undefined) return known
        const file = yield* checkoutsFile(holderTaskId, services)
        const read =
          file === null
            ? yield* readCheckedOutMarks(holderTaskId).pipe(
                Effect.orElseSucceed(() =>
                  Option.none<ReadonlyArray<string>>(),
                ),
              )
            : Option.isNone(hostFiles)
              ? Option.none<ReadonlyArray<string>>()
              : yield* hostFiles.value
                  .readFileString(file)
                  .pipe(
                    Effect.flatMap(
                      Schema.decodeUnknownEffect(CheckoutMarksSchema),
                    ),
                    Effect.option,
                  )
        const held = checkedOutPlacesOf(Option.getOrElse(read, () => []))
        if (file !== null) checkouts.set(holderTaskId, held)
        return held
      })
    const placeMark = (place: Pick<PlaceRef, "placeId" | "computerId">) =>
      `${place.placeId}@${place.computerId}`
    const checkedOutPlaces = (taskId: string) =>
      Effect.gen(function* () {
        yield* takeUpCarriedCheckouts(taskId, servicesByTask.get(taskId))
        const held = yield* checkoutsOf(
          yield* holderTaskIdOf(taskId),
          servicesByTask.get(taskId),
        )
        const carried = yield* readCarriedCheckouts(taskId).pipe(
          Effect.orElseSucceed((): ReadonlyArray<string> => []),
        )
        return [...new Set([...checkoutMarksOf(held), ...carried])]
      })
    const checkedOutAt = (
      holderTaskId: string,
      key: string,
      services: Context.Context<PlaceCopyServices> | undefined,
    ) =>
      checkoutsOf(holderTaskId, services).pipe(
        Effect.map((held) => held.has(key)),
      )
    const placeHoldsAt = (
      holderTaskId: string,
      key: string,
      services: Context.Context<PlaceCopyServices> | undefined,
    ) =>
      checkoutsOf(holderTaskId, services).pipe(
        Effect.map((held) => held.get(key)),
      )
    const ownTaskFolderOf = (taskId: string) =>
      queries.getTask(taskId).pipe(
        Effect.map((found) =>
          Option.isSome(found)
            ? {
                holderTaskId: found.value.place?.parentWorkspace ?? taskId,
                writes: found.value.place?.readOnly !== true,
              }
            : undefined,
        ),
        Effect.orElseSucceed(() => undefined),
      )
    const holderTaskIdOf = (taskId: string) =>
      queries.getTask(taskId).pipe(
        Effect.map((found) =>
          Option.isSome(found)
            ? (found.value.place?.parentWorkspace ?? taskId)
            : taskId,
        ),
        Effect.orElseSucceed(() => taskId),
      )
    const checkedOutBeforeFiles = (
      taskId: string,
      place: Pick<PlaceRef, "placeId" | "computerId">,
      services: Context.Context<PlaceCopyServices> | undefined,
    ) =>
      Effect.gen(function* () {
        const checkedOut = yield* checkedOutAt(
          yield* holderTaskIdOf(taskId),
          placeMark(place),
          services,
        )
        if (!checkedOut)
          yield* new PlaceFailure({
            code: "refused",
            message: PLACE_FILES_AWAIT_CHECKOUT,
          })
      })

    const checkoutRemovals = (session: PlaceSession) => [
      ...(session.copied?.copies ?? []).map((copy) => copy.root),
      ...(session.laidOut
        ? [
            `${session.folder}/${TASK_OUTER}`,
            `${session.folder}/${TASK_TEMPORARY}`,
          ]
        : []),
    ]

    const hostedPlaces = Option.isNone(hostPath)
      ? null
      : hostPath.value.join(
          outerRuntimeRoots(hostPath.value).workspacesRoot,
          "task-places",
        )
    const hostedRootOf = (folder: string) =>
      hostedPlaces === null || Option.isNone(hostPath)
        ? undefined
        : hostedFolderRoot(hostPath.value, hostedPlaces, folder)
    const hostedRemoval = (session: PlaceSession) =>
      session.hostedFor === null || !session.confined || !session.laidOut
        ? undefined
        : hostedRootOf(session.folder)
    const recordedRemovals = (session: PlaceSession) => {
      const hosted = hostedRemoval(session)
      return hosted === undefined ? checkoutRemovals(session) : [hosted]
    }

    const checkoutRecorded = (session: PlaceSession) =>
      Effect.gen(function* () {
        const root = session.copied?.copies.find((copy) => copy.primary)?.root
        if (root === undefined || root === session.folder) return
        if (!insideFolder(session.folder, root))
          yield* new PlaceFailure({
            code: "failed",
            message: `this Task's files could not be put at ${session.folder} there: its copy was made at ${root}, outside it`,
          })
        if (session.confined)
          yield* recordCheckout({
            holderTaskId: yield* holderTaskIdOf(session.taskId),
            folder: session.folder,
            roots: recordedRemovals(session),
          })
      })

    const checkoutRecords = Option.isNone(hostPath)
      ? null
      : hostPath.value.join(
          outerRuntimeRoots(hostPath.value).dataRoot,
          "place-checkouts",
        )
    const recordFile = (folderPath: string) =>
      Effect.gen(function* () {
        const crypto = yield* Crypto.Crypto
        const named = Hex.encode(
          yield* crypto.digest("SHA-256", new TextEncoder().encode(folderPath)),
        ).slice(0, 32)
        return `${checkoutRecords}/${named}.json`
      }).pipe(Effect.provide(platformLayer))
    const recordCheckout = (record: CheckoutRecord) =>
      checkoutRecords === null || Option.isNone(hostFiles)
        ? Effect.void
        : Effect.gen(function* () {
            yield* hostFiles.value.makeDirectory(checkoutRecords, {
              recursive: true,
            })
            yield* hostFiles.value.writeFileString(
              yield* recordFile(record.folder),
              JSON.stringify(record),
            )
          }).pipe(Effect.ignore)

    const recordHostedFolder = (taskId: string, folder: string) =>
      Effect.gen(function* () {
        const root = hostedRootOf(folder)
        if (root === undefined) return
        yield* recordCheckout({
          holderTaskId: yield* holderTaskIdOf(taskId),
          folder,
          roots: [root],
        })
      })
    const recordHostedFoldersHeld =
      hostedPlaces === null ||
      Option.isNone(database) ||
      Option.isNone(hostFiles)
        ? Effect.void
        : Effect.gen(function* () {
            for (const held of yield* hostedFoldersHeld({
              database: database.value,
              queries,
              localComputer,
              placesRoot: hostedPlaces,
            }))
              if (
                !(yield* hostFiles.value.exists(yield* recordFile(held.folder)))
              )
                yield* recordHostedFolder(held.taskId, held.folder)
          }).pipe(
            Effect.provide(captureServices),
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "The folders Tasks of other computers used on this computer could not be looked for; the next start looks again.",
                { cause },
              ),
            ),
          )
    const folderInUse = (record: CheckoutRecord) =>
      [...sessions.values(), ...hosting].some(
        (session) => session.folder === record.folder,
      ) ||
      [...opening.keys()].some(
        (slot) => taskOfPlaceSlot(slot)?.taskId === record.holderTaskId,
      )
    const unremoved = new Set<string>()
    const removedWhole = (record: CheckoutRecord) =>
      record.roots.some((root) => insideFolder(root, record.folder))

    const removalScript = [
      'folder="$1"; shift',
      `if [ -f "$folder${CHECKOUT_LINKS_SUFFIX}" ]; then`,
      '  while IFS= read -r linked; do [ -L "$linked" ] && rm -f -- "$linked"; done < "$folder' +
        CHECKOUT_LINKS_SUFFIX +
        '"',
      `  rm -f -- "$folder${CHECKOUT_LINKS_SUFFIX}"`,
      "fi",
      'for root in "$@"; do rm -rf -- "$root" 2>/dev/null || { find "$root" -type d ! -perm -200 -exec chmod u+w {} + 2>/dev/null; rm -rf -- "$root"; }; done',
      "exit 0",
    ].join("\n")

    const removedOnHost = (
      files: FileSystem.FileSystem,
      paths: Path.Path,
      folder: string,
      roots: ReadonlyArray<string>,
    ) =>
      Effect.gen(function* () {
        const links = yield* files
          .readFileString(`${folder}${CHECKOUT_LINKS_SUFFIX}`)
          .pipe(Effect.orElseSucceed(() => ""))
        for (const linked of links.split("\n").filter(Boolean)) {
          const target = yield* files.readLink(linked).pipe(Effect.option)
          if (Option.isSome(target) && target.value === folder)
            yield* files.remove(linked).pipe(Effect.ignore)
        }
        yield* files
          .remove(`${folder}${CHECKOUT_LINKS_SUFFIX}`, { force: true })
          .pipe(Effect.ignore)
        for (const root of roots)
          yield* removeSealedTree(root).pipe(
            Effect.provideService(FileSystem.FileSystem, files),
            Effect.provideService(Path.Path, paths),
            Effect.ignore,
          )
      })

    const removeCheckoutWhenEnded = (session: PlaceSession) =>
      Effect.gen(function* () {
        const sharedHere = new Set(
          [...(yield* serversOf), ...retiringServers]
            .filter(
              (server) =>
                server.owner === session &&
                server.shared &&
                server.client.alive(),
            )
            .map((server) => server.processId),
        )
        for (const placed of session.processes.values())
          if (!sharedHere.has(placed.processId)) yield* drop(session, placed)
        yield* removeCheckout(session)
      })

    const removeCheckout = (session: PlaceSession) =>
      Effect.gen(function* () {
        const roots = checkoutRemovals(session)
        if (roots.length === 0) return
        yield* syncsSettled(session.taskId)
        if (
          session.confined &&
          Option.isSome(hostFiles) &&
          Option.isSome(hostPath)
        )
          yield* removedOnHost(
            hostFiles.value,
            hostPath.value,
            session.folder,
            roots,
          )
        else
          yield* script(
            session,
            removalScript,
            [session.folder, ...roots],
            undefined,
            "/",
          )
        if (
          session.confined &&
          hostedRemoval(session) === undefined &&
          checkoutRecords !== null &&
          Option.isSome(hostFiles)
        )
          yield* hostFiles.value
            .remove(yield* recordFile(session.folder), { force: true })
            .pipe(Effect.ignore)
        yield* Effect.logInfo(
          "A Task's checkout in a place was removed: its work there has ended.",
          {
            taskId: session.taskId,
            placeId: session.place.placeId,
            folder: session.folder,
          },
        )
      }).pipe(Effect.ignore)

    const workspaceEnded = (taskId: string) =>
      holderTaskIdOf(taskId).pipe(
        Effect.flatMap((holderTaskId) =>
          workspaceHasEnded({ tasks: queries, database, holderTaskId }),
        ),
      )

    const sweepCheckoutRecords =
      checkoutRecords === null ||
      Option.isNone(hostFiles) ||
      Option.isNone(hostPath)
        ? Effect.void
        : Effect.gen(function* () {
            const files = hostFiles.value
            const names = yield* files
              .readDirectory(checkoutRecords)
              .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
            for (const name of names) {
              const file = `${checkoutRecords}/${name}`
              const record = yield* files
                .readFileString(file)
                .pipe(
                  Effect.flatMap(
                    Schema.decodeUnknownEffect(CheckoutRecordSchema),
                  ),
                  Effect.option,
                )
              if (Option.isNone(record)) continue
              if (
                !(yield* workspaceHasEnded({
                  tasks: queries,
                  database,
                  holderTaskId: record.value.holderTaskId,
                }))
              )
                continue
              const whole = removedWhole(record.value)
              if (whole && folderInUse(record.value)) continue
              yield* removedOnHost(
                files,
                hostPath.value,
                record.value.folder,
                record.value.roots,
              )
              if (whole && (yield* files.exists(record.value.folder))) {
                if (!unremoved.has(record.value.folder))
                  yield* Effect.logWarning(
                    "A folder a Task that has ended used on this computer could not be removed whole; Outer tries again while it runs and at its next start.",
                    {
                      holderTaskId: record.value.holderTaskId,
                      folder: record.value.folder,
                    },
                  )
                unremoved.add(record.value.folder)
                continue
              }
              unremoved.delete(record.value.folder)
              yield* files.remove(file, { force: true }).pipe(Effect.ignore)
              yield* Effect.logInfo(
                "A checkout left on this computer by a Task that has ended was removed.",
                {
                  holderTaskId: record.value.holderTaskId,
                  folder: record.value.folder,
                },
              )
            }
          }).pipe(Effect.ignore)

    const folderMade = (session: PlaceSession) =>
      !session.confined || Option.isNone(hostFiles)
        ? Effect.succeed(false)
        : hostFiles.value
            .makeDirectory(session.folder, { recursive: true })
            .pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            )

    const realHostPath = (path: string) =>
      Effect.gen(function* () {
        if (Option.isNone(hostFiles)) return undefined
        let existing = path
        while (existing !== "/") {
          const real = yield* hostFiles.value
            .realPath(existing)
            .pipe(Effect.option)
          if (Option.isSome(real))
            return `${real.value}${path.slice(existing.length)}`
          existing = existing.slice(0, existing.lastIndexOf("/")) || "/"
        }
        return path
      })

    const beyondReach = (
      session: PlaceSession,
      judged: {
        readonly permission: string
        readonly patterns: ReadonlyArray<string>
      },
    ) =>
      Effect.gen(function* () {
        const reach = session.physical.reach
        const reading = judged.permission === "read"
        if (reach === undefined || (!reading && judged.permission !== "edit"))
          return null
        const roots = reading ? reach.reads : reach.writes
        for (const given of judged.patterns) {
          const path = resolvedIn(session.cwd, given)
          if (inOwnFolder(session, path) || withinReach(roots, path, reading))
            continue
          const real = yield* realHostPath(path)
          if (real === undefined || withinReach(roots, real, reading)) continue
          return beyondReachSentence({
            place: session.place.name,
            widerPlace:
              reach.widerPlaceId === undefined
                ? undefined
                : nameOnSameComputer(session.place, reach.widerPlaceId),
            path,
            reading,
          })
        }
        return null
      })

    const knowRealFolder = (session: PlaceSession) =>
      !session.confined || Option.isNone(hostFiles)
        ? Effect.void
        : hostFiles.value.realPath(session.folder).pipe(
            Effect.map((real) => {
              if (real !== session.folder) session.realFolders.add(real)
            }),
            Effect.ignore,
          )

    const keptFolder = (
      session: PlaceSession | RemoteSession,
      physical: string,
    ) =>
      Effect.gen(function* () {
        if (
          !("confined" in session) ||
          !session.confined ||
          Option.isNone(hostFiles)
        )
          return physical
        const root = yield* hostFiles.value
          .realPath(session.folder)
          .pipe(Effect.orElseSucceed(() => session.folder))
        return root === session.folder || !insideFolder(root, physical)
          ? physical === root
            ? session.folder
            : physical
          : `${session.folder}${physical.slice(root.length)}`
      })

    const programAttemptOf = (
      session: PlaceSession | RemoteSession,
      attemptId: string | undefined,
    ) =>
      Effect.gen(function* () {
        if (attemptId === undefined) return undefined
        if (session.runsProgram === undefined) {
          const read = yield* queries
            .getTask(session.taskId)
            .pipe(Effect.option)
          if (Option.isNone(read)) return undefined
          session.runsProgram = Option.exists(
            read.value,
            (task) => task.executor?.kind === "program",
          )
        }
        return session.runsProgram ? attemptId : undefined
      })

    const attemptStartsAtFolder = (
      session: PlaceSession,
      attemptId: string,
    ) => {
      if (session.cwdAttemptId === attemptId) return
      session.cwdAttemptId = attemptId
      session.cwd = session.folder
    }

    const editTaskCopy = (input: {
      readonly services: Context.Context<PlaceCopyServices> | undefined
      readonly attemptId: string | undefined
      readonly taskId: string
      readonly place: PlaceRef
      readonly holderTaskId: string
      readonly folderId: string
      readonly path: string
      readonly content: Uint8Array | null
      readonly mode: number | undefined
      readonly held: Map<string, HeldCopyEntry> | undefined
      readonly into?: (changes: {
        readonly entries: ReadonlyArray<HeldCopyEntry>
        readonly removed: ReadonlyArray<string>
      }) => Effect.Effect<void, PlaceFailure>
    }) =>
      Effect.gen(function* () {
        const services = copyServicesOf(input.services)
        if (Option.isNone(copies) || services === null)
          return yield* new PlaceFailure({
            code: "refused",
            message: `This Gateway keeps no Task copy to write ${input.path} into, so nothing was written.`,
          })
        const folders = services.folders
        const stored =
          input.content === null
            ? null
            : yield* services.content.importBytes(input.content).pipe(
                Effect.mapError(
                  (cause) =>
                    new PlaceFailure({
                      code: "failed",
                      message: `${input.path} could not be kept for this Task: ${cause.message}`,
                    }),
                ),
              )
        const before = input.held?.get(input.path)
        const entry: HeldCopyEntry | null =
          stored === null
            ? null
            : {
                kind: "file",
                path: input.path,
                mode:
                  input.mode ?? (before?.kind === "file" ? before.mode : 0o644),
                contentDigest: stored.contentDigest,
                byteLength: stored.byteLength,
              }
        const changes = {
          entries: entry === null ? [] : [entry],
          removed: entry === null ? [input.path] : [],
        }
        const written = yield* copies.value.writeThrough({
          taskId: input.taskId,
          placeId: input.place.key,
          folderId: input.folderId,
          entry,
          path: input.path,
          reach: Effect.gen(function* () {
            if (!(yield* checkedOut(folders, input)))
              yield* new PlaceFailure({
                code: "refused",
                message: `${input.path} was not written: this Task's files are not checked out, so there is no copy of its own to write into. Check them out with tools.files.task action checkout first.`,
              })
            if (input.into !== undefined) yield* input.into(changes)
          }),
          persist: Effect.gen(function* () {
            yield* folders
              .copyBackFromPlace({
                taskId: input.holderTaskId,
                folderId: input.folderId,
                changes: { removed: changes.removed, changed: changes.entries },
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new PlaceFailure({
                      code: "failed",
                      message: `${input.path} was not written into this Task's copy: ${cause.message}`,
                    }),
                ),
              )
          }),
        })
        if (written.kind === "unknown_place")
          return yield* new PlaceFailure({
            code: "failed",
            message: `${input.place.name} holds no copy of this Task's folder here, so ${input.path} was not written.`,
          })
        if (written.kind === "superseded")
          return yield* new PlaceFailure({
            code: "refused",
            message: `${input.path} was written in ${input.place.name}, but this Task's copy changed it while the write was on its way, so the Task's copy keeps its own version and ${input.place.name} keeps the one written there. Sync from ${input.place.key} to see them side by side, or write it again.`,
          })
        if (written.kind === "clash")
          return yield* new PlaceFailure({
            code: "refused",
            message: `${input.place.name} changed ${written.paths.join(", ")} since it last got this Task's copy, and the Task's copy changed it too, so nothing was written. Sync from ${input.place.name} or merge first.`,
          })
        return written.kind
      })

    const checkedOut = (
      folders: SpaceFolderRuntimeServiceApi,
      input: { readonly holderTaskId: string; readonly folderId: string },
    ) =>
      Schema.decodeUnknownEffect(SpaceFolderIdSchema)(input.folderId).pipe(
        Effect.flatMap((folderId) =>
          folders.taskCopyPath({ taskId: input.holderTaskId, folderId }),
        ),
        Effect.map((path) => path !== null),
        Effect.orElseSucceed(() => false),
      )

    const syncs = new Map<string, Fiber.Fiber<void>>()
    const syncsPending = new WeakMap<PlaceCopyHolder, number>()
    const transfers = new WeakMap<
      PlaceCopyHolder,
      { count: number; since: number }
    >()
    const whileTransferring = <A, E, R>(
      session: PlaceCopyHolder,
      effect: Effect.Effect<A, E, R>,
    ) =>
      Effect.acquireUseRelease(
        Clock.currentTimeMillis.pipe(
          Effect.map((now) => {
            const held = transfers.get(session)
            if (held === undefined || held.count === 0)
              transfers.set(session, { count: 1, since: now })
            else held.count += 1
          }),
        ),
        () => effect,
        () =>
          Effect.sync(() => {
            const held = transfers.get(session)
            if (held !== undefined) held.count -= 1
          }),
      )
    const transferHoldsOpen = (session: PlaceCopyHolder, now: number) => {
      const held = transfers.get(session)
      return (
        held !== undefined &&
        held.count > 0 &&
        now - held.since < PREWARM_RUN_LIMIT_MS
      )
    }
    const checkingOut = new Map<string, Deferred.Deferred<void>>()
    const placeNotes = new Map<string, Array<string>>()
    const pullTold = new Map<string, Set<string>>()
    const closeTold = new Map<string, Set<string>>()
    const syncKey = (holderTaskId: string, key: string) =>
      `${holderTaskId}\u0000${key}`
    const queueSync = (
      session: PlaceCopyHolder,
      sync: Effect.Effect<string | null>,
    ) =>
      Effect.gen(function* () {
        const key = syncKey(
          yield* holderTaskIdOf(session.taskId),
          session.place.key,
        )
        const prior = syncs.get(key)
        syncsPending.set(session, (syncsPending.get(session) ?? 0) + 1)
        const fiber = yield* Effect.gen(function* () {
          if (prior !== undefined) yield* Fiber.await(prior)
          const note = yield* whileTransferring(session, sync)
          if (note === null) return
          placeNotes.set(session.taskId, [
            ...(placeNotes.get(session.taskId) ?? []),
            note,
          ])
        }).pipe(
          Effect.ensuring(
            Effect.sync(() =>
              syncsPending.set(session, (syncsPending.get(session) ?? 1) - 1),
            ),
          ),
          Effect.forkIn(ownerScope),
        )
        syncs.set(key, fiber)
      })
    const copyChanged = (taskId: string) =>
      Effect.gen(function* () {
        const held = copyServicesOf(servicesByTask.get(taskId))
        if (Option.isNone(copies) || held === null) return
        const holderTaskId = yield* holderTaskIdOf(taskId)
        yield* copies.value
          .changedOnDisk({
            holderTaskId,
            rescan: taskCopyRescan({
              holderTaskId,
              folders: held.folders,
            }),
          })
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "What changed in a Task's copy on this computer could not be passed to its places on other disks.",
                { taskId, cause },
              ),
            ),
          )
      })
    const owedSyncs = new Map<
      string,
      {
        readonly holderTaskId: string
        readonly placeKey: string
        readonly session: PlaceCopyHolder
      }
    >()
    const owedKey = (holderTaskId: string, session: PlaceCopyHolder) =>
      `${syncKey(holderTaskId, session.place.key)}\u0000${session.taskId}`
    const oweSync = (session: PlaceCopyHolder) =>
      Effect.gen(function* () {
        const holderTaskId = yield* holderTaskIdOf(session.taskId)
        owedSyncs.set(owedKey(holderTaskId, session), {
          holderTaskId,
          placeKey: session.place.key,
          session,
        })
      }).pipe(Effect.ignore)
    const owedTaken = (holderTaskId: string, except?: string) =>
      Effect.gen(function* () {
        for (const [key, owed] of owedSyncs)
          if (owed.holderTaskId === holderTaskId && owed.placeKey !== except) {
            owedSyncs.delete(key)
            yield* queueSync(owed.session, broughtBack(owed.session))
          }
      })
    const closedAfterSync = (
      session: PlaceCopyHolder & {
        readonly slot: string
        readonly lastCallAt: number
        readonly inFlight: number
      },
      stillIdle: () => boolean,
      close: Effect.Effect<void>,
      holdsForTransfers = true,
    ) =>
      Effect.gen(function* () {
        const calledAt = session.lastCallAt
        const found: ClashesFound = { clashes: [] }
        if (session.copied !== null && session.copied.token !== null) {
          const holderTaskId = yield* holderTaskIdOf(session.taskId)
          owedSyncs.delete(owedKey(holderTaskId, session))
          yield* queueSync(session, broughtBack(session, undefined, found))
          const fiber = syncs.get(syncKey(holderTaskId, session.place.key))
          if (fiber !== undefined) {
            const settled = yield* Fiber.await(fiber).pipe(
              Effect.timeoutOption(PLACE_SYNC_BEFORE_CLOSE_WITHIN),
            )
            if (Option.isNone(settled)) {
              if (
                holdsForTransfers &&
                transferHoldsOpen(session, yield* Clock.currentTimeMillis)
              )
                return false
              yield* Effect.logWarning(
                "A place's changes were still being brought into its Task's copy when it was to close, so it closed without waiting; what the place made stays with it for its next open.",
                {
                  taskId: session.taskId,
                  placeId: session.place.placeId,
                  waitedMs: Duration.toMillis(PLACE_SYNC_BEFORE_CLOSE_WITHIN),
                },
              )
            }
          }
        }
        if (
          session.inFlight > 0 ||
          session.lastCallAt !== calledAt ||
          !stillIdle()
        ) {
          if (found.clashes.length > 0)
            noted(session.taskId, foldClashNote(session, found.clashes))
          return false
        }
        if (found.clashes.length > 0) {
          const key = closeToldKey(session.taskId, session.place)
          closeTold.set(
            key,
            new Set([...(closeTold.get(key) ?? []), ...found.clashes]),
          )
          noted(
            session.taskId,
            `Outer: ${found.clashes.join(", ")} changed both in ${session.place.name} and in this Task's version since that place's last sync, so this Task's version kept its own; ${session.place.name} closed while idle and opens again with this Task's version, so the place's change was not kept.`,
          )
        }
        yield* close
        return true
      })
    const owedSettled = (session: PlaceCopyHolder) =>
      Effect.gen(function* () {
        const holderTaskId = yield* holderTaskIdOf(session.taskId)
        const key = owedKey(holderTaskId, session)
        if (owedSyncs.get(key)?.session !== session) return
        owedSyncs.delete(key)
        yield* queueSync(session, broughtBack(session))
        const fiber = syncs.get(syncKey(holderTaskId, session.place.key))
        if (fiber !== undefined) yield* Fiber.await(fiber)
      })
    const syncsSettled = (taskId: string, except?: string) =>
      Effect.gen(function* () {
        const holderTaskId = yield* holderTaskIdOf(taskId)
        yield* owedTaken(holderTaskId, except)
        for (const [key, fiber] of syncs)
          if (
            key.startsWith(`${holderTaskId}\u0000`) &&
            key !== syncKey(holderTaskId, except ?? "")
          )
            yield* Fiber.await(fiber)
      })
    const takeNotes = (taskId: string) =>
      Effect.sync(() => {
        const held = placeNotes.get(taskId) ?? []
        placeNotes.delete(taskId)
        return held
      })

    const takePullTold = (session: PlaceCopyHolder) =>
      Effect.sync(() => {
        const slot = taskPlaceSlot(session.taskId, session.place.key)
        const told = pullTold.get(slot) ?? new Set<string>()
        pullTold.delete(slot)
        return told
      })
    const broughtBack = (
      session: PlaceCopyHolder,
      toldByPull?: ReadonlySet<string>,
      found?: ClashesFound,
    ) =>
      Effect.gen(function* () {
        const told = toldByPull ?? (yield* takePullTold(session))
        if (
          Option.isNone(copies) ||
          session.copied === null ||
          session.copied.token === null
        )
          return null
        const synced = yield* copies.value
          .sync({ taskId: session.taskId, placeId: session.place.key })
          .pipe(Effect.result)
        if (Result.isFailure(synced))
          return `Outer: what this command changed in ${session.place.name} could not be brought into this Task's copy: ${synced.failure.message} tools.files.task action sync tries again.`
        if (synced.success.kind !== "synced") return null
        const clashes = synced.success.folds
          .flatMap((fold) => fold.clashes)
          .filter((path) => !told.has(path))
        const combined = synced.success.folds.flatMap((fold) => fold.combined)
        const combinedNote =
          combined.length === 0
            ? null
            : `Outer: ${combined.join(", ")} changed both in ${session.place.name} and in this Task's version since that place's last sync, in different lines, so the two were combined line by line in this Task's version, and ${session.place.name} gets the result before its next call.`
        if (clashes.length === 0) return combinedNote
        if (found !== undefined) {
          found.clashes = clashes
          return combinedNote
        }
        return [combinedNote, foldClashNote(session, clashes)]
          .filter((note) => note !== null)
          .join("\n")
      })
    const foldClashNote = (
      session: PlaceCopyHolder,
      clashes: ReadonlyArray<string>,
    ) =>
      `Outer: ${clashes.join(", ")} changed both in ${session.place.name} and in this Task's version since that place's last sync, in the same lines, so this Task's version kept its own; the place's change is still in ${session.place.name}.`
    const closeToldKey = (taskId: string, place: PlaceRef) =>
      `${taskId}\u0000${place.placeId}\u0000${place.computerId}`
    const forgetCloseTold = (taskId: string, place?: PlaceRef) =>
      Effect.sync(() => {
        if (place !== undefined) {
          closeTold.delete(closeToldKey(taskId, place))
          return
        }
        for (const key of closeTold.keys())
          if (key.startsWith(`${taskId}\u0000`)) closeTold.delete(key)
      })
    const noted = (taskId: string, note: string) =>
      placeNotes.set(taskId, [...(placeNotes.get(taskId) ?? []), note])

    const sameDiskSessions = new Map<string, Array<PlaceSession>>()
    const holdSameDisk = (
      session: PlaceSession,
      holderTaskId: string,
      scope: Scope.Scope,
    ) =>
      Effect.gen(function* () {
        sameDiskSessions.set(holderTaskId, [
          ...(sameDiskSessions.get(holderTaskId) ?? []),
          session,
        ])
        yield* Scope.addFinalizer(
          scope,
          Effect.sync(() => {
            const left = (sameDiskSessions.get(holderTaskId) ?? []).filter(
              (held) => held !== session,
            )
            if (left.length === 0) sameDiskSessions.delete(holderTaskId)
            else sameDiskSessions.set(holderTaskId, left)
          }),
        )
      })
    const sameDiskCaughtUp = (taskId: string, place: PlaceRef) =>
      Effect.gen(function* () {
        const target = sessions.get(taskPlaceSlot(taskId, place.key))
        if (target !== undefined && target.copied === null) return
        const onDisk = sameDiskSessions
          .get(yield* holderTaskIdOf(taskId))
          ?.find((held) => held.place.key !== place.key)
        if (onDisk !== undefined)
          yield* queueSync(onDisk, sameDiskCommandSeen(onDisk))
      })

    const sameDiskCommandSeen = (session: PlaceSession) =>
      Effect.gen(function* () {
        if (Option.isNone(copies)) return null
        const seen = yield* copies.value
          .afterSameDiskCommand({
            holderTaskId: yield* holderTaskIdOf(session.taskId),
          })
          .pipe(Effect.result)
        if (Result.isFailure(seen))
          return `Outer: what this command changed could not be passed to this Task's other places: ${seen.failure.message}`
        return seen.success.clashes.length === 0
          ? null
          : `Outer: ${seen.success.clashes.join(", ")} changed both here and in another place holding this Task's files, so this command's change to ${seen.success.clashes.length === 1 ? "it" : "them"} is not passed on; sync that place or merge first.`
      })

    const ownCopyEdit = (
      taskId: string,
      placeId: string,
      services: Context.Context<PlaceCopyServices> | undefined,
    ) =>
      Effect.gen(function* () {
        if (Option.isNone(copies)) return null
        const open = yield* copies.value.placesOf(taskId)
        if (
          !open.some(
            (held) => held.placeId === placeId && held.kind === "same_disk",
          )
        )
          return null
        const task = Option.getOrUndefined(
          yield* queries
            .getTask(taskId)
            .pipe(Effect.orElseSucceed(() => Option.none())),
        )
        if (task === undefined) return null
        const holderTaskId = task.place?.parentWorkspace ?? task.taskId
        const holder =
          holderTaskId === taskId
            ? task
            : Option.getOrUndefined(
                yield* queries
                  .getTask(holderTaskId)
                  .pipe(Effect.orElseSucceed(() => Option.none())),
              )
        const folderId = holder?.folderBindings.primaryFolderId
        const held = copyServicesOf(services)
        return folderId === null ||
          folderId === undefined ||
          held === null ||
          !(yield* checkedOut(held.folders, { holderTaskId, folderId }))
          ? null
          : { holderTaskId, folderId }
      })

    const copyPathOf = (session: PlaceCopyHolder, path: string) => {
      const copied = session.copied
      if (copied === null || copied.token === null) return null
      const absolute = resolvedIn(session.cwd, path)
      for (const copy of copied.copies) {
        if (copy.access !== "read_write" || !insideFolder(copy.root, absolute))
          continue
        const relative = absolute.slice(copy.root.length + 1)
        return relative.length === 0 ? null : { copy, copied, relative }
      }
      return null
    }

    const messageFileOf = (session: PlaceCopyHolder, path: string) => {
      const absolute = resolvedIn(session.cwd, path)
      return session.copied !== null &&
        inTaskFolderOf(`${session.folder}/${MESSAGE_FILES_DIRECTORY}`, absolute)
        ? absolute.slice(session.folder.length + 1)
        : null
    }

    const keepMessageFile = (
      session: PlaceCopyHolder,
      path: string,
      content: Uint8Array | null,
    ) =>
      Effect.gen(function* () {
        const relative = messageFileOf(session, path)
        const services = copyServicesOf(session.services)
        if (relative === null || services === null || Option.isNone(hostFiles))
          return
        const folderPath = yield* services.folders.taskFolder(session.taskId)
        if (content === null) {
          yield* removeTaskCopyEntry({
            root: folderPath.ownFilesRoot,
            relative,
          })
          return
        }
        yield* writeTaskCopyFile({
          root: folderPath.ownFilesRoot,
          relative,
          content,
        })
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "A file a Task made for its person in a place was not kept with the Task's files, so a message cannot send it.",
            {
              taskId: session.taskId,
              place: session.place.name,
              path,
              cause: Cause.pretty(cause),
            },
          ),
        ),
      )

    const whereToWrite = (
      session: PlaceSession,
      ran: Parameters<typeof whereToWriteDue>[1],
    ) =>
      Effect.gen(function* () {
        const taskFolder = session.taskFolder
        if (taskFolder === undefined || !whereToWriteDue(session, ran))
          return undefined
        const realFolder = (entry: string) =>
          Option.isNone(hostFiles)
            ? Effect.succeed(false)
            : hostFiles.value.readLink(entry).pipe(
                Effect.as(false),
                Effect.catch(() =>
                  hostFiles.value.stat(entry).pipe(
                    Effect.map((info) => info.type === "Directory"),
                    Effect.orElseSucceed(() => false),
                  ),
                ),
              )
        return whereToWriteNote(
          taskFolder,
          (yield* realFolder(`${taskFolder}/${TASK_OUTER}`)) &&
            (yield* realFolder(`${taskFolder}/${MESSAGE_FILES_DIRECTORY}`)),
        )
      })

    const withWhereToWrite = (
      session: PlaceSession,
      ran: {
        readonly exitCode: number | null
        readonly stdout: string
        readonly stderr: string
      },
    ) =>
      Effect.gen(function* () {
        const output = `${ran.stdout}\n${ran.stderr}`
        const note = yield* whereToWrite(session, {
          exitCode: ran.exitCode,
          refused: refusedAtTop(output),
          output,
        })
        return note === undefined
          ? ran.stderr
          : `${ran.stderr}${ran.stderr === "" || ran.stderr.endsWith("\n") ? "" : "\n"}${note}`
      })

    const heldAmongOwnFiles = (
      session: PlaceSession,
      path: string,
      change:
        | {
            readonly kind: "write"
            readonly content: string
            readonly mode: number | undefined
          }
        | { readonly kind: "mkdir" }
        | { readonly kind: "remove" },
    ) =>
      Effect.gen(function* () {
        const taskFolder = session.taskFolder
        const held = copyServicesOf(session.services)
        if (
          taskFolder === undefined ||
          session.messageFiles === undefined ||
          held === null
        )
          return false
        const absolute = resolvedIn(session.cwd, path)
        if (!insideFolder(`${taskFolder}/${MESSAGE_FILES_DIRECTORY}`, absolute))
          return false
        const own = yield* held.folders
          .taskFolder(session.messageFiles.holderTaskId)
          .pipe(Effect.orElseSucceed(() => null))
        if (own === null || own.ownFilesInTaskFolder) return false
        const relative = absolute.slice(taskFolder.length + 1)
        if (change.kind === "mkdir")
          yield* makeTaskCopyDirectory({ root: own.ownFilesRoot, relative })
        else if (relative === MESSAGE_FILES_DIRECTORY)
          return yield* new PlaceFailure({
            code: "refused",
            message: `${path} holds this Task's own files, so it is not replaced.`,
          })
        else if (change.kind === "remove")
          yield* removeTaskCopyEntry({ root: own.ownFilesRoot, relative })
        else
          yield* writeTaskCopyFile({
            root: own.ownFilesRoot,
            relative,
            content: yield* Effect.fromResult(decodeBase64(change.content)),
            ...(change.mode === undefined ? {} : { mode: change.mode }),
          })
        return true
      }).pipe(
        Effect.catchTag("TaskCopyEntryError", (cause) =>
          Effect.fail(
            new PlaceFailure({
              code: "failed",
              message: `${path} could not be kept among this Task's own files: ${cause.message}`,
            }),
          ),
        ),
      )

    const editInPlace = (
      session: PlaceCopyHolder,
      operation: Extract<
        PlaceOperation,
        { readonly kind: "file.write" | "file.remove" }
      >,
      attemptId: string | undefined,
    ) =>
      Effect.gen(function* () {
        const found = copyPathOf(session, operation.path)
        if (found === null) return null
        const kept = operation.kind === "file.write" && operation.kept === true
        return yield* editTaskCopy({
          services: session.services,
          attemptId,
          taskId: session.taskId,
          place: session.place,
          holderTaskId: found.copy.holderTaskId,
          folderId: found.copy.folderId,
          path: found.relative,
          content:
            operation.kind === "file.write"
              ? yield* Effect.fromResult(decodeBase64(operation.content))
              : null,
          mode: operation.kind === "file.write" ? operation.mode : undefined,
          held: found.copied.listing(found.copy.folderId),
          into: (changes) =>
            (kept
              ? found.copied.surface
                  .hold(found.copy.key, changes)
                  .pipe(Effect.as({ kind: "applied" as const }))
              : found.copied.surface.update(found.copy.key, changes)
            ).pipe(
              Effect.mapError((cause) => cutOff(session.place, cause.message)),
              Effect.flatMap((applied) =>
                applied.kind === "clash"
                  ? Effect.fail(
                      new PlaceFailure({
                        code: "refused",
                        message: `${session.place.name} changed ${applied.paths.join(", ")} itself, so nothing was written. Sync from ${session.place.name} first.`,
                      }),
                    )
                  : Effect.void,
              ),
            ),
        })
      })

    let messageFilesStaged = 0
    const bringMessageFile = (
      session: PlaceSession | RemoteSession,
      path: string,
    ) =>
      Effect.gen(function* () {
        const local = "physical" in session ? session : null
        const copy = session.copied?.copies.find(
          (candidate) => candidate.primary && candidate.access === "read_write",
        )
        const services = copyServicesOf(session.services)
        if (services === null)
          return yield* new PlaceFailure({
            code: "failed",
            message: `${session.place.name} holds no copy of this Task's folder to bring a message file into.`,
          })
        const relative = resolvedIn("/", path).slice(1)
        if (!relative.startsWith(`${MESSAGE_FILES_DIRECTORY}/`))
          return yield* new PlaceFailure({
            code: "refused",
            message: `${path} is not a file sent with this Task's messages, so nothing was brought into ${session.place.name}.`,
          })
        const holderTaskId =
          copy?.holderTaskId ?? (yield* holderTaskIdOf(session.taskId))
        const holderFolder = yield* services.folders
          .taskFolder(holderTaskId)
          .pipe(
            Effect.map((folderPath) => folderPath.ownFilesRoot),
            Effect.mapError(
              (cause) =>
                new PlaceFailure({
                  code: "failed",
                  message: `This Task's folder could not be found to bring ${relative} into ${session.place.name}: ${cause.message}`,
                }),
            ),
          )
        const bytes = yield* messageFileBytes(holderFolder, relative).pipe(
          Effect.catch((unread) =>
            services.folders
              .taskOwnFileSources({
                taskId: session.taskId,
                holderTaskId,
              })
              .pipe(
                Effect.flatMap((sources) => {
                  const sent = sources.messages.find(
                    (message) =>
                      `${MESSAGE_FILES_DIRECTORY}/${message.name}` === relative,
                  )
                  return sent === undefined || Option.isNone(hostFiles)
                    ? Effect.fail(unread)
                    : hostFiles.value.readFile(sent.source)
                }),
              ),
          ),
          Effect.mapError(
            (cause) =>
              new PlaceFailure({
                code: "failed",
                message: `${relative} could not be read from this Task's folder: ${cause.message}`,
              }),
          ),
        )
        const shared = local?.physical.sharedHostFolder
        const staging = (
          into: PlaceSession,
          sharedFolder: string,
          target: string,
        ) =>
          Effect.gen(function* () {
            messageFilesStaged += 1
            const stagedName = `${PLACE_STAGED_FILES}/${String(yield* Clock.currentTimeMillis)}-${String(messageFilesStaged)}`
            yield* writeTaskCopyFile({
              root: sharedFolder,
              relative: stagedName,
              content: bytes,
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new PlaceFailure({
                    code: "failed",
                    message: `${relative} could not be put where ${session.place.name} reads this computer's disk: ${cause.message}`,
                  }),
              ),
            )
            yield* fileScript(
              into,
              'mkdir -p -- "$(dirname -- "$1")" && mv -f -- "$2" "$1"',
              target,
              [`${sharedFolder}/${stagedName}`],
            ).pipe(
              Effect.ensuring(
                removeTaskCopyEntry({
                  root: sharedFolder,
                  relative: stagedName,
                }).pipe(Effect.ignore),
              ),
            )
          })
        const target = `${session.folder}/${relative}`
        return yield* local !== null &&
        shared !== undefined &&
        Option.isSome(hostFiles)
          ? staging(local, shared, target)
          : writeInPlace(session, `message-file:${session.taskId}`)(
              target,
              bytes,
            )
      })

    const bringMessageFileOnDisk = (
      session: PlaceSession,
      onDisk: { readonly holderTaskId: string },
      path: string,
    ) =>
      Effect.gen(function* () {
        const relative = resolvedIn("/", path).slice(1)
        if (!relative.startsWith(`${MESSAGE_FILES_DIRECTORY}/`))
          return yield* new PlaceFailure({
            code: "refused",
            message: `${path} is not a file sent with this Task's messages, so nothing was brought into ${session.place.name}.`,
          })
        const held = copyServicesOf(session.services)
        const own =
          held === null
            ? null
            : yield* held.folders
                .taskFolder(onDisk.holderTaskId)
                .pipe(Effect.orElseSucceed(() => null))
        if (own === null || !own.ownFilesInTaskFolder)
          return yield* new PlaceFailure({
            code: "refused",
            message: PLACE_FILES_AWAIT_CHECKOUT,
          })
        yield* messageFileBytes(own.ownFilesRoot, relative).pipe(
          Effect.mapError(
            (cause) =>
              new PlaceFailure({
                code: "failed",
                message: `${relative} is not in this Task's folder: ${cause.message}`,
              }),
          ),
        )
        return `${own.ownFilesRoot}/${relative}`
      })

    const startIn = (
      session: PlaceSession,
      argv: ReadonlyArray<string>,
      cwd: string,
      environment?: Readonly<Record<string, string>>,
      notice: PlaceProcessNotice | null = null,
      mcpServer?: PlaceMcpServerStart,
      backgroundJobs?: "kept",
      collect?: "collected",
      kept: KeptProcessOutput | null = null,
      toolServer = false,
      owned?: {
        readonly toolCallId: string
        readonly attemptId?: string | undefined
        readonly command: string | undefined
        readonly tracksFolder: boolean
      },
      serverKey?: string,
      outsideSandbox?: true,
    ) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const cwdAttemptId = session.cwdAttemptId
          const scope = yield* Scope.fork(session.scope)
          return yield* restore(
            Effect.gen(function* () {
              const quietForMs = session.physical.quietForMs
              if (quietForMs !== undefined)
                yield* holdPlaceCallQuiet(session.taskId, quietForMs).pipe(
                  Scope.provide(scope),
                )
              const start: Types.Mutable<PlaceProcessStart> = {
                argv,
                cwd,
                environment: {
                  ...session.environment,
                  ...diskCacheOf(session.copied?.copies ?? []),
                  ...environment,
                },
              }
              if (owned !== undefined) {
                const owner: Types.Mutable<PlaceProcessOwner> = {
                  taskId: session.taskId,
                  placeId: session.place.placeId,
                  toolCallId: owned.toolCallId,
                }
                if (owned.attemptId !== undefined)
                  owner.attemptId = owned.attemptId
                if (owned.command !== undefined) owner.command = owned.command
                start.owner = owner
              }
              if (mcpServer !== undefined) start.mcpServer = mcpServer
              if (backgroundJobs !== undefined)
                start.backgroundJobs = backgroundJobs
              if (serverKey !== undefined) start.toolServer = { key: serverKey }
              if (outsideSandbox !== undefined)
                start.outsideSandbox = outsideSandbox
              const takenOver =
                serverKey === undefined ||
                session.physical.keptToolServer === undefined
                  ? Option.none<PlaceProcess>()
                  : yield* session.physical.keptToolServer(serverKey).pipe(
                      Scope.provide(scope),
                      Effect.catch((cause) =>
                        Effect.logInfo(
                          "A tool server kept through a Gateway restart could not be taken back, so a new one starts.",
                          {
                            place: session.place.placeId,
                            cause: cause.message,
                          },
                        ).pipe(Effect.as(Option.none<PlaceProcess>())),
                      ),
                    )
              const started = yield* (
                Option.isSome(takenOver)
                  ? Effect.succeed(takenOver.value)
                  : session.physical.startProcess!(start)
              ).pipe(
                Scope.provide(scope),
                Effect.mapError((cause) =>
                  cause.code === "resource_exhausted"
                    ? atCapacity(session.place, cause.message)
                    : cause.delivery === "unanswered"
                      ? cutOff(session.place, cause.message)
                      : cause.delivery === "not_sent"
                        ? notSent(session.place, cause.message)
                        : unreachable(session.place, cause.message),
                ),
              )
              const starts = yield* PlaceCallStarts
              if (starts !== undefined) starts.started += 1
              session.processCount += 1
              const now = yield* Clock.currentTimeMillis
              const placed: TaskPlaceProcess = {
                owner: session,
                processId:
                  session.vm === undefined
                    ? `${session.place.placeId}:${session.processCount}`
                    : `${session.place.placeId}:${session.vm}:${crypto.randomUUID()}`,
                toolServer,
                takenOver: Option.isSome(takenOver),
                process: started,
                scope,
                output: makeHeldPlaceOutput(),
                kept,
                collected:
                  collect === undefined
                    ? null
                    : {
                        stdout: [],
                        stderr: [],
                        sizes: { stdout: 0, stderr: 0 },
                      },
                notice,
                startedAt: now,
                command: argv.join(" "),
                held: "",
                exit: null,
                jobs: false,
                serverJobs: new Map(),
                lost: null,
                stopped: false,
                refusedAtTop: false,
                readAt: now,
                reads: 0,
                endedUnread: null,
                changed: yield* Deferred.make<void>(),
                freed: yield* Deferred.make<void>(),
                toolCallId: owned?.toolCallId ?? null,
                promised: false,
              }
              const promisedEnded = (
                ending: Parameters<typeof keptCallEnded>[2],
              ): Effect.Effect<void> => {
                const toolCallId = placed.toolCallId
                const owner = placed.owner
                return placed.promised && toolCallId !== null
                  ? keptWith(
                      (store) =>
                        keptCallEnded(
                          store,
                          { taskId: owner.taskId, toolCallId },
                          ending,
                        ),
                      undefined,
                    ).pipe(Effect.forkIn(ownerScope), Effect.asVoid)
                  : Effect.void
              }
              const announce = (exitCode: number | null) =>
                Effect.gen(function* () {
                  const owner = placed.owner
                  const told = yield* Ref.get(jobNotices)
                  if (
                    placed.notice === null ||
                    placed.stopped ||
                    sessions.get(owner.slot) !== owner
                  )
                    return
                  const text = noticeText(placed.notice.parts, exitCode)
                  if (owner.tell !== undefined)
                    yield* owner
                      .tell({ key: placed.notice.key, text })
                      .pipe(Effect.forkIn(ownerScope))
                  else if (told !== undefined)
                    yield* told({
                      taskId: owner.taskId,
                      key: placed.notice.key,
                      text,
                    }).pipe(Effect.forkIn(ownerScope))
                })
              const signal = Effect.gen(function* () {
                const previous = placed.changed
                placed.changed = yield* Deferred.make<void>()
                yield* Deferred.succeed(previous, undefined)
              })
              const push = (
                stream: "stdout" | "stderr",
                payload: Uint8Array,
              ) => {
                if (placed.stopped) return
                if (placed.kept !== null)
                  keepPlaceOutput(placed.kept.output, payload)
                const collected = placed.collected
                if (collected === null)
                  return holdPlaceOutput(placed.output, stream, payload)
                if (
                  collected.sizes[stream] + payload.byteLength >
                  PLACE_RUN_OUTPUT_MAX_BYTES
                )
                  return
                collected.sizes[stream] += payload.byteLength
                collected[stream].push(payload)
              }
              const pump = Effect.gen(function* () {
                while (true) {
                  while (placeOutputFull(placed.output) && !placed.stopped)
                    yield* Deferred.await(placed.freed)
                  const next = yield* started.output
                  if (next.kind === "exit") {
                    const owner = placed.owner
                    const folderPath = trailerFolder(placed.held)
                    const finalCwd =
                      folderPath === null
                        ? cwd
                        : yield* keptFolder(session, folderPath)
                    if (
                      owned?.tracksFolder &&
                      finalCwd !== cwd &&
                      owner === session &&
                      owner.cwdAttemptId === cwdAttemptId
                    )
                      owner.cwd = finalCwd
                    if (folderPath === null)
                      push("stderr", bytesOfLatin1(placed.held))
                    if (folderPath !== null && owner.onDisk === null)
                      yield* queueSync(
                        owner,
                        broughtBack(owner, yield* takePullTold(owner)),
                      )
                    placed.held = ""
                    const keeping = placed.kept
                    placed.kept = null
                    if (
                      keeping !== null &&
                      !placed.stopped &&
                      keptPlaceOutputDue(keeping.output)
                    )
                      yield* keeping
                        .write(keptPlaceOutputTail(keeping.output))
                        .pipe(
                          Effect.timeout(PLACE_KEPT_OUTPUT_WRITE_BOUND),
                          Effect.catch((cause) =>
                            Effect.logWarning(
                              "A process's output could not be kept in its place, so its reader writes it there itself.",
                              {
                                place: owner.place.name,
                                cause: cause.message,
                              },
                            ),
                          ),
                        )
                    const exit: Types.Mutable<PlaceExit> = {
                      exitCode: next.exitCode,
                      signal: next.exitSignal ?? null,
                    }
                    if (
                      owned?.tracksFolder &&
                      (finalCwd !== cwd || next.exitCode !== 0)
                    )
                      exit.cwd = finalCwd
                    placed.exit = exit
                    placed.jobs = next.jobs === true
                    if (placed.jobs && !placed.stopped)
                      owner.keptJobs.set(placed.processId, placed)
                    yield* signal
                    yield* announce(next.exitCode)
                    yield* promisedEnded({
                      exit: {
                        exitCode: next.exitCode,
                        exitSignal: next.exitSignal,
                      },
                    })
                    if (placed.stopped)
                      yield* drop(owner, placed).pipe(Effect.forkIn(ownerScope))
                    return
                  }
                  if (next.kind === "stdout" || !owned?.tracksFolder)
                    push(next.kind, next.payload)
                  else {
                    const text = placed.held + latin1.decode(next.payload)
                    const at = heldTrailerStart(text)
                    placed.held = at < 0 ? "" : text.slice(at)
                    push(
                      "stderr",
                      bytesOfLatin1(at < 0 ? text : text.slice(0, at)),
                    )
                  }
                  yield* signal
                }
              }).pipe(
                Effect.catch((cause: PlaceError) =>
                  Effect.gen(function* () {
                    placed.lost = cause.message
                    yield* signal
                    yield* announce(null)
                    yield* promisedEnded({ lost: cause.message })
                    if (placed.stopped)
                      yield* drop(placed.owner, placed).pipe(
                        Effect.forkIn(ownerScope),
                      )
                  }),
                ),
                Effect.onInterrupt(() =>
                  Effect.gen(function* () {
                    const owner = placed.owner
                    if (placed.exit !== null || placed.lost !== null) return
                    placed.lost = `${owner.place.name} closed this Task's place session while this process ran.`
                    yield* signal
                    if (!(yield* localPlacesStopSilently))
                      yield* promisedEnded({
                        lost: `${owner.place.name} closed this Task's place session while it ran`,
                      })
                  }),
                ),
              )
              yield* pump.pipe(Effect.forkIn(scope))
              session.processes.set(placed.processId, placed)
              return placed
            }),
          ).pipe(Effect.onError(() => Scope.close(scope, Exit.void)))
        }),
      )

    const waitExit = (placed: TaskPlaceProcess) =>
      Effect.gen(function* () {
        while (placed.exit === null && placed.lost === null)
          yield* Deferred.await(placed.changed)
        if (placed.lost !== null)
          return yield* new PlaceFailure({
            code: "interrupted",
            message: placed.lost,
          })
        return placed.exit!
      })

    const freeHeld = (placed: TaskPlaceProcess) =>
      Effect.gen(function* () {
        const previous = placed.freed
        placed.freed = yield* Deferred.make<void>()
        yield* Deferred.succeed(previous, undefined)
      })

    const collected = (placed: TaskPlaceProcess) => {
      const streams = placed.collected ?? { stdout: [], stderr: [] }
      const text = (parts: Array<Uint8Array>) => {
        const all = new Uint8Array(
          parts.reduce((sum, part) => sum + part.byteLength, 0),
        )
        let at = 0
        for (const part of parts) {
          all.set(part, at)
          at += part.byteLength
        }
        return all
      }
      return { stdout: text(streams.stdout), stderr: text(streams.stderr) }
    }

    const drop = (session: PlaceSession, placed: TaskPlaceProcess) =>
      Effect.gen(function* () {
        if (session.processes.get(placed.processId) !== placed) return
        if (placed.adoptionKey && placed.exit !== null && !placed.jobs)
          stoppingCommands.delete(placed.adoptionKey)
        session.processes.delete(placed.processId)
        if (placed.stopped) session.keptJobs.delete(placed.processId)
        if (placed.exit !== null) {
          const now = yield* Clock.currentTimeMillis
          for (const [processId, ended] of session.ended)
            if (now - ended.at >= PLACE_ENDED_KEPT_MS)
              session.ended.delete(processId)
          session.ended.set(placed.processId, {
            stdout: placed.output.ends.stdout,
            stderr: placed.output.ends.stderr,
            exit: placed.exit,
            reason: placed.endedUnread,
            at: now,
          })
        }
        if (placed.exit !== null && placed.jobs && !placed.stopped) {
          session.keptJobs.set(placed.processId, placed)
          return
        }
        yield* Scope.close(placed.scope, Exit.void)
      })

    const stopAdoptedProcess = (placed: TaskPlaceProcess) =>
      Effect.gen(function* () {
        if (placed.exit === null) {
          placed.stopped = true
          takePlaceOutput(placed.output)
          yield* freeHeld(placed)
          yield* placed.process.stop
          yield* waitExit(placed)
        }
        if (
          placed.jobs &&
          placed.process.jobsRunning &&
          (yield* placed.process.jobsRunning)
        )
          return false
        if (placed.adoptionKey) stoppingCommands.delete(placed.adoptionKey)
        return true
      }).pipe(
        Effect.timeout(PLACE_RUNNING_ASK_WITHIN),
        Effect.orElseSucceed(() => false),
      )

    const jobsStillRunning = (session: PlaceSession) =>
      Effect.gen(function* () {
        for (const [processId, placed] of session.keptJobs) {
          const running =
            placed.process.jobsRunning === undefined
              ? false
              : yield* placed.process.jobsRunning.pipe(
                  Effect.timeoutOption(PLACE_RUNNING_ASK_WITHIN),
                  Effect.flatMap(
                    Option.match({
                      onNone: () =>
                        Effect.logWarning(
                          "A place on this computer did not answer in time whether background jobs are still running.",
                          {
                            taskId: session.taskId,
                            placeId: session.place.placeId,
                            processId,
                            waitedMs: Duration.toMillis(
                              PLACE_RUNNING_ASK_WITHIN,
                            ),
                          },
                        ).pipe(Effect.as(true)),
                      onSome: Effect.succeed,
                    }),
                  ),
                  Effect.orElseSucceed(() => true),
                )
          if (running) continue
          session.keptJobs.delete(processId)
          yield* Scope.close(placed.scope, Exit.void).pipe(
            Effect.timeoutOption(PLACE_RUNNING_ASK_WITHIN),
            Effect.asVoid,
          )
        }
        return [...session.keptJobs.values()]
      })

    type HeldServerJob = {
      readonly jobs: Map<string, PlaceServerJob>
      readonly key: string
      readonly held: PlaceServerJob
      readonly stop: Effect.Effect<boolean>
    }

    const jobsHeldFor = (
      taskId: string,
      seen: Set<Map<string, PlaceServerJob>>,
      jobs: Map<string, PlaceServerJob>,
      stopOf: (held: PlaceServerJob) => Effect.Effect<void>,
    ): ReadonlyArray<HeldServerJob> => {
      if (seen.has(jobs)) return []
      seen.add(jobs)
      return [...jobs]
        .filter(([, held]) => held.taskId === taskId)
        .map(([key, held]) => ({
          jobs,
          key,
          held,
          stop: stopOf(held).pipe(Effect.as(true)),
        }))
    }

    const sharedServersIn = (spaceId: string, placeId: string) =>
      [...runningServers.values()].filter(
        (server) =>
          server.shared &&
          server.client.alive() &&
          server.owner.spaceId === spaceId &&
          server.owner.place.placeId === placeId,
      )

    const serverJobsOf = (session: PlaceSession) => {
      const seen = new Set<Map<string, PlaceServerJob>>()
      return [
        ...[...session.processes.values()].flatMap((placed) =>
          placed.exit === null && placed.lost === null && placed.toolServer
            ? jobsHeldFor(session.taskId, seen, placed.serverJobs, (held) =>
                placed.process.write(held.stop).pipe(Effect.ignore),
              )
            : [],
        ),
        ...sharedServersIn(session.spaceId, session.place.placeId).flatMap(
          (server) =>
            jobsHeldFor(session.taskId, seen, server.jobs, (held) =>
              stopSharedJob(server, held),
            ),
        ),
        ...carriedJobsIn(
          session.spaceId,
          session.place.placeId,
          session.taskId,
        ),
      ].filter(
        (job, index, all) =>
          all.findIndex((other) => other.key === job.key) === index,
      )
    }

    const carriedJobsIn = (
      spaceId: string,
      placeId: string,
      taskId: string,
    ) => {
      for (const server of [...runningServers.values(), ...retiringServers])
        if (server.retiringSince !== null || !server.client.alive())
          carryJobsOf(server)
      return [...carriedJobs]
        .filter(
          (carried) =>
            carried.spaceId === spaceId && carried.placeId === placeId,
        )
        .flatMap((carried) =>
          [...carried.jobs]
            .filter(([, held]) => held.taskId === taskId)
            .map(([key, held]) => ({
              jobs: carried.jobs,
              key,
              held,
              stop: Effect.suspend(() => {
                const live = liveInstancesFor(carried)
                return live.length === 0
                  ? stopCarriedWithoutInstance(carried, key, held)
                  : Effect.forEach(
                      live,
                      (server) => stopSharedJob(server, held),
                      { discard: true },
                    ).pipe(Effect.as(true))
              }),
            })),
        )
    }

    const takesCallsOf = (carried: CarriedServerJobs, server: PlaceServer) =>
      server.name === carried.name &&
      server.shared === carried.shared &&
      server.owner.spaceId === carried.spaceId &&
      server.owner.place.placeId === carried.placeId &&
      (carried.shared || server.owner.taskId === carried.owner.taskId)

    const liveInstancesFor = (carried: CarriedServerJobs) =>
      [...runningServers.values()].filter(
        (server) =>
          server.client.alive() &&
          server.retiringSince === null &&
          !carriedFrom.has(server) &&
          takesCallsOf(carried, server),
      )

    const carriedHolderGone = (carried: CarriedServerJobs) =>
      Effect.gen(function* () {
        if (carried.holder === undefined || Option.isNone(database))
          return false
        const recorded = yield* placeServerHolderOf(
          database.value,
          carried.holder.key,
        ).pipe(Effect.option)
        if (Option.isNone(recorded) || recorded.value === undefined)
          return false
        const birth = yield* observeLocalProcessBirth(
          recorded.value.processId,
        ).pipe(Effect.option)
        if (Option.isNone(birth)) return false
        return (
          birth.value === null || birth.value !== recorded.value.birthIdentity
        )
      }).pipe(Effect.provide(captureServices))

    const wakeForCarried = (carried: CarriedServerJobs, held: PlaceServerJob) =>
      Effect.gen(function* () {
        const handles = yield* loadHandles(held.taskId)
        if (handles === undefined) return false
        for (const [serverId, server] of handles) {
          const handle = server.ids.get(held.job)
          if (
            handle === undefined ||
            server.wake === undefined ||
            handle.spaceId !== carried.spaceId ||
            atKey(handle.key).placeId !== carried.placeId
          )
            continue
          return yield* wakeHolder(
            held.taskId,
            handle.key,
            serverId,
            server.wake,
          )
        }
        return false
      })

    const stopCarriedWithoutInstance = (
      carried: CarriedServerJobs,
      key: string,
      held: PlaceServerJob,
    ) =>
      Effect.gen(function* () {
        if (carried.jobs.get(key) === undefined) return true
        if (yield* carriedHolderGone(carried)) {
          yield* Effect.logInfo(
            "The process that held a stopped tool server's jobs is gone, so its jobs ended with it.",
            {
              placeId: carried.placeId,
              server: carried.name,
              jobs: carried.jobs.size,
            },
          )
          const deadJobs = [...carried.jobs.values()]
          carried.jobs.clear()
          carriedJobs.delete(carried)
          yield* closeBuiltInJobs(
            deadJobs,
            carried.owner.place.key,
            "The process that held it is gone",
          )
          return true
        }
        if (yield* wakeForCarried(carried, held)) {
          const live = liveInstancesFor(carried)
          if (live.length > 0) {
            yield* Effect.forEach(
              live,
              (server) => stopSharedJob(server, held),
              { discard: true },
            )
            return true
          }
        }
        if (!carried.shared && (yield* taskEnded(held.taskId))) return false
        if (!held.command.endsWith(CARRIED_JOB_UNSTOPPED))
          carried.jobs.set(key, {
            ...held,
            command: `${held.command}${CARRIED_JOB_UNSTOPPED}`,
          })
        yield* Effect.logWarning(
          "A Task's job in a tool server that stopped could not be stopped: no instance of that server could start, and the process holding it also holds other Tasks' and the person's things, so Outer left it running and the Task's settle stays refused.",
          { placeId: carried.placeId, server: carried.name, job: held.job },
        )
        return false
      })

    const endStreamsOf = (server: PlaceServer, message: string) =>
      Effect.forEach(
        [...server.streams],
        ([stream, listener]) =>
          listener({ stream, end: true, exitCode: 1, message }),
        { discard: true },
      )

    const stopSharedJob = (server: PlaceServer, held: PlaceServerJob) =>
      server.client.notify(PLACE_JOB_STOP_MCP_METHOD, {
        task: held.taskId,
        job: held.job,
      })

    const serverJobKey = (taskId: string, job: string) =>
      `${taskId}\u0000${job}`

    const serverJobStop = (taskId: string, job: string) =>
      new TextEncoder().encode(
        `${JSON.stringify({
          jsonrpc: "2.0",
          method: PLACE_JOB_STOP_MCP_METHOD,
          params: { task: taskId, job },
        })}\n`,
      )

    const answeredJob = (answer: PlaceJobAnswer): Schema.Json => ({
      heard: answer.heard,
      ...(answer.ended === true ? { ended: true } : {}),
    })

    const holdsHandleOn = (input: {
      readonly taskId: string
      readonly serverId: string
      readonly placeKey: string
      readonly spaceId: string
    }) =>
      loadHandles(input.taskId).pipe(
        Effect.map((held) =>
          [...(held?.get(input.serverId)?.ids.values() ?? [])].some(
            (at) =>
              at.key === input.placeKey &&
              at.spaceId === input.spaceId &&
              at.ended === undefined,
          ),
        ),
      )

    const serverJobAnswer = (
      session: PlaceSession,
      placed: TaskPlaceProcess,
      holding: ServerHolding,
      serverId: string,
      params: Schema.Json | undefined,
    ) =>
      Effect.gen(function* () {
        const report = Schema.decodeUnknownOption(PlaceJobReportSchema)(params)
        if (Option.isNone(report))
          return yield* Effect.fail(
            new Error("A place job report names its task, job and command."),
          )
        const taskId = report.value.task
        const key = serverJobKey(taskId, report.value.job)
        if (!report.value.running) {
          placed.serverJobs.delete(key)
          if (Option.isSome(handleService))
            yield* handleService.value.closeBuiltInJob({
              taskId,
              placeKey: session.place.key,
              jobId: report.value.job,
              reason: "ended",
            })
          return answeredJob({ heard: true })
        }
        const task = yield* queries
          .getTask(taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (
          Option.isNone(task) ||
          task.value.settlement?.lifecycle === "terminal"
        ) {
          placed.serverJobs.delete(key)
          return answeredJob({ heard: false, ended: true })
        }
        const shared = holding.server !== null && holding.server.shared
        if (
          taskId !== session.taskId &&
          (!shared || task.value.spaceRef.spaceId !== session.spaceId)
        )
          return yield* Effect.fail(
            new Error(
              shared
                ? "That Task is not in this tool server's Space, so its job is not listed for it."
                : "This tool server runs for one Task, so it lists jobs for that Task only.",
            ),
          )
        if (placed.exit !== null || placed.lost !== null)
          return yield* Effect.fail(
            new Error("This tool server has ended, so its job is not listed."),
          )
        if (
          shared &&
          holding.server !== null &&
          ![...holding.server.named.values()].some(
            (named) => named.session.taskId === taskId,
          ) &&
          !(yield* holdsHandleOn({
            taskId,
            serverId,
            placeKey: session.place.key,
            spaceId: session.spaceId,
          }))
        )
          return yield* Effect.fail(
            new Error(
              "That Task holds nothing on this tool server and has no call running on it, so its job is not listed for it.",
            ),
          )
        placed.serverJobs.set(key, {
          taskId,
          job: report.value.job,
          command: report.value.command,
          startedAt:
            placed.serverJobs.get(key)?.startedAt ??
            (yield* Clock.currentTimeMillis),
          stop: serverJobStop(taskId, report.value.job),
        })
        if (Option.isSome(handleService))
          yield* handleService.value.registerBuiltInJob({
            taskId,
            spaceId: session.spaceId,
            personId: task.value.identity.personId,
            placeKey: session.place.key,
            vm: session.place.vm,
            jobId: report.value.job,
            command: report.value.command,
          })
        if (shared && holding.server !== null) holding.server.tasks.add(taskId)
        return answeredJob({ heard: true })
      })

    const holderStoreWarning = (cause: unknown) =>
      Effect.logWarning(
        "The process that holds a place server's things could not be kept in the store.",
        { cause: String(cause) },
      )

    const recordHolder = (input: {
      readonly key: PlaceServerHolderKey
      readonly spaceId: string
      readonly program: HolderProgram | undefined
      readonly instanceRoot: number | undefined
    }) =>
      Effect.gen(function* () {
        if (Option.isNone(database) || input.program === undefined) return
        const found = yield* holderAmongDescendants(
          input.program,
          input.instanceRoot,
        )
        if (found === undefined) {
          yield* Effect.logInfo(
            "A place server's holding process proved itself, and none the Gateway or the server's place instance started runs that server's program for its state folder, so the earlier record stays.",
            { placeId: input.key.placeId, serverKey: input.key.serverKey },
          )
          return
        }
        yield* recordPlaceServerHolder(database.value, {
          ...input.key,
          spaceId: input.spaceId,
          processId: found.processId,
          birthIdentity: found.birthIdentity,
          executable: found.executable,
          words: JSON.stringify(found.words),
          recordedAtMillis: yield* Clock.currentTimeMillis,
        })
      }).pipe(
        Effect.provide(captureServices),
        Effect.catchCause((cause) => holderStoreWarning(Cause.pretty(cause))),
      )

    const holderRefusal = (processId: number, reason: string) =>
      Effect.logWarning(
        `Outer was to stop the process that held a place server's things, and ${reason}, so nothing was signalled.`,
        { processId },
      ).pipe(Effect.as("kept" as const))

    const stopRecordedHolder = (
      key: PlaceServerHolderKey,
      program: HolderProgram | undefined,
      taskWas: "deleted" | "ended" | "quit" = "deleted",
    ) =>
      Effect.gen(function* () {
        if (Option.isNone(database)) return "unrecorded" as const
        const recorded = yield* placeServerHolderOf(database.value, key)
        yield* forgetPlaceServerHolder(database.value, key)
        if (recorded === undefined) return "unrecorded" as const
        const processId = recorded.processId
        const rows = yield* readProcessRows
        if (
          !Number.isSafeInteger(processId) ||
          processId <= 1 ||
          processId === process.pid ||
          ancestorsOf(rows, process.pid).has(processId)
        )
          return yield* holderRefusal(
            processId,
            "the recorded process is the Gateway, one of its ancestors or the system's first process",
          )
        const words = Option.getOrUndefined(decodeHolderWords(recorded.words))
        const recordedLook =
          words === undefined
            ? undefined
            : { executable: recorded.executable, words }
        if (
          recordedLook === undefined ||
          (program !== undefined &&
            !(yield* runsHolderProgram(recordedLook, program)))
        )
          return yield* holderRefusal(
            processId,
            "the record does not name this server's own program for its state folder",
          )
        const birth = yield* observeLocalProcessBirth(processId).pipe(
          Effect.orElseSucceed(() => null),
        )
        if (birth === null) return "gone" as const
        if (birth !== recorded.birthIdentity) {
          yield* Effect.logInfo(
            "The process that held a place server's things is gone: its recorded process id now names another process, which Outer leaves alone.",
            { processId },
          )
          return "gone" as const
        }
        const look = yield* observeLocalProcessCommand(processId).pipe(
          Effect.orElseSucceed(() => null),
        )
        if (
          look?.kind !== "observed" ||
          look.executable !== recordedLook.executable ||
          !sameWords(look.words, recordedLook.words)
        )
          return yield* holderRefusal(
            processId,
            "the recorded process no longer runs the program and arguments it ran when it was recorded",
          )
        yield* endDescendantsOf(processId)
        const ended = yield* terminateObservedLocalProcess({
          processId,
          birthIdentity: recorded.birthIdentity,
        }).pipe(
          Effect.as(true),
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "A place server's holding process could not be stopped.",
              { processId, cause: Cause.pretty(cause) },
            ).pipe(Effect.as(false)),
          ),
        )
        yield* Effect.logInfo(
          program !== undefined
            ? "A place server's holding process no longer let it in, so Outer stopped it and everything it started."
            : taskWas === "quit"
              ? "Outer quit, so it stopped a place server's holding process and everything it started."
              : taskWas === "ended"
                ? "A place server's holding process held things only for a Task that ended, and no instance of that server could start to end them, so Outer stopped it and everything it started."
                : "A place server's holding process held things only for a Task that was deleted, so Outer stopped it and everything it started.",
          { processId, stopped: ended },
        )
        return ended ? ("stopped" as const) : ("kept" as const)
      }).pipe(Effect.provide(captureServices))

    const stopHolderAnswer = (
      key: PlaceServerHolderKey,
      program: HolderProgram | undefined,
    ): Effect.Effect<Schema.Json, Error> =>
      program === undefined
        ? Effect.succeed({ stopped: false } satisfies Schema.Json)
        : stopRecordedHolder(key, program).pipe(
            Effect.map(
              (outcome) =>
                ({ stopped: outcome === "stopped" }) satisfies Schema.Json,
            ),
            Effect.mapError((cause) => new Error(String(cause))),
          )

    const closeBuiltInJobs = (
      jobs: ReadonlyArray<PlaceServerJob>,
      placeKey: string,
      reason: string,
    ) =>
      Option.isNone(handleService) || jobs.length === 0
        ? Effect.void
        : Effect.forEach(
            jobs,
            (job) =>
              handleService.value.closeBuiltInJob({
                taskId: job.taskId,
                placeKey,
                jobId: job.job,
                reason,
              }),
            { discard: true },
          )

    const serverReplacedItsHolder = (input: {
      readonly session: PlaceSession
      readonly jobs: Map<string, PlaceServerJob>
      readonly serverId: string
      readonly taskId: string | undefined
      readonly reason: string
    }) =>
      Effect.gen(function* () {
        const reason = input.reason.replace(/\.$/u, "")
        const ended = new Map<string, Set<string>>()
        const endedFor = (taskId: string, id: string) => {
          const ids = ended.get(taskId) ?? new Set<string>()
          ids.add(id)
          ended.set(taskId, ids)
        }
        const replacedJobs = [...input.jobs.values()]
        for (const job of replacedJobs) endedFor(job.taskId, job.job)
        const jobsEnded = input.jobs.size
        input.jobs.clear()
        const placeKey = input.session.place.key
        const spaceId = input.session.spaceId
        yield* closeBuiltInJobs(replacedJobs, placeKey, reason)
        for (const [taskId, held] of handlesByTask) {
          if (input.taskId !== undefined && taskId !== input.taskId) continue
          for (const [id, at] of held.get(input.serverId)?.ids ?? [])
            if (
              at.key === placeKey &&
              at.spaceId === spaceId &&
              at.ended === undefined
            ) {
              at.ended = reason
              at.endedListed = false
              endedFor(taskId, id)
            }
        }
        const rows = Option.isNone(database)
          ? noEndedRows
          : yield* endPlaceHandlesOfServer(database.value, {
              serverId: input.serverId,
              placeKey,
              spaceId,
              taskId: input.taskId,
              reason,
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "The place handles a replaced tool server held could not be marked ended in the store.",
                  { cause: Cause.pretty(cause) },
                ).pipe(Effect.as(noEndedRows)),
              ),
            )
        for (const row of rows) endedFor(row.taskId, row.handleId)
        if (Option.isSome(handleService)) {
          const unblocked = rows.flatMap((row) =>
            row.blocksSettle ? [row.taskId] : [],
          )
          if (unblocked.length > 0)
            yield* handleService.value.releaseUnblockedTasks(unblocked)
        }
        const told = yield* Ref.get(jobNotices)
        const now = yield* Clock.currentTimeMillis
        let tasksTold = 0
        for (const [taskId, ids] of ended) {
          if (told === undefined || (yield* taskEnded(taskId))) continue
          const named = [...ids].sort()
          tasksTold += 1
          yield* told({
            taskId,
            key: `place-server-replaced:${input.session.place.placeId}:${input.serverId}:${String(now)}`,
            text: `In ${input.session.place.name}, ${named.join(", ")} ${named.length === 1 ? "has" : "have"} ended: ${reason}.`,
          }).pipe(Effect.forkIn(ownerScope))
        }
        yield* Effect.logInfo(
          "A tool server in a place replaced what held its things, so everything it held there ended.",
          {
            placeId: input.session.place.placeId,
            spaceId,
            serverId: input.serverId,
            reason,
            jobsEnded,
            tasksTold,
          },
        )
      })

    const endHeldJobs = (held: ReadonlyArray<HeldServerJob>) =>
      Effect.gen(function* () {
        const ended: Array<HeldServerJob> = []
        for (const job of held) if (yield* job.stop) ended.push(job)
        for (const job of ended) job.jobs.delete(job.key)
        return ended.length
      })

    const endServerJobs = (session: PlaceSession) =>
      endHeldJobs(serverJobsOf(session))

    const stoppedOnceCommitted = (key: string, stopping: Effect.Effect<void>) =>
      Effect.gen(function* () {
        if (
          Option.isNone(database) ||
          Option.isNone(yield* SqliteTransactionContext)
        )
          return yield* stopping
        const outside = withoutSqliteTransaction(
          yield* Effect.context(),
          database.value,
        )
        return yield* afterSqliteTransactionCommit(
          stopping.pipe(
            Effect.provide(outside),
            Effect.forkIn(ownerScope),
            Effect.asVoid,
          ),
          database.value,
          `task-places-stop:${key}`,
        )
      })

    const sharedJobsAway = (taskId: string) => {
      const seen = new Set<Map<string, PlaceServerJob>>()
      const placesOpen = new Set(
        [...sessions.values()]
          .filter((session) => session.taskId === taskId)
          .map((session) => `${session.spaceId}\u0000${session.place.placeId}`),
      )
      return [...runningServers.values()]
        .filter(
          (server) =>
            server.shared &&
            server.client.alive() &&
            !placesOpen.has(
              `${server.owner.spaceId}\u0000${server.owner.place.placeId}`,
            ),
        )
        .flatMap((server) =>
          jobsHeldFor(taskId, seen, server.jobs, (held) =>
            stopSharedJob(server, held),
          ).map((job) => ({ server, job })),
        )
    }

    const forgetServerJobsOf = (taskId: string) => {
      for (const server of runningServers.values())
        for (const [key, held] of server.jobs)
          if (held.taskId === taskId) server.jobs.delete(key)
      for (const carried of carriedJobs)
        for (const [key, held] of carried.jobs)
          if (held.taskId === taskId) carried.jobs.delete(key)
    }

    const runningIn = (session: PlaceSession, includingStopping = false) =>
      Effect.gen(function* () {
        yield* dropCarriedJobs
        const kept = yield* jobsStillRunning(session)
        const where = {
          placeId: session.place.placeId,
          place: session.place.name,
        }
        return [...session.processes.values()]
          .filter(
            (placed) =>
              placed.exit === null &&
              placed.lost === null &&
              (includingStopping || !placed.stopped) &&
              !placed.toolServer &&
              !scriptProcesses.has(placed.processId),
          )
          .map(
            (placed): PlaceRunningProcess => ({
              ...where,
              processId: placed.processId,
              command: placed.command,
              startedAt: placed.startedAt,
            }),
          )
          .concat(
            [...session.watchedJobs].map(([key, job]) => ({
              ...where,
              processId: key,
              command: job.command,
              startedAt: job.startedAt,
            })),
          )
          .concat(
            kept.map((placed) => ({
              ...where,
              processId: placed.processId,
              command:
                placed.process.processGroup === undefined
                  ? `a background job started by ${placed.command}`
                  : `a background job started by ${placed.command}, in process group ${String(placed.process.processGroup)} (kill -- -${String(placed.process.processGroup)} ends it)`,
              startedAt: placed.startedAt,
            })),
          )
          .concat(
            serverJobsOf(session).map(({ held }) => ({
              ...where,
              processId: held.job,
              command: held.command,
              startedAt: held.startedAt,
            })),
          )
      })

    const endKeptJobs = (session: PlaceSession) =>
      Effect.gen(function* () {
        const kept = [...session.keptJobs.values()]
        session.keptJobs.clear()
        for (const placed of kept) yield* Scope.close(placed.scope, Exit.void)
        return kept.length
      })

    const servers = new Map<
      string,
      Deferred.Deferred<PlaceServer, PlaceFailure>
    >()
    const scriptProcesses = new Set<string>()
    const instances = new WeakMap<object, string>()
    const instanceOf = (session: PlaceSession) => {
      if (session.physical.instanceId !== undefined)
        return session.physical.instanceId
      const known = instances.get(session.physical)
      if (known !== undefined) return known
      const made = crypto.randomUUID()
      instances.set(session.physical, made)
      return made
    }
    const runningServers = new Map<string, PlaceServer>()
    const retiringServers = new Set<PlaceServer>()
    const carriedJobs = new Set<CarriedServerJobs>()

    const carriedFrom = new WeakSet<PlaceServer>()
    const carryJobsOf = (server: PlaceServer) => {
      if (server.jobs.size === 0 || carriedFrom.has(server)) return
      carriedFrom.add(server)
      carriedJobs.add({
        name: server.name,
        spaceId: server.owner.spaceId,
        placeId: server.owner.place.placeId,
        owner: server.owner,
        shared: server.shared,
        holder: server.holder,
        jobs: new Map(server.jobs),
        reportedAt: null,
      })
    }

    const newerReported = (server: PlaceServer) =>
      Effect.gen(function* () {
        if (carriedFrom.has(server) || server.retiringSince !== null) return
        const now = yield* Clock.currentTimeMillis
        for (const carried of carriedJobs)
          if (carried.reportedAt === null && takesCallsOf(carried, server))
            carried.reportedAt = now
      })

    const carriedSpent = (carried: CarriedServerJobs, now: number) =>
      carried.jobs.size === 0 ||
      (carried.reportedAt !== null &&
        now - carried.reportedAt >= Duration.toMillis(CARRIED_JOBS_KEPT))

    const dropCarriedJobs = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      for (const carried of carriedJobs)
        if (carriedSpent(carried, now)) carriedJobs.delete(carried)
    })

    const releaseEgress = (taskId: string, placeId: string, why: string) =>
      releaseHeldEgress(taskId, placeId).pipe(
        Effect.tap((released) =>
          released
            ? Effect.logInfo(
                "A Task ended, so the egress forwarder, certificate authority and outer client configuration kept for its place servers were removed.",
                { taskId, placeId, why },
              )
            : Effect.void,
        ),
        Effect.provide(captureServices),
        Effect.asVoid,
      )

    const retireServer = (server: PlaceServer, why: string) =>
      Effect.gen(function* () {
        if (server.retiringSince !== null) return
        const since = yield* Clock.currentTimeMillis
        server.retiringSince = since
        carryJobsOf(server)
        if (runningServers.get(server.key) === server) {
          runningServers.delete(server.key)
          servers.delete(server.key)
        }
        retiringServers.add(server)
        yield* Effect.gen(function* () {
          while (
            server.inFlight > 0 &&
            server.client.alive() &&
            (yield* Clock.currentTimeMillis) - since <
              Duration.toMillis(SHARED_SERVER_RETIRE_WAIT)
          )
            yield* Effect.sleep("100 millis")
          if (retiringServers.delete(server)) yield* stopServer(server, why)
        }).pipe(Effect.forkIn(ownerScope))
      })

    const stopServer = (server: PlaceServer, why: string) =>
      Effect.gen(function* () {
        if (server.retiringSince === null) carryJobsOf(server)
        if (runningServers.get(server.key) === server) {
          runningServers.delete(server.key)
          servers.delete(server.key)
        }
        yield* server.client.close
        yield* Effect.logInfo("A tool server in a place stopped.", {
          server: server.key,
          why,
        })
      })

    const serversOf = Effect.sync(() => [...runningServers.values()])

    const placeServicesReady = Effect.gen(function* () {
      const deadline =
        (yield* Clock.currentTimeMillis) +
        Duration.toMillis(PLACE_SERVICES_WAITED_FOR)
      while (
        (yield* Ref.get(toolServers)) === undefined &&
        (yield* Clock.currentTimeMillis) < deadline
      )
        yield* Effect.sleep("1 second")
    })

    const reviveOne = (
      api: TaskPlacesApi,
      held: HeldPlaceServer,
      cameBack?: true,
    ) =>
      Effect.gen(function* () {
        const task = yield* queries
          .getTask(held.taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (
          Option.isNone(task) ||
          task.value.settlement?.lifecycle === "terminal"
        ) {
          yield* endHandledPlaces(
            held.taskId,
            Option.isNone(task) ? TASK_GONE : TASK_SETTLED,
            { final: true, wake: true },
          )
          return
        }
        const revive = api.call({
          taskId: held.taskId,
          toolCallId: `revive:${held.serverId}`,
          placeId: placeKey(held.placeId, localComputer),
          person: task.value.identity.personId,
          services:
            servicesByTask.get(held.taskId) ?? (yield* Ref.get(wakeServices)),
          operation: {
            kind: "mcp.call",
            server: { serverId: held.serverId },
            name: held.wake,
            arguments: {},
          },
          judge: {
            local: undefined,
            intend: () => Effect.succeed({ disposition: "recorded" as const }),
            authorize: () => Effect.succeed({ allowed: true }),
            finish: () => Effect.void,
          },
        })
        let revived = yield* revive
        for (
          let tried = 1;
          !revived.ok &&
          revived.code !== "local" &&
          tried < HELD_SERVER_REVIVE_TRIES;
          tried += 1
        ) {
          yield* Effect.sleep(HELD_SERVER_REVIVE_RETRY)
          revived = yield* revive
        }
        yield* Effect.logInfo(
          cameBack === true
            ? "A Task's place server that held things in a place that came back was started again to take them over."
            : "A Task's place server that held things through the Gateway's restart was started again to take them over.",
          {
            taskId: held.taskId,
            placeId: held.placeId,
            serverId: held.serverId,
            ok: revived.ok,
            ...(revived.ok ? {} : { reason: revived.message }),
          },
        )
      }).pipe(
        Effect.provide(captureServices),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "A place server that held things before the Gateway restarted could not be taken over.",
            { taskId: held.taskId, cause: Cause.pretty(cause) },
          ),
        ),
      )

    const reviveHeldIn = (api: TaskPlacesApi, placeId: string) =>
      Effect.gen(function* () {
        const rows = Option.isNone(database)
          ? []
          : yield* wakeablePlaceHandles(database.value)
        const held = new Map<string, HeldPlaceServer>()
        for (const row of rows) {
          const at = atKey(row.placeKey)
          if (
            row.wakeTool === null ||
            at.computerId !== localComputer ||
            at.placeId !== placeId ||
            (yield* taskEnded(row.taskId)) ||
            [...runningServers.values()].some(
              (server) =>
                server.client.alive() &&
                server.name.endsWith(`\u0000plugin:${row.serverId}`) &&
                server.owner.place.key === row.placeKey &&
                (server.shared || server.owner.taskId === row.taskId),
            )
          )
            continue
          held.set(`${row.taskId}\u0000${row.serverId}`, {
            taskId: row.taskId,
            placeId,
            serverId: row.serverId,
            wake: row.wakeTool,
          })
        }
        if (held.size === 0) return
        yield* Effect.logInfo(
          "A place came back, so the servers that hold things there for its open Tasks are started again to take them over.",
          {
            placeId,
            servers: [...held.values()].map((one) => ({
              taskId: one.taskId,
              serverId: one.serverId,
            })),
          },
        )
        yield* placeServicesReady
        yield* Effect.forEach(
          held.values(),
          (one) => reviveOne(api, one, true),
          {
            discard: true,
            concurrency: "unbounded",
          },
        )
      }).pipe(
        Effect.provide(captureServices),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "The place servers that held things in a place that came back could not all be taken over.",
            { placeId, cause: Cause.pretty(cause) },
          ),
        ),
      )

    const wakeHeldServers = (api: TaskPlacesApi) =>
      Effect.gen(function* () {
        const rows = Option.isNone(database)
          ? []
          : yield* wakeablePlaceHandles(database.value)
        const held = new Map<string, HeldPlaceServer>()
        for (const row of rows) {
          const at = atKey(row.placeKey)
          if (row.wakeTool === null || at.computerId !== localComputer) continue
          held.set(`${row.taskId}\u0000${at.placeId}\u0000${row.serverId}`, {
            taskId: row.taskId,
            placeId: at.placeId,
            serverId: row.serverId,
            wake: row.wakeTool,
          })
        }
        const holding = new Set(
          [...held.values()].map((one) => `${one.taskId}\u0000${one.placeId}`),
        )
        for (const kept of yield* heldEgressTasks)
          if (
            !holding.has(`${kept.taskId}\u0000${kept.placeId}`) &&
            (yield* taskEnded(kept.taskId))
          )
            yield* releaseEgress(
              kept.taskId,
              kept.placeId,
              "its Task ended while no place server of it held things",
            )
        for (const taskId of new Set(yield* keptTasks))
          if (yield* taskEnded(taskId))
            yield* releaseKeepers(
              taskId,
              "its Task ended while no Gateway was running",
            )
        const open: Array<HeldPlaceServer> = []
        for (const one of held.values())
          if (!(yield* taskEnded(one.taskId))) open.push(one)
        if (open.length === 0) return
        yield* placeServicesReady
        yield* Effect.forEach(open, (one) => reviveOne(api, one), {
          discard: true,
          concurrency: "unbounded",
        })
      }).pipe(
        Effect.provide(captureServices),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "The place servers that held things before the Gateway restarted could not all be taken over.",
            { cause: Cause.pretty(cause) },
          ),
        ),
      )

    const heldFolder = Effect.gen(function* () {
      const path = yield* Path.Path
      return path.join(outerRuntimeRoots(path).dataRoot, "held-place-servers")
    })

    const keepersFolder = Effect.map(heldFolder, (folder) =>
      folder.endsWith("/") ? `${folder}keepers` : `${folder}/keepers`,
    )

    const keeperFolderOf = (
      taskId: string,
      placeId: string,
      serverId: string,
    ) =>
      Effect.map(
        keepersFolder,
        (folder) =>
          `${folder}/${Buffer.from(`${taskId}\u0000${placeId}\u0000${serverId}`).toString("base64url")}`,
      )

    const keptPlugins = new Map<string, Deferred.Deferred<string, Error>>()

    const keptPluginOf = (packageRoot: string, root: string) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const target = path.join(root, path.basename(packageRoot))
        for (;;) {
          const running = keptPlugins.get(target)
          if (running === undefined) break
          const awaited = yield* Deferred.await(running).pipe(Effect.exit)
          if (Exit.isSuccess(awaited)) return awaited.value
          if (keptPlugins.get(target) === running) return yield* awaited
        }
        const made = yield* Deferred.make<string, Error>()
        return yield* Effect.uninterruptibleMask((restore) =>
          Effect.sync(() => keptPlugins.set(target, made)).pipe(
            Effect.andThen(
              restore(
                Effect.gen(function* () {
                  if (yield* fs.exists(target)) return target
                  yield* fs.makeDirectory(root, {
                    recursive: true,
                    mode: 0o700,
                  })
                  const staged = path.join(root, keptCopyStagingName())
                  yield* fs.copy(packageRoot, staged)
                  yield* fs.rename(staged, target)
                  return target
                }).pipe(Effect.mapError((cause) => new Error(String(cause)))),
              ),
            ),
            Effect.onExit((exit) =>
              Effect.gen(function* () {
                if (Exit.isFailure(exit) && keptPlugins.get(target) === made)
                  keptPlugins.delete(target)
                yield* Deferred.done(
                  made,
                  Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
                    ? Exit.fail(
                        new Error("Copying the plugin server was interrupted."),
                      )
                    : exit,
                )
              }),
            ),
          ),
        )
      })

    const keepOf = (input: {
      readonly session: PlaceSession
      readonly serverId: string
      readonly packageRoot: string
      readonly runtime: string | undefined
      readonly packs: ReadonlyArray<string>
      readonly stateFolder: string | undefined
      readonly compare: boolean
    }) =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const held = yield* heldFolder
        const runtimes = path.join(held, "runtimes")
        const linux = process.platform === "linux"
        const plugins = path.join(
          held,
          "plugins",
          placeServerPart(input.serverId),
        )
        const copy =
          linux && input.runtime !== undefined
            ? yield* keptCopyOf(input.runtime, runtimes)
            : undefined
        const packageRoot = linux
          ? yield* keptPluginOf(input.packageRoot, plugins)
          : input.packageRoot
        const keep: PlaceServerKeep = {
          folder: yield* keeperFolderOf(
            input.session.taskId,
            input.session.place.placeId,
            input.serverId,
          ),
          reads: linux
            ? [plugins, runtimes, ...input.packs]
            : [
                path.dirname(input.packageRoot),
                runtimePackStoreRoot(path),
                runtimes,
              ],
          needs: [
            packageRoot,
            ...(copy === undefined ? [] : [path.dirname(copy)]),
            ...input.packs,
            ...(input.stateFolder === undefined ? [] : [input.stateFolder]),
          ],
          copies: runtimes,
          compare: input.compare,
          taskOwn: [
            input.session.folder,
            ...copiedFolderPaths(input.session).map((copied) => copied.path),
          ],
        }
        const kept: KeptServer = { keep, runtime: copy, packageRoot }
        return kept
      }).pipe(
        Effect.provide(captureServices),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "A Task's place server could not be given a sandbox kept outside the Gateway, so on this computer it ends with the Gateway.",
            { taskId: input.session.taskId, cause: Cause.pretty(cause) },
          ).pipe(
            Effect.as({
              unkept: `it could not be given a sandbox kept outside Outer: ${reasonOf(Cause.squash(cause))}`,
            }),
          ),
        ),
      )

    const sweepKeptRuntimes = Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const keepers = yield* keepersFolder
      const held = yield* heldFolder
      const runtimes = path.join(held, "runtimes")
      const plugins = path.join(held, "plugins")
      const named = new Set(
        [...keptCopiesInUse()].map((copy) => path.dirname(copy)),
      )
      for (const target of keptPlugins.keys()) named.add(target)
      for (const name of yield* fs
        .readDirectory(keepers)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))) {
        const kept = Schema.decodeUnknownOption(KeptBindsSchema)(
          yield* fs
            .readFileString(path.join(keepers, name, "keeper.json"))
            .pipe(Effect.orElseSucceed(() => "")),
        )
        if (Option.isNone(kept)) continue
        for (const need of kept.value.needs ?? []) named.add(need)
        if (kept.value.init !== undefined)
          named.add(path.dirname(kept.value.init))
      }
      if (Option.isSome(database))
        for (const executable of yield* placeServerHolderExecutables(
          database.value,
        ).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => [])))
          named.add(path.dirname(executable))
      const inUse = (folder: string) =>
        [...named].some(
          (entry) => entry === folder || entry.startsWith(`${folder}/`),
        )
      const swept = (name: string, folder: string) =>
        name.startsWith(KEPT_COPY_STAGING_PREFIX)
          ? keptCopyStagingLeftBehind(name)
          : !inUse(folder)
      let staging = 0
      for (const name of yield* fs
        .readDirectory(runtimes)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => [])))
        if (swept(name, path.join(runtimes, name))) {
          if (keptCopyStagingLeftBehind(name)) staging += 1
          yield* fs.remove(path.join(runtimes, name), {
            recursive: true,
            force: true,
          })
        }
      for (const server of yield* fs
        .readDirectory(plugins)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => [])))
        for (const version of yield* fs
          .readDirectory(path.join(plugins, server))
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => [])))
          if (swept(version, path.join(plugins, server, version))) {
            if (keptCopyStagingLeftBehind(version)) staging += 1
            yield* fs.remove(path.join(plugins, server, version), {
              recursive: true,
              force: true,
            })
          }
      if (staging > 0)
        yield* Effect.logInfo(
          "Copies an earlier Gateway was making for kept place servers when it stopped were removed.",
          { folders: staging },
        )
    }).pipe(sweepingKeptCopies)

    let keptSweepOwed = true
    yield* Effect.gen(function* () {
      if (!keptSweepOwed) return
      keptSweepOwed = false
      yield* sweepKeptRuntimes
    }).pipe(
      Effect.provide(captureServices),
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "The copies kept for place servers could not be swept.",
          { cause: Cause.pretty(cause) },
        ),
      ),
      Effect.repeat(Schedule.spaced(PLACE_SWEEP_EVERY)),
      Effect.delay(PLACE_SWEEP_EVERY),
      Effect.forkIn(ownerScope),
    )

    const releaseKeepers = (taskId: string, why: string) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const folder = yield* keepersFolder
        for (const name of yield* fs
          .readDirectory(folder)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))) {
          const [kept] = Buffer.from(name, "base64url")
            .toString("utf8")
            .split("\u0000")
          if (kept !== taskId) continue
          yield* fs.remove(path.join(folder, name), {
            recursive: true,
            force: true,
          })
          yield* Effect.logInfo(
            "A Task ended, so the sandbox kept for one of its place servers was let go, with what still ran in it.",
            { taskId, why },
          )
        }
        keptSweepOwed = true
      }).pipe(
        Effect.provide(captureServices),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "The sandbox kept for a Task's place server could not be let go.",
            { taskId, cause: Cause.pretty(cause) },
          ),
        ),
      )

    const keptTasks = Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      return (yield* fs
        .readDirectory(yield* keepersFolder)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))).flatMap(
        (name) =>
          Buffer.from(name, "base64url").toString("utf8").split("\u0000")[0] ??
          [],
      )
    }).pipe(Effect.provide(captureServices))

    const sessionEgressHeld = (session: PlaceSession) =>
      Effect.gen(function* () {
        const proxyAuthorization = proxyAuthorizationOf(session.environment)
        if (Option.isNone(egressBroker) || proxyAuthorization === undefined)
          return undefined
        const kept = yield* egressBroker.value.keepAuthority({
          taskId: session.taskId,
          proxyAuthorization,
        })
        if (Option.isNone(kept)) {
          yield* Effect.logInfo(
            "A Task's place server starts with its session's own egress, since the session has no certificate authority of its own to keep.",
            { taskId: session.taskId, placeId: session.place.placeId },
          )
          return undefined
        }
        const held = yield* holdEgress({
          taskId: session.taskId,
          placeId: session.place.placeId,
          environment: session.environment,
          certificateAuthorities: kept.value.certificateAuthorities,
        })
        return Option.getOrUndefined(held)
      }).pipe(
        Effect.tapCause(() =>
          releaseHeldEgress(session.taskId, session.place.placeId),
        ),
        Effect.provide(captureServices),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "A Task's place server starts with its session's own egress, which does not outlive the Gateway, since a forwarder could not be held for it.",
            {
              taskId: session.taskId,
              placeId: session.place.placeId,
              cause: Cause.pretty(cause),
            },
          ).pipe(Effect.as(undefined)),
        ),
      )

    const serverHolds = (server: PlaceServer) =>
      server.client.alive() && (server.holds > 0 || server.jobs.size > 0)

    const replacing = (server: PlaceServer) =>
      Effect.sync(() => {
        for (const other of runningServers.values())
          if (other.name === server.name) other.replaced = other !== server
      })

    const stopReplacedServers = Effect.gen(function* () {
      for (const server of yield* serversOf) {
        if (!server.replaced || server.inFlight > 0 || serverHolds(server))
          continue
        yield* forgetEndedTurns(queries, server.turns)
        if (
          server.replaced &&
          server.inFlight + server.turns.size + server.jobs.size === 0
        )
          yield* stopServer(
            server,
            "a newer version replaced it and no turn uses it",
          )
      }
    })

    const endTaskInServers = (
      session: PlaceSession,
      why: string,
      ending: "final" | "stopped",
    ) =>
      Effect.gen(function* () {
        for (const watching of session.watching)
          yield* Fiber.interrupt(watching)
        for (const server of yield* serversOf)
          if (
            server.owner.place.placeId === session.place.placeId &&
            server.tasks.delete(session.taskId)
          ) {
            server.turns.delete(session.taskId)
            yield* server.client.notify(PLACE_TASK_ENDED_MCP_METHOD, {
              task: session.taskId,
              why,
            })
          }
        if (ending === "final")
          yield* releaseEgress(session.taskId, session.place.placeId, why)
      })

    const endHeldWithoutSession = (taskId: string, placeId: string) =>
      Effect.gen(function* () {
        const ended = yield* taskEnded(taskId)
        const told = new Set<string>()
        if (ended)
          for (const server of yield* serversOf)
            if (
              server.owner.place.placeId === placeId &&
              server.tasks.delete(taskId)
            ) {
              server.turns.delete(taskId)
              told.add(server.name.slice(server.name.lastIndexOf("\u0000") + 1))
              if (server.client.alive())
                yield* server.client.notify(PLACE_TASK_ENDED_MCP_METHOD, {
                  task: taskId,
                  why: TASK_COMPUTER_CLOSED,
                })
            }
        if (Option.isNone(database)) return true
        const recorded = yield* placeServerHoldersOfTaskPlace(database.value, {
          taskId,
          placeId,
        }).pipe(Effect.orElseSucceed(() => []))
        const holders = yield* Effect.filter(recorded, (holder) =>
          observeLocalProcessBirth(holder.processId).pipe(
            Effect.map((birth) => birth === holder.birthIdentity),
            Effect.orElseSucceed(() => false),
          ),
        ).pipe(Effect.provide(captureServices))
        if (holders.length === 0) {
          if (told.size > 0)
            yield* Effect.logInfo(
              "A Task's computer told this one that the Task ended, and the place servers here that served it were told.",
              { taskId, placeId, servers: [...told] },
            )
          return true
        }
        if (!ended) return false
        const outcomes: Array<string> = []
        for (const holder of holders)
          if (!told.has(holder.serverKey))
            outcomes.push(
              yield* stopRecordedHolder(
                {
                  ownerKind: "task",
                  ownerId: taskId,
                  placeId,
                  serverKey: holder.serverKey,
                },
                undefined,
                "ended",
              ).pipe(Effect.orElseSucceed(() => "kept" as const)),
            )
        yield* Effect.logInfo(
          "A Task's computer told this one that the Task ended, so the place servers here that served it were told and the processes holding things only for it were stopped.",
          { taskId, placeId, servers: [...told], holders: outcomes },
        )
        return true
      })

    const endTaskPorts = (taskId: string) =>
      Effect.gen(function* () {
        waitingPorts.delete(taskId)
        for (const holder of [
          ...sessionsOfTask(taskId, undefined),
          ...remotesOfTask(taskId, undefined),
        ])
          yield* closeSessionPorts(holder, TASK_SETTLED)
      })

    const tellTaskEnded = (taskId: string, why: string) =>
      Effect.gen(function* () {
        yield* endTaskPorts(taskId)
        yield* endHandledPlaces(taskId, why, { final: true, wake: true })
        const told = new Set<PlaceServer>()
        for (const server of yield* serversOf) {
          if (!server.tasks.delete(taskId)) continue
          server.turns.delete(taskId)
          if (!server.client.alive()) continue
          yield* server.client.notify(PLACE_TASK_ENDED_MCP_METHOD, {
            task: taskId,
            why,
          })
          told.add(server)
        }
        forgetServerJobsOf(taskId)
        return told
      })

    const taskEnded = (taskId: string) =>
      queries.getTask(taskId).pipe(
        Effect.map(
          (task) =>
            Option.isNone(task) ||
            task.value.settlement?.lifecycle === "terminal",
        ),
        Effect.orElseSucceed(() => false),
      )

    const tellEndedTasks = Effect.gen(function* () {
      const served = new Set(
        (yield* serversOf).flatMap((server) => [...server.tasks]),
      )
      for (const taskId of served)
        if (yield* taskEnded(taskId)) yield* tellTaskEnded(taskId, TASK_SETTLED)
    })

    const serverSecrets = new Map<string, string>()

    const routes = yield* placeHandleRoutes
    const handlesByTask = new Map<string, Map<string, ServerHandles>>()

    const handlesStoreWarning = (taskId: string) => (cause: unknown) =>
      Effect.logWarning(
        "A Task's place handles could not be kept in the store; they last until the Gateway stops.",
        { taskId, cause: String(cause) },
      )

    const loadHandles = (taskId: string) =>
      Effect.gen(function* () {
        const known = handlesByTask.get(taskId)
        if (known !== undefined || Option.isNone(database)) return known
        const rows = yield* placeHandlesOfTask(database.value, taskId).pipe(
          Effect.catchCause((cause) =>
            handlesStoreWarning(taskId)(Cause.pretty(cause)).pipe(
              Effect.as(noHandleRows),
            ),
          ),
        )
        if (rows.length === 0) return undefined
        const held = new Map<string, ServerHandles>()
        for (const row of rows) {
          const server = held.get(row.serverId) ?? {
            handles: {
              argument: row.argument,
              ...(row.listTool === null ? {} : { list: row.listTool }),
            },
            wake: row.wakeTool ?? undefined,
            ids: new Map<string, HeldHandle>(),
          }
          server.ids.set(row.handleId, {
            key: row.placeKey,
            vm: row.vm ?? undefined,
            mode: row.mode ?? undefined,
            spaceId: row.spaceId,
            releaseOn: row.releaseOn,
            ended: row.endedReason ?? undefined,
            endedListed: row.endedListed,
            stopOwed: row.stopOwedWhy !== null,
          })
          held.set(row.serverId, server)
        }
        const raced = handlesByTask.get(taskId)
        if (raced !== undefined) return raced
        handlesByTask.set(taskId, held)
        return held
      })

    const restoredAttempts = new Map<string, string>()
    const closedHandle = "it was closed in its original Place"

    const handlesForAttempt = (ask: PlaceHandleAsk) =>
      Effect.gen(function* () {
        const local = yield* loadHandles(ask.taskId)
        if (restoredAttempts.get(ask.taskId) === ask.attemptId) return local
        const task = yield* queries
          .getTask(ask.taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(task)) return local
        const restored = yield* routes.read(task.value).pipe(Effect.option)
        if (Option.isNone(restored)) return local
        const held =
          handlesByTask.get(ask.taskId) ??
          local ??
          new Map<string, ServerHandles>()
        for (const route of restored.value) {
          const server = held.get(route.serverId) ?? {
            handles: {
              argument: route.argument,
              ...(route.list === null ? {} : { list: route.list }),
            },
            wake: route.wake ?? undefined,
            ids: new Map<string, HeldHandle>(),
          }
          const original = server.ids.get(route.handleId)
          const key = keyOf(route)
          const vm = route.vm ?? undefined
          if (original) {
            if (
              original.key !== key ||
              original.vm !== vm ||
              server.handles.argument !== route.argument
            )
              original.ended = "the recorded Places disagree"
            else if (route.ended) original.ended ??= closedHandle
            continue
          }
          server.ids.set(route.handleId, {
            key,
            vm,
            spaceId: task.value.spaceRef.spaceId,
            mode: route.mode ?? undefined,
            releaseOn: route.releaseOn,
            ended: route.ended ? closedHandle : undefined,
            endedListed: false,
            stopOwed: false,
          })
          held.set(route.serverId, server)
        }
        restoredAttempts.set(ask.taskId, ask.attemptId)
        if (held.size === 0) return undefined
        handlesByTask.set(ask.taskId, held)
        return held
      })

    const stopEndedTaskHolders = (taskId: string) =>
      Effect.gen(function* () {
        if (Option.isNone(database) || !(yield* taskEnded(taskId))) return
        for (const holder of yield* placeServerHolders(database.value).pipe(
          Effect.orElseSucceed(() => []),
        ))
          if (holder.ownerKind === "task" && holder.ownerId === taskId)
            yield* stopRecordedHolder(holder, undefined, "ended").pipe(
              Effect.catchCause((cause) =>
                holderStoreWarning(Cause.pretty(cause)),
              ),
            )
      })

    const forgetTaskHolders = (taskId: string) =>
      Option.isNone(database)
        ? Effect.void
        : forgetTaskPlaceServerHolders(database.value, taskId).pipe(
            Effect.catchCause((cause) =>
              holderStoreWarning(Cause.pretty(cause)),
            ),
          )

    const endEndedHandles = Effect.gen(function* () {
      if (Option.isNone(database)) return
      const taskIds = yield* taskIdsWithPlaceHandles(database.value)
      if (taskIds.length === 0) return
      const owedStops = new Map(
        (yield* owedPlaceHandleStops(database.value)).map(
          (owed) => [owed.taskId, owed.why] as const,
        ),
      )
      yield* placeServicesReady
      for (const taskId of taskIds) {
        if (yield* taskEnded(taskId)) {
          yield* endHandledPlaces(taskId, TASK_SETTLED, {
            final: true,
            wake: true,
          })
          continue
        }
        const why = owedStops.get(taskId)
        if (why !== undefined)
          yield* endHandledPlaces(taskId, why, { final: false, wake: true })
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "The place servers that hold things for Tasks that ended or were stopped could not all be told at start.",
          { taskId: undefined, cause: Cause.pretty(cause) },
        ),
      ),
    )

    const noteHandle = (
      given: PlaceCall,
      place: PlaceRef | undefined,
      result: PlaceCallResult,
    ) =>
      Effect.gen(function* () {
        const server = given.pluginServer
        const handles = server?.handles
        if (
          server === undefined ||
          handles === undefined ||
          place === undefined ||
          !result.ok ||
          result.answer.kind !== "mcp.call"
        )
          return undefined
        const meta = decodeHandleResult(result.answer.result)
        if (Option.isNone(meta)) return undefined
        const primary = meta.value._meta[PLACE_HANDLE_META]
        const listed = new Set(meta.value._meta[PLACE_LISTED_HANDLES_META])
        const updates: PlaceHandleMeta[] = []
        if (primary) {
          updates.push(primary)
          listed.delete(primary.id)
        }
        for (const id of listed) updates.push({ id })
        if (updates.length === 0) return undefined
        const task = yield* queries
          .getTask(given.taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(task)) return undefined
        const spaceId = task.value.spaceRef.spaceId
        yield* loadHandles(given.taskId)
        const defaults = resolveHandleDefaults(handles, {
          serverId: server.serverId,
          runsOnGateway: false,
        })
        for (const madeHandle of updates) {
          const closing =
            madeHandle.action === "close" || madeHandle.action === "detach"
          const held =
            handlesByTask.get(given.taskId) ?? new Map<string, ServerHandles>()
          const ids =
            held.get(server.serverId)?.ids ?? new Map<string, HeldHandle>()
          const known = ids.get(madeHandle.id)
          const conflict =
            "The tool returned a session ID already bound to a different or ended session. Check the original Place before trying again."
          if (
            known &&
            (known.key !== place.key ||
              known.vm !== place.vm ||
              known.spaceId !== spaceId ||
              (!closing && known.ended !== undefined))
          )
            return conflict
          if (known && listed.has(madeHandle.id)) continue
          const binding = {
            serverId: server.serverId,
            handleId: madeHandle.id,
            placeId: place.placeId,
            computerId: place.computerId,
            vm: place.vm ?? null,
            argument: handles.argument,
            list: handles.list ?? null,
            wake: server.wake ?? null,
            mode: known?.mode ?? madeHandle.mode ?? null,
            releaseOn: known?.releaseOn ?? defaults.releaseOn,
            ended: closing,
          }
          if (Option.isSome(database)) {
            const store = database.value
            const row = {
              taskId: given.taskId,
              spaceId,
              serverId: server.serverId,
              handleId: madeHandle.id,
              placeKey: place.key,
            }
            const saved = yield* (
              closing
                ? endPlaceHandlesOfServer(store, {
                    ...row,
                    reason: closedHandle,
                  }).pipe(Effect.as(true))
                : recordPlaceHandle(store, {
                    ...row,
                    personId: task.value.identity.personId,
                    kind: madeHandle.kind ?? defaults.kind,
                    argument: binding.argument,
                    listTool: binding.list,
                    wakeTool: binding.wake,
                    vm: binding.vm,
                    mode: binding.mode,
                    label: madeHandle.label ?? null,
                    sharing: defaults.sharing,
                    inherit: madeHandle.inherit ?? defaults.inherit,
                    releaseOn: binding.releaseOn,
                    destroyWhen: defaults.destroyWhen,
                    blocksSettle: defaults.blocksSettle,
                    restricted:
                      task.value.tools !== undefined ||
                      task.value.replyOnly === true,
                    recordedAtMillis: yield* Clock.currentTimeMillis,
                  })
            ).pipe(
              Effect.catchCause((cause) =>
                handlesStoreWarning(given.taskId)(Cause.pretty(cause)).pipe(
                  Effect.as(false),
                ),
              ),
            )
            if (!saved) return conflict
          }
          const recorded = yield* routes
            .record(task.value, binding)
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning(
                  "This Gateway could not confirm the Place session update with the lead.",
                  { taskId: given.taskId, cause: String(cause) },
                ).pipe(Effect.as(undefined)),
              ),
            )
          const current = handlesByTask.get(given.taskId) ?? held
          const active = current.get(server.serverId)?.ids ?? ids
          active.set(madeHandle.id, {
            key: place.key,
            vm: place.vm,
            mode: binding.mode ?? undefined,
            spaceId,
            releaseOn: binding.releaseOn,
            ended:
              recorded === false
                ? conflict
                : closing
                  ? closedHandle
                  : undefined,
            endedListed: false,
            stopOwed: false,
          })
          current.set(server.serverId, {
            handles,
            wake: server.wake,
            ids: active,
          })
          handlesByTask.set(given.taskId, current)
          if (recorded === false) return conflict
        }
        if (yield* taskEnded(given.taskId))
          yield* endHandledPlaces(given.taskId, TASK_SETTLED, {
            final: true,
            wake: false,
          })
        return undefined
      })

    const handledServersIn = (input: {
      readonly taskId: string
      readonly serverId: string
      readonly at: HeldHandle
    }) =>
      [...runningServers.values()].filter(
        (server) =>
          server.client.alive() &&
          server.name.endsWith(`\u0000plugin:${input.serverId}`) &&
          server.owner.place.key === input.at.key &&
          server.owner.spaceId === input.at.spaceId &&
          (server.shared || server.owner.taskId === input.taskId),
      )

    const commandServerOf = (server: PlaceServer): PluginCommandServer => ({
      place: server.owner.place.name,
      client: server.client,
      streams: server.streams,
    })

    const remotePluginTargets = (input: PluginCommandInput) =>
      Effect.gen(function* () {
        const live = Option.isNone(database)
          ? [...handlesByTask].flatMap(([taskId, held]) =>
              [...(held.get(input.serverId)?.ids ?? [])].flatMap(
                ([handleId, at]) =>
                  at.ended === undefined && at.spaceId === input.spaceId
                    ? [{ taskId, handleId, placeKey: at.key }]
                    : [],
              ),
            )
          : yield* liveHandlesOfServerInSpace(database.value, {
              spaceId: input.spaceId,
              serverId: input.serverId,
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "The place handles of a plugin's server could not be read, so its command reaches only this computer's places.",
                  { serverId: input.serverId, cause: Cause.pretty(cause) },
                ).pipe(Effect.as(noHandleRows)),
              ),
              Effect.map((rows) =>
                rows.map(({ taskId, handleId, placeKey }) => ({
                  taskId,
                  handleId,
                  placeKey,
                })),
              ),
            )
        const heldElsewhere = (input.held ?? [])
          .filter((held) => held.spaceId === input.spaceId)
          .map((held) => ({
            taskId: held.taskId,
            handleId: held.handleId,
            placeKey: held.key,
          }))
        const named = new Set(input.argv)
        const exact = [...live, ...heldElsewhere].filter((row) =>
          named.has(row.handleId),
        )
        const chosen = (
          exact.length > 0 ? exact : [...live, ...heldElsewhere]
        ).filter((row) => atKey(row.placeKey).computerId !== localComputer)
        const byKey = new Map<string, Array<string>>()
        for (const row of chosen) {
          const tasks = byKey.get(row.placeKey) ?? []
          if (!tasks.includes(row.taskId)) tasks.push(row.taskId)
          byKey.set(row.placeKey, tasks)
        }
        return [...byKey].map(([key, tasks]) => ({ key, tasks }))
      })

    const sendPluginStep = (
      session: Pick<RemoteSession, "place" | "personId" | "taskId">,
      action: PlacePeerAction,
    ) =>
      Option.isNone(link)
        ? Effect.fail(
            unreachable(
              session.place,
              "this computer cannot reach its other computers",
            ),
          )
        : link.value
            .send({
              computerId: session.place.computerId,
              computer: session.place.computer,
              personId: session.personId,
              taskId: session.taskId,
              placeId: session.place.placeId,
              action,
            })
            .pipe(
              Effect.mapError((cause: PlacePeerFailure) =>
                cause.callUnknown === true
                  ? new PlaceFailure({
                      code: "refused",
                      message: `Update Outer on ${session.place.computer}: it cannot take a plugin's command from the outer command yet, so nothing ran there.`,
                    })
                  : peerFailure(session, cause, "unreachable"),
              ),
              Effect.flatMap((reply) =>
                reply.kind === "refused"
                  ? Effect.fail(
                      new PlaceFailure({
                        code: "refused",
                        message: reply.message,
                      }),
                    )
                  : Effect.succeed(reply),
              ),
            )

    const askRemotePluginServers = (
      input: PluginCommandInput,
      target: { readonly key: string; readonly tasks: ReadonlyArray<string> },
    ) =>
      Effect.gen(function* () {
        const failed = (place: string, message: string) =>
          ({
            kind: "outputs",
            outputs: [{ place, exitCode: 1, output: message }],
          }) satisfies PluginCommandOutcome
        const taskId = target.tasks[0]
        if (taskId === undefined) return failed(target.key, "")
        const resolved = yield* resolvePlace(taskId, target.key).pipe(
          Effect.result,
        )
        if (Result.isFailure(resolved))
          return failed(target.key, resolved.failure.message)
        const session = {
          place: resolved.success.place,
          personId: input.personId,
          taskId,
        }
        const where = session.place.name
        const asked = yield* sendPluginStep(session, {
          kind: "plugin_command",
          serverId: input.serverId,
          tasks: [...target.tasks],
          argv: [...input.argv],
          stream: input.stream,
          cols: input.cols,
          rows: input.rows,
        }).pipe(Effect.result)
        if (Result.isFailure(asked)) return failed(where, asked.failure.message)
        const reply = asked.success
        if (reply.kind !== "plugin_command")
          return failed(
            where,
            `${session.place.computer} answered a plugin's command with ${reply.kind}.`,
          )
        if (reply.streaming === true)
          return yield* remotePluginStream({
            place: where,
            stream: input.stream,
            send: (action) => sendPluginStep(session, action),
            heard: input.heard,
            notDelivered: (failure) => failure.code === "unreachable",
          })
        return {
          kind: "outputs",
          outputs: reply.outputs.map((output) => ({ ...output, place: where })),
        } satisfies PluginCommandOutcome
      })

    type AskedHandles = {
      readonly serverId: string
      readonly handleIds: ReadonlyArray<string>
      readonly spaceIds: ReadonlyArray<string>
      readonly every: string | undefined
    }

    const handlesHeldHere = (input: AskedHandles) =>
      Effect.gen(function* () {
        const named = input.handleIds.length > 0 && input.spaceIds.length > 0
        const rows = Option.isSome(database)
          ? yield* Effect.all([
              named
                ? liveHandlesNamed(database.value, input)
                : Effect.succeed(noHandleRows),
              input.every === undefined
                ? Effect.succeed(noHandleRows)
                : liveHandlesOfServerInSpace(database.value, {
                    spaceId: input.every,
                    serverId: input.serverId,
                  }),
            ]).pipe(
              Effect.map((found) =>
                found.flat().map(({ spaceId, taskId, handleId, placeKey }) => ({
                  spaceId,
                  taskId,
                  handleId,
                  placeKey,
                })),
              ),
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "The place handles a person's outer command looks for could not be read, so it reaches only the places this computer runs servers in.",
                  { serverId: input.serverId, cause: Cause.pretty(cause) },
                ).pipe(Effect.as([])),
              ),
            )
          : [...handlesByTask].flatMap(([taskId, held]) =>
              [...(held.get(input.serverId)?.ids ?? [])].flatMap(
                ([handleId, at]) =>
                  at.ended === undefined &&
                  ((input.handleIds.includes(handleId) &&
                    input.spaceIds.includes(at.spaceId)) ||
                    at.spaceId === input.every)
                    ? [
                        {
                          spaceId: at.spaceId,
                          taskId,
                          handleId,
                          placeKey: at.key,
                        },
                      ]
                    : [],
              ),
            )
        const seen = new Set<string>()
        return rows.filter((row) => {
          const key = `${row.taskId}\u0000${row.handleId}`
          if (seen.has(key)) return false
          seen.add(key)
          return true
        })
      })

    const handlesHeldOn = (
      personId: string,
      computer: { readonly computerId: string; readonly name: string },
      asked: AskedHandles,
    ) =>
      Effect.gen(function* () {
        const missed = (reason: string): PluginHandlesFound => ({
          held: [],
          unasked: [reason],
        })
        if (Option.isNone(link))
          return missed(
            `${computer.name} was not asked: this computer cannot reach its other computers`,
          )
        const answered = yield* link.value
          .send({
            computerId: computer.computerId,
            computer: computer.name,
            personId,
            taskId: `person-command:${crypto.randomUUID()}`,
            placeId: "person-command",
            action: {
              kind: "plugin_handles",
              serverId: asked.serverId,
              handles: [...asked.handleIds],
              spaces: [...asked.spaceIds],
              ...(asked.every === undefined ? {} : { every: asked.every }),
            },
          })
          .pipe(
            Effect.timeoutOption(PLUGIN_HANDLES_ANSWERED_WITHIN),
            Effect.result,
          )
        if (Result.isFailure(answered))
          return missed(
            answered.failure.callUnknown === true
              ? `Update Outer on ${computer.name}: it cannot look for what a plugin's command names yet, so it was not asked`
              : `${computer.name} was not asked: ${answered.failure.message.replace(/\.$/u, "")}`,
          )
        if (Option.isNone(answered.success))
          return missed(`${computer.name} did not answer within 8 seconds`)
        const reply = answered.success.value
        if (reply.kind !== "plugin_handles")
          return missed(
            reply.kind === "refused"
              ? `${computer.name} refused: ${reply.message.replace(/\.$/u, "")}`
              : `${computer.name} answered with ${reply.kind}`,
          )
        return {
          held: reply.held.map(
            (row): PluginHandleHeld => ({
              spaceId: row.spaceId,
              taskId: row.taskId,
              handleId: row.handleId,
              key: keyOf(atKeyOn(row.place, computer.computerId)),
            }),
          ),
          unasked: [],
        } satisfies PluginHandlesFound
      })

    const pluginHandles = (input: PluginHandlesInput) =>
      Effect.gen(function* () {
        const asked: AskedHandles = {
          serverId: input.serverId,
          handleIds: [...new Set(input.words.filter((word) => word !== ""))],
          spaceIds: input.spaceIds,
          every: input.every,
        }
        const named = (row: { readonly handleId: string }) =>
          asked.handleIds.includes(row.handleId)
        if (
          asked.every === undefined &&
          (asked.handleIds.length === 0 || asked.spaceIds.length === 0)
        )
          return { held: [], unasked: [] } satisfies PluginHandlesFound
        const here = (yield* handlesHeldHere(asked)).map(
          (row): PluginHandleHeld => ({
            spaceId: row.spaceId,
            taskId: row.taskId,
            handleId: row.handleId,
            key: row.placeKey,
          }),
        )
        if (here.some(named))
          return {
            held: here.filter(named),
            unasked: [],
          } satisfies PluginHandlesFound
        const others = (yield* computersNow).filter(
          (computer) => computer.computerId !== localComputer,
        )
        const answers = yield* Effect.forEach(
          others,
          (computer) => handlesHeldOn(input.personId, computer, asked),
          { concurrency: "unbounded" },
        )
        return {
          held: [...here, ...answers.flatMap((answer) => answer.held)],
          unasked: answers.flatMap((answer) => answer.unasked),
        } satisfies PluginHandlesFound
      })

    const owedEndings = new Map<
      string,
      { why: string; final: boolean; failures: number; scheduled: boolean }
    >()

    const stoppedReason = (why: string) =>
      `the Task's run was stopped (${why.replace(/\.$/u, "")}), which closed it`

    const markStopOwed = (taskId: string, why: string) =>
      Effect.gen(function* () {
        const held = yield* loadHandles(taskId)
        if (held === undefined) return
        const reason = stoppedReason(why)
        for (const server of held.values())
          for (const at of server.ids.values())
            if (at.releaseOn === "attempt_stop" && at.ended === undefined) {
              at.ended = reason
              at.endedListed = false
              at.stopOwed = true
            }
        if (Option.isSome(database))
          yield* owePlaceHandleStops(database.value, {
            taskId,
            why,
            reason,
          }).pipe(
            Effect.catchCause((cause) =>
              handlesStoreWarning(taskId)(Cause.pretty(cause)),
            ),
          )
      })

    const askHolder = (
      running: PlaceServer,
      taskId: string,
      why: string,
      stopped: ReadonlyArray<string> | undefined,
    ) =>
      running.client
        .request(
          stopped === undefined
            ? PLACE_TASK_END_MCP_METHOD
            : PLACE_TASK_STOP_MCP_METHOD,
          stopped === undefined
            ? { task: taskId, why }
            : { task: taskId, why, held: [...stopped] },
        )
        .pipe(
          Effect.timeout(PLACE_TASK_END_WITHIN),
          Effect.map((answer) => Option.isSome(decodeTaskEndAnswer(answer))),
          Effect.orElseSucceed(() => false),
        )

    const wakeHolder = (
      taskId: string,
      key: string,
      serverId: string,
      wake: string,
    ) =>
      Effect.gen(function* () {
        const task = yield* queries
          .getTask(taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(task)) return false
        const woken = yield* call({
          taskId,
          toolCallId: `task-ended:${key}:${serverId}:${String(yield* Clock.currentTimeMillis)}`,
          placeId: exactPlaceName(key),
          person: task.value.identity.personId,
          services: servicesByTask.get(taskId),
          operation: {
            kind: "mcp.call",
            server: { serverId },
            name: wake,
            arguments: {},
          },
          judge: {
            local: undefined,
            intend: () => Effect.succeed({ disposition: "recorded" as const }),
            authorize: () => Effect.succeed({ allowed: true }),
            finish: () => Effect.void,
          },
        })
        if (!woken.ok)
          yield* Effect.logWarning(
            "A place server that holds things for a Task could not be started to end them.",
            { taskId, placeId: key, serverId, reason: woken.message },
          )
        return woken.ok
      })

    const askHolders = (
      found: ReadonlyArray<PlaceServer>,
      input: {
        readonly taskId: string
        readonly why: string
        readonly stopped: ReadonlyArray<string> | undefined
      },
    ) =>
      Effect.gen(function* () {
        let acknowledged = false
        for (const running of found) {
          if (input.stopped === undefined) {
            running.tasks.delete(input.taskId)
            running.turns.delete(input.taskId)
          }
          if (yield* askHolder(running, input.taskId, input.why, input.stopped))
            acknowledged = true
        }
        return acknowledged
      })

    const carrierOf = (input: {
      readonly taskId: string
      readonly serverId: string
      readonly at: HeldHandle
    }) =>
      Effect.gen(function* () {
        if (Option.isNone(database)) return undefined
        const holders = yield* livePlaceHandleHolders(database.value, {
          serverId: input.serverId,
          placeKey: input.at.key,
          spaceId: input.at.spaceId,
        }).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
        for (const other of holders)
          if (other !== input.taskId && !(yield* taskEnded(other))) return other
        return undefined
      })

    const endLocalHolders = (input: {
      readonly taskId: string
      readonly serverId: string
      readonly server: ServerHandles
      readonly at: HeldHandle
      readonly why: string
      readonly stopped: ReadonlyArray<string> | undefined
      readonly wake: boolean
      readonly gone: boolean
    }) =>
      Effect.gen(function* () {
        let found = handledServersIn(input)
        if (
          found.length === 0 &&
          !input.gone &&
          input.wake &&
          input.server.wake !== undefined &&
          (yield* wakeHolder(
            input.taskId,
            input.at.key,
            input.serverId,
            input.server.wake,
          ))
        )
          found = handledServersIn(input)
        if (yield* askHolders(found, input)) return "acknowledged" as const
        const endedUnserved =
          !input.gone &&
          found.length === 0 &&
          input.stopped === undefined &&
          (yield* taskEnded(input.taskId))
        if (!input.gone && !endedUnserved) return "unreached" as const
        const holder = yield* stopRecordedHolder(
          {
            ownerKind: "task",
            ownerId: input.taskId,
            placeId: atKey(input.at.key).placeId,
            serverKey: `plugin:${input.serverId}`,
          },
          undefined,
          input.gone ? "deleted" : "ended",
        ).pipe(Effect.orElseSucceed(() => "kept" as const))
        if (holder === "stopped" || holder === "gone")
          return "acknowledged" as const
        if (endedUnserved) return "unreached" as const
        if (
          holder !== "unrecorded" ||
          found.length > 0 ||
          !input.wake ||
          input.server.wake === undefined
        )
          return "parked" as const
        const carrier = yield* carrierOf(input)
        if (
          carrier !== undefined &&
          (yield* wakeHolder(
            carrier,
            input.at.key,
            input.serverId,
            input.server.wake,
          )) &&
          (yield* askHolders(handledServersIn(input), input))
        )
          return "acknowledged" as const
        return "parked" as const
      })

    const endSettledThere = (taskId: string, key: string) =>
      Effect.gen(function* () {
        const task = yield* queries
          .getTask(taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(task)) return "unreached" as const
        const resolved = yield* resolvePlace(taskId, exactPlaceName(key)).pipe(
          Effect.option,
        )
        if (Option.isNone(resolved)) return "unreached" as const
        const answer = yield* sendTo(
          {
            place: resolved.value.place,
            personId: task.value.identity.personId,
            taskId,
          },
          { kind: "close", settled: true },
        ).pipe(
          Effect.timeoutOption(PLACE_TASK_END_WITHIN),
          Effect.orElseSucceed(() => Option.none<PlacePeerReply>()),
        )
        return Option.isSome(answer) && answer.value.kind === "closed"
          ? ("acknowledged" as const)
          : ("unreached" as const)
      })

    const endRemoteHolders = (input: {
      readonly taskId: string
      readonly serverId: string
      readonly server: ServerHandles
      readonly key: string
      readonly why: string
      readonly wake: boolean
      readonly gone: boolean
    }) =>
      Effect.gen(function* () {
        const slot = taskPlaceSlot(input.taskId, input.key)
        const ended = !input.gone && (yield* taskEnded(input.taskId))
        if (!input.gone) {
          if (!input.wake || input.server.wake === undefined)
            return "unreached" as const
          const woken =
            ended && !remotes.has(slot)
              ? false
              : yield* wakeHolder(
                  input.taskId,
                  input.key,
                  input.serverId,
                  input.server.wake,
                )
          if (!woken && !ended) return "unreached" as const
        }
        const session = remotes.get(slot)
        if (session === undefined) {
          if (ended) return yield* endSettledThere(input.taskId, input.key)
          if (!input.gone) return "unreached" as const
          yield* Effect.logWarning(
            "A place server on another computer holds things for a Task that was deleted, and no session of that Task reaches it, so this Gateway stops asking it.",
            {
              taskId: input.taskId,
              placeId: input.key,
              serverId: input.serverId,
            },
          )
          return "acknowledged" as const
        }
        const answer = yield* sendTo(session, {
          kind: "close",
          settled: true,
        }).pipe(
          Effect.timeoutOption(PLACE_TASK_END_WITHIN),
          Effect.orElseSucceed(() => Option.none<PlacePeerReply>()),
        )
        yield* closeRemote(session, input.why, "no")
        return Option.isSome(answer) && answer.value.kind === "closed"
          ? ("acknowledged" as const)
          : input.gone
            ? ("parked" as const)
            : ("unreached" as const)
      })

    const forgetHandlesAt = (
      taskId: string,
      serverId: string,
      server: ServerHandles,
      key: string,
    ) =>
      Effect.gen(function* () {
        for (const [id, entry] of server.ids)
          if (entry.key === key) server.ids.delete(id)
        if (Option.isSome(database))
          yield* forgetPlaceHandlesIn(database.value, {
            taskId,
            serverId,
            placeKey: key,
          }).pipe(
            Effect.catchCause((cause) =>
              handlesStoreWarning(taskId)(Cause.pretty(cause)),
            ),
          )
      })

    const finishedEnding = (taskId: string, why: string) =>
      Effect.gen(function* () {
        owedEndings.delete(taskId)
        handlesByTask.delete(taskId)
        restoredAttempts.delete(taskId)
        yield* forgetTaskHolders(taskId)
        yield* forgetTaskServerSecrets(taskId)
        yield* releaseKeepers(taskId, why)
        for (const kept of yield* heldEgressTasks.pipe(
          Effect.provide(captureServices),
        ))
          if (kept.taskId === taskId)
            yield* releaseEgress(kept.taskId, kept.placeId, why)
      })

    const oweEnding = (taskId: string, why: string, final: boolean) =>
      Effect.gen(function* () {
        const owed = owedEndings.get(taskId) ?? {
          why,
          final,
          failures: 0,
          scheduled: false,
        }
        owed.why = why
        owed.final = owed.final || final
        owedEndings.set(taskId, owed)
        if (owed.scheduled) return
        owed.failures += 1
        owed.scheduled = true
        const wait = Math.min(
          Duration.toMillis(OWED_ENDING_RETRY_MOST),
          Duration.toMillis(OWED_ENDING_RETRY_FIRST) *
            2 ** Math.min(owed.failures - 1, 16),
        )
        yield* Effect.sleep(Duration.millis(wait)).pipe(
          Effect.andThen(
            Effect.suspend(() => {
              owed.scheduled = false
              return owedEndings.get(taskId) === owed
                ? endHandledPlaces(taskId, owed.why, {
                    final: owed.final,
                    wake: true,
                  })
                : Effect.void
            }),
          ),
          Effect.forkIn(ownerScope),
        )
      })

    const parkEnding = (taskId: string, why: string, final: boolean) =>
      Effect.sync(() => {
        const owed = owedEndings.get(taskId) ?? {
          why,
          final,
          failures: 0,
          scheduled: false,
        }
        owed.why = why
        owed.final = owed.final || final
        owedEndings.set(taskId, owed)
      })

    const endHandledPlaces = (
      taskId: string,
      why: string,
      how: { readonly final: boolean; readonly wake: boolean },
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const final = how.final || owedEndings.get(taskId)?.final === true
        const held = yield* loadHandles(taskId)
        const gone = yield* queries.getTask(taskId).pipe(
          Effect.map(Option.isNone),
          Effect.orElseSucceed(() => false),
        )
        let unreached = false
        if (held === undefined) {
          if (final) {
            yield* stopEndedTaskHolders(taskId)
            yield* finishedEnding(taskId, why)
          } else owedEndings.delete(taskId)
          return
        }
        for (const [serverId, server] of held) {
          const places = new Map<string, HeldHandle>()
          for (const at of server.ids.values()) places.set(at.key, at)
          for (const [key, at] of places) {
            const entries = [...server.ids].filter(
              ([, entry]) => entry.key === key,
            )
            const asked = entries
              .filter(([, entry]) =>
                final
                  ? entry.ended === undefined || entry.stopOwed
                  : entry.stopOwed,
              )
              .map(([id]) => id)
            if (asked.length === 0) {
              if (!final) continue
              for (const running of handledServersIn({ taskId, serverId, at }))
                yield* askHolder(running, taskId, why, undefined)
              yield* forgetHandlesAt(taskId, serverId, server, key)
              continue
            }
            const outcome =
              atKey(key).computerId === localComputer
                ? yield* endLocalHolders({
                    taskId,
                    serverId,
                    server,
                    at,
                    why,
                    stopped: final ? undefined : asked,
                    wake: how.wake,
                    gone,
                  })
                : yield* endRemoteHolders({
                    taskId,
                    serverId,
                    server,
                    key,
                    why,
                    wake: how.wake,
                    gone,
                  })
            if (outcome === "parked") {
              yield* Effect.logInfo(
                "A deleted Task's ending has not reached a place server that holds things for it; its record stays and it is told when a server of its Space in that place is next reached or the Gateway starts, never on a timer.",
                { taskId, placeId: key, serverId, why, final },
              )
              continue
            }
            if (outcome === "unreached") {
              unreached = true
              yield* Effect.logInfo(
                "A Task's ending or stop has not reached a place server that holds things for it; its record stays, and it is told again when that server is next reached, after a wait, or when the Gateway starts.",
                { taskId, placeId: key, serverId, why, final },
              )
              continue
            }
            yield* Effect.logInfo(
              final
                ? "A Task's ending reached the place servers that hold things for it."
                : "A stop of a Task's run reached the place servers that hold things for it.",
              { taskId, placeId: key, serverId, why },
            )
            if (final) {
              yield* forgetHandlesAt(taskId, serverId, server, key)
              continue
            }
            for (const id of asked) {
              const entry = server.ids.get(id)
              if (entry !== undefined) entry.stopOwed = false
            }
            if (Option.isSome(database))
              yield* placeHandleStopsDelivered(database.value, {
                taskId,
                serverId,
                handleIds: asked,
              }).pipe(
                Effect.catchCause((cause) =>
                  handlesStoreWarning(taskId)(Cause.pretty(cause)),
                ),
              )
          }
          if (server.ids.size === 0) held.delete(serverId)
        }
        if (held.size === 0) handlesByTask.delete(taskId)
        const owes = final
          ? held.size > 0
          : [...held.values()].some((server) =>
              [...server.ids.values()].some((entry) => entry.stopOwed),
            )
        if (final && held.size === 0) yield* finishedEnding(taskId, why)
        else if (!owes) owedEndings.delete(taskId)
        else if (unreached) yield* oweEnding(taskId, why, final)
        else yield* parkEnding(taskId, why, final)
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "The place servers that hold things for a Task could not all be told it ended or was stopped.",
            { taskId, cause: Cause.pretty(cause) },
          ),
        ),
      )

    const endPendingIn = (server: PlaceServer) =>
      Effect.gen(function* () {
        for (const [taskId, owed] of owedEndings) {
          const held = handlesByTask.get(taskId)
          const reaches = [...(held?.entries() ?? [])].some(
            ([serverId, entry]) =>
              server.name.endsWith(`\u0000plugin:${serverId}`) &&
              [...entry.ids.values()].some(
                (at) =>
                  at.key === server.owner.place.key &&
                  at.spaceId === server.owner.spaceId,
              ),
          )
          if (reaches)
            yield* endHandledPlaces(taskId, owed.why, {
              final: owed.final,
              wake: false,
            })
        }
      })

    const heldPlace = (held: HeldHandle) =>
      printPlaceName({ place: exactPlaceName(held.key), vm: held.vm })

    const handleOf = (ask: PlaceHandleAsk) =>
      Effect.gen(function* () {
        const held = yield* handlesForAttempt(ask)
        if (held === undefined) return NO_HANDLE_ROUTE
        const found = [...held].flatMap(([serverId, server]) => {
          const called = placeToolOfServer({
            server: ask.server,
            name: ask.name,
            serverId,
          })
          return called === undefined ? [] : [{ serverId, server, called }]
        })[0]
        if (found === undefined) return NO_HANDLE_ROUTE
        const names = yield* namesFor(ask.taskId)
        const nameOfHeld = (at: HeldHandle) =>
          printPlaceName({ place: names(atKey(at.key)), vm: at.vm })
        const id = ask.arguments[found.server.handles.argument]
        if (typeof id === "string") {
          const at = found.server.ids.get(id)
          if (at === undefined) return NO_HANDLE_ROUTE
          if (at.ended !== undefined)
            return {
              kind: "refused",
              message: `${id} ended: ${at.ended.replace(/\.$/u, "")}.`,
            } satisfies PlaceHandleRoute
          const name = nameOfHeld(at)
          const route = {
            kind: "held",
            place: heldPlace(at),
            name,
            recorded: { id, mode: at.mode },
          } satisfies PlaceHandleRoute
          if (ask.named === undefined) return route
          const asked = yield* placeNamed(ask.taskId, ask.named).pipe(
            Effect.option,
          )
          const vm = parsePlaceName(ask.named).vm
          if (
            Option.isSome(asked) &&
            asked.value.place !== undefined &&
            keyOf(asked.value.place) === at.key &&
            (vm === undefined || vm === at.vm)
          )
            return route
          return {
            kind: "refused",
            message: `${id} is in ${name}, not ${ask.named}; call it with its id alone, or name ${name}.`,
          } satisfies PlaceHandleRoute
        }
        const list = found.server.handles.list
        if (
          ask.named !== undefined ||
          list === undefined ||
          ("serverId" in ask.server
            ? found.called !== list
            : !placeToolNameIs({
                called: found.called,
                tool: list,
                serverId: found.serverId,
              }))
        )
          return NO_HANDLE_ROUTE
        const today =
          ask.today === undefined
            ? []
            : [yield* todayHandlePlace(ask.taskId, ask.today, names)]
        const live = [...found.server.ids].filter(
          ([, at]) => at.ended === undefined,
        )
        const ended = [...found.server.ids].flatMap(([id, at]) =>
          at.ended === undefined || at.endedListed
            ? []
            : [{ id, reason: at.ended }],
        )
        if (ended.length > 0) {
          for (const [, at] of found.server.ids)
            if (at.ended !== undefined) at.endedListed = true
          if (Option.isSome(database))
            yield* markEndedPlaceHandlesListed(database.value, {
              taskId: ask.taskId,
              serverId: found.serverId,
            }).pipe(
              Effect.catchCause((cause) =>
                handlesStoreWarning(ask.taskId)(Cause.pretty(cause)),
              ),
            )
        }
        const places = new Map(
          [
            ...today,
            ...live.map(([, at]) => ({
              place: heldPlace(at),
              name: nameOfHeld(at),
            })),
          ].map((entry) => [entry.place, entry]),
        )
        const recordedIn = (place: string) =>
          live
            .filter(([, at]) => heldPlace(at) === place)
            .map(([id, at]) => ({ id, mode: at.mode }))
        return {
          kind: "list",
          places: [...places.values()].map((entry) => ({
            ...entry,
            recorded: recordedIn(entry.place),
          })),
          ended,
        } satisfies PlaceHandleRoute
      })

    const todayHandlePlace = (
      taskId: string,
      today: string,
      names: (place: PlaceAt) => string,
    ) =>
      placeNamed(taskId, today).pipe(
        Effect.option,
        Effect.map((found) => {
          const at = Option.isSome(found) ? found.value.place : undefined
          if (at === undefined) return { place: today, name: today }
          const vm = parsePlaceName(today).vm
          return {
            place: printPlaceName({
              place: placeKey(at.placeId, at.computerId),
              vm,
            }),
            name: printPlaceName({ place: names(at), vm }),
          }
        }),
      )
    const taskSecretPrefix = (taskId: string) => `task\u0000${taskId}\u0000`

    const serverSecretKeyOf = (
      session: PlaceSession,
      spec: { readonly key: string },
      servesTask: boolean,
    ) =>
      [
        ...(servesTask ? ["task", session.taskId] : ["space", session.spaceId]),
        session.place.placeId,
        spec.key,
      ].join("\u0000")

    const secretsFolder = Effect.gen(function* () {
      const path = yield* Path.Path
      return path.join(yield* heldFolder, SERVER_SECRETS_FOLDER)
    })

    const forgetTaskServerSecrets = (taskId: string) =>
      Effect.gen(function* () {
        const prefix = taskSecretPrefix(taskId)
        for (const key of serverSecrets.keys())
          if (key.startsWith(prefix)) serverSecrets.delete(key)
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const folder = yield* secretsFolder
        for (const name of yield* fs
          .readDirectory(folder)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => [])))
          if (
            Buffer.from(name, "base64url").toString("utf8").startsWith(prefix)
          )
            yield* fs.remove(path.join(folder, name), { force: true })
      }).pipe(
        Effect.provide(captureServices),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "A Task's place server secrets could not all be removed from disk.",
            { taskId, cause: Cause.pretty(cause) },
          ),
        ),
      )

    const keptServerSecret = (text: string) => {
      const trimmed = text.trim()
      const decoded = Base64Url.decode(trimmed)
      return Result.isSuccess(decoded) &&
        decoded.success.length === SERVER_SECRET_BYTES &&
        Base64Url.encode(decoded.success) === trimmed
        ? trimmed
        : undefined
    }

    const serverSecretAnswer = (
      key: string,
    ): Effect.Effect<Schema.Json, Error> =>
      Effect.gen(function* () {
        const known = serverSecrets.get(key)
        if (known !== undefined) return { secret: known }
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const crypto = yield* Crypto.Crypto
        const folder = yield* secretsFolder
        const name = Buffer.from(key).toString("base64url")
        const file = path.join(folder, name)
        const readKept = fs.readFileString(file).pipe(
          Effect.map(keptServerSecret),
          Effect.orElseSucceed(() => undefined),
        )
        const kept = yield* readKept
        if (kept !== undefined) {
          const secret = serverSecrets.get(key) ?? kept
          serverSecrets.set(key, secret)
          return { secret }
        }
        const made = Base64Url.encode(
          yield* crypto.randomBytes(SERVER_SECRET_BYTES),
        )
        yield* fs.makeDirectory(folder, { recursive: true, mode: 0o700 })
        const temporary = path.join(
          folder,
          `.${name}.${Hex.encode(yield* crypto.randomBytes(8))}`,
        )
        const secret = yield* Effect.gen(function* () {
          yield* fs.writeFileString(temporary, made, {
            mode: 0o600,
            flag: "wx",
          })
          const linked = yield* fs.link(temporary, file).pipe(Effect.result)
          if (Result.isSuccess(linked)) return made
          const raced = yield* readKept
          if (raced !== undefined) return raced
          yield* fs.rename(temporary, file)
          return made
        }).pipe(
          Effect.ensuring(
            fs.remove(temporary, { force: true }).pipe(Effect.ignore),
          ),
        )
        const held = serverSecrets.get(key) ?? secret
        serverSecrets.set(key, held)
        return { secret: held }
      }).pipe(
        Effect.provide(captureServices),
        Effect.mapError((cause) => new Error(String(cause))),
      )

    const serverInstanceOf = (
      session: PlaceSession,
      spec: PlaceToolServerSpec,
      plugin?: PlacePluginServerStart,
    ) => {
      const own = plugin?.own
      const name = [
        session.spaceId,
        session.place.placeId,
        own !== undefined
          ? own.servesTask
            ? `task:${session.taskId}`
            : "space"
          : session.vm !== undefined
            ? `vm:${session.vm}`
            : session.confined
              ? session.taskId
              : instanceOf(session),
        spec.key,
      ].join("\u0000")
      const revision =
        plugin?.build ??
        leadDigest(canonicalJson([spec.argv, spec.environment ?? {}]))
      return { name, key: [name, revision].join("\u0000") }
    }

    const ensureServer = (
      session: PlaceSession,
      spec: PlaceToolServerSpec,
      plugin?: PlacePluginServerStart,
      turn?: string,
    ): Effect.Effect<PlaceServer, PlaceFailure> =>
      Effect.gen(function* () {
        const own = plugin?.own
        const { name, key } = serverInstanceOf(session, spec, plugin)
        const inThisTurn =
          turn === undefined
            ? undefined
            : (yield* serversOf).find(
                (server) =>
                  server.name === name &&
                  server.turns.get(session.taskId) === turn &&
                  server.client.alive() &&
                  server.retiringSince === null &&
                  (server.shared || live(server.owner)),
              )
        if (inThisTurn !== undefined) return inThisTurn
        for (;;) {
          const known = servers.get(key)
          if (known === undefined) break
          const exit = yield* Deferred.await(known).pipe(Effect.exit)
          if (
            Exit.isSuccess(exit) &&
            exit.value.client.alive() &&
            exit.value.retiringSince === null &&
            (exit.value.shared || live(exit.value.owner))
          ) {
            yield* replacing(exit.value)
            return exit.value
          }
          if (Exit.isSuccess(exit))
            yield* retireServer(
              exit.value,
              exit.value.client.alive()
                ? "a newer instance takes its calls since the session that started it closed"
                : "it stopped, so a newer instance takes its calls",
            )
          if (servers.get(key) === known) {
            servers.delete(key)
            break
          }
        }
        const made = yield* Deferred.make<PlaceServer, PlaceFailure>()
        const packsUse = yield* Scope.fork(session.scope)
        const releasePacks = Scope.close(packsUse, Exit.void)
        servers.set(key, made)
        let closeCopyWindow: Effect.Effect<void> = Effect.void
        const starting = yield* Effect.gen(function* () {
          const packs =
            own === undefined ? [] : yield* own.locatePacks(packsUse)
          const egress =
            own?.servesTask === true && plugin?.wake !== undefined
              ? yield* sessionEgressHeld(session)
              : undefined
          const stateFolder = spec.environment?.[PLACE_SERVER_STATE_ENVIRONMENT]
          const packReads = [
            ...new Set(packs.flatMap((pack) => pack.readPaths)),
          ]
          const keepsIt = own?.servesTask === true && plugin?.wake !== undefined
          if (keepsIt) closeCopyWindow = yield* openKeptCopyWindow
          const keeping = keepsIt
            ? yield* keepOf({
                session,
                serverId: spec.key.replace(/^plugin:/u, ""),
                packageRoot: own.cwd,
                runtime:
                  typeof spec.argv[0] === "string" ? spec.argv[0] : undefined,
                packs: packReads,
                stateFolder,
                compare: turn !== undefined,
              })
            : undefined
          const kept =
            keeping === undefined || "unkept" in keeping ? undefined : keeping
          const unkept: Readonly<Record<string, string>> =
            keeping !== undefined && "unkept" in keeping
              ? { [PLACE_SERVER_UNKEPT_ENVIRONMENT]: keeping.unkept }
              : {}
          const resolved = yield* argvIn(session, spec.argv)
          const keptCopy = (entry: string) =>
            own === undefined ||
            kept === undefined ||
            kept.packageRoot === own.cwd ||
            !(entry === own.cwd || entry.startsWith(`${own.cwd}/`))
              ? entry
              : `${kept.packageRoot}${entry.slice(own.cwd.length)}`
          const argv = [
            kept?.runtime ?? resolved[0] ?? "",
            ...resolved.slice(1).map(keptCopy),
          ]
          const cwd = own === undefined ? session.folder : keptCopy(own.cwd)
          const holderKey: PlaceServerHolderKey | undefined =
            own === undefined
              ? undefined
              : {
                  ownerKind: own.servesTask ? "task" : "space",
                  ownerId: own.servesTask ? session.taskId : session.spaceId,
                  placeId: session.place.placeId,
                  serverKey: spec.key,
                }
          const holderProgram: HolderProgram | undefined =
            stateFolder === undefined ||
            argv[0] === undefined ||
            argv[1] === undefined
              ? undefined
              : { executable: argv[0], entry: argv[1], stateFolder }
          let ownStart: Types.Mutable<PlaceMcpServerStart> | undefined
          if (own !== undefined) {
            ownStart = {
              ...own.start,
              readPaths: [
                ...own.start.readPaths.map(keptCopy),
                ...(egress?.readPaths ?? []),
              ],
              executablePaths: [
                ...(kept?.runtime === undefined
                  ? own.start.executablePaths
                  : [kept.runtime.slice(0, kept.runtime.lastIndexOf("/"))]),
                ...(egress?.executablePaths ?? []),
              ],
              packs: packReads,
            }
            if (egress !== undefined)
              ownStart.outboundEndpoints = egress.outboundEndpoints
            if (kept !== undefined) ownStart.keep = kept.keep
          }
          const placed = yield* startIn(
            session,
            argv,
            cwd,
            egress === undefined
              ? { ...spec.environment, ...unkept }
              : { ...spec.environment, ...egress.environment, ...unkept },
            null,
            ownStart,
            undefined,
            undefined,
            null,
            true,
            undefined,
            [key, cwd, ...argv].join("\u0000"),
          ).pipe(
            Effect.mapError((failure) =>
              failure.code === "interrupted"
                ? notSent(
                    session.place,
                    `the start of the tool server ${spec.key} was not answered there`,
                  )
                : failure,
            ),
          )
          yield* closeCopyWindow
          let said = ""
          const calls = new Map<string, PlacePluginData>()
          const named = new Map<string, PlaceCallNames>()
          const streams: PlaceServer["streams"] = new Map()
          const holding: ServerHolding = {
            count: 0,
            server: null,
            reported: false,
          }
          const client = yield* openPlaceToolServer({
            name: `${spec.key} in ${session.place.name}`,
            heard: (method, params) =>
              Effect.gen(function* () {
                if (method === PLACE_HOLDS_MCP_METHOD) {
                  const held =
                    Schema.decodeUnknownOption(PlaceHoldsSchema)(params)
                  if (Option.isNone(held)) return
                  holding.count = held.value.count
                  holding.reported = true
                  if (holding.server !== null) {
                    holding.server.holds = held.value.count
                    yield* newerReported(holding.server)
                  }
                  return
                }
                if (method === PLACE_SERVER_HOLDER_PROVEN_MCP_METHOD) {
                  const proven = holding.server
                  yield* Effect.gen(function* () {
                    if (holderKey !== undefined)
                      yield* recordHolder({
                        key: holderKey,
                        spaceId: session.spaceId,
                        program: holderProgram,
                        instanceRoot: session.physical.processRoot,
                      })
                    if (proven !== null) yield* endPendingIn(proven)
                  }).pipe(Effect.forkIn(ownerScope))
                  return
                }
                if (method === PLACE_SERVER_REPLACED_MCP_METHOD) {
                  const replaced = Schema.decodeUnknownOption(
                    PlaceServerReplacedSchema,
                  )(params)
                  if (Option.isNone(replaced)) return
                  holding.count = 0
                  if (holding.server !== null) holding.server.holds = 0
                  yield* serverReplacedItsHolder({
                    session,
                    jobs: placed.serverJobs,
                    serverId: spec.key.replace(/^plugin:/u, ""),
                    taskId:
                      own?.servesTask === true ? session.taskId : undefined,
                    reason: replaced.value.reason,
                  })
                  return
                }
                if (method !== PLUGIN_STREAM_MCP_METHOD) return
                const frame = Schema.decodeUnknownOption(
                  PluginStreamFrameSchema,
                )(params)
                if (Option.isNone(frame)) return
                const listener = streams.get(frame.value.stream)
                if (listener !== undefined) yield* listener(params)
              }),
            ...(placed.takenOver ? { taken: true as const } : {}),
            answer: (method, params) =>
              method === PLUGIN_DATA_MCP_METHOD
                ? pluginDataAnswer(calls, params)
                : method === TASK_FILE_MCP_METHOD
                  ? taskFileAnswer(named, params)
                  : method === PLACE_JOB_MCP_METHOD
                    ? serverJobAnswer(
                        session,
                        placed,
                        holding,
                        spec.key.replace(/^plugin:/u, ""),
                        params,
                      )
                    : method === PLACE_SERVER_STOP_HOLDER_MCP_METHOD &&
                        holderKey !== undefined
                      ? stopHolderAnswer(holderKey, holderProgram)
                      : own !== undefined
                        ? method === SERVER_SECRET_MCP_METHOD
                          ? serverSecretAnswer(
                              serverSecretKeyOf(session, spec, own.servesTask),
                            )
                          : runtimePackAnswer(packs)(method, params)
                        : plugin?.inGuest === true
                          ? method === SERVER_SECRET_MCP_METHOD &&
                            plugin.forWork === true
                            ? serverSecretAnswer(
                                serverSecretKeyOf(
                                  session,
                                  spec,
                                  plugin.guestServesTask === true,
                                ),
                              )
                            : guestRuntimePackAnswer(session)(method, params)
                          : undefined,
            process: {
              write: (bytes) =>
                placed.process
                  .write(bytes)
                  .pipe(Effect.mapError((cause) => new Error(cause.message))),
              next: Effect.gen(function* () {
                while (true) {
                  const fresh = placeOutputHeld(placed.output)
                    ? takePlaceOutput(placed.output)
                    : null
                  if (fresh !== null) yield* freeHeld(placed)
                  said = [
                    said,
                    ...(fresh?.stderr ?? []).map((bytes) => utf8.decode(bytes)),
                  ]
                    .join("")
                    .slice(-2000)
                  const exited =
                    placed.exit === null
                      ? null
                      : `it exited with ${String(placed.exit.exitCode)}`
                  const ended =
                    placed.lost ??
                    (exited === null || said.trim().length === 0
                      ? exited
                      : `${exited}: ${said.trim()}`)
                  if (ended !== null) yield* releasePacks
                  if (fresh !== null || ended !== null)
                    return { stdout: fresh?.stdout ?? [], ended }
                  yield* Deferred.await(placed.changed)
                }
              }),
              stop: drop(session, placed).pipe(Effect.ensuring(releasePacks)),
            },
          }).pipe(
            Effect.mapError((cause) =>
              placed.lost === null
                ? new PlaceFailure({
                    code: "failed",
                    message: unreachable(
                      session.place,
                      `the tool server ${spec.key} did not start there: ${cause.message}`,
                    ).message,
                  })
                : notSent(
                    session.place,
                    `the tool server ${spec.key} did not start there: ${cause.message}`,
                  ),
            ),
            Effect.tapError(() => drop(session, placed)),
          )
          const madeServer: PlaceServer = {
            key,
            name,
            label: toolServerLabel(spec.key),
            client,
            owner: session,
            shared: own !== undefined ? !own.servesTask : !session.confined,
            calls,
            named,
            tasks: new Set(),
            turns: new Map(),
            jobs: placed.serverJobs,
            streams,
            describes: new Set(plugin?.describes ?? []),
            forWork: plugin?.forWork === true,
            egress,
            processId: placed.processId,
            holder:
              holderKey === undefined
                ? undefined
                : { key: holderKey, program: holderProgram },
            holds: holding.count,
            replaced: false,
            retiringSince: null,
            inFlight: 0,
            lastCallAt: yield* Clock.currentTimeMillis,
          }
          holding.server = madeServer
          if (holding.reported) yield* newerReported(madeServer)
          if (placed.takenOver)
            yield* client.notify(PLACE_SERVER_TAKEN_OVER_MCP_METHOD, {})
          return madeServer
        }).pipe(
          Effect.onError(() =>
            releasePacks.pipe(
              Effect.andThen(Effect.suspend(() => closeCopyWindow)),
            ),
          ),
          Effect.tap((server) =>
            servers.get(key) === made
              ? Effect.sync(() => runningServers.set(key, server)).pipe(
                  Effect.andThen(replacing(server)),
                  Effect.andThen(
                    endPendingIn(server).pipe(Effect.forkIn(ownerScope)),
                  ),
                )
              : retireServer(
                  server,
                  "another instance took its place before it finished starting",
                ),
          ),
          Effect.forkIn(session.scope),
        )
        starting.addObserver((started) => {
          if (Exit.isFailure(started) && servers.get(key) === made)
            servers.delete(key)
          Deferred.doneUnsafe(
            made,
            Exit.hasInterrupts(started)
              ? Effect.fail(
                  notSent(
                    session.place,
                    `its place session closed while the tool server ${spec.key} started there`,
                  ),
                )
              : started,
          )
        })
        return yield* Deferred.await(made)
      })

    const describeCall = (
      session: PlaceSession,
      plugin: PreparedPluginServer,
      input: Pick<PlaceCall, "operation" | "attemptId" | "person">,
    ) =>
      Effect.gen(function* () {
        const operation = input.operation
        if (operation.kind !== "mcp.call") return null
        const held = yield* ensureServer(
          session,
          plugin.spec,
          plugin.plugin,
          input.attemptId ?? plugin.turn,
        )
        const answered = yield* held.client
          .request(DESCRIBE_CALL_MCP_METHOD, {
            name: operation.name,
            arguments: operation.arguments ?? {},
            task: session.taskId,
            ...(input.person === undefined ? {} : { person: input.person }),
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new PlaceFailure({
                  code: "refused",
                  message: `${operation.name} in ${session.place.name} could not say what it would do, so nothing ran: ${cause.message}`,
                }),
            ),
          )
        const described =
          Schema.decodeUnknownOption(DescribedCallSchema)(answered)
        if (Option.isNone(described))
          return yield* new PlaceFailure({
            code: "refused",
            message: `${operation.name} in ${session.place.name} said what it would do in a shape Outer does not read, so nothing ran.`,
          })
        return described.value
      })

    type ReadiedServer = {
      readonly operation: ToolServerStart
      readonly key: string
      readonly mounts: string | null
    }
    const readied = new WeakMap<PlaceSession, ReadiedServer>()
    const mountsNow = (session: PlaceSession) =>
      session.physical.processMounts ?? Effect.succeed(null)
    const readiedServerOutOfDate = (session: PlaceSession) =>
      Effect.gen(function* () {
        const server = readied.get(session)
        if (
          server === undefined ||
          server.mounts === (yield* mountsNow(session)) ||
          readied.get(session) !== server
        )
          return null
        readied.delete(session)
        const made = servers.get(server.key)
        servers.delete(server.key)
        runningServers.delete(server.key)
        if (made !== undefined)
          yield* Deferred.await(made).pipe(
            Effect.flatMap((running) =>
              stopServer(
                running,
                "its Task's folder changed before any call used it",
              ),
            ),
            Effect.ignore,
            Effect.forkIn(ownerScope),
          )
        return server.operation
      })
    const readiedServerCalled = (
      session: PlaceSession,
      spec: PlaceToolServerSpec,
    ) =>
      Effect.gen(function* () {
        const readiedKey = readied.get(session)?.key
        if (
          readiedKey === undefined ||
          readiedKey !== serverInstanceOf(session, spec).key
        )
          return
        yield* readiedServerOutOfDate(session)
        readied.delete(session)
      })
    const startToolServerIn = (
      session: PlaceSession,
      operation: ToolServerStart,
      toolCallId: string,
    ) =>
      Effect.gen(function* () {
        if (
          sessions.get(session.slot) !== session ||
          !("spec" in operation.server)
        )
          return
        yield* knowRealFolder(session)
        if (permissionFor(session, operation) !== null) return
        const { key } = serverInstanceOf(session, operation.server.spec)
        const mounts = yield* mountsNow(session)
        const running = runningServers.get(key)
        if (
          !servers.has(key) ||
          (running !== undefined && !running.client.alive())
        )
          readied.set(session, { operation, key, mounts })
        session.inFlight += 1
        yield* perform(session, operation, { context: true }, toolCallId).pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              session.inFlight -= 1
              if (session.lastCallAt !== Number.MAX_SAFE_INTEGER)
                session.lastCallAt = yield* Clock.currentTimeMillis
            }),
          ),
        )
      })
    const startToolServerThere = (
      input: PlaceCall,
      place: PlaceRef,
      operation: ToolServerStart,
    ) =>
      Effect.gen(function* () {
        const session = remotes.get(taskPlaceSlot(input.taskId, place.key))
        if (session === undefined) return
        yield* forwardRead(session, input.toolCallId, operation, {
          ...input.judge,
          authorize: () => Effect.succeed({ allowed: false }),
        })
      })
    const hasLiveAttempt = (taskId: string) =>
      queries.getTask(taskId).pipe(
        Effect.map(
          (task) => Option.isSome(task) && taskHasLiveAttempt(task.value),
        ),
        Effect.orElseSucceed(() => false),
      )
    const toolServerStarts = yield* Semaphore.make(TOOL_SERVER_STARTS_AT_ONCE)
    const besideTheTurn = <A, E>(taskId: string, start: Effect.Effect<A, E>) =>
      Effect.gen(function* () {
        if (yield* hasLiveAttempt(taskId)) yield* start
      }).pipe(
        Effect.timeout(TOOL_SERVER_START_WITHIN),
        Semaphore.withPermit(toolServerStarts),
        Effect.ignoreCause,
        Effect.forkIn(ownerScope),
      )
    const startToolServer = (input: PlaceCall, operation: ToolServerStart) =>
      besideTheTurn(
        input.taskId,
        Effect.gen(function* () {
          const { place } = yield* resolvePlace(input.taskId, input.placeId)
          const session = sessions.get(taskPlaceSlot(input.taskId, place.key))
          if (place.computerId !== localComputer)
            yield* startToolServerThere(input, place, operation)
          else if (session !== undefined)
            yield* startToolServerIn(session, operation, input.toolCallId)
        }),
      )
    const startReadiedServerAgain = (session: PlaceSession) =>
      Effect.gen(function* () {
        const operation = yield* readiedServerOutOfDate(session)
        if (operation !== null)
          yield* besideTheTurn(
            session.taskId,
            startToolServerIn(
              session,
              operation,
              operation.callId ?? session.taskId,
            ),
          )
      })

    const script = (
      session: PlaceSession,
      body: string,
      args: ReadonlyArray<string>,
      stdin?: Uint8Array,
      cwd?: string,
    ) =>
      Effect.gen(function* () {
        const fed = stdin !== undefined && stdin.byteLength > 0
        return yield* Effect.acquireUseRelease(
          startIn(
            session,
            [
              "/bin/sh",
              "-c",
              fed ? body : `exec </dev/null\n${body}`,
              "outer-place",
              ...args,
            ],
            cwd ?? session.cwd,
            undefined,
            null,
            undefined,
            undefined,
            "collected",
          ).pipe(
            Effect.tap((placed) =>
              Effect.sync(() => {
                scriptProcesses.add(placed.processId)
              }),
            ),
          ),
          (placed) =>
            Effect.gen(function* () {
              if (fed) {
                yield* placed.process.write(stdin)
                yield* placed.process.closeInput
              }
              const exit = yield* waitExit(placed)
              return { exitCode: exit.exitCode, ...collected(placed) }
            }).pipe(
              Effect.mapError((cause) => cutOff(session.place, cause.message)),
            ),
          (placed) =>
            drop(placed.owner, placed).pipe(
              Effect.ensuring(
                Effect.sync(() => scriptProcesses.delete(placed.processId)),
              ),
            ),
        )
      })

    const linkInPlace = (session: PlaceSession, target: string) =>
      Effect.gen(function* () {
        const name = yield* temporaryLinkName({
          taskId: session.taskId,
          placeId: session.place.placeId,
        }).pipe(Effect.provide(captureServices))
        const ran = yield* script(
          session,
          SHORT_TEMPORARY_IN_PLACE,
          [target, name],
          undefined,
          "/",
        )
        return shortTemporaryOfOutput({
          exitCode: ran.exitCode,
          stdout: ran.stdout,
          target,
        })
      }).pipe(Effect.orElseSucceed(() => undefined))

    const useShortTemporary = (
      session: PlaceSession,
      made: ShortTemporary | undefined,
    ) =>
      Effect.sync(() => {
        if (made === undefined) return
        session.environment = {
          ...session.environment,
          ...temporaryEnvironment(made.link),
          [TASK_TEMPORARY_TARGET_ENVIRONMENT]: made.target,
        }
        session.temporaryLink = { link: made.link, target: made.target }
      })

    const hostPackPath = (session: PlaceSession, pack: PlaceRuntimePack) =>
      Effect.gen(function* () {
        const held = session.packs.packs
        const grant = held.broker.grants.find(
          (candidate) =>
            candidate.packId === pack.packId &&
            candidate.entrypoint === pack.entrypoint &&
            held.binding.resolution.opaqueExecutionGrantIds.includes(
              candidate.grantRef,
            ),
        )
        const project = held.broker.projectEntrypoint
        if (grant === undefined || project === undefined)
          return yield* new PlaceFailure({
            code: "refused",
            message: `${session.place.name} holds no ${pack.packId} (${pack.entrypoint}) for this Task, so nothing ran.`,
          })
        const launch = yield* Effect.acquireRelease(
          project({
            grantRef: grant.grantRef,
            redemptionId: `place-pack:${session.slot}:${grant.grantRef}`,
            taskPlaceBinding: session.packs.binding,
          }).pipe(
            Effect.mapError(
              (cause) =>
                new PlaceFailure({
                  code: "refused",
                  message: `${pack.packId} could not be made ready in ${session.place.name}, so nothing ran: ${cause.message}`,
                }),
            ),
          ),
          (acquired) => acquired.release.pipe(Effect.ignore),
        ).pipe(Scope.provide(session.scope))
        return {
          path: launch.command,
          readPaths: launch.readPaths ?? [launch.command],
          version: grant.version,
        } satisfies PlacePackLocation
      })

    const guestPackPath = (session: PlaceSession, pack: PlaceRuntimePack) =>
      Effect.gen(function* () {
        const slot = (
          session.packs.packs.binding.resolution.guestInstalls ?? []
        ).find(
          (candidate) =>
            candidate.packId === pack.packId &&
            candidate.entrypoint === pack.entrypoint,
        )
        if (slot !== undefined && slot.source !== "vm_setup")
          return {
            path: slot.path,
            readPaths: [slot.path],
            version: slot.source === "host_copy" ? slot.version : null,
          } satisfies PlacePackLocation
        const supply = session.packs.packs.binding.resolution.supplyTarget
        const missing = new PlaceFailure({
          code: "refused",
          message:
            supply?.kind === "place_guest" &&
            isJoinedPlaceProvider(supply.providerId)
              ? `${session.place.name} has no ${pack.packId} (${pack.entrypoint}) copied into it: Outer copies a pack into a machine that joined only when this computer holds the pack's build for that machine, ${supply.guestTarget.platform === "darwin" ? "macOS" : "Linux"} ${supply.guestTarget.architecture}, so what needs it does not run there; every other call there runs.`
              : `${session.place.name} has no ${pack.packId} (${pack.entrypoint}) installed by its VM setup or copied into it, so nothing ran.`,
        })
        const read = yield* script(
          session,
          'cat -- "$1"',
          [VM_SETUP_HARNESS_INSTALLS_PATH],
          undefined,
          "/",
        )
        const document =
          read.exitCode === 0
            ? decodeHarnessInstalls(utf8.decode(read.stdout))
            : Option.none()
        const install = Option.isNone(document)
          ? undefined
          : document.value.installs.find(
              (candidate) =>
                candidate.packId === pack.packId &&
                candidate.entrypoint === pack.entrypoint,
            )
        if (install !== undefined)
          return {
            path: install.path,
            readPaths: [install.path],
            version: install.version,
          } satisfies PlacePackLocation
        const roots = session.packs.copyRoots
        const records = yield* script(
          session,
          'for record in "$1"/*.json; do if [ -f "$record" ]; then cat -- "$record"; echo; fi; done',
          [roots.records],
          undefined,
          "/",
        )
        const copied = (
          records.exitCode === 0 ? utf8.decode(records.stdout).split("\n") : []
        )
          .flatMap((line) => {
            const record = decodeGuestCopyRecord(line)
            if (Option.isNone(record) || record.value.packId !== pack.packId)
              return []
            const directory = runtimePackGuestCopyDirectory(
              record.value.copyDigest,
              roots.copies,
            )
            const entry = record.value.entrypoints.find(
              (candidate) => candidate.entrypoint === pack.entrypoint,
            )
            return entry === undefined ||
              !entry.path.startsWith(`${directory}/`)
              ? []
              : [
                  {
                    path: entry.path,
                    readPaths: [directory],
                    version: record.value.version,
                  } satisfies PlacePackLocation,
                ]
          })
          .toSorted((left, right) =>
            (left.version ?? "").localeCompare(right.version ?? "", "en", {
              numeric: true,
            }),
          )
          .at(-1)
        if (copied === undefined) return yield* missing
        return copied
      })

    const packLocating = new WeakMap<
      PlaceSession,
      Map<
        string,
        Deferred.Deferred<
          {
            readonly path: string
            readonly readPaths: ReadonlyArray<string>
            readonly version: string | null
          },
          PlaceFailure
        >
      >
    >()
    const packPath = (session: PlaceSession, pack: PlaceRuntimePack) =>
      Effect.gen(function* () {
        const key = `${pack.packId}\u0000${pack.entrypoint}`
        const inFlightMap =
          packLocating.get(session) ??
          new Map<
            string,
            Deferred.Deferred<
              {
                readonly path: string
                readonly readPaths: ReadonlyArray<string>
                readonly version: string | null
              },
              PlaceFailure
            >
          >()
        packLocating.set(session, inFlightMap)
        for (;;) {
          const known = session.packs.located.get(key)
          if (known !== undefined) return known
          const pending = inFlightMap.get(key)
          if (pending === undefined) break
          const awaited = yield* Deferred.await(pending).pipe(Effect.exit)
          if (Exit.isSuccess(awaited)) return awaited.value
          if (inFlightMap.get(key) === pending) return yield* awaited
        }
        const made = yield* Deferred.make<
          {
            readonly path: string
            readonly readPaths: ReadonlyArray<string>
            readonly version: string | null
          },
          PlaceFailure
        >()
        const locate: Effect.Effect<
          {
            readonly path: string
            readonly readPaths: ReadonlyArray<string>
            readonly version: string | null
          },
          PlaceFailure
        > = session.packs.host
          ? hostPackPath(session, pack)
          : guestPackPath(session, pack)
        return yield* Effect.uninterruptibleMask((restore) =>
          Effect.sync(() => inFlightMap.set(key, made)).pipe(
            Effect.andThen(restore(locate)),
            Effect.tap((location) =>
              Effect.sync(() => {
                session.packs.located.set(key, location)
              }),
            ),
            Effect.onExit((exit) =>
              Effect.gen(function* () {
                if (inFlightMap.get(key) === made) inFlightMap.delete(key)
                yield* Deferred.done(
                  made,
                  Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
                    ? Exit.fail(
                        new PlaceFailure({
                          code: "interrupted",
                          message: `Preparing ${pack.packId} in ${session.place.name} was interrupted.`,
                        }),
                      )
                    : exit,
                )
              }),
            ),
          ),
        )
      })

    const guestRuntimePackAnswer =
      (session: PlaceSession) =>
      (method: string, params: Schema.Json | undefined) => {
        if (method !== RUNTIME_PACK_MCP_METHOD) return undefined
        const asked = Schema.decodeUnknownOption(RuntimePackAskSchema)(params)
        if (Option.isNone(asked))
          return Effect.fail(
            new Error(
              "A runtime pack is asked for by its packId and entrypoint.",
            ),
          )
        const pack = {
          packId: asked.value.packId,
          entrypoint: asked.value.entrypoint,
        }
        return packPath(session, pack).pipe(
          Effect.mapError((cause) => new Error(cause.message)),
          Effect.flatMap((location) =>
            location.version === null
              ? Effect.fail(
                  new Error(
                    `${session.place.name} does not record which version of ${pack.packId} (${pack.entrypoint}) it holds, so its server is not told where the pack is.`,
                  ),
                )
              : Effect.succeed<Schema.Json>({
                  path: location.path,
                  version: location.version,
                  readPaths: [...location.readPaths],
                }),
          ),
        )
      }

    const argvIn = (
      session: PlaceSession,
      argv: ReadonlyArray<PlaceArgument>,
    ) =>
      Effect.forEach(argv, (argument) =>
        typeof argument === "string"
          ? Effect.succeed(argument)
          : packPath(session, argument.runtimePack).pipe(
              Effect.map((location) => location.path),
            ),
      )

    const removeTaskServerState = (session: PlaceSession) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const folder = taskServerStateRoot(
          path,
          session.taskId,
          session.place.placeId,
        )
        yield* fs.remove(folder, { recursive: true, force: true })
        yield* fs.remove(path.dirname(folder)).pipe(Effect.ignore)
      }).pipe(
        Effect.provide(captureServices),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "What a Task's servers kept in a place could not be removed after the Task ended.",
            {
              taskId: session.taskId,
              placeId: session.place.placeId,
              reason: Cause.pretty(cause),
            },
          ),
        ),
      )

    const hostPluginServerSpec = (
      session: PlaceSession,
      server: PlacePluginServer,
      locate: PlacePluginPack | undefined,
    ) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const locatePacks = (use: Scope.Scope) =>
          Effect.forEach(server.runtimePacks ?? [], (pack) =>
            (locate === undefined
              ? packPath(session, pack)
              : locate(pack, use).pipe(
                  Effect.mapError(
                    (cause) =>
                      new PlaceFailure({
                        code: "refused",
                        message: `${server.serverName}'s ${pack.packId} is not ready on ${session.place.name}'s computer, so nothing ran: ${cause.message}`,
                      }),
                  ),
                )
            ).pipe(Effect.map((location) => ({ ...pack, ...location }))),
          )
        const runtime = process.execPath
        const runtimeFolders = [
          ...new Set([
            path.dirname(runtime),
            path.dirname(
              yield* fs
                .realPath(runtime)
                .pipe(Effect.orElseSucceed(() => runtime)),
            ),
          ]),
        ]
        const folderPath = path.join(
          outerRuntimeRoots(path).dataRoot,
          "place-servers",
          ...[session.spaceId, session.place.placeId, server.serverId].map(
            placeServerPart,
          ),
        )
        yield* fs.makeDirectory(folderPath, { recursive: true, mode: 0o700 })
        const temporaryFolder =
          process.platform === "linux" ? "/tmp" : folderPath
        const servesTask =
          server.serves === "task" && session.physical.confinesCommands === true
        const stateFolder =
          server.serves === undefined
            ? undefined
            : servesTask
              ? path.join(
                  taskServerStateRoot(
                    path,
                    session.taskId,
                    session.place.placeId,
                  ),
                  placeServerPart(server.serverId),
                )
              : path.join(folderPath, "state")
        if (stateFolder !== undefined) {
          yield* fs.makeDirectory(stateFolder, {
            recursive: true,
            mode: 0o700,
          })
          yield* fs.chmod(stateFolder, 0o700)
        }
        const start: Types.Mutable<PlaceOwnServer["start"]> = {
          folder: folderPath,
          readPaths: [server.packageRootHostPath],
          executablePaths: runtimeFolders,
        }
        if (servesTask) {
          start.within = "task"
          if (stateFolder !== undefined) start.writePaths = [stateFolder]
        }
        const own: PlaceOwnServer = {
          servesTask,
          start,
          cwd: server.packageRootHostPath,
          locatePacks,
        }
        const serves: Record<string, string> =
          server.serves === undefined || stateFolder === undefined
            ? {}
            : {
                [PLACE_SERVES_ENVIRONMENT]: servesTask ? "task" : "space",
                [PLACE_SERVER_STATE_ENVIRONMENT]: stateFolder,
              }
        return {
          spec: {
            key: `plugin:${server.serverId}`,
            argv: [runtime, server.entryPath, ...server.arguments],
            environment: servesTask
              ? {
                  ...session.environment,
                  ...server.environment,
                  ...serves,
                  BUN_BE_BUN: "1",
                }
              : {
                  ...server.environment,
                  ...serves,
                  BUN_BE_BUN: "1",
                  HOME: folderPath,
                  TMPDIR: temporaryFolder,
                  TMP: temporaryFolder,
                  TEMP: temporaryFolder,
                },
          },
          plugin: {
            build: server.packageRootHostPath,
            own,
            describes: server.describes,
            wake: server.wake,
            forWork: server.serves !== undefined,
          },
        }
      }).pipe(
        Effect.provide(captureServices),
        Effect.mapError((cause) =>
          cause instanceof PlaceFailure
            ? cause
            : new PlaceFailure({
                code: "failed",
                message: `${server.serverName} could not be made ready in ${session.place.name}: ${reasonOf(cause)}`,
              }),
        ),
      )

    const pluginServerSpec = (
      session: PlaceSession,
      server: PlacePluginServer,
      services: Context.Context<PlaceCopyServices> | undefined,
      locate: PlacePluginPack | undefined,
    ): Effect.Effect<PreparedPluginServer, PlaceFailure> =>
      Effect.gen(function* () {
        if (session.packs.host)
          return yield* hostPluginServerSpec(session, server, locate)
        const surface = session.physical.placeCopies
        const content = Option.orElse(
          services === undefined
            ? Option.none()
            : Context.getOption(services, FolderContentService),
          () => Option.fromNullishOr(session.hostedContent),
        )
        if (surface === undefined || Option.isNone(content))
          return yield* new PlaceFailure({
            code: "refused",
            message: `${server.serverName} runs from its plugin's own files, which reach the Task's own place, VMs and this computer's places but not ${session.place.name}, so nothing ran.`,
          })
        const captured = yield* captureNativeExecutableWorkspaces({
          mcpServerExecutions: [server],
          allowedReadPaths: [server.packageRootHostPath],
          content: content.value,
        }).pipe(
          Effect.provide(ambient),
          Effect.provide(captureServices),
          Effect.mapError(
            (cause) =>
              new PlaceFailure({
                code: "failed",
                message: `${server.serverName}'s plugin files could not be read to bring them to ${session.place.name}: ${reasonOf(cause)}`,
              }),
          ),
        )
        const module = captured[0]
        if (module === undefined)
          return yield* new PlaceFailure({
            code: "failed",
            message: `${server.serverName} names no plugin files to bring to ${session.place.name}.`,
          })
        const opened = yield* surface
          .open({
            key: `plugin:${module.mount.targetPath.split("/").at(-1) ?? server.serverId}`,
            logicalTarget: module.mount.targetPath,
            entries: module.materializations.flatMap((page) => page.entries),
          })
          .pipe(
            Effect.mapError((cause) =>
              unreachable(
                session.place,
                `${server.serverName}'s plugin files could not be copied there: ${cause.message}`,
              ),
            ),
          )
        const entry = server.entryPath
          .slice(server.packageRootHostPath.length)
          .replace(/^\/+/u, "")
        const servesTask = server.serves === "task"
        const environment =
          server.serves === undefined
            ? { ...server.environment }
            : {
                ...server.environment,
                [PLACE_SERVES_ENVIRONMENT]: servesTask ? "task" : "space",
                [PLACE_SERVER_STATE_ENVIRONMENT]: [
                  guestServerStateRoot(session.packs.copyRoots),
                  ...(servesTask
                    ? ["tasks", placeServerPart(session.taskId)]
                    : ["space"]),
                  placeServerPart(server.serverId),
                ].join("/"),
              }
        return {
          spec: {
            key: `plugin:${server.serverId}`,
            argv: [
              "/bin/sh",
              "-c",
              PLUGIN_SERVER_SCRIPT,
              "outer-plugin-server",
              opened.root,
              entry,
              ...server.arguments,
            ],
            environment,
          },
          plugin: {
            build: server.packageRootHostPath,
            inGuest: true,
            guestServesTask: server.serves === "task",
            describes: server.describes,
            wake: server.wake,
            forWork: server.serves !== undefined,
          },
        }
      })

    const fileScript = (
      session: PlaceSession,
      body: string,
      path: string,
      extra: ReadonlyArray<string> = [],
      stdin?: Uint8Array,
    ) =>
      Effect.gen(function* () {
        const ran = yield* script(
          session,
          body,
          [resolvedIn(session.cwd, path), ...extra],
          stdin,
        )
        if (ran.exitCode === PLACE_HARD_LINKED)
          return yield* new PlaceFailure({
            code: "refused",
            message: hardLinkedMessage(path, session.place.name),
          })
        if (ran.exitCode === PLACE_OUTSIDE_REAL_ROOTS)
          return yield* new PlaceFailure({
            code: "refused",
            message: outsideRealRootsMessage(
              path,
              session.place.name,
              utf8.decode(ran.stderr).trim(),
            ),
          })
        if (ran.exitCode !== 0)
          return yield* new PlaceFailure({
            code: "failed",
            message: `${path} could not be used in ${session.place.name} (exit ${String(ran.exitCode)})${utf8.decode(ran.stderr).trim().length === 0 ? "" : `: ${utf8.decode(ran.stderr).trim()}`}.`,
          })
        return ran
      })

    const readTaskFile = (
      session: PlaceSession,
      operation: Extract<PlaceOperation, { readonly kind: "file.read" }>,
    ) =>
      Effect.gen(function* () {
        const path = resolvedIn(session.folder, operation.path)
        if (!insideFolder(session.folder, path))
          return yield* new PlaceFailure({
            code: "refused",
            message: `${operation.path} is not in this Task's folder in ${session.place.name}.`,
          })
        const ran = yield* script(
          session,
          [
            TASK_FILE_PRESENT,
            realRootsScript(TASK_FILE_READ, {
              argumentCount: 3,
              held: false,
              exitCode: TASK_FILE_NOT_ORDINARY,
              opening: "file",
            }),
          ].join("\n"),
          [
            path,
            String(operation.offset ?? 0),
            operation.length === undefined ? "" : String(operation.length),
            ...(operation.realRoots ?? []),
          ],
        )
        if (ran.exitCode === PLACE_HARD_LINKED)
          return yield* new PlaceFailure({
            code: "refused",
            message: hardLinkedMessage(operation.path, session.place.name),
          })
        if (ran.exitCode === TASK_FILE_ABSENT)
          return yield* new PlaceFailure({
            code: "refused",
            message: taskFileAbsentMessage(operation.path, session.place.name),
          })
        if (ran.exitCode === TASK_FILE_NOT_ORDINARY)
          return yield* new PlaceFailure({
            code: "refused",
            message: taskFileNotOrdinaryMessage(
              operation.path,
              session.place.name,
            ),
          })
        if (ran.exitCode === TASK_FILE_CHANGED)
          return yield* new PlaceFailure({
            code: "failed",
            message: `${operation.path} changed in ${session.place.name} while it was being read.`,
          })
        const revision = utf8.decode(ran.stderr).trim()
        if (ran.exitCode !== 0 || revision.length === 0)
          return yield* new PlaceFailure({
            code: "failed",
            message: `${operation.path} could not be read in ${session.place.name} (exit ${String(ran.exitCode)}).`,
          })
        return {
          kind: "file.read" as const,
          content: Base64.encode(ran.stdout),
          size: Number.parseInt(revision.split(":")[0] ?? "", 10) || 0,
          revision,
        }
      })

    const taskFileAnswer = (
      named: ReadonlyMap<string, PlaceCallNames>,
      params: Schema.Json | undefined,
    ) =>
      Effect.gen(function* () {
        const asked = Schema.decodeUnknownOption(TaskFileAskSchema)(params)
        if (Option.isNone(asked))
          return yield* Effect.fail(
            new Error("A Task's file is read by the call's id and its path."),
          )
        const { callId, path } = asked.value
        const call = named.get(callId)
        if (call === undefined)
          return yield* Effect.fail(
            new Error(
              "A Task's file is read only during the tool call that names it.",
            ),
          )
        if (!call.strings.has(path))
          return yield* Effect.fail(
            new Error(
              `${path} is not a path this call names, so it was not read.`,
            ),
          )
        const read = {
          kind: "file.read" as const,
          path,
          length: TASK_FILE_MAX_BYTES + 1,
        }
        if (permissionFor(call.session, read) !== null)
          return yield* Effect.fail(
            new Error(
              `${path} is outside this Task's folder in ${call.session.place.name}, so it was not read.`,
            ),
          )
        const answer = yield* perform(
          call.session,
          read,
          { context: true },
          `${call.toolCallId}:task-file`,
        ).pipe(Effect.mapError((failure) => new Error(failure.message)))
        if (answer.kind !== "file.read")
          return yield* Effect.fail(
            new Error(
              `${path} could not be read in ${call.session.place.name}.`,
            ),
          )
        if (answer.size > TASK_FILE_MAX_BYTES)
          return yield* Effect.fail(
            new Error(
              `${path} is ${String(answer.size)} bytes, over the ${String(TASK_FILE_MAX_BYTES)} a tool server is given, so it was not read.`,
            ),
          )
        return Schema.decodeUnknownSync(Schema.Json)({
          name: path.slice(path.lastIndexOf("/") + 1),
          content: answer.content,
          size: answer.size,
        })
      })

    const keptReturnedFiles = (
      session: PlaceSession,
      result: Schema.Json,
      toolCallId: string,
    ) =>
      Effect.gen(function* () {
        const record = decodeContentRecord(result)
        if (Option.isNone(record)) return result
        const content = yield* Effect.forEach(
          record.value.content,
          (item, index) =>
            Effect.gen(function* () {
              const file = decodeReturnedFile(item)
              if (Option.isNone(file)) return item
              const { uri, blob, mimeType } = file.value.resource
              const bytes = decodeBase64(blob)
              if (Result.isFailure(bytes)) return item
              const path = `${session.folder}/${MESSAGE_FILES_DIRECTORY}/${RETURNED_FILES_FOLDER}/${returnedFileName({ uri, mimeType, toolCallId, index })}`
              const written = yield* perform(
                session,
                { kind: "file.write", path, content: blob },
                { context: true },
                `${toolCallId}:returned-file`,
              ).pipe(Effect.option)
              if (Option.isNone(written)) return item
              return Schema.decodeUnknownSync(Schema.Json)({
                type: "text",
                text: JSON.stringify({
                  type: "file",
                  path,
                  mimeType: mediaTypeOf(mimeType),
                  bytes: bytes.success.byteLength,
                }),
              })
            }),
        )
        return Schema.decodeUnknownSync(Schema.Json)({
          ...record.value,
          content,
        })
      })

    const answeredInPlace = (
      session: PlaceSession,
      operation: Extract<PlaceOperation, { readonly path: string }>,
    ) =>
      Effect.gen(function* () {
        if (session.files === undefined || !session.filesReady) return undefined
        const answer = yield* session
          .files({
            ...operation,
            path: resolvedIn(session.cwd, operation.path),
          })
          .pipe(
            Effect.mapError((cause) =>
              cause instanceof PlaceFileOutsideRealRoots
                ? new PlaceFailure({
                    code: "refused",
                    message:
                      cause.hardLinked === true
                        ? hardLinkedMessage(operation.path, session.place.name)
                        : outsideRealRootsMessage(
                            operation.path,
                            session.place.name,
                            cause.located,
                          ),
                  })
                : new PlaceFailure({
                    code: "failed",
                    message: `${operation.path} could not be used in ${session.place.name}: ${cause.message}.`,
                  }),
            ),
          )
        if (answer.kind === operation.kind) return answer
        return yield* new PlaceFailure({
          code: "failed",
          message: `${session.place.name} answered ${operation.kind} with ${answer.kind}.`,
        })
      })

    const perform = (
      session: PlaceSession,
      given: PlaceOperation,
      from: Pick<PlaceCall, "attemptId" | "pluginData" | "context" | "person">,
      toolCallId: string,
      plugin?: PlacePluginServerStart,
      authorizedOutsideSandbox?: true,
    ): Effect.Effect<PlaceAnswer, PlaceFailure> =>
      Effect.gen(function* () {
        const inside = permissionFor(session, given) === null
        const operation = keptInRealRoots(session, given, inside)
        const check = realRootsCheckOf(session, given, inside)
        if (check !== undefined)
          yield* perform(session, check, from, toolCallId)
        switch (operation.kind) {
          case "run": {
            if (operation.tty === true)
              return yield* new PlaceFailure({
                code: "refused",
                message: `A terminal (tty: true) is given only in this Task's own place, not in ${session.place.name}, so nothing ran.`,
              })
            const fed =
              operation.stdin !== undefined && operation.stdin.length > 0
            return yield* Effect.acquireUseRelease(
              startIn(
                session,
                [
                  "/bin/sh",
                  "-c",
                  fed
                    ? plainFolderScript(operation.command)
                    : `exec </dev/null\n${plainFolderScript(operation.command)}`,
                  "outer-place",
                  session.folder,
                  session.folder,
                ],
                session.folder,
                undefined,
                null,
                undefined,
                "kept",
                "collected",
                null,
                false,
                { toolCallId, command: operation.command, tracksFolder: false },
                undefined,
                session.physical.leavesSandbox === true &&
                  authorizedOutsideSandbox === true
                  ? true
                  : undefined,
              ).pipe(
                Effect.tap((placed) =>
                  Effect.sync(() => {
                    placed.command = operation.command
                  }),
                ),
              ),
              (placed) =>
                Effect.gen(function* () {
                  if (fed) {
                    yield* placed.process.write(
                      new TextEncoder().encode(operation.stdin),
                    )
                    yield* placed.process.closeInput
                  }
                  const exit = yield* waitExit(placed)
                  const output = collected(placed)
                  const stdout = utf8.decode(output.stdout)
                  const stderr = utf8.decode(output.stderr)
                  return {
                    kind: "run" as const,
                    stdout,
                    stderr: withNote(
                      yield* withWhereToWrite(session, {
                        exitCode: exit.exitCode,
                        stdout,
                        stderr,
                      }),
                      yield* awaitingCheckoutNote(
                        session,
                        {
                          exitCode: exit.exitCode,
                          texts: [operation.command, stdout, stderr],
                        },
                        from,
                        toolCallId,
                      ),
                    ),
                    ...exit,
                    folder: session.folder,
                  }
                }).pipe(
                  Effect.mapError((cause) =>
                    cutOff(session.place, cause.message),
                  ),
                ),
              (placed) =>
                (placed.exit === null
                  ? Effect.sync(() => {
                      placed.stopped = true
                    }).pipe(
                      Effect.andThen(placed.process.stop.pipe(Effect.ignore)),
                    )
                  : Effect.void
                ).pipe(Effect.andThen(drop(placed.owner, placed))),
            )
          }
          case "process.start": {
            const command = operation.command
            const tracksFolder =
              command !== undefined &&
              operation.shell === "bash" &&
              operation.judge === undefined
            const startCwd =
              command === undefined || operation.shell === "bash"
                ? session.cwd
                : session.folder
            const wrappedCommand =
              command === undefined
                ? undefined
                : operation.stderr === "stdout"
                  ? `{ ${command}\n} 2>&1`
                  : command
            const argv =
              wrappedCommand === undefined
                ? operation.argv
                : [
                    "/bin/sh",
                    "-c",
                    ...(operation.shell === "bash"
                      ? [IN_BASH_WHERE_PRESENT]
                      : []),
                    `exec </dev/null\n${
                      tracksFolder
                        ? folderScript(wrappedCommand)
                        : plainFolderScript(wrappedCommand)
                    }`,
                    "outer-place",
                    startCwd,
                    session.folder,
                  ]
            if (argv === undefined || argv.length === 0)
              return yield* new PlaceFailure({
                code: "refused",
                message: "A process needs a command or an argv to start.",
              })
            const outside = outsideSandboxRefusal(session, operation)
            if (outside !== null)
              return yield* new PlaceFailure({
                code: "refused",
                message: outside,
              })
            const keep = operation.keep
            if (keep !== undefined) {
              const keptPath = resolvedIn(startCwd, keep.path)
              if (!inOwnFolder(session, keptPath))
                return yield* new PlaceFailure({
                  code: "refused",
                  message:
                    "Process output can only be kept inside the Task's own folder.",
                })
            }
            const placed = yield* startIn(
              session,
              yield* argvIn(session, argv),
              startCwd,
              operation.environment,
              operation.notice === undefined
                ? null
                : {
                    parts: operation.notice,
                    key: `${session.taskId}:${toolCallId}`,
                  },
              undefined,
              operation.toolServer === undefined ? "kept" : undefined,
              undefined,
              keep === undefined
                ? null
                : {
                    output: makeKeptPlaceOutput(keep),
                    write: (tail) =>
                      perform(
                        session,
                        {
                          kind: "file.write",
                          path: keep.path,
                          content: Base64.encode(tail),
                        },
                        from,
                        `${toolCallId}:kept-output`,
                      ).pipe(Effect.asVoid),
                  },
              operation.toolServer !== undefined,
              operation.toolServer === undefined
                ? {
                    toolCallId,
                    tracksFolder,
                    attemptId:
                      session.hostedFor === null ? undefined : from.attemptId,
                    command:
                      operation.judge !== undefined &&
                      "command" in operation.judge
                        ? operation.judge.command
                        : command,
                  }
                : undefined,
              undefined,
              operation.outsideSandbox ??
                (session.physical.leavesSandbox === true &&
                operation.toolServer === undefined &&
                authorizedOutsideSandbox === true
                  ? true
                  : undefined),
            )
            placed.attemptId = from.attemptId
            placed.command =
              (operation.judge !== undefined && "command" in operation.judge
                ? operation.judge.command
                : command) ?? placed.command
            return operation.outsideSandbox === true
              ? {
                  kind: "process.start" as const,
                  processId: placed.processId,
                  outsideSandbox: true as const,
                }
              : {
                  kind: "process.start" as const,
                  processId: placed.processId,
                }
          }
          case "process.output": {
            const placed = session.processes.get(operation.processId)
            const ended = session.ended.get(operation.processId)
            const unread = placed?.endedUnread ?? ended?.reason ?? null
            if (unread !== null)
              return yield* new PlaceFailure({
                code: "failed",
                message: unread,
              })
            if (
              placed === undefined &&
              ended !== undefined &&
              operation.from.stdout === ended.stdout &&
              operation.from.stderr === ended.stderr &&
              (yield* Clock.currentTimeMillis) - ended.at < PLACE_ENDED_KEPT_MS
            )
              return {
                kind: "process.output" as const,
                output: [],
                exit: ended.exit,
              }
            if (placed === undefined) {
              const kept = yield* readKept(session, toolCallId, {
                from: operation.from,
                maximumBytes: Math.min(
                  operation.maxBytes ?? PLACE_OUTPUT_READ_MAX_BYTES,
                  PLACE_OUTPUT_READ_MAX_BYTES,
                ),
                waitMs: Math.min(
                  operation.waitMs ?? 0,
                  PLACE_OUTPUT_WAIT_MAX_MS,
                ),
              })
              if (Option.isSome(kept) && kept.value.kind === "ended")
                return yield* new PlaceFailure({
                  code: "failed",
                  message: kept.value.reason,
                })
              if (Option.isSome(kept) && kept.value.kind === "output")
                return {
                  kind: "process.output" as const,
                  output: kept.value.output,
                  exit: kept.value.exit,
                }
              return yield* new PlaceFailure({
                code: "refused",
                message: `${operation.processId} is not a process this Task has in ${session.place.name}.`,
              })
            }
            const held = operation.from
            placed.readAt = yield* Clock.currentTimeMillis
            const refused = acknowledgePlaceOutput(placed.output, held)
            if (refused !== null)
              return yield* new PlaceFailure({
                code: "refused",
                message: `This read of ${operation.processId} ${refused}, so nothing was read.`,
              })
            yield* freeHeld(placed)
            const readMax = Math.min(
              operation.maxBytes ?? PLACE_OUTPUT_READ_MAX_BYTES,
              PLACE_OUTPUT_READ_MAX_BYTES,
            )
            if (
              !placeOutputHeld(placed.output) &&
              placed.exit === null &&
              placed.lost === null &&
              (operation.waitMs ?? 0) > 0
            ) {
              placed.reads += 1
              yield* Deferred.await(placed.changed).pipe(
                Effect.timeoutOption(
                  Duration.millis(
                    Math.min(operation.waitMs ?? 0, PLACE_OUTPUT_WAIT_MAX_MS),
                  ),
                ),
                Effect.ensuring(
                  Effect.gen(function* () {
                    placed.reads -= 1
                    placed.readAt = yield* Clock.currentTimeMillis
                  }),
                ),
              )
            }
            if (placed.lost !== null)
              return yield* cutOff(session.place, placed.lost)
            const read = readPlaceOutput(placed.output, readMax)
            const readText = read.output
              .map((piece) =>
                Result.match(decodeBase64(piece.data), {
                  onFailure: () => "",
                  onSuccess: (bytes) => utf8.decode(bytes),
                }),
              )
              .join("")
            placed.refusedAtTop ||= refusedAtTop(readText)
            if (placed.exit !== null && read.output.length === 0)
              yield* drop(session, placed)
            const exit = read.whole ? placed.exit : null
            const note =
              exit === null
                ? undefined
                : notesOf([
                    yield* whereToWrite(session, {
                      exitCode: exit.exitCode,
                      refused: placed.refusedAtTop,
                      output: readText,
                    }),
                    yield* awaitingCheckoutNote(
                      session,
                      {
                        exitCode: exit.exitCode,
                        texts: [placed.command, readText],
                      },
                      from,
                      toolCallId,
                    ),
                  ])
            const outputAnswer = {
              kind: "process.output" as const,
              output: read.output,
              exit,
              ...(note === undefined ? {} : { notes: `\n${note}\n` }),
            }
            return exit !== null &&
              (yield* jobsStillRunning(session)).length > 0
              ? { ...outputAnswer, jobs: true as const }
              : outputAnswer
          }
          case "process.status": {
            const placed = session.processes.get(operation.processId)
            const ended = session.ended.get(operation.processId)
            const unread = placed?.endedUnread ?? ended?.reason ?? null
            if (unread !== null)
              return yield* new PlaceFailure({
                code: "failed",
                message: unread,
              })
            if (placed === undefined && ended !== undefined)
              return { kind: "process.status" as const, exit: ended.exit }
            const kept =
              placed === undefined
                ? yield* keptStatus(session, toolCallId)
                : Option.none()
            if (Option.isSome(kept) && kept.value.kind === "ended")
              return yield* new PlaceFailure({
                code: "failed",
                message: kept.value.reason,
              })
            if (Option.isSome(kept) && kept.value.kind === "output")
              return { kind: "process.status" as const, exit: kept.value.exit }
            if (placed === undefined)
              return yield* new PlaceFailure({
                code: "refused",
                message: `${operation.processId} is not a process this Task has in ${session.place.name}.`,
              })
            if (placed.lost !== null)
              return yield* cutOff(session.place, placed.lost)
            return placed.exit !== null &&
              (yield* jobsStillRunning(session)).length > 0
              ? {
                  kind: "process.status" as const,
                  exit: placed.exit,
                  jobs: true as const,
                }
              : { kind: "process.status" as const, exit: placed.exit }
          }
          case "process.write":
          case "process.close_stdin":
          case "process.stop": {
            const placed = session.processes.get(operation.processId)
            if (placed === undefined)
              return yield* new PlaceFailure({
                code: "refused",
                message: `${operation.processId} is not a process this Task has in ${session.place.name}.`,
              })
            if (operation.kind === "process.write")
              yield* placed.process
                .write(yield* Effect.fromResult(decodeBase64(operation.data)))
                .pipe(
                  Effect.mapError((cause) =>
                    cutOff(session.place, cause.message),
                  ),
                )
            else if (operation.kind === "process.close_stdin")
              yield* placed.process.closeInput.pipe(
                Effect.mapError((cause) =>
                  cutOff(session.place, cause.message),
                ),
              )
            else {
              placed.stopped = true
              takePlaceOutput(placed.output)
              yield* freeHeld(placed)
              yield* placed.process.stop.pipe(
                Effect.mapError((cause) =>
                  cutOff(session.place, cause.message),
                ),
              )
              if (placed.exit !== null || placed.lost !== null)
                yield* drop(session, placed)
            }
            return { kind: operation.kind }
          }
          case "process.job":
          case "process.job_ended": {
            const placed = session.processes.get(operation.processId)
            if (placed === undefined || !placed.toolServer)
              return yield* new PlaceFailure({
                code: "refused",
                message: `${operation.processId} is not a tool server this Task runs in ${session.place.name}.`,
              })
            const jobKey = serverJobKey(session.taskId, operation.job)
            if (operation.kind === "process.job_ended")
              placed.serverJobs.delete(jobKey)
            else if (placed.exit === null && placed.lost === null)
              placed.serverJobs.set(jobKey, {
                taskId: session.taskId,
                job: operation.job,
                command: operation.command,
                startedAt: yield* Clock.currentTimeMillis,
                stop: yield* Effect.fromResult(decodeBase64(operation.stop)),
              })
            return { kind: operation.kind }
          }
          case "pull":
            return { kind: "pull" as const }
          case "session": {
            const answer: Types.Mutable<
              Extract<PlaceAnswer, { kind: "session" }>
            > = {
              kind: "session",
              folder: session.folder,
              environment: { ...session.environment },
            }
            if (session.cwd !== session.folder) answer.cwd = session.cwd
            if (session.copied !== null)
              answer.folders = copiedFolderPaths(session).map((copied) => ({
                folderId: copied.folderId,
                folder: copied.path,
              }))
            return answer
          }
          case "mcp.call": {
            const server = operation.server
            if (!("spec" in server))
              return yield* new PlaceFailure({
                code: "refused",
                message: `The tool ${"tool" in server ? server.tool : server.serverId} was not found among the tool servers ${session.place.name} offers this Task, so nothing ran.`,
              })
            if (from.context !== true)
              yield* readiedServerCalled(session, server.spec)
            const held = yield* ensureServer(
              session,
              server.spec,
              plugin,
              from.attemptId,
            )
            const now = yield* Clock.currentTimeMillis
            held.inFlight += 1
            held.tasks.add(session.taskId)
            if (from.attemptId !== undefined)
              held.turns.set(session.taskId, from.attemptId)
            held.lastCallAt = now
            held.owner.lastCallAt = now
            const callId =
              operation.callId ?? `${session.taskId}:${String(now)}`
            const pluginData = from.pluginData
            if (pluginData !== undefined) held.calls.set(callId, pluginData)
            held.named.set(callId, {
              session,
              toolCallId,
              strings: new Set(stringsOf(operation.arguments ?? {})),
            })
            const placeMeta: Types.Mutable<PlaceCallMeta> = {
              folder: session.cwd,
              environment: withPlaceApiClient({
                ...session.environment,
                ...held.egress?.environment,
              }),
              placeId: session.place.placeId,
              name: session.place.name,
            }
            if (from.person !== undefined) placeMeta.person = from.person
            const choice = held.forWork
              ? yield* placeChoiceOf(session)
              : undefined
            if (choice !== undefined) placeMeta.choice = choice
            const answered = yield* held.client
              .request("tools/call", {
                name: operation.name,
                arguments: operation.arguments ?? {},
                _meta: {
                  "outer/call": callId,
                  "outer/task": session.taskId,
                  ...placeEgressMeta(session),
                  ...(held.forWork
                    ? {
                        [PLACE_CALL_META]: placeMeta,
                      }
                    : {}),
                },
              })
              .pipe(
                Effect.timeoutOrElse({
                  duration: TOOL_CALL_ANSWERED_WITHIN,
                  orElse: () =>
                    Effect.fail(
                      new Error(
                        `${server.spec.key} in ${session.place.name} did not answer ${operation.name} within ${String(Duration.toMinutes(TOOL_CALL_ANSWERED_WITHIN))} minutes, so Outer stopped waiting and cancelled the call there; it may have done part of its work. Call it again if it should finish, or do this another way.`,
                      ),
                    ),
                }),
                Effect.ensuring(
                  Effect.sync(() => {
                    held.inFlight -= 1
                    held.calls.delete(callId)
                    held.named.delete(callId)
                  }),
                ),
                Effect.ensuring(
                  session.copied !== null &&
                    session.onDisk === null &&
                    from.context !== true &&
                    !held.forWork
                    ? oweSync(filesOwnerOf(session))
                    : Effect.void,
                ),
                Effect.mapError((cause) =>
                  held.client.alive()
                    ? new PlaceFailure({
                        code: "failed",
                        message: cause.message,
                      })
                    : cutOff(session.place, cause.message),
                ),
              )
            yield* newerReported(held)
            const result = yield* keptReturnedFiles(
              session,
              answered,
              toolCallId,
            )
            if ("spec" in operation.server && operation.name === "Bash") {
              const bashFolder = placedBashResultFolder(result)
              if (bashFolder !== undefined)
                session.cwd = yield* keptFolder(session, bashFolder)
            }
            return { kind: "mcp.call" as const, result }
          }
          case "mcp.watch": {
            const server = operation.server
            if (!("spec" in server))
              return yield* new PlaceFailure({
                code: "refused",
                message: `A watch needs a tool server ${session.place.name} runs for this Task, so nothing is watched.`,
              })
            const spec = server.spec
            const key = `${session.taskId}:${operation.callId ?? toolCallId}`
            yield* readiedServerCalled(session, spec)
            const held = yield* ensureServer(session, spec)
            held.tasks.add(session.taskId)
            const ask = Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis
              held.lastCallAt = now
              held.owner.lastCallAt = now
              return yield* held.client.request("tools/call", {
                name: operation.name,
                arguments: operation.arguments ?? {},
                _meta: {
                  "outer/call": key,
                  "outer/task": session.taskId,
                  ...placeEgressMeta(session),
                },
              })
            })
            const watch = Effect.gen(function* () {
              while (true) {
                const answered = watchAnswer(yield* ask)
                if (Option.isNone(answered)) return
                if ("notice" in answered.value) {
                  const told = yield* Ref.get(jobNotices)
                  const text = answered.value.notice
                  if (sessions.get(session.slot) !== session) return
                  if (session.tell !== undefined)
                    yield* session
                      .tell({ key, text })
                      .pipe(Effect.forkIn(ownerScope))
                  else if (told !== undefined)
                    yield* told({ taskId: session.taskId, key, text }).pipe(
                      Effect.forkIn(ownerScope),
                    )
                  return
                }
              }
            }).pipe(
              Effect.catch((failure) =>
                Effect.logWarning(
                  "A background job in another place could not be watched to its end.",
                  {
                    taskId: session.taskId,
                    placeId: session.place.placeId,
                    reason: failure.message,
                  },
                ),
              ),
              Effect.ensuring(
                Effect.sync(() => {
                  session.watches -= 1
                  session.watchedJobs.delete(key)
                }),
              ),
            )
            session.watches += 1
            const shell = operation.arguments?.shellID
            session.watchedJobs.set(key, {
              command:
                typeof shell === "string"
                  ? `background shell ${shell}`
                  : operation.name,
              startedAt: yield* Clock.currentTimeMillis,
            })
            const watching = yield* watch.pipe(Effect.forkIn(session.scope))
            session.watching.add(watching)
            watching.addObserver(() => session.watching.delete(watching))
            return { kind: "mcp.watch" as const }
          }
          case "file.read": {
            if (operation.taskFile === true)
              return yield* readTaskFile(session, operation)
            const native = yield* answeredInPlace(session, operation)
            if (native !== undefined) return native
            const ran = yield* fileScript(
              session,
              ...realRootsFileScript(
                operation,
                'outer_size >&2 && if [ "$2" -gt 0 ]; then tail -c +"$(($2 + 1))" <&3; else cat <&3; fi | if [ -n "$3" ]; then head -c "$3"; else cat; fi',
                operation.path,
                [
                  String(operation.offset ?? 0),
                  operation.length === undefined
                    ? ""
                    : String(operation.length),
                ],
              ),
            )
            return {
              kind: "file.read" as const,
              content: Base64.encode(ran.stdout),
              size: Number.parseInt(utf8.decode(ran.stderr).trim(), 10) || 0,
            }
          }
          case "file.stat": {
            const native = yield* answeredInPlace(session, operation)
            if (native !== undefined) return native
            const ran = yield* fileScript(
              session,
              ...realRootsFileScript(
                operation,
                'if [ -L "$1" ]; then t=symlink; elif [ -d "$1" ]; then t=directory; elif [ -f "$1" ]; then t=file; elif [ -e "$1" ]; then t=other; else exit 0; fi; if [ "$t" = file ]; then s=$(wc -c < "$1"); else s=0; fi; printf "%s %s" "$t" $s',
                operation.path,
              ),
            )
            const [type, size] = utf8.decode(ran.stdout).trim().split(" ")
            return type === undefined || type.length === 0
              ? {
                  kind: "file.stat" as const,
                  exists: false,
                  type: null,
                  size: null,
                }
              : {
                  kind: "file.stat" as const,
                  exists: true,
                  type: fileKind(type),
                  size: Number.parseInt(size ?? "0", 10) || 0,
                }
          }
          case "file.realpath": {
            const native = yield* answeredInPlace(session, operation)
            if (native !== undefined) return native
            const ran = yield* fileScript(
              session,
              ...realRootsFileScript(
                operation,
                'realpath -- "$1" 2>/dev/null || readlink -f -- "$1"',
                operation.path,
              ),
            )
            return {
              kind: "file.realpath" as const,
              path: utf8.decode(ran.stdout).trim(),
            }
          }
          case "file.write": {
            if (operation.offset !== undefined) {
              if (
                operation.offset % PLACE_WRITE_BLOCK_BYTES !== 0 ||
                copyPathOf(session, operation.path) !== null
              )
                return yield* new PlaceFailure({
                  code: "refused",
                  message: `A write at an offset goes only to a file outside this Task's copy, at a multiple of ${String(PLACE_WRITE_BLOCK_BYTES)} bytes, so nothing was written.`,
                })
              yield* fileScript(
                session,
                ...realRootsFileScript(
                  operation,
                  `mkdir -p -- "$(dirname -- "$1")" && dd of="$1" bs=${String(PLACE_WRITE_BLOCK_BYTES)} seek="$2" 2>/dev/null`,
                  operation.path,
                  [String(operation.offset / PLACE_WRITE_BLOCK_BYTES)],
                ),
                yield* Effect.fromResult(decodeBase64(operation.content)),
              )
              return { kind: "file.write" as const }
            }
            if (
              (yield* editInPlace(session, operation, from.attemptId)) !==
                null ||
              operation.kept === true ||
              (yield* heldAmongOwnFiles(session, operation.path, {
                kind: "write",
                content: operation.content,
                mode: operation.mode,
              }))
            )
              return { kind: "file.write" as const }
            const content = yield* Effect.fromResult(
              decodeBase64(operation.content),
            )
            if ((yield* answeredInPlace(session, operation)) === undefined)
              yield* fileScript(
                session,
                ...realRootsFileScript(
                  operation,
                  operation.mode === undefined
                    ? `${PLACE_WRITE_TRUNCATE} && cat >&3`
                    : `${PLACE_WRITE_TRUNCATE} && cat >&3 && chmod "$2" "$1"`,
                  operation.path,
                  operation.mode === undefined
                    ? []
                    : [operation.mode.toString(8)],
                ),
                content,
              )
            yield* keepMessageFile(session, operation.path, content)
            return { kind: "file.write" as const }
          }
          case "file.mkdir": {
            if (
              (yield* heldAmongOwnFiles(session, operation.path, {
                kind: "mkdir",
              })) ||
              (yield* answeredInPlace(session, operation)) !== undefined
            )
              return { kind: "file.mkdir" as const }
            yield* fileScript(
              session,
              ...realRootsFileScript(
                operation,
                'mkdir -p -- "$1"',
                operation.path,
              ),
            )
            return { kind: "file.mkdir" as const }
          }
          case "file.message": {
            if (session.messageFiles !== undefined)
              yield* bringMessageFileOnDisk(
                session,
                session.messageFiles,
                operation.path,
              )
            else
              yield* checkedOutBeforeFiles(
                session.taskId,
                session.place,
                session.services,
              ).pipe(Effect.andThen(bringMessageFile(session, operation.path)))
            return { kind: "file.message" as const }
          }
          case "file.remove": {
            if (
              (yield* editInPlace(session, operation, from.attemptId)) !==
                null ||
              (yield* heldAmongOwnFiles(session, operation.path, {
                kind: "remove",
              }))
            )
              return { kind: "file.remove" as const }
            if ((yield* answeredInPlace(session, operation)) === undefined)
              yield* fileScript(
                session,
                ...realRootsFileScript(
                  operation,
                  operation.recursive === true
                    ? 'rm -rf -- "$1"'
                    : 'rm -f -- "$1"',
                  operation.path,
                ),
              )
            if (operation.recursive !== true)
              yield* keepMessageFile(session, operation.path, null)
            return { kind: "file.remove" as const }
          }
          case "file.list": {
            const native = yield* answeredInPlace(session, operation)
            if (native !== undefined) return native
            const ran = yield* fileScript(
              session,
              ...realRootsFileScript(
                operation,
                'for f in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$f" ] || [ -L "$f" ] || continue; if [ -L "$f" ]; then t=symlink; elif [ -d "$f" ]; then t=directory; elif [ -f "$f" ]; then t=file; else t=other; fi; printf "%s\\t%s\\0" "$t" "${f##*/}"; done',
                operation.path,
              ),
            )
            return {
              kind: "file.list" as const,
              entries: utf8
                .decode(ran.stdout)
                .split("\u0000")
                .filter((line) => line.length > 0)
                .map((line) => {
                  const tab = line.indexOf("\t")
                  const type = line.slice(0, tab)
                  return {
                    name: line.slice(tab + 1),
                    type: fileKind(type),
                  }
                })
                .filter((entry) => entry.name.length > 0),
            }
          }
        }
        return operation satisfies never
      }).pipe(
        Effect.catchIf(
          (failure) =>
            failure.code === "failed" &&
            (given.kind === "file.write" || given.kind === "file.read"),
          (failure) =>
            "path" in given
              ? awaitingCheckout(session, given.path, from, toolCallId).pipe(
                  Effect.flatMap((folderName) =>
                    Effect.fail(
                      folderName === undefined
                        ? failure
                        : new PlaceFailure({
                            code: "failed",
                            message: placeFolderAwaitsCheckoutMessage({
                              path: given.path,
                              folderName,
                              place: session.place.name,
                              written: given.kind === "file.write",
                            }),
                          }),
                    ),
                  ),
                )
              : Effect.fail(failure),
        ),
      )

    const awaitingCheckout = (
      session: PlaceSession,
      path: string,
      from: Pick<PlaceCall, "attemptId" | "pluginData" | "context" | "person">,
      toolCallId: string,
    ) =>
      Effect.gen(function* () {
        const holderTaskId = yield* holderTaskIdOf(session.taskId)
        const holder = yield* queries.getTask(holderTaskId)
        if (Option.isNone(holder)) return undefined
        const located = resolvedIn(session.cwd, path)
        const binding = holder.value.folderBindings.bindings.find(
          (candidate) =>
            candidate.kind === "workspace" &&
            candidate.status === "active" &&
            (located === `${session.folder}/${candidate.folderName}` ||
              located.startsWith(`${session.folder}/${candidate.folderName}/`)),
        )
        if (binding === undefined) return undefined
        return (yield* folderAbsent(
          session,
          `${session.folder}/${binding.folderName}`,
          from,
          toolCallId,
        ))
          ? binding.folderName
          : undefined
      }).pipe(Effect.orElseSucceed(() => undefined))

    const folderAbsent = (
      session: PlaceSession,
      folderPath: string,
      from: Pick<PlaceCall, "attemptId" | "pluginData" | "context" | "person">,
      toolCallId: string,
    ) =>
      perform(
        session,
        { kind: "file.stat", path: folderPath },
        from,
        toolCallId,
      ).pipe(Effect.map((there) => there.kind === "file.stat" && !there.exists))

    const awaitingCheckoutNote = (
      session: PlaceSession,
      ran: {
        readonly exitCode: number | null
        readonly texts: ReadonlyArray<string>
      },
      from: Pick<PlaceCall, "attemptId" | "pluginData" | "context" | "person">,
      toolCallId: string,
    ) =>
      Effect.gen(function* () {
        if (ran.exitCode === null || ran.exitCode === 0) return undefined
        const holder = yield* queries.getTask(
          yield* holderTaskIdOf(session.taskId),
        )
        if (Option.isNone(holder)) return undefined
        for (const binding of holder.value.folderBindings.bindings) {
          if (binding.kind !== "workspace" || binding.status !== "active")
            continue
          const folderPath = `${session.folder}/${binding.folderName}`
          if (
            ran.texts.some((text) =>
              placeTextNamesFolder(text, binding.folderName, folderPath),
            ) &&
            (yield* folderAbsent(session, folderPath, from, toolCallId))
          )
            return placeFolderAwaitsCheckoutNote({
              folderName: binding.folderName,
              place: session.place.name,
            })
        }
        return undefined
      }).pipe(Effect.orElseSucceed(() => undefined))

    const finished = (journaled: boolean, input: PlaceCall, place: PlaceRef) =>
      !journaled
        ? Effect.void
        : rewritable(input.operation)
          ? input.judge
              .finish(place)
              .pipe(Effect.forkIn(ownerScope), Effect.asVoid)
          : input.judge.finish(place)

    const namesOwnPlace = (taskId: string, named: string, own: string) =>
      named === placeKey(own, localComputer)
        ? Effect.succeed(true)
        : placeNamed(taskId, named).pipe(
            Effect.map((found) =>
              found.place === undefined
                ? named === own
                : found.place.placeId === own &&
                  found.place.computerId === localComputer,
            ),
          )

    const followedWhileAway = (
      taskId: string,
      named: string,
      operation: PlaceOperation,
    ) =>
      Effect.gen(function* () {
        if (
          operation.kind !== "process.output" &&
          operation.kind !== "process.status"
        )
          return undefined
        const { place: asked } = parsePlaceName(named)
        const at = atKey(asked)
        for (const session of sessions.values())
          if (
            session.taskId === taskId &&
            ((session.place.placeId === at.placeId &&
              session.place.computerId === at.computerId) ||
              session.place.name === asked) &&
            session.processes.has(operation.processId) &&
            (yield* joinedAway(session))
          )
            return { place: session.place }
        return undefined
      })

    const call = (given: PlaceCall): Effect.Effect<PlaceCallResult> =>
      Effect.suspend(() => {
        const reach: PlaceCallReach = { place: undefined, handed: false }
        const measure =
          automatic &&
          (given.operation.kind === "run" ||
            given.operation.kind === "process.start")
        const began = measure ? performance.now() : 0
        return callReaching(given, reach).pipe(
          Effect.flatMap((result) =>
            noteHandle(given, reach.place, result).pipe(
              Effect.map(
                (message): PlaceCallResult =>
                  message === undefined
                    ? result
                    : { ok: false, code: "interrupted", message },
              ),
            ),
          ),
          Effect.tap((result) =>
            Effect.gen(function* () {
              const at = reach.place
              if (
                !result.ok &&
                result.code === "interrupted" &&
                (given.operation.kind === "process.output" ||
                  given.operation.kind === "process.status") &&
                at &&
                at.computerId !== localComputer
              )
                yield* noteContinuity(given.taskId, { needsReview: true })
              if (
                !measure ||
                !result.ok ||
                !at ||
                (given.operation.kind !== "run" &&
                  given.operation.kind !== "process.start")
              )
                return
              const executionMs = performance.now() - began
              const task = yield* queries
                .getTask(given.taskId)
                .pipe(Effect.orElseSucceed(() => Option.none()))
              if (Option.isNone(task)) return
              const { personId, spaceId } = task.value.identity
              const observedAt = yield* Clock.currentTimeMillis
              const route =
                at.computerId !== localComputer && Option.isSome(link)
                  ? link.value.quality(personRef(personId), at.computerId)
                  : undefined
              const requestBytes = Buffer.byteLength(
                given.operation.command ?? "",
              )
              const responseBytes =
                result.answer.kind === "run"
                  ? Buffer.byteLength(result.answer.stdout) +
                    Buffer.byteLength(result.answer.stderr)
                  : 0
              timing.observe(
                {
                  personId,
                  spaceId,
                  computerId: at.computerId,
                  placeId: at.placeId,
                },
                { executionMs, requestBytes, responseBytes, observedAt },
                route,
              )
            }),
          ),
        )
      })

    const callReaching = (
      given: PlaceCall,
      reach: PlaceCallReach,
    ): Effect.Effect<PlaceCallResult> =>
      Effect.gen(function* () {
        if (
          Option.isSome(appPlaces) &&
          (yield* appPlaceNamed(given.taskId, given.placeId))
        ) {
          reach.handed = true
          return yield* appPlaces.value.call(given)
        }
        const input = askingWithArguments(given)
        const operation = input.operation
        const readiedServer = readiedToolServer(input)
        if (readiedServer !== null) {
          yield* startToolServer(input, readiedServer)
          return TOOL_SERVER_STARTING
        }
        const own = input.judge.local
        const inOwn =
          own !== undefined &&
          (yield* namesOwnPlace(input.taskId, input.placeId, own))
        const ownEdit =
          inOwn &&
          (operation.kind === "file.write" ||
            operation.kind === "file.remove") &&
          !operation.path.startsWith("/")
            ? yield* ownCopyEdit(input.taskId, own, input.services)
            : null
        if (inOwn && ownEdit === null)
          return {
            ok: false as const,
            code: "local" as const,
            message: `${input.placeId} is where this call was made, so it runs there.`,
          }
        const { place } =
          (yield* followedWhileAway(input.taskId, input.placeId, operation)) ??
          (yield* resolvePlace(input.taskId, input.placeId))
        if (input.localOnly && place.computerId !== localComputer)
          return {
            ok: false as const,
            code: "refused" as const,
            message: "This tool can only run on the calling computer.",
          }
        if (
          operation.kind !== "process.output" &&
          operation.kind !== "process.status" &&
          operation.kind !== "process.write" &&
          operation.kind !== "process.close_stdin" &&
          operation.kind !== "process.stop" &&
          operation.kind !== "process.job" &&
          operation.kind !== "process.job_ended"
        ) {
          pullTold.delete(taskPlaceSlot(input.taskId, place.key))
          const held = copyServicesOf(servicesByTask.get(input.taskId))
          if (held !== null) yield* held.folders.settlePullsLeftUndone
          yield* sameDiskCaughtUp(input.taskId, place)
        }
        yield* syncsSettled(input.taskId, place.key)
        reach.place = place
        if (place.computerId !== localComputer) {
          const run = remoteCall(input, place, reach)
          if (!place.vms || "processId" in operation) return yield* run
          return yield* inVmSlot(
            input.taskId,
            place,
            Effect.gen(function* () {
              if (place.vm !== undefined)
                yield* askVm(input.taskId, place, "enter", place.vm)
              return yield* run
            }),
          )
        }
        if (
          ownEdit !== null &&
          (operation.kind === "file.write" || operation.kind === "file.remove")
        ) {
          const intended = yield* input.judge.intend(place)
          if (intended.disposition !== "recorded")
            return yield* new PlaceFailure({
              code: "interrupted",
              message:
                intended.message ??
                "interrupted: this call was cut off before and may have run, so it is not run again.",
            })
          reach.handed = true
          return yield* editTaskCopy({
            services: input.services,
            attemptId: input.attemptId,
            taskId: input.taskId,
            place,
            holderTaskId: ownEdit.holderTaskId,
            folderId: ownEdit.folderId,
            path: resolvedIn("/", operation.path).slice(1),
            content:
              operation.kind === "file.write"
                ? yield* Effect.fromResult(decodeBase64(operation.content))
                : null,
            mode: operation.kind === "file.write" ? operation.mode : undefined,
            held: undefined,
          }).pipe(
            Effect.ensuring(input.judge.finish(place)),
            Effect.map(() => ({
              ok: true as const,
              answer: { kind: operation.kind },
            })),
          )
        }
        const known = sessions.get(taskPlaceSlot(input.taskId, place.key))
        const journaled =
          recorded(input.operation) &&
          !(known !== undefined && intoOuterFiles(known, input.operation))
        if (journaled) {
          const intended = yield* input.judge.intend(place)
          if (
            intended.disposition === "kept" &&
            intended.kept !== undefined &&
            operation.kind === "run"
          ) {
            yield* input.judge.finish(place)
            return {
              ok: true as const,
              answer: {
                kind: "run" as const,
                stdout: intended.kept.stdout,
                stderr: intended.kept.stderr,
                exitCode: intended.kept.exitCode,
                signal: null,
                folder: intended.kept.folder ?? "",
              },
            }
          }
          if (intended.disposition !== "recorded")
            return yield* new PlaceFailure({
              code: "interrupted",
              message:
                intended.message ??
                "interrupted: this call was cut off before and may have run, so it is not run again.",
            })
        }
        const starts = { started: 0 }
        const approved = new Map<string, boolean>()
        const settled = Effect.gen(function* () {
          const parked =
            place.vms && parkedProcess(input.taskId, place.placeId, operation)
          const session =
            (parked &&
            parked.hostedFor === null &&
            (!place.vm || place.vm === parked.vm)
              ? parked
              : undefined) ??
            letGoSessionOf(input.taskId, place, input.operation) ??
            (yield* tellingSetupWait(
              taskPlaceSlot(input.taskId, place.key),
              input.waiting,
              open(input.taskId, place, input.services),
            ).pipe(Effect.provide(ambient)))
          if (session.services === undefined && input.services !== undefined)
            session.services = input.services
          const programAttempt = yield* programAttemptOf(
            session,
            input.attemptId,
          )
          if (programAttempt !== undefined)
            attemptStartsAtFolder(session, programAttempt)
          const reading = input.operation.kind === "process.output" ? 1 : 0
          session.inFlight += 1
          session.outputReads += reading
          session.lastCallAt = yield* Clock.currentTimeMillis
          if (changesFiles(input.operation))
            session.lastChangeAt = session.lastCallAt
          return yield* Effect.gen(function* () {
            const plugin =
              input.operation.kind !== "mcp.call"
                ? undefined
                : input.pluginServer !== undefined
                  ? yield* pluginServerSpec(
                      session,
                      input.pluginServer,
                      input.services,
                      input.pluginPack,
                    )
                  : (input.secret !== undefined ||
                        input.person !== undefined) &&
                      "serverId" in input.operation.server
                    ? yield* hostedPluginServer(
                        session,
                        input.taskId,
                        input.operation.server.serverId,
                        input.operation.name,
                      )
                    : undefined
            const described =
              plugin === undefined ||
              input.operation.kind !== "mcp.call" ||
              !(plugin.plugin.describes ?? []).includes(input.operation.name)
                ? null
                : yield* describeCall(session, plugin, input)
            if (described?.kind === "refused")
              return yield* new PlaceFailure({
                code: "refused",
                message: described.message,
              })
            if (described?.kind === "hand_over") {
              const decision = yield* input.judge.authorize({
                permission: HAND_OVER_PERMISSION,
                patterns: [described.say],
                place,
              })
              return yield* new PlaceFailure({
                code: "refused",
                message: decision.allowed
                  ? `${described.refused} The person pressed Continue; read it again before going on.`
                  : `${described.refused} The person stopped it.`,
              })
            }
            const operation: PlaceOperation =
              plugin === undefined || input.operation.kind !== "mcp.call"
                ? input.operation
                : {
                    ...input.operation,
                    server: { spec: plugin.spec },
                    ...(described?.kind === "runs"
                      ? {
                          judge: {
                            permission: "bash" as const,
                            command: described.command,
                          },
                        }
                      : {}),
                  }
            const outside = outsideSandboxRefusal(session, operation)
            if (outside !== null)
              return yield* new PlaceFailure({
                code: "refused",
                message: outside,
              })
            const judgedOperation = operationForJudging(session, operation)
            const asked =
              (plugin !== undefined && input.secret !== undefined) ||
              input.person !== undefined ||
              described?.kind === "looks"
                ? null
                : permissionFor(session, judgedOperation)
            if (asked !== null) yield* knowRealFolder(session)
            const judged =
              asked === null ? null : permissionFor(session, judgedOperation)
            const beyond =
              judged === null || plugin !== undefined
                ? null
                : yield* beyondReach(session, judged)
            if (beyond !== null)
              return yield* new PlaceFailure({
                code: "refused",
                message: beyond,
              })
            const judgeAsked = (
              asking: {
                readonly permission: string
                readonly patterns: Array<string>
              },
              creatingFolder: boolean,
              say: string | undefined,
              review: OuterPermissionReview | undefined,
            ) =>
              Effect.gen(function* () {
                const judgedKey = canonicalJson({
                  folder: session.folder,
                  permission: asking.permission,
                  patterns: asking.patterns,
                })
                if (approved.has(judgedKey))
                  return approved.get(judgedKey) === true
                    ? { allowed: true, outsideSandbox: true as const }
                    : { allowed: true }
                if (
                  shown.covers({
                    taskId: input.taskId,
                    approvedBy: input.approvedBy,
                    placeId: place.placeId,
                    folder: session.folder,
                    creatingFolder,
                    now: yield* Clock.currentTimeMillis,
                    ...asking,
                  })
                )
                  return { allowed: true }
                const decision = yield* input.judge.authorize({
                  ...asking,
                  place,
                  commandContext: leadDigest(
                    canonicalJson([
                      instanceOf(session),
                      session.folder,
                      session.cwd,
                    ]),
                  ),
                  say,
                  review,
                  ...(asking.permission === "bash"
                    ? {
                        scratch: scratchScopeOf(
                          session,
                          contextFolderOf(session, review, operation),
                        ),
                      }
                    : {}),
                })
                if (decision.allowed)
                  approved.set(judgedKey, decision.outsideSandbox === true)
                return decision
              })
            let authorizedOutsideSandbox: true | undefined
            if (judged !== null) {
              const decision = yield* judgeAsked(
                judged,
                operation.kind === "file.mkdir",
                described?.kind === "acts" ? described.say : undefined,
                describedReview(described),
              )
              if (!decision.allowed)
                return yield* new PlaceFailure({
                  code: "refused",
                  message:
                    decision.message ??
                    `${place.name}'s rules did not approve this call.`,
                })
              if (decision.outsideSandbox === true)
                authorizedOutsideSandbox = true
            }
            yield* (yield* Ref.get(before))({
              taskId: input.taskId,
              own: input.judge.local,
              place,
              folder: session.folder,
              operation,
            })
            reach.handed = true
            const answer = yield* perform(
              session,
              input.secret?.fill(operation) ?? operation,
              {
                attemptId: input.attemptId ?? plugin?.turn,
                pluginData: input.pluginData,
                person: input.person,
              },
              input.toolCallId,
              plugin?.plugin,
              authorizedOutsideSandbox,
            ).pipe(Effect.provideService(PlaceCallStarts, starts))
            if (answer.kind === "process.start")
              session.lastCallAt = Number.MAX_SAFE_INTEGER
            return answer
          }).pipe(
            Effect.ensuring(
              Effect.gen(function* () {
                session.inFlight -= 1
                session.outputReads -= reading
                if (session.lastCallAt !== Number.MAX_SAFE_INTEGER)
                  session.lastCallAt = yield* Clock.currentTimeMillis
              }),
            ),
            Effect.tapError((failure) =>
              failure.code === "unreachable"
                ? closeSession(
                    session.host ?? session,
                    failure.message,
                    "stopped",
                  )
                : Effect.void,
            ),
          )
        })
        return yield* settled.pipe(
          Effect.catchIf(
            (failure) => neverRan(failure, operation, starts),
            (failure) =>
              Effect.logInfo(
                "A Task's place lost its exec server before a call reached it, so the place was opened again for the call, which had not run there.",
                {
                  taskId: input.taskId,
                  placeId: place.placeId,
                  operation: operation.kind,
                  reason: failure.message,
                },
              ).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    reach.handed = false
                  }),
                ),
                Effect.andThen(settled),
              ),
          ),
          Effect.ensuring(finished(journaled, input, place)),
          Effect.map((answer) => ({ ok: true as const, answer })),
        )
      }).pipe(
        Effect.catch((failure: PlaceFailure) =>
          Effect.succeed({
            ok: false as const,
            code: failure.code,
            message: failure.message,
          }),
        ),
        Effect.catchCause((cause) => {
          const notReached =
            reach.handed || Cause.hasInterrupts(cause)
              ? undefined
              : placeCallNotReached(
                  {
                    placeId: reach.place?.name ?? given.placeId,
                    operation: given.operation,
                  },
                  reasonOf(Cause.squash(cause)),
                )
          return notReached === undefined
            ? Effect.failCause(cause)
            : Effect.logWarning(
                "A Task's call failed before it reached its place.",
                {
                  taskId: given.taskId,
                  placeId: given.placeId,
                  operation: given.operation.kind,
                  cause: Cause.pretty(cause),
                },
              ).pipe(Effect.as(notReached))
        }),
      )

    const startedFrom = (
      session: PlaceSession,
      prepared: Effect.Effect<PreparedPlaceServer, PlaceFailure>,
    ) =>
      Effect.flatMap(prepared, (made) =>
        ensureServer(session, made.spec, made.plugin),
      )

    const runningPluginServer = (session: PlaceSession, serverId: string) =>
      Effect.flatMap(serversOf, (running) => {
        const found = running.find(
          (server) =>
            server.client.alive() &&
            server.retiringSince === null &&
            server.name.endsWith(`\u0000plugin:${serverId}`) &&
            server.owner.place.key === session.place.key &&
            server.owner.spaceId === session.spaceId &&
            (server.shared || server.owner.taskId === session.taskId),
        )
        return found === undefined
          ? Effect.fail(
              new PlaceFailure({
                code: "refused",
                message: `${serverId} is not running in ${session.place.name}, and only the computer that holds Task ${session.taskId} starts it.`,
              }),
            )
          : Effect.succeed(found)
      })

    const toolsIn = (
      session: PlaceSession,
      serverName: string,
      server: Effect.Effect<PlaceServer, PlaceFailure>,
    ): Effect.Effect<ReadonlyArray<ManagedMcpServerTool>, PlaceFailure> =>
      Effect.gen(function* () {
        session.inFlight += 1
        return yield* Effect.gen(function* () {
          const held = yield* server
          held.lastCallAt = yield* Clock.currentTimeMillis
          const tools: Array<ManagedMcpServerTool> = []
          let cursor: string | undefined
          for (let page = 0; page < PLACE_TOOL_LIST_PAGES; page += 1) {
            const answered = yield* held.client
              .request("tools/list", placeToolListParams(session, cursor))
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new PlaceFailure({
                      code: "failed",
                      message: cause.message,
                    }),
                ),
              )
            const listed = decodeListedPlaceTools(answered)
            if (Option.isNone(listed))
              return yield* new PlaceFailure({
                code: "failed",
                message: `${serverName} answered tools/list in ${session.place.name} with something that is not a list of tools.`,
              })
            tools.push(...listed.value.tools)
            if (listed.value.nextCursor === undefined) return tools
            cursor = listed.value.nextCursor
          }
          return yield* new PlaceFailure({
            code: "failed",
            message: `${serverName} listed more than ${String(PLACE_TOOL_LIST_PAGES)} pages of tools in ${session.place.name}.`,
          })
        }).pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              session.inFlight -= 1
              session.lastCallAt = yield* Clock.currentTimeMillis
            }),
          ),
        )
      })

    const remotes = new Map<string, RemoteSession>()
    const heldForWork = (taskId: string, place: PlaceRef) =>
      place.computerId === localComputer
        ? [...sessions.values(), ...vmHosts.values()].some(
            (held) =>
              held.taskId === taskId &&
              held.place.placeId === place.placeId &&
              held.place.computerId === place.computerId,
          )
        : remotes.has(taskPlaceSlot(taskId, place.key))
    const openedHooks = new Map<
      string,
      (placeId: string) => Effect.Effect<void>
    >()
    const openedForWork = (session: {
      readonly taskId: string
      readonly place: { readonly placeId: string }
    }) =>
      Effect.gen(function* () {
        const hook = openedHooks.get(session.taskId)
        if (hook === undefined) return
        yield* hook(session.place.placeId).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "A place opened for a Task's work, but its tool servers could not be listed there.",
              {
                taskId: session.taskId,
                placeId: session.place.placeId,
                cause: Cause.pretty(cause),
              },
            ),
          ),
          Effect.forkDetach,
        )
      })
    const decodeCachedMcpTools = Schema.decodeUnknownOption(
      Schema.fromJsonString(Schema.Array(ManagedMcpServerToolSchema)),
    )
    const CACHED_TOOLS_ANSWERED_WITHIN = Duration.millis(800)
    const cachedTools: TaskPlacesApi["cachedTools"] = (input) =>
      Effect.gen(function* () {
        if (input.serverKeys.length === 0 || Option.isNone(link)) return []
        const { place } = yield* resolvePlace(input.taskId, input.placeId)
        if (place.computerId === localComputer) return []
        if (yield* link.value.away(place.computerId)) return []
        const task = yield* queries.getTask(input.taskId)
        if (Option.isNone(task)) return []
        const reply = yield* link.value
          .send({
            computerId: place.computerId,
            computer: place.computer,
            personId: task.value.identity.personId,
            taskId: input.taskId,
            placeId: place.placeId,
            action: {
              kind: "cached_tools",
              target: input.target,
              serverKeys: [...input.serverKeys],
            },
          })
          .pipe(Effect.timeoutOption(CACHED_TOOLS_ANSWERED_WITHIN))
        if (Option.isNone(reply) || reply.value.kind !== "cached_tools")
          return []
        return reply.value.entries
      }).pipe(Effect.orElseSucceed(() => []))
    const listTools = (
      input: PlaceToolListing,
    ): Effect.Effect<ReadonlyArray<ManagedMcpServerTool>, PlaceFailure> =>
      Effect.gen(function* () {
        const { place } = yield* resolvePlace(input.taskId, input.placeId)
        if (input.openOnly === true && !heldForWork(input.taskId, place))
          return yield* new PlaceFailure({
            code: "refused",
            message: PLACE_NOT_OPEN_FOR_LISTING,
            notSent: true,
          })
        if (place.computerId !== localComputer) {
          const remote = yield* openRemote(input.taskId, place, input.services)
          const reply = yield* sendTo(remote, {
            kind: "tools",
            serverName: input.serverName,
            server:
              input.server.kind === "spec"
                ? { spec: input.server.spec }
                : { serverId: input.server.server.serverId },
          })
          if (reply.kind === "tools") return reply.tools
          return yield* new PlaceFailure({
            code: "failed",
            message: `${place.computer} answered a listing of ${input.serverName}'s tools with ${reply.kind}.`,
          })
        }
        const session = yield* open(input.taskId, place, input.services).pipe(
          Effect.provide(ambient),
        )
        return yield* toolsIn(
          session,
          input.serverName,
          startedFrom(
            session,
            input.server.kind === "spec"
              ? Effect.succeed({ spec: input.server.spec })
              : pluginServerSpec(
                  session,
                  input.server.server,
                  input.services,
                  input.pluginPack,
                ),
          ),
        )
      })

    type ReadOffsets = { readonly stdout: number; readonly stderr: number }
    type ReadAhead = {
      readonly from: ReadOffsets
      readonly at: number
      readonly fiber: Fiber.Fiber<
        Exit.Exit<PlaceAnswer, PlaceFailure | PlaceUnopened>
      >
    }
    type LastRead = {
      readonly from: ReadOffsets
      readonly at: number
      readonly answer: PlaceAnswer
    }
    const readsAhead = new WeakMap<RemoteSession, Map<string, ReadAhead>>()
    const lastReads = new WeakMap<RemoteSession, Map<string, LastRead>>()
    const sameOffsets = (left: ReadOffsets, right: ReadOffsets) =>
      left.stdout === right.stdout && left.stderr === right.stderr
    const dropReadsAhead = (session: RemoteSession, processId: string) =>
      Effect.gen(function* () {
        const ahead = readsAhead.get(session)?.get(processId)
        readsAhead.get(session)?.delete(processId)
        lastReads.get(session)?.delete(processId)
        if (ahead === undefined) return
        const running = yield* Effect.withFiberSucceed((fiber) => fiber)
        if (ahead.fiber !== running) yield* Fiber.interrupt(ahead.fiber)
      })
    const dropReadsNotAskedFor = (session: RemoteSession, before: number) =>
      Effect.gen(function* () {
        const aheads = readsAhead.get(session)
        const lasts = lastReads.get(session)
        const stale = new Set<string>()
        for (const [processId, ahead] of aheads ?? [])
          if (ahead.at <= before) stale.add(processId)
        for (const [processId, last] of lasts ?? [])
          if (last.at <= before) stale.add(processId)
        for (const processId of stale) yield* dropReadsAhead(session, processId)
      })
    const closingRemotes = new Set<RemoteSession>()
    const remoteOpening = new Map<
      string,
      Deferred.Deferred<RemoteSession | null, PlaceFailure>
    >()
    const hostedCalls = new Map<string, HostedCall>()
    const hostedHolds = new Map<
      string,
      {
        readonly taskId: string
        readonly placeId: string
        readonly hold: (digests: ReadonlyArray<string>) => Effect.Effect<void>
        readonly release: Effect.Effect<void>
        readonly arriving: Set<string>
        readonly copies: Map<string, Map<string, string>>
        heldAt: number
      }
    >()
    const arriving = new Map<
      string,
      {
        readonly byteLength: number
        parts: Array<Uint8Array>
        received: number
      }
    >()

    const peerFailure = (
      session: Pick<RemoteSession, "place">,
      cause: PlacePeerFailure,
      failure: "unreachable" | "cut off",
    ) =>
      cause.slow === true
        ? slowed(session.place, cause.message)
        : cause.reached === "no" && failure === "unreachable"
          ? unreachable(session.place, cause.message)
          : cutOff(session.place, cause.message)

    const sendOverLink = (
      session: Pick<RemoteSession, "place" | "personId" | "taskId">,
      action: PlacePeerAction,
      failure: "unreachable" | "cut off" = "unreachable",
    ) =>
      Option.isNone(link)
        ? Effect.fail(
            unreachable(
              session.place,
              "this computer cannot reach its other computers",
            ),
          )
        : link.value
            .send({
              computerId: session.place.computerId,
              computer: session.place.computer,
              personId: session.personId,
              taskId: session.taskId,
              placeId: session.place.placeId,
              action,
            })
            .pipe(
              Effect.mapError((cause: PlacePeerFailure) =>
                cause.callUnknown === true
                  ? new PlaceFailure({
                      code: "refused",
                      message: cause.message,
                      callUnknown: true,
                    })
                  : cause.transient === true
                    ? new PlaceReadLinkLost({
                        failure: peerFailure(session, cause, failure),
                      })
                    : peerFailure(session, cause, failure),
              ),
              Effect.flatMap((reply) => {
                if (reply.kind !== "refused") return Effect.succeed(reply)
                const refused = new PlaceFailure({
                  code: "refused",
                  message: reply.message,
                })
                return Effect.fail(
                  action.kind === "call" &&
                    action.operation.kind === "process.output" &&
                    reply.message === GATEWAY_STOPPING_MESSAGE
                    ? new PlaceReadLinkLost({ failure: refused })
                    : refused,
                )
              }),
            )

    const sendTo = (
      session: Pick<RemoteSession, "place" | "personId" | "taskId">,
      action: PlacePeerAction,
      failure: "unreachable" | "cut off" = "unreachable",
    ) =>
      sendOverLink(session, action, failure).pipe(
        Effect.catchTag("PlaceReadLinkLost", (lost) =>
          Effect.fail(lost.failure),
        ),
      )

    const contentOf = (
      session: Pick<RemoteSession, "services">,
    ): FolderContentStore | null =>
      copyServicesOf(session.services)?.content ??
      (Option.isSome(contentStore) ? contentStore.value : null)

    const sizesOf = (
      entries: ReadonlyArray<HeldCopyEntry>,
      into = new Map<string, number>(),
    ) => {
      for (const entry of entries)
        if (entry.kind === "file")
          into.set(entry.contentDigest, entry.byteLength)
      return into
    }

    const pushContent = (
      session: Pick<
        RemoteSession,
        "place" | "personId" | "taskId" | "services"
      >,
      digests: ReadonlyArray<string>,
      sizes: ReadonlyMap<string, number>,
    ) =>
      Effect.gen(function* () {
        const store = contentOf(session)
        if (store === null)
          return yield* new PlaceFailure({
            code: "refused",
            message: `This computer keeps no files to send to ${session.place.name}, so nothing ran.`,
          })
        let batch: Array<{
          readonly contentDigest: string
          readonly byteLength: number
          readonly offset: number
          readonly data: string
        }> = []
        let batchBytes = 0
        const flush = Effect.gen(function* () {
          if (batch.length > 0) {
            const sent = batch
            batch = []
            batchBytes = 0
            yield* sendTo(session, { kind: "content", pieces: sent })
          }
        })
        for (const digest of digests) {
          const size = sizes.get(digest) ?? 0
          let offset = 0
          do {
            const bytes = yield* store
              .readChunk({
                contentDigest: digest,
                offset,
                maxBytes: Math.max(
                  1,
                  Math.min(PLACE_PEER_CONTENT_BYTES, size - offset),
                ),
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new PlaceFailure({
                      code: "failed",
                      message: `A file of this Task could not be read to send to ${session.place.name}: ${cause.message}`,
                    }),
                ),
              )
            batch.push({
              contentDigest: digest,
              byteLength: size,
              offset,
              data: Base64.encode(bytes),
            })
            offset += bytes.byteLength
            batchBytes += bytes.byteLength
            if (batchBytes >= PLACE_PEER_CONTENT_BYTES) yield* flush
            if (bytes.byteLength === 0) break
          } while (offset < size)
        }
        return yield* flush
      })

    const withContent = (
      session: Pick<
        RemoteSession,
        "place" | "personId" | "taskId" | "services"
      >,
      action: PlacePeerAction,
      sizes: ReadonlyMap<string, number>,
      hosted?: ReadonlySet<string>,
    ) =>
      sentWithContent(session, action, sizes, hosted).pipe(
        Effect.catchIf(
          (cause) =>
            action.kind === "open" &&
            action.copies.some((copy) => copy.disk !== undefined) &&
            cause.message.includes(PLACE_COPY_DISK_FIELD),
          (cause) =>
            Effect.logInfo(
              "A place on another computer runs an Outer that cannot take a copy's disk, so the copy is laid out there file by file.",
              {
                code: "folder_image_unavailable",
                reason: "place_too_old",
                placeId: session.place.placeId,
                computerId: session.place.computerId,
                refusal: cause.message,
              },
            ).pipe(
              Effect.andThen(
                sentWithContent(
                  session,
                  action.kind === "open"
                    ? {
                        ...action,
                        copies: action.copies.map(
                          ({ disk: _disk, ...copy }) => copy,
                        ),
                      }
                    : action,
                  sizes,
                  hosted,
                ),
              ),
            ),
        ),
      )

    const hostedMissing = (
      session: Pick<RemoteSession, "services">,
      digests: ReadonlyArray<string>,
      hosted: ReadonlySet<string>,
    ) =>
      Effect.gen(function* () {
        const store = contentOf(session)
        const gone: Array<string> = []
        for (const digest of digests)
          if (
            hosted.has(digest) &&
            (store === null ||
              !(yield* store
                .has(digest)
                .pipe(Effect.orElseSucceed(() => false))))
          )
            gone.push(digest)
        return gone
      })

    const sentWithContent = (
      session: Pick<
        RemoteSession,
        "place" | "personId" | "taskId" | "services"
      >,
      action: PlacePeerAction,
      sizes: ReadonlyMap<string, number>,
      hosted?: ReadonlySet<string>,
    ) =>
      Effect.gen(function* () {
        const first = yield* sendTo(session, action)
        if (first.kind !== "needs") return first
        const gone =
          hosted === undefined
            ? []
            : yield* hostedMissing(session, first.digests, hosted)
        if (gone.length > 0)
          return yield* new PlaceFailure({
            code: "failed",
            message: `${session.place.name} no longer keeps the prewarmed build this computer recorded there.`,
            hostedGone: gone,
          })
        yield* pushContent(session, first.digests, sizes)
        const again = yield* sendTo(session, action)
        if (again.kind === "needs")
          return yield* new PlaceFailure({
            code: "failed",
            message: `${session.place.name} did not keep the files sent to it, so nothing ran.`,
          })
        return again
      })

    type LaidCopy = Effect.Success<ReturnType<typeof withFolderBases>>[number]

    const nameForHost = (
      taskId: string,
      key: string,
      laid: LaidCopy,
    ): HostedName => {
      const { copy } = laid
      const ask =
        copy.access === "read_write" &&
        copy.holderTaskId === taskId &&
        laid.prewarmed === undefined &&
        laid.disk?.want !== "fresh"
      const name: Types.Mutable<HostedName> = { key, name: copy.folderName }
      if (ask) name.prewarm = { leftOut: copy.leftOut }
      return name
    }

    const sentWithBases: <
      Made extends {
        readonly action: PlacePeerAction
        readonly sizes: ReadonlyMap<string, number>
      },
    >(
      session: Pick<
        RemoteSession,
        "place" | "personId" | "taskId" | "services"
      >,
      inputs: ReadonlyArray<TaskPlaceCopyInput>,
      made: (layered: ReadonlyArray<LaidCopy>) => Made,
      tries?: number,
    ) => Effect.Effect<
      {
        readonly layered: ReadonlyArray<LaidCopy>
        readonly made: Made
        readonly reply: PlacePeerReply
      },
      PlaceFailure
    > = <
      Made extends {
        readonly action: PlacePeerAction
        readonly sizes: ReadonlyMap<string, number>
      },
    >(
      session: Pick<
        RemoteSession,
        "place" | "personId" | "taskId" | "services"
      >,
      inputs: ReadonlyArray<TaskPlaceCopyInput>,
      made: (layered: ReadonlyArray<LaidCopy>) => Made,
      tries = HOSTED_BASE_OPEN_TRIES,
    ): Effect.Effect<
      {
        readonly layered: ReadonlyArray<LaidCopy>
        readonly made: Made
        readonly reply: PlacePeerReply
      },
      PlaceFailure
    > =>
      Effect.gen(function* () {
        const layered = yield* withFolderBases(
          inputs,
          session.place,
          session.services,
        )
        const hosted = new Set(
          layered.flatMap((laid) => [...(laid.hosted?.digests ?? [])]),
        )
        const first = made(layered)
        const sent = yield* withContent(
          session,
          first.action,
          first.sizes,
          hosted.size === 0 ? undefined : hosted,
        ).pipe(Effect.result)
        if (Result.isSuccess(sent))
          return { layered, made: first, reply: sent.success }
        const gone = sent.failure.hostedGone
        if (gone === undefined || tries <= 1)
          return yield* Effect.fail(sent.failure)
        const folders = copyServicesOf(session.services)?.folders
        if (folders !== undefined)
          yield* Effect.forEach(
            layered,
            (laid) =>
              laid.hosted === undefined ||
              !gone.some((digest) => laid.hosted?.digests.has(digest))
                ? Effect.void
                : folders.hostedFolderBaseGone({
                    folderId: laid.copy.folderId,
                    place: session.place,
                    versionId: laid.hosted.versionId,
                  }),
            { discard: true },
          )
        return yield* sentWithBases(session, inputs, made, tries - 1)
      })

    const surfaceFailure = (cause: PlaceFailure) =>
      placeError({
        code: "launch_failed",
        message: cause.message,
        cause,
      })

    const answeredInstead = (
      session: Pick<RemoteSession, "place">,
      asked: string,
      reply: PlacePeerReply,
    ) =>
      new PlaceFailure({
        code: "failed",
        message: `${session.place.name} did not answer with ${asked}: ${placeReplyTold(reply)}`,
      })

    const remoteSurface = (
      session: Pick<
        RemoteSession,
        "place" | "personId" | "taskId" | "services"
      >,
    ): PlaceCopies => ({
      open: () =>
        Effect.fail(
          placeError({
            code: "validation_failed",
            message: `${session.place.name} opens this Task's copy only when its place opens.`,
          }),
        ),
      update: (key, changes) =>
        withContent(
          session,
          {
            kind: "copy.update",
            key,
            entries: changes.entries,
            removed: changes.removed,
          },
          sizesOf(changes.entries),
        ).pipe(
          Effect.map((reply) =>
            reply.kind === "clash"
              ? { kind: "clash" as const, paths: reply.paths }
              : { kind: "applied" as const },
          ),
          Effect.mapError(surfaceFailure),
        ),
      hold: (key, changes) =>
        sendTo(session, {
          kind: "copy.hold",
          key,
          entries: changes.entries,
          removed: changes.removed,
        }).pipe(Effect.asVoid, Effect.mapError(surfaceFailure)),
      surveyOutputs: (key) =>
        sendTo(session, { kind: "copy.outputs", key }).pipe(
          Effect.flatMap((reply) =>
            reply.kind === "copy.outputs"
              ? Effect.succeed(reply.tops)
              : Effect.fail(
                  answeredInstead(
                    session,
                    "what its copy's disk holds beyond the Task's version",
                    reply,
                  ),
                ),
          ),
          Effect.mapError(surfaceFailure),
        ),
      saveDisk: (key, saving) =>
        sendTo(session, {
          kind: "copy.image",
          key,
          image: {
            folderKey: saving.folderKey,
            label: saving.label,
            drop: [...saving.drop],
          },
        }).pipe(
          Effect.flatMap((reply) =>
            reply.kind === "copy.image"
              ? Effect.succeed(reply.image)
              : Effect.fail(
                  answeredInstead(session, "its copy's saved disk", reply),
                ),
          ),
          Effect.mapError(surfaceFailure),
        ),
      capture: (key, since) =>
        sendTo(session, {
          kind: "copy.capture",
          key,
          ...(since === undefined ? {} : { since }),
        }).pipe(
          Effect.flatMap((reply) =>
            reply.kind === "captured"
              ? Effect.succeed(reply.capture)
              : Effect.fail(
                  answeredInstead(session, "what changed there", reply),
                ),
          ),
          Effect.mapError(surfaceFailure),
        ),
      read: (request) =>
        sendTo(session, {
          kind: "copy.read",
          key: request.key,
          path: request.path,
          contentDigest: request.contentDigest,
          offset: request.offset,
        }).pipe(
          Effect.flatMap((reply) =>
            reply.kind === "read"
              ? Effect.fromResult(decodeBase64(reply.data))
              : Effect.fail(
                  answeredInstead(session, "the file asked for", reply),
                ),
          ),
          Effect.mapError(surfaceFailure),
        ),
    })

    const peerBinding = (taskId: string, place: PlaceRef) =>
      Effect.gen(function* () {
        const digest = Hex.encode(
          yield* Crypto.Crypto.use((crypto) =>
            crypto.digest(
              "SHA-256",
              new TextEncoder().encode(`${taskId}\u0000${place.key}`),
            ),
          ).pipe(
            Effect.provide(platformLayer),
            Effect.orElseSucceed(() => new Uint8Array(32)),
          ),
        )
        return {
          schemaVersion: TASK_PLACE_SCHEMA_VERSION,
          placeId: place.placeId,
          taskId,
          generation: 1,
          fence: 1,
          workspaceIsolationOwner: "folder_owned" as const,
          providerId: "outer-place-on-another-computer",
          profileId: place.computerId,
          bindingFingerprint: `sha256:${digest}`,
        }
      })

    const runningRemote = (session: RemoteSession) =>
      Effect.gen(function* () {
        const where = {
          placeId: session.place.placeId,
          place: session.place.name,
        }
        const seen = [...session.running]
          .filter(([, known]) => !known.toolServer)
          .map(
            ([processId, known]): PlaceRunningProcess => ({
              ...where,
              processId,
              command: known.command,
              startedAt: known.startedAt,
            }),
          )
        if (Option.isNone(link)) return seen
        if (!(yield* link.value.heard(session.place.computerId))) return seen
        const asked = yield* sendTo(session, { kind: "running" }).pipe(
          Effect.timeoutOption(PLACE_RUNNING_ASK_WITHIN),
          Effect.result,
        )
        if (Result.isSuccess(asked) && Option.isSome(asked.success)) {
          const reply = asked.success.value
          if (reply.kind === "running") {
            const key = placeKey(
              session.place.placeId,
              session.place.computerId,
            )
            const busy =
              reply.processes.length > 0 ||
              seen.length > 0 ||
              reply.holds === true
            noteRemoteJobs(session.taskId, key, reply.processes.length > 0)
            if (reply.holds !== undefined)
              yield* learnCarriedBusy({
                taskId: session.taskId,
                computerId: session.place.computerId,
                asked: [key],
                busy: busy ? [key] : [],
                whole: false,
                generation: undefined,
              }).pipe(Effect.ignore)
            return reply.processes.map(
              (running): PlaceRunningProcess => ({ ...where, ...running }),
            )
          }
        }
        yield* Effect.logInfo(
          "A place on another computer did not say which of a Task's processes run there, so its close does not wait on them.",
          {
            taskId: session.taskId,
            placeId: session.place.placeId,
            computerId: session.place.computerId,
            reason: Result.isFailure(asked)
              ? asked.failure.message
              : "it did not answer in time",
          },
        )
        return []
      })

    const closeRemote = (
      session: RemoteSession,
      why: string,
      tell: "no" | "if_idle" | "ending" | "ending_answered",
    ) =>
      Effect.gen(function* () {
        if (remotes.get(session.slot) !== session) return
        const terminal =
          closures && (tell === "ending" || tell === "ending_answered")
            ? yield* queries.getTask(session.taskId).pipe(
                Effect.map(Option.getOrUndefined),
                Effect.orElseSucceed(() => undefined),
              )
            : undefined
        const row = {
          ownerId: session.personId,
          taskId: session.taskId,
          computerId: session.place.computerId,
          placeId: session.place.placeId,
        }
        const deferred =
          terminal?.settlement?.lifecycle === "terminal" &&
          closures !== undefined &&
          (yield* closures.defer(row, terminal.spaceRef.spaceId))
        remotes.delete(session.slot)
        pullTold.delete(session.slot)
        if (tell !== "no") yield* owedSettled(session)
        closingRemotes.add(session)
        const keptThere = yield* Effect.gen(function* () {
          if (tell !== "if_idle") return false
          const asked = yield* sendTo(session, {
            kind: "close",
            settled: false,
          }).pipe(
            Effect.timeoutOption(PLACE_RUNNING_ASK_WITHIN),
            Effect.orElseSucceed(() => Option.none<PlacePeerReply>()),
          )
          if (Option.isNone(asked) || asked.value.kind !== "kept") return false
          if (remotes.has(session.slot) || remoteOpening.has(session.slot))
            return false
          remotes.set(session.slot, session)
          session.lastCallAt = yield* Clock.currentTimeMillis
          return true
        }).pipe(
          Effect.ensuring(Effect.sync(() => closingRemotes.delete(session))),
        )
        if (keptThere) return
        noteRemoteJobs(
          session.taskId,
          placeKey(session.place.placeId, session.place.computerId),
          false,
        )
        yield* Effect.gen(function* () {
          yield* dropReadsNotAskedFor(session, Number.POSITIVE_INFINITY)
          yield* closeSessionPorts(session, why)
          if (
            session.copied?.token !== null &&
            session.copied?.token !== undefined
          )
            if (Option.isSome(copies))
              yield* copies.value.close({
                taskId: session.taskId,
                placeId: session.place.key,
                token: session.copied.token,
              })
          if (deferred && closures !== undefined) {
            if (tell === "ending")
              yield* closures.deliver(row).pipe(Effect.forkIn(ownerScope))
            else yield* closures.deliver(row)
            return
          }
          if (tell === "ending")
            yield* sendTo(session, {
              kind: "close",
              settled: true,
            }).pipe(Effect.ignore, Effect.forkIn(ownerScope))
          if (tell === "ending_answered")
            yield* sendTo(session, {
              kind: "close",
              settled: true,
            }).pipe(Effect.timeoutOption(PLACE_TASK_END_WITHIN), Effect.ignore)
          yield* Effect.logInfo("A Task's place on another computer closed.", {
            taskId: session.taskId,
            placeId: session.place.placeId,
            computerId: session.place.computerId,
            why,
          })
        }).pipe(Effect.uninterruptible)
      })

    const openRemote = (
      taskId: string,
      place: PlaceRef,
      services: Context.Context<PlaceCopyServices> | undefined,
      holdsOverride?: PlaceHolds,
    ): Effect.Effect<RemoteSession, PlaceFailure> =>
      Effect.gen(function* () {
        const slot = taskPlaceSlot(taskId, place.key)
        for (;;) {
          const current = remotes.get(slot)
          if (current !== undefined) return current
          const pending = remoteOpening.get(slot)
          if (pending === undefined) break
          const opened = yield* Deferred.await(pending)
          if (opened !== null) return opened
        }
        const made = yield* Deferred.make<RemoteSession | null, PlaceFailure>()
        let openedRemote: RemoteSession | undefined
        const body = Effect.gen(function* () {
          const task = yield* queries
            .getTask(taskId)
            .pipe(Effect.orElseSucceed(() => Option.none()))
          if (Option.isNone(task))
            return yield* new PlaceFailure({
              code: "refused",
              message: `This Task could not be read to reach ${place.name}.`,
            })
          const personId = task.value.identity.personId
          yield* takeUpCarriedCopies(taskId, services)
          const holds =
            copyServicesOf(services) === null
              ? undefined
              : (holdsOverride ??
                (yield* placeHoldsAt(
                  yield* holderTaskIdOf(taskId),
                  placeMark(place),
                  services,
                )))
          const inputs =
            services === undefined || holds === undefined
              ? []
              : yield* taskPlaceCopyInputs({
                  taskId,
                  place: yield* peerBinding(taskId, place),
                  holds,
                }).pipe(
                  Effect.provide(services),
                  Effect.mapError((cause) =>
                    unreachable(
                      place,
                      `this Task's folder could not be read to copy it there: ${reasonOf(cause)}`,
                    ),
                  ),
                )
          const asking = { place, personId, taskId, services }
          const {
            layered,
            made: { peerCopies },
            reply: opened,
          } = yield* sentWithBases(asking, inputs, (layered) => {
            const peerCopies = layered.map(
              ({ copy, entries, disk }): PlacePeerCopy => ({
                key: copyKey(
                  taskPlaceSlot(copy.holderTaskId, place.key),
                  copy.folderId,
                ),
                logicalTarget: copy.logicalTarget,
                access: copy.access,
                primary: copy.primary,
                entries,
                ...(disk === undefined ? {} : { disk }),
              }),
            )
            const sizes = new Map<string, number>()
            for (const copy of peerCopies) sizesOf(copy.entries, sizes)
            return {
              peerCopies,
              sizes,
              action: {
                kind: "open" as const,
                copies: peerCopies,
                names: layered.map((laid, index) =>
                  nameForHost(taskId, peerCopies[index]!.key, laid),
                ),
              },
            }
          })
          if (opened.kind !== "opened")
            return yield* unreachable(
              place,
              "it did not open this Task's place",
            )
          const held: Array<PlaceCopy> = []
          for (const [index, copy] of inputs.entries()) {
            const key = peerCopies[index]!.key
            const there = opened.roots.find((given) => given.key === key)
            const root = there?.root
            if (root === undefined)
              return yield* unreachable(
                place,
                "it did not say where it keeps this Task's files",
              )
            const prewarmed =
              layered[index]?.prewarmed ??
              there?.prewarmed ??
              prewarmedOfDisk(there?.disk)
            const made: Types.Mutable<PlaceCopy> = {
              key,
              holderTaskId: copy.holderTaskId,
              folderId: copy.folderId,
              access: copy.access,
              primary: copy.primary,
              root,
              given: copy.given,
              whole: copy.whole,
              leftOut: copy.leftOut,
            }
            if (there?.disk !== undefined) made.onDisk = true
            if (prewarmed !== undefined) made.prewarmed = prewarmed
            held.push(made)
          }
          const now = yield* Clock.currentTimeMillis
          const session: RemoteSession = {
            slot,
            taskId,
            personId,
            services,
            place,
            folder: opened.folder,
            copied:
              held.length === 0
                ? null
                : {
                    copies: held,
                    surface: remoteSurface(asking),
                    listing: () => undefined,
                    token: null,
                  },
            startedAt: now,
            running: new Map(),
            ports: new Map(),
            cwd: opened.folder,
            lastCallAt: now,
            lastChangeAt: 0,
            inFlight: 0,
            outputReads: 0,
          }
          openedRemote = session
          remotes.set(slot, session)
          yield* forgetCloseTold(taskId, place)
          yield* openedForWork(session)
          yield* openWaitingPorts(session)
          if (session.copied !== null) {
            yield* registerCopies(
              session,
              commandsThere(session, `outputs:${taskId}:${place.key}`),
            ).pipe(
              Effect.catch((cause) =>
                Effect.logWarning(
                  "A place's copy of the Task's folder on another computer could not be joined to the Task's copy, so it neither pulls nor syncs.",
                  { taskId, placeId: place.placeId, cause },
                ),
              ),
            )
            yield* ownFilesWhenReopened(taskId, place.key, opened.folder)
            yield* commitSettingsWhenReopened(session)
          } else yield* Effect.forkDetach(commitSettingsWhenReopened(session))
          yield* Effect.logInfo("A Task's place on another computer opened.", {
            taskId,
            placeId: place.placeId,
            computerId: place.computerId,
            folder: opened.folder,
            copies: held.length,
          })
          return session
        })
        return yield* Effect.uninterruptibleMask((restore) =>
          Effect.sync(() => remoteOpening.set(slot, made)).pipe(
            Effect.andThen(restore(body)),
            Effect.onExit((exit) =>
              Effect.gen(function* () {
                if (remoteOpening.get(slot) === made) remoteOpening.delete(slot)
                if (
                  Exit.isFailure(exit) &&
                  openedRemote !== undefined &&
                  remotes.get(slot) === openedRemote
                ) {
                  remotes.delete(slot)
                  yield* closeSessionPorts(
                    openedRemote,
                    "opening its remote place failed",
                  )
                  if (
                    openedRemote.copied?.token !== null &&
                    openedRemote.copied?.token !== undefined &&
                    Option.isSome(copies)
                  )
                    yield* copies.value.close({
                      taskId: openedRemote.taskId,
                      placeId: openedRemote.place.key,
                      token: openedRemote.copied.token,
                    })
                }
                yield* Deferred.done(
                  made,
                  Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
                    ? Exit.succeed(null)
                    : exit,
                )
              }),
            ),
          ),
        )
      })

    const joinRemote = (
      session: RemoteSession,
      holds: ReadonlyMap<string, ReadonlyArray<string>>,
      joining: ReadonlySet<string>,
      services: Context.Context<PlaceCopyServices> | undefined,
      holdsOverride?: PlaceHolds,
    ) =>
      Effect.gen(function* () {
        const { place, taskId } = session
        if (services === undefined || copyServicesOf(services) === null)
          return session
        const inputs = yield* taskPlaceCopyInputs({
          taskId,
          place: yield* peerBinding(taskId, place),
          holds,
        }).pipe(
          Effect.provide(services),
          Effect.mapError((cause) =>
            unreachable(
              place,
              `this Task's folder could not be read to copy it there: ${reasonOf(cause)}`,
            ),
          ),
        )
        const joinedAs = (layered: ReadonlyArray<LaidCopy>) => {
          const asked = layered.map((laid) => ({
            ...laid,
            key: copyKey(
              taskPlaceSlot(laid.copy.holderTaskId, place.key),
              laid.copy.folderId,
            ),
          }))
          const peerCopies = asked.map(
            ({ copy, key, entries, disk }): PlacePeerCopy => ({
              key,
              logicalTarget: copy.logicalTarget,
              access: copy.access,
              primary: copy.primary,
              entries,
              ...(disk === undefined ? {} : { disk }),
            }),
          )
          const sizes = new Map<string, number>()
          for (const copy of peerCopies) sizesOf(copy.entries, sizes)
          const added = asked.filter(({ copy }) => joining.has(copy.folderId))
          return {
            added,
            sizes,
            action: {
              kind: "open" as const,
              copies: peerCopies,
              names: asked.map((laid) => nameForHost(taskId, laid.key, laid)),
              joining: added.map(({ key }) => key),
            },
          }
        }
        if (session.copied !== null && Option.isSome(copies))
          yield* copies.value
            .sync({ taskId, placeId: place.key })
            .pipe(
              Effect.mapError((cause) =>
                unreachable(
                  place,
                  `what changed there could not be brought into this Task's copy first, so nothing more was checked out there: ${cause.message}`,
                ),
              ),
            )
        const {
          made: { added },
          reply: opened,
        } = yield* sentWithBases(
          { place, personId: session.personId, taskId, services },
          inputs,
          joinedAs,
        )
        if (opened.kind !== "opened")
          return yield* unreachable(
            place,
            "it did not take this Task's checkout",
          )
        if (opened.joined !== true) {
          yield* closeRemote(
            session,
            "its Task checked out its files there",
            "no",
          )
          return yield* openRemote(taskId, place, services, holdsOverride)
        }
        const joined: Array<PlaceCopy> = []
        for (const { copy, key, prewarmed: layer } of added) {
          const there = opened.roots.find((given) => given.key === key)
          const root = there?.root
          if (root === undefined)
            return yield* unreachable(
              place,
              "it did not say where it keeps this Task's files",
            )
          const prewarmed =
            layer ?? there?.prewarmed ?? prewarmedOfDisk(there?.disk)
          const made: Types.Mutable<PlaceCopy> = {
            key,
            holderTaskId: copy.holderTaskId,
            folderId: copy.folderId,
            access: copy.access,
            primary: copy.primary,
            root,
            given: copy.given,
            whole: copy.whole,
            leftOut: copy.leftOut,
          }
          if (there?.disk !== undefined) made.onDisk = true
          if (prewarmed !== undefined) made.prewarmed = prewarmed
          joined.push(made)
        }
        session.copied = {
          surface: remoteSurface({
            place,
            personId: session.personId,
            taskId,
            services,
          }),
          listing: () => undefined,
          token: null,
          ...session.copied,
          copies: [
            ...(session.copied?.copies ?? []).filter(
              (copy) => !joining.has(copy.folderId),
            ),
            ...joined,
          ],
        }
        yield* registerCopies(
          session,
          commandsThere(
            session,
            `outputs:${session.taskId}:${session.place.key}`,
          ),
          joined,
        )
        return session
      })

    const unopenedThere = (unopened: PlaceUnopened) =>
      Effect.fail(
        unreachable(
          unopened.place,
          `${unopened.place.computer} no longer held this Task's place there; the next call opens it again`,
        ),
      )

    const forward = (
      session: RemoteSession,
      toolCallId: string,
      operation: PlaceOperation,
      judge: PlaceJudge,
      approvedBy?: string,
    ) =>
      forwardOnce(session, toolCallId, operation, judge, approvedBy).pipe(
        Effect.catchTag("PlaceUnopened", unopenedThere),
      )

    const forwardCall = (
      session: RemoteSession,
      toolCallId: string,
      operation: PlaceOperation,
      judge: PlaceJudge,
      approvedBy?: string,
      approved: Array<{
        readonly permission: string
        readonly patterns: ReadonlyArray<string>
      }> = [],
      resumable = false,
      answered: { at: number } = { at: 0 },
    ) =>
      Effect.gen(function* () {
        const send = resumable ? sendOverLink : sendTo
        const receiptAttemptId = yield* ReceiptAttempt
        const fromProgram: RemoteAttempt = {}
        if (session.programAttemptId)
          fromProgram.programAttemptId = session.programAttemptId
        if (receiptAttemptId && recorded(operation))
          fromProgram.receiptAttemptId = receiptAttemptId
        let reply = yield* send(session, {
          kind: "call",
          toolCallId,
          operation,
          ...fromProgram,
        })
        answered.at = yield* Clock.currentTimeMillis
        if (reply.kind === "ask" && reply.described?.kind === "hand_over") {
          const handedOver = reply.described
          const decision = yield* judge.authorize({
            permission: HAND_OVER_PERMISSION,
            patterns: [handedOver.say],
            place: session.place,
          })
          return yield* new PlaceFailure({
            code: "refused",
            message: decision.allowed
              ? `${handedOver.refused} The person pressed Continue; read it again before going on.`
              : `${handedOver.refused} The person stopped it.`,
          })
        }
        if (reply.kind === "ask") {
          const asked = reply
          const described = reply.described ?? null
          const decision = approved.some(
            (given) =>
              given.permission === asked.permission &&
              given.patterns.length === asked.patterns.length &&
              given.patterns.every(
                (pattern, index) => pattern === asked.patterns[index],
              ),
          )
            ? { allowed: true }
            : shown.covers({
                  taskId: session.taskId,
                  approvedBy,
                  placeId: session.place.placeId,
                  folder: session.folder,
                  permission: reply.permission,
                  patterns: reply.patterns,
                  creatingFolder: operation.kind === "file.mkdir",
                  now: yield* Clock.currentTimeMillis,
                })
              ? { allowed: true }
              : yield* judge.authorize({
                  permission: reply.permission,
                  patterns: reply.patterns,
                  place: session.place,
                  asks: reply.choice,
                  say: described?.kind === "acts" ? described.say : undefined,
                  review: describedReview(described),
                })
          if (!decision.allowed)
            return yield* new PlaceFailure({
              code: "refused",
              message:
                decision.message ??
                `${session.place.name}'s rules did not approve this call.`,
            })
          approved.push({
            permission: asked.permission,
            patterns: asked.patterns,
          })
          reply = yield* send(session, {
            kind: "call",
            toolCallId,
            operation,
            ...fromProgram,
            granted: true,
          })
        }
        if (reply.kind === "unopened") {
          yield* closeRemote(session, "its computer no longer held it", "no")
          return yield* new PlaceUnopened({ place: session.place })
        }
        while (reply.kind === "pending") {
          const awaited = yield* Effect.result(
            send(session, { kind: "await", callId: reply.callId }, "cut off"),
          )
          if (Result.isSuccess(awaited)) {
            reply = awaited.success
            answered.at = yield* Clock.currentTimeMillis
            continue
          }
          const failure = awaited.failure
          if (failure instanceof PlaceFailure && failure.code === "refused")
            return yield* resumable
              ? Effect.fail(
                  new PlaceReadLinkLost({
                    failure: cutOff(session.place, failure.message),
                  }),
                )
              : Effect.fail(cutOff(session.place, failure.message))
          if (!(failure instanceof PlaceReadLinkLost))
            return yield* Effect.fail(failure)
          if (
            (yield* Clock.currentTimeMillis) - answered.at >=
            Duration.toMillis(PLACE_READ_RESUME_WITHIN)
          )
            return yield* Effect.fail(failure.failure)
          yield* Effect.sleep(PLACE_READ_RESUME_PAUSE)
        }
        if (reply.kind !== "answered")
          return yield* cutOff(
            session.place,
            `${session.place.computer} answered this call with ${reply.kind}.`,
          )
        const result = reply.result
        if (result.ok) return result.answer
        return yield* new PlaceFailure({
          code: result.code === "local" ? "failed" : result.code,
          message: result.message,
        })
      })

    const forwardOnce = (
      session: RemoteSession,
      toolCallId: string,
      operation: PlaceOperation,
      judge: PlaceJudge,
      approvedBy?: string,
      approved?: Array<{
        readonly permission: string
        readonly patterns: ReadonlyArray<string>
      }>,
    ) =>
      forwardCall(
        session,
        toolCallId,
        operation,
        judge,
        approvedBy,
        approved,
      ).pipe(
        Effect.catchTag("PlaceReadLinkLost", (lost) =>
          Effect.fail(lost.failure),
        ),
      )

    const remoteReadSizes = new WeakMap<RemoteSession, number>()

    const fetchRead = (
      session: RemoteSession,
      toolCallId: string,
      operation: PlaceOperation,
      judge: PlaceJudge,
      approvedBy?: string,
      approved?: Array<{
        readonly permission: string
        readonly patterns: ReadonlyArray<string>
      }>,
    ): Effect.Effect<PlaceAnswer, PlaceFailure | PlaceUnopened> =>
      operation.kind !== "process.output"
        ? forwardOnce(
            session,
            toolCallId,
            operation,
            judge,
            approvedBy,
            approved,
          )
        : Effect.gen(function* () {
            const answered = { at: yield* Clock.currentTimeMillis }
            let told = false
            const kept = remoteReadSizes.get(session)
            let asked =
              kept === undefined
                ? operation
                : {
                    ...operation,
                    maxBytes: Math.min(
                      kept,
                      operation.maxBytes ?? PLACE_OUTPUT_READ_MAX_BYTES,
                    ),
                  }
            while (true) {
              const read = yield* Effect.result(
                forwardCall(
                  session,
                  toolCallId,
                  asked,
                  judge,
                  approvedBy,
                  approved,
                  true,
                  answered,
                ),
              )
              if (Result.isSuccess(read)) {
                if (asked.maxBytes !== undefined) {
                  const grown = asked.maxBytes * 2
                  if (grown >= PLACE_OUTPUT_READ_MAX_BYTES)
                    remoteReadSizes.delete(session)
                  else remoteReadSizes.set(session, grown)
                }
                return read.success
              }
              if (!(read.failure instanceof PlaceReadLinkLost))
                return yield* Effect.fail(read.failure)
              if (
                (yield* Clock.currentTimeMillis) - answered.at >=
                Duration.toMillis(PLACE_READ_RESUME_WITHIN)
              )
                return yield* Effect.fail(read.failure.failure)
              if (!told)
                yield* Effect.logInfo(
                  "A read of a command's output in a place on another computer lost its link, so it is read again from the same bytes until the link returns.",
                  {
                    taskId: session.taskId,
                    placeId: session.place.placeId,
                    computerId: session.place.computerId,
                    processId: operation.processId,
                    reason: read.failure.failure.message,
                  },
                )
              told = true
              const shrunk = Math.max(
                PLACE_OUTPUT_READ_MIN_BYTES,
                Math.floor((asked.maxBytes ?? PLACE_OUTPUT_READ_MAX_BYTES) / 2),
              )
              asked = { ...operation, maxBytes: shrunk }
              remoteReadSizes.set(session, shrunk)
              yield* Effect.sleep(PLACE_READ_RESUME_PAUSE)
            }
          })

    const forwardRead = (
      session: RemoteSession,
      toolCallId: string,
      operation: PlaceOperation,
      judge: PlaceJudge,
      approvedBy?: string,
      approved?: Array<{
        readonly permission: string
        readonly patterns: ReadonlyArray<string>
      }>,
    ) =>
      Effect.gen(function* () {
        if (operation.kind === "process.stop")
          yield* dropReadsAhead(session, operation.processId)
        if (operation.kind !== "process.output")
          return yield* fetchRead(
            session,
            toolCallId,
            operation,
            judge,
            approvedBy,
            approved,
          )
        const aheads = readsAhead.get(session) ?? new Map<string, ReadAhead>()
        readsAhead.set(session, aheads)
        const lasts = lastReads.get(session) ?? new Map<string, LastRead>()
        lastReads.set(session, lasts)
        const ahead = aheads.get(operation.processId)
        aheads.delete(operation.processId)
        const last = lasts.get(operation.processId)
        const fetched = fetchRead(
          session,
          toolCallId,
          operation,
          judge,
          approvedBy,
          approved,
        )
        let answer: PlaceAnswer
        if (ahead !== undefined && sameOffsets(ahead.from, operation.from)) {
          const joined = yield* (
            ahead.fiber.pollUnsafe() === undefined
              ? Fiber.join(ahead.fiber).pipe(
                  Effect.timeoutOption(
                    Duration.millis(
                      Math.min(operation.waitMs ?? 0, PLACE_OUTPUT_WAIT_MAX_MS),
                    ),
                  ),
                )
              : Fiber.join(ahead.fiber).pipe(Effect.map(Option.some))
          ).pipe(Effect.onInterrupt(() => Fiber.interrupt(ahead.fiber)))
          if (Option.isNone(joined)) {
            if (aheads.has(operation.processId))
              yield* Fiber.interrupt(ahead.fiber)
            else
              aheads.set(operation.processId, {
                ...ahead,
                at: yield* Clock.currentTimeMillis,
              })
            return {
              kind: "process.output" as const,
              output: [],
              exit: null,
            }
          }
          answer = Exit.isSuccess(joined.value)
            ? joined.value.value
            : yield* fetched
        } else {
          if (ahead !== undefined) yield* Fiber.interrupt(ahead.fiber)
          answer =
            last !== undefined && sameOffsets(last.from, operation.from)
              ? last.answer
              : yield* fetched
        }
        if (
          answer.kind !== "process.output" ||
          answer.exit !== null ||
          answer.output.length === 0
        ) {
          lasts.delete(operation.processId)
          return answer
        }
        const at = yield* Clock.currentTimeMillis
        lasts.set(operation.processId, { from: operation.from, at, answer })
        const following = placeOutputFollowing(operation.from, answer.output)
        const replaced = aheads.get(operation.processId)
        aheads.delete(operation.processId)
        if (replaced !== undefined) yield* Fiber.interrupt(replaced.fiber)
        if (following.ok && remotes.get(session.slot) === session)
          aheads.set(operation.processId, {
            from: following.reached,
            at,
            fiber: yield* Effect.exit(
              fetchRead(
                session,
                `${toolCallId}:ahead`,
                { ...operation, from: following.reached },
                judge,
                approvedBy,
                approved,
              ),
            ).pipe(Effect.forkIn(ownerScope)),
          })
        return answer
      })

    const stopRemoteCommand = (input: {
      readonly key: string
      readonly holderTaskId: string
      readonly place: PlaceAt
      readonly personId: string
    }) =>
      Effect.gen(function* () {
        if (Option.isNone(link) || input.key.split(":").length !== 4)
          return false
        const { computerId, placeId } = input.place
        const reply = yield* link.value.send({
          computerId,
          computer: yield* computerNameOf(computerId),
          taskId: input.holderTaskId,
          placeId,
          personId: input.personId,
          action: {
            kind: "call",
            toolCallId: "stop-" + input.key,
            operation: { kind: "process.stop", processId: input.key },
          },
        })
        return (
          reply.kind === "answered" &&
          reply.result.ok &&
          reply.result.answer.kind === "process.stop"
        )
      }).pipe(
        Effect.timeout(PLACE_RUNNING_ASK_WITHIN),
        Effect.orElseSucceed(() => false),
      )

    const remoteCall = (
      input: PlaceCall,
      place: PlaceRef,
      reach: PlaceCallReach,
    ) =>
      Effect.gen(function* () {
        const operation = input.operation
        if (
          !FOLLOWING_OPERATIONS.has(operation.kind) &&
          (yield* placeAsleep(place))
        ) {
          const work = yield* workIn(input.taskId, place)
          const kept = holdsThere(work)
            ? ` ${heldSentence(work, place.computer)}. To work elsewhere, name an available Place and check out the files you need there.`
            : ""
          return yield* new PlaceFailure({
            code: "unreachable",
            message: `${placeNotReached(place.name, `${place.computer} is asleep or cannot be reached`)}${kept}`,
            notSent: true,
          })
        }
        const journaled = recorded(operation)
        const attempt = journaled
          ? (input.attemptId ?? (yield* liveAttemptOf(input.taskId))?.attemptId)
          : undefined
        const recover = Effect.gen(function* () {
          if (!attempt || Option.isNone(link)) return undefined
          const task = yield* queries
            .getTask(input.taskId)
            .pipe(Effect.orElseSucceed(() => Option.none()))
          if (
            Option.isNone(task) ||
            task.value.settlement?.lifecycle === "terminal"
          )
            return undefined
          const target = {
            personId: task.value.identity.personId,
            taskId: input.taskId,
            placeId: place.placeId,
            computer: place.computer,
            computerId: place.computerId,
          }
          const callId = placeReceiptId(
            { ...target, fromComputer: localComputer },
            place.computerId,
            input,
            attempt,
          )
          const reply = yield* link.value
            .send({ ...target, action: { kind: "await", callId } })
            .pipe(
              Effect.timeoutOption(PLACE_TASK_END_WITHIN),
              Effect.orElseSucceed(() => Option.none()),
            )
          return Option.isSome(reply) && reply.value.kind === "answered"
            ? reply.value.result
            : undefined
        })
        if (journaled) {
          const intended = yield* input.judge.intend(place)
          if (intended.disposition !== "recorded") {
            const prior = yield* recover
            if (prior?.ok || (prior && prior.code !== "interrupted"))
              return prior
            yield* noteContinuity(input.taskId, { needsReview: true })
            return yield* new PlaceFailure({
              code: "interrupted",
              message:
                intended.message ??
                "interrupted: this call was cut off before and may have run, so it is not run again.",
            })
          }
        }
        const approved: Array<{
          readonly permission: string
          readonly patterns: ReadonlyArray<string>
        }> = []
        const settled = Effect.gen(function* () {
          const transferred =
            "processId" in operation
              ? adoptedRemote.get(input.taskId)?.get(operation.processId)
              : undefined
          const session =
            transferred?.holder ??
            (yield* openRemote(input.taskId, place, input.services))
          if (transferred) {
            if (
              !samePlace(session.place, place) ||
              (operation.kind !== "process.status" &&
                operation.kind !== "process.output" &&
                operation.kind !== "process.stop")
            )
              return yield* new PlaceFailure({
                code: "refused",
                message:
                  "An adopted command can only be followed or stopped in its original Place.",
              })
            if (operation.kind === "process.stop") {
              if (
                !(yield* stopRemoteCommand({
                  key: transferred.key,
                  holderTaskId: session.taskId,
                  place,
                  personId: session.personId,
                }))
              )
                return yield* new PlaceFailure({
                  code: "interrupted",
                  message:
                    "The original computer has not confirmed this command stopped.",
                })
              return { kind: "process.stop" as const }
            }
          }
          const programAttempt = yield* programAttemptOf(
            session,
            input.attemptId,
          )
          if (programAttempt !== undefined)
            session.programAttemptId = programAttempt
          const reading = operation.kind === "process.output" ? 1 : 0
          session.inFlight += 1
          session.outputReads += reading
          session.lastCallAt = yield* Clock.currentTimeMillis
          if (changesFiles(operation)) session.lastChangeAt = session.lastCallAt
          return yield* Effect.gen(function* () {
            yield* (yield* Ref.get(before))({
              taskId: input.taskId,
              own: input.judge.local,
              place,
              folder: session.folder,
              operation,
            })
            reach.handed = true
            if (
              operation.kind === "file.write" &&
              operation.offset !== undefined &&
              (operation.offset % PLACE_WRITE_BLOCK_BYTES !== 0 ||
                copyPathOf(session, operation.path) !== null)
            )
              return yield* new PlaceFailure({
                code: "refused",
                message: `A write at an offset goes only to a file outside this Task's copy, at a multiple of ${String(PLACE_WRITE_BLOCK_BYTES)} bytes, so nothing was written.`,
              })
            if (operation.kind === "file.message") {
              yield* checkedOutBeforeFiles(input.taskId, place, input.services)
              yield* bringMessageFile(session, operation.path)
              return { kind: "file.message" as const }
            }
            if (
              ((operation.kind === "file.write" &&
                operation.offset === undefined) ||
                operation.kind === "file.remove") &&
              ((yield* editInPlace(session, operation, input.attemptId)) !==
                null ||
                (operation.kind === "file.write" && operation.kept === true))
            )
              return { kind: operation.kind }
            if (
              (operation.kind === "process.job" ||
                operation.kind === "process.job_ended") &&
              (Option.isNone(link) ||
                !(yield* link.value.heard(session.place.computerId)))
            )
              return { kind: operation.kind }
            const answer = yield* forwardRead(
              session,
              transferred ? "follow-" + transferred.key : input.toolCallId,
              transferred &&
                (operation.kind === "process.output" ||
                  operation.kind === "process.status")
                ? { ...operation, processId: transferred.key }
                : (input.secret?.fill(operation) ?? operation),
              input.judge,
              input.approvedBy,
              approved,
            ).pipe(
              Effect.provideService(ReceiptAttempt, attempt),
              Effect.catchIf(
                (failure) =>
                  failure instanceof PlaceFailure &&
                  failure.callUnknown === true,
                (failure) =>
                  Effect.gen(function* () {
                    const prior = yield* recover
                    if (prior?.ok) return prior.answer
                    return yield* Effect.fail(failure)
                  }),
              ),
              Effect.tapError((failure) =>
                journaled &&
                failure instanceof PlaceFailure &&
                (failure.callUnknown === true || failure.code === "interrupted")
                  ? noteContinuity(input.taskId, { needsReview: true })
                  : Effect.void,
              ),
              Effect.onError(() =>
                operation.kind === "run" || operation.kind === "mcp.call"
                  ? oweSync(session)
                  : Effect.void,
              ),
            )
            if (answer.kind === "session")
              session.cwd = answer.cwd ?? answer.folder
            if (
              answer.kind === "process.output" &&
              operation.kind === "process.output" &&
              answer.exit?.cwd !== undefined &&
              session.running.get(operation.processId)?.tracksFolder === true
            )
              session.cwd = answer.exit.cwd
            if (answer.kind === "mcp.call") yield* oweSync(session)
            if (
              answer.kind === "run" ||
              (answer.kind === "process.output" && answer.exit !== null)
            )
              yield* queueSync(
                session,
                broughtBack(session, yield* takePullTold(session)),
              )
            if (
              answer.kind === "process.start" &&
              operation.kind === "process.start"
            )
              session.running.set(answer.processId, {
                toolCallId: input.toolCallId,
                attemptId: input.attemptId,
                command:
                  (operation.judge !== undefined && "command" in operation.judge
                    ? operation.judge.command
                    : operation.command) ??
                  argvCommand((operation.argv ?? []).map(argumentText)),
                startedAt: yield* Clock.currentTimeMillis,
                toolServer: operation.toolServer !== undefined,
                tracksFolder:
                  operation.command !== undefined &&
                  operation.shell === "bash" &&
                  operation.judge === undefined,
              })
            if (
              (answer.kind === "process.output" ||
                answer.kind === "process.status") &&
              answer.exit !== null
            )
              noteRemoteJobs(
                input.taskId,
                placeKey(session.place.placeId, session.place.computerId),
                answer.jobs === true,
              )
            if (
              (answer.kind === "process.output" ||
                answer.kind === "process.status") &&
              answer.exit !== null &&
              answer.jobs === true
            )
              yield* watchRemoteJobs(session)
            if (
              ((operation.kind === "process.output" ||
                operation.kind === "process.status") &&
                (answer.kind === "process.output" ||
                  answer.kind === "process.status") &&
                answer.exit !== null) ||
              operation.kind === "process.stop"
            ) {
              session.running.delete(operation.processId)
              adoptedRemote.get(input.taskId)?.delete(operation.processId)
            }
            if (answer.kind === "session" && answer.folders !== undefined)
              return {
                ...answer,
                folders: answer.folders.map((folder) => ({
                  folderId:
                    session.copied?.copies.find(
                      (copy) => copy.key === folder.folderId,
                    )?.folderId ?? folder.folderId,
                  folder: folder.folder,
                })),
              }
            return answer
          }).pipe(
            Effect.ensuring(
              Effect.gen(function* () {
                session.inFlight -= 1
                session.outputReads -= reading
                session.lastCallAt = yield* Clock.currentTimeMillis
              }),
            ),
            Effect.tapError((failure) =>
              failure._tag === "PlaceFailure" && failure.code === "unreachable"
                ? closeRemote(session, failure.message, "no")
                : Effect.void,
            ),
          )
        })
        return yield* settled.pipe(
          Effect.catchTag("PlaceUnopened", () =>
            Effect.logInfo(
              "A place on another computer no longer held this Task's place, so it was opened again for the call, which had not run there.",
              {
                taskId: input.taskId,
                placeId: place.placeId,
                computerId: place.computerId,
                operation: operation.kind,
              },
            ).pipe(
              Effect.andThen(settled),
              Effect.catchTag("PlaceUnopened", unopenedThere),
            ),
          ),
          Effect.ensuring(finished(journaled, input, place)),
          Effect.map((answer) => ({ ok: true as const, answer })),
        )
      })

    const hostedPlace = (taskId: string, placeId: string, personId: string) =>
      Effect.gen(function* () {
        const offline = yield* OfflinePlace
        if (
          offline?.fresh &&
          offline.taskId === taskId &&
          offline.placeId === placeId &&
          offline.personId === personId &&
          offline.check.declaration
        ) {
          const declaration = offline.check.declaration
          const shown = declaration.displayName ?? placeId
          return {
            placeId,
            computerId: localComputer,
            key: keyOf({ placeId, computerId: localComputer }),
            name: shown,
            shown,
            spoken: shown,
            computer: declaration.hostName,
          } satisfies PlaceRef
        }
        const owner = leadOwnerId(personRef(personId))
        let taskReadable = false
        for (let tries = 0; tries < 20; tries += 1) {
          const found = yield* queries
            .getTask(taskId)
            .pipe(Effect.orElseSucceed(() => Option.none()))
          if (Option.isSome(found)) {
            if (found.value.identity.personId !== personId)
              return yield* new PlaceFailure({
                code: "refused",
                message: "A computer passes on only its own person's calls.",
              })
            taskReadable = true
            break
          }
          if (tries === 0 && Option.isSome(database))
            yield* Effect.forkDetach(
              pullTaskOnDemand(database.value, owner, taskId).pipe(
                Effect.andThen(announceLeadLinked(database.value, owner)),
                Effect.ignore,
              ),
            )
          yield* Effect.sleep(Duration.millis(500))
        }
        if (!taskReadable && Option.isSome(database)) {
          const lag = yield* diagnoseTaskSyncLag(
            database.value,
            owner,
            taskId,
          ).pipe(Effect.orElseSucceed(() => ({ kind: "none" as const })))
          if (lag.kind !== "none") {
            const computers = yield* computersNow
            const localName =
              computers.find(
                (candidate) => candidate.computerId === localComputer,
              )?.name ?? "This computer"
            return yield* new PlaceFailure({
              code: "refused",
              message:
                lag.kind === "stalled"
                  ? `${localName} is out of sync and does not have this Task yet to reach the ${placeId} place. Resync ${localName} on the Computers page and try again.`
                  : `${localName} is still catching up on sync and does not have this Task yet to reach the ${placeId} place. Try again once it finishes catching up.`,
            })
          }
        }
        const resolved = yield* resolvePlace(
          taskId,
          placeKey(placeId, localComputer),
        )
        if (resolved.place.computerId !== localComputer)
          return yield* new PlaceFailure({
            code: "refused",
            message: `${resolved.place.name} is not hosted by this computer.`,
          })
        return resolved.place
      })

    const hostVm = (
      request: PlaceHostRequest,
      action: Extract<PlacePeerAction, { readonly kind: "vm" }>,
    ) =>
      Effect.gen(function* () {
        const place = yield* hostedPlace(
          request.taskId,
          request.placeId,
          request.personId,
        )
        const bare = placeKey(place.placeId, localComputer)
        const named = action.vm === undefined ? bare : `${bare}:${action.vm}`
        if (action.op === "list")
          return {
            kind: "vm" as const,
            vms: [
              ...placeVmLines(
                (yield* vmViews(
                  request.taskId,
                  action.vm === undefined ? undefined : { task: action.vm },
                )).filter((vm) => vm.placeId === place.placeId),
              ),
              ...(action.vm === undefined
                ? yield* readySpareVmLines(request.taskId, place.placeId)
                : []),
            ],
          }
        if (action.op === "claim")
          return {
            kind: "vm" as const,
            vms: [yield* claimVm(request.taskId, named)],
          }
        if (action.op === "release")
          return {
            kind: "vm" as const,
            vms: (yield* releaseVm(request.taskId, named)).map(
              (released) => parsePlaceName(released).vm ?? released,
            ),
          }
        if (action.vm === undefined || Option.isNone(database))
          return yield* new PlaceFailure({
            code: "refused",
            message: `A VM of ${place.name} is entered by its name.`,
          })
        const db = database.value
        return yield* inVmSlot(
          request.taskId,
          place,
          Effect.gen(function* () {
            const choice = yield* vmChoice(
              request.taskId,
              { ...place, vm: action.vm },
              db,
            )
            const slot = taskPlaceSlot(request.taskId, place.key)
            const open = sessions.get(slot)
            vmEntered.delete(slot)
            if (open?.vm !== choice.name) {
              if (open && !parkVmGuest(open))
                return yield* new PlaceFailure({
                  code: "refused",
                  message:
                    "This Task still has a different environment open in that Place.",
                })
              vmEntered.set(slot, {
                holder: request.fromComputer,
                name: choice.name,
              })
            }
            return { kind: "vm" as const, vms: [choice.name] }
          }),
        )
      })

    const askVm = (
      taskId: string,
      place: PlaceRef,
      op: "enter" | "claim" | "release" | "list",
      vm: string | undefined,
    ) =>
      Effect.gen(function* () {
        if (Option.isNone(link))
          return yield* unreachable(
            place,
            "this computer cannot reach its other computers",
          )
        const found = yield* queries
          .getTask(taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(found))
          return yield* new PlaceFailure({
            code: "refused",
            message: `Task ${taskId} could not be read, so nothing was asked of ${place.computer}.`,
          })
        const reply = yield* link.value
          .send({
            computerId: place.computerId,
            computer: place.computer,
            personId: found.value.identity.personId,
            taskId,
            placeId: place.placeId,
            action: { kind: "vm", op, ...(vm === undefined ? {} : { vm }) },
          })
          .pipe(
            Effect.mapError((cause: PlacePeerFailure) =>
              cause.callUnknown === true
                ? new PlaceFailure({
                    code: "refused",
                    message: `Update Outer on ${place.computer}: it cannot ${op === "enter" ? "run a call in a VM named by its name" : op === "claim" ? "hold a VM" : op === "list" ? "list its VMs" : "let go of a VM"} yet, so nothing ${op === "enter" ? "ran" : "changed"}.`,
                  })
                : unreachable(place, cause.message),
            ),
          )
        if (reply.kind === "refused")
          return yield* new PlaceFailure({
            code: "refused",
            message: reply.message,
          })
        if (reply.kind !== "vm")
          return yield* new PlaceFailure({
            code: "failed",
            message: `${place.computer} answered a VM request of ${place.name} with ${reply.kind}.`,
          })
        return reply.vms
      })

    const hostedPluginServer = (
      session: PlaceSession,
      taskId: string,
      serverId: string,
      name: string,
    ) =>
      Effect.gen(function* () {
        const resolver = yield* Ref.get(toolServers)
        if (resolver === undefined)
          return yield* new PlaceFailure({
            code: "refused",
            message: `This computer cannot find a plugin's tool server for ${session.place.name}, so nothing ran.`,
          })
        const found = yield* resolver({
          taskId,
          placeId: placeKey(session.place.placeId, session.place.computerId),
          serverId,
          name,
        })
        if (found.kind === "refused")
          return yield* new PlaceFailure({
            code: "refused",
            message: found.message,
          })
        const prepared = yield* pluginServerSpec(
          session,
          found.server,
          session.services,
          found.pack,
        )
        return { ...prepared, turn: found.turn }
      })

    const hostedDescription = (
      session: PlaceSession,
      operation: PlaceOperation,
    ) =>
      Effect.gen(function* () {
        if (operation.kind !== "mcp.call" || !("serverId" in operation.server))
          return null
        const plugin = yield* hostedPluginServer(
          session,
          session.taskId,
          operation.server.serverId,
          operation.name,
        )
        if (!(plugin.plugin.describes ?? []).includes(operation.name))
          return null
        return yield* describeCall(session, plugin, {
          operation,
          attemptId: plugin.turn,
        })
      }).pipe(
        Effect.catch(
          (failure: PlaceFailure): Effect.Effect<DescribedCall> =>
            Effect.succeed({ kind: "refused", message: failure.message }),
        ),
      )

    const hostedCall = (input: {
      readonly receiptAttemptId?: string | undefined
      readonly session: PlaceSession
      readonly operation: PlaceOperation
      readonly toolCallId: string
      readonly starts: { started: number }
      readonly authorizedOutsideSandbox?: true
    }) =>
      Effect.gen(function* () {
        const { session } = input
        session.inFlight += 1
        session.lastCallAt = yield* Clock.currentTimeMillis
        return yield* Effect.gen(function* () {
          const asked = input.operation
          const plugin =
            asked.kind === "mcp.call" && "serverId" in asked.server
              ? yield* hostedPluginServer(
                  session,
                  session.taskId,
                  asked.server.serverId,
                  asked.name,
                )
              : undefined
          const operation: PlaceOperation =
            plugin === undefined || asked.kind !== "mcp.call"
              ? asked
              : { ...asked, server: { spec: plugin.spec } }
          const answer = yield* perform(
            session,
            operation,
            {
              attemptId:
                operation.kind === "process.start"
                  ? input.receiptAttemptId
                  : plugin?.turn,
            },
            input.toolCallId,
            plugin?.plugin,
            input.authorizedOutsideSandbox,
          ).pipe(Effect.provideService(PlaceCallStarts, input.starts))
          if (answer.kind === "process.start")
            session.lastCallAt = Number.MAX_SAFE_INTEGER
          return answer
        }).pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              session.inFlight -= 1
              if (session.lastCallAt !== Number.MAX_SAFE_INTEGER)
                session.lastCallAt = yield* Clock.currentTimeMillis
            }),
          ),
          Effect.tapError((failure) =>
            failure.code === "unreachable"
              ? closeSession(session.host ?? session, failure.message)
              : Effect.void,
          ),
        )
      })

    const heldOrPending = (callId: string, call: HostedCall) =>
      Deferred.await(call.done).pipe(
        Effect.timeoutOption(Duration.millis(PLACE_PEER_HOLD_MS)),
        Effect.map((done): PlacePeerReply => {
          if (Option.isNone(done)) return { kind: "pending", callId }
          hostedCalls.delete(callId)
          return { kind: "answered", result: done.value }
        }),
      )

    const missingContent = (
      store: FolderContentStore | null,
      entries: ReadonlyArray<HeldCopyEntry>,
    ) =>
      Effect.gen(function* () {
        if (store === null) return []
        const missing = new Set<string>()
        for (const entry of entries)
          if (
            entry.kind === "file" &&
            !missing.has(entry.contentDigest) &&
            !(yield* store
              .has(entry.contentDigest)
              .pipe(Effect.orElseSucceed(() => false)))
          )
            missing.add(entry.contentDigest)
        return [...missing]
      })

    const hostedSessionOf = (taskId: string, placeId: string) =>
      sessions.get(taskPlaceSlot(taskId, placeId))

    type HostedListing = {
      readonly arriving?: ReadonlyArray<string>
      readonly opened?: ReadonlyArray<{
        readonly key: string
        readonly entries: ReadonlyArray<HeldCopyEntry>
      }>
      readonly changed?: {
        readonly key: string
        readonly entries: ReadonlyArray<HeldCopyEntry>
        readonly removed: ReadonlyArray<string> | null
      }
    }

    const holdHosted = (
      request: Pick<PlaceHostRequest, "taskId" | "placeId" | "hosted">,
      listing: HostedListing,
    ) =>
      Effect.gen(function* () {
        const hosted = request.hosted
        if (hosted === null || hosted === undefined) return
        const slot = taskPlaceSlot(request.taskId, request.placeId)
        const now = yield* Clock.currentTimeMillis
        const held = hostedHolds.get(slot) ?? {
          taskId: request.taskId,
          placeId: request.placeId,
          hold: (digests: ReadonlyArray<string>) => hosted.hold(slot, digests),
          release: hosted.release(slot),
          arriving: new Set<string>(),
          copies: new Map<string, Map<string, string>>(),
          heldAt: now,
        }
        hostedHolds.set(slot, held)
        held.heldAt = now
        for (const digest of listing.arriving ?? []) held.arriving.add(digest)
        if (listing.opened !== undefined) {
          held.arriving.clear()
          for (const copy of listing.opened)
            held.copies.set(
              copy.key,
              new Map(
                copy.entries.flatMap((entry) =>
                  entry.kind === "file"
                    ? [[entry.path, entry.contentDigest] as const]
                    : [],
                ),
              ),
            )
        }
        const changed = listing.changed
        if (changed !== undefined) {
          const files =
            changed.removed === null
              ? new Map<string, string>()
              : (held.copies.get(changed.key) ?? new Map<string, string>())
          for (const removed of changed.removed ?? []) files.delete(removed)
          for (const entry of changed.entries)
            if (entry.kind === "file") {
              files.set(entry.path, entry.contentDigest)
              held.arriving.delete(entry.contentDigest)
            } else files.delete(entry.path)
          held.copies.set(changed.key, files)
        }
        const digests = new Set(held.arriving)
        for (const files of held.copies.values())
          for (const digest of files.values()) digests.add(digest)
        yield* held.hold([...digests])
      })

    const fileDigestsIn = (entries: ReadonlyArray<HeldCopyEntry>) =>
      entries.flatMap((entry) =>
        entry.kind === "file" ? [entry.contentDigest] : [],
      )

    const parentCopiesHere = (
      taskId: string,
      key: string,
      wanted: ReadonlyArray<{ readonly key: string }>,
    ) =>
      Effect.gen(function* () {
        const holderTaskId = yield* holderTaskIdOf(taskId)
        if (holderTaskId === taskId) return undefined
        const holder = hostedSessionOf(holderTaskId, key)
        const held = holder?.copied
        return holder !== undefined &&
          held !== null &&
          held !== undefined &&
          wanted.every((copy) =>
            held.copies.some((candidate) => candidate.key === copy.key),
          )
          ? { held, folder: holder.folder, laidOut: holder.laidOut }
          : undefined
      })

    const claimHolderOf = (taskId: string) =>
      Option.isNone(database)
        ? Effect.succeed(undefined)
        : copiedTaskHolder(taskId).pipe(
            Effect.provideService(SqliteGatewayDatabase, database.value),
          )
    const claimedHere = (taskId: string) =>
      Effect.gen(function* () {
        if (Option.isSome(link) && link.value.holdsHere(taskId)) return true
        return (yield* claimHolderOf(taskId)) === localComputer
      })
    const tellHolder =
      (request: PlaceHostRequest, placeKey: string) =>
      (notice: { readonly key: string; readonly text: string }) =>
        Option.isNone(link)
          ? Effect.void
          : Effect.gen(function* () {
              const computerId =
                (yield* claimHolderOf(request.taskId)) ??
                hostedSessionOf(request.taskId, placeKey)?.hostedFor ??
                request.fromComputer
              const computers = yield* computersNow
              yield* link.value.tell({
                computerId,
                computer:
                  computers.find(
                    (computer) => computer.computerId === computerId,
                  )?.name ?? computerId,
                personId: request.personId,
                taskId: request.taskId,
                key: notice.key,
                text: notice.text,
              })
            })

    const hostFollows = (session: PlaceSession, holder: string) =>
      Effect.gen(function* () {
        const was = session.hostedFor
        if (was === null || was === holder) return
        session.hostedFor = holder
        yield* closeSessionPorts(
          session,
          `${holder} holds the Task now, so the ports ${was} opened closed`,
        )
        yield* Effect.logInfo(
          "A place session kept here for a Task now serves the computer that holds the Task.",
          {
            taskId: session.taskId,
            placeId: session.place.placeId,
            from: was,
            to: holder,
          },
        )
      })

    const joinedHere = (
      session: PlaceSession,
      place: PlaceRef,
      opening: Pick<
        HostedOpening,
        | "taskId"
        | "personId"
        | "fromComputer"
        | "copies"
        | "names"
        | "content"
        | "bases"
      > & {
        readonly joining: ReadonlyArray<string>
      },
    ) =>
      Effect.gen(function* () {
        const joining = new Set(opening.joining)
        const held = session.copied?.copies ?? []
        const surface =
          session.copied?.surface ??
          (!session.confined || !session.laidOut
            ? session.physical.placeCopies
            : opening.content === null
              ? undefined
              : makeHostPlaceCopies({
                  folder: `${session.folder}-copies`,
                  content: opening.content,
                }))
        if (
          joining.size === 0 ||
          session.leaving ||
          surface === undefined ||
          !opening.copies.every(
            (copy) =>
              joining.has(copy.key) ||
              held.some((candidate) => candidate.key === copy.key),
          )
        )
          return false
        const joined = yield* hostedCopiesOf(
          {
            taskId: opening.taskId,
            personId: opening.personId,
            bases: opening.bases,
            fromComputer: opening.fromComputer,
            copies: opening.copies.filter((copy) => joining.has(copy.key)),
            names: opening.names,
            content: opening.content,
            tell: session.tell ?? (() => Effect.void),
          },
          surface,
          place,
          session.folder,
        )
        session.copied = {
          listing: () => undefined,
          token: null,
          ...session.copied,
          surface,
          copies: [...held.filter((copy) => !joining.has(copy.key)), ...joined],
        }
        yield* checkoutRecorded(session)
        yield* sealReadOnlyCopies(session)
        return true
      })

    const hostedBasesNoted = (
      request: PlaceHostRequest,
      place: PlaceRef,
      copies: ReadonlyArray<PlacePeerCopy>,
    ) => {
      const bases = request.bases
      if (bases === null) return Effect.void
      return Effect.forEach(
        copies,
        (copy) =>
          Effect.gen(function* () {
            const folderId = folderOfCopyKey(copy.key)
            if (folderId === null) return
            const folderKey = yield* folderDiskKey({
              folderId,
              baseClass: folderBaseClassOf({
                placeId: place.placeId,
                computerId: place.computerId,
                onDisk: false,
              }),
            }).pipe(
              Effect.provide(captureServices),
              Effect.orElseSucceed(() => null),
            )
            if (folderKey === null) return
            yield* bases.used({
              folderKey,
              digests: new Set(
                copy.entries.flatMap((entry) =>
                  entry.kind === "file" ? [entry.contentDigest] : [],
                ),
              ),
            })
          }),
        { discard: true },
      ).pipe(Effect.forkDetach, Effect.asVoid)
    }

    const hostKeptBase = (
      request: PlaceHostRequest,
      session: PlaceSession,
      action: Extract<PlacePeerAction, { readonly kind: "copy.keep" }>,
    ) =>
      Effect.gen(function* () {
        const surface = session.copied?.surface
        const store = request.content
        const bases = request.bases
        if (surface === undefined || store === null || bases === null)
          return {
            kind: "refused" as const,
            message: "This computer keeps no files for another computer.",
          }
        if (!(yield* hostedTaskIsPrewarm(request.taskId)))
          return {
            kind: "refused" as const,
            message:
              "Only a Folder's prewarm keeps its build on the place's computer, and this computer does not know this Task as one.",
          }
        const folderId = folderOfCopyKey(action.key)
        const folderKey =
          folderId === null
            ? null
            : yield* folderDiskKey({
                folderId,
                baseClass: folderBaseClassOf({
                  placeId: session.place.placeId,
                  computerId: session.place.computerId,
                  onDisk: false,
                }),
              }).pipe(
                Effect.provide(captureServices),
                Effect.orElseSucceed(() => null),
              )
        if (
          folderId === null ||
          folderKey === null ||
          folderKey !== action.base.folderKey
        )
          return {
            kind: "refused" as const,
            message:
              "A prewarmed build is kept here only for its own Folder in this place.",
          }
        const files = [
          ...new Map(
            action.base.files.map((file) => [file.contentDigest, file]),
          ).values(),
        ]
        const localRoot = surface[hostCopyRoot]
        let read = 0
        const startedAt = yield* Clock.currentTimeMillis
        yield* whileTransferring(
          session,
          bases.keep({
            tree:
              localRoot === undefined
                ? undefined
                : {
                    folderId,
                    placeId: session.place.placeId,
                    taskId: request.taskId,
                    personId: request.personId,
                    root: localRoot(action.key),
                  },
            folderKey,
            version: action.base.version,
            keeps: action.base.keeps,
            digests: files.map((file) => file.contentDigest),
            fill: Effect.forEach(
              files,
              (file) =>
                receiveFolderContent({
                  ref: file,
                  to: store,
                  read: (offset) =>
                    surface
                      .read({
                        key: action.key,
                        path: file.path,
                        contentDigest: file.contentDigest,
                        offset,
                      })
                      .pipe(
                        Effect.tap((bytes) =>
                          Effect.sync(() => {
                            read += bytes.byteLength
                          }),
                        ),
                      ),
                }),
              { concurrency: HOSTED_BASE_READS_AT_ONCE, discard: true },
            ),
          }),
        ).pipe(
          Effect.mapError(
            (cause) =>
              new PlaceFailure({
                code: "failed",
                message: `The prewarmed build in ${session.place.name} could not be kept on this computer: ${cause.message}`,
              }),
          ),
        )
        const bytes = files.reduce((sum, file) => sum + file.byteLength, 0)
        yield* Effect.logInfo(
          "A Folder's prewarmed build made in a place here was kept on this computer for the Task's computer.",
          {
            code: "folder_base_hosted_here",
            taskId: request.taskId,
            placeId: session.place.placeId,
            fromComputer: request.fromComputer,
            files: files.length,
            bytes,
            read,
            ms: (yield* Clock.currentTimeMillis) - startedAt,
          },
        )
        return {
          kind: "copy.keep" as const,
          kept: { files: files.length, bytes, read },
        }
      })

    const followTransferredCommand = (
      request: PlaceHostRequest,
      operation: NonNullable<ReturnType<typeof commandTransferOperation>>,
    ): Effect.Effect<PlacePeerReply> =>
      Effect.gen(function* () {
        const unconfirmed = {
          kind: "refused",
          message:
            "This computer cannot confirm what happened to the original command. Check its effects before retrying.",
        } satisfies PlacePeerReply
        const stopped = {
          kind: "answered",
          result: { ok: true, answer: { kind: "process.stop" } },
        } satisfies PlacePeerReply
        const key = operation.processId
        if (!request.holds || !receipts) return unconfirmed
        const started = yield* receipts.startedCommand(
          request,
          key.slice("command-adopt:".length, key.lastIndexOf(":")),
        )
        if (!started) return unconfirmed
        const session = hostedSessionOf(request.taskId, request.placeId)
        const live = session?.processes.get(started.processId)
        const waitMs =
          operation.kind === "process.output"
            ? Math.min(
                operation.waitMs ?? 0,
                PLACE_OUTPUT_WAIT_MAX_MS,
                PLACE_PEER_HOLD_MS / 2,
              )
            : 0
        if (
          session &&
          live &&
          live.lost === null &&
          live.toolCallId !== null &&
          started.matches(live.toolCallId) &&
          live.attemptId === started.attemptId &&
          session.hostedFor === request.fromComputer
        ) {
          if (
            !key.endsWith(":" + processStamp(live.processId, live.startedAt)) ||
            live.toolServer
          )
            return unconfirmed
          if (operation.kind === "process.stop")
            return (yield* stopAdoptedProcess(live)) ? stopped : unconfirmed
          const answer = yield* hostedCall({
            session,
            operation:
              operation.kind === "process.output"
                ? { ...operation, processId: live.processId, waitMs }
                : { ...operation, processId: live.processId },
            toolCallId: live.toolCallId,
            starts: { started: 0 },
          })
          return {
            kind: "answered",
            result: { ok: true, answer },
          } satisfies PlacePeerReply
        }
        if (Option.isNone(database)) return unconfirmed
        const store = database.value
        const exact = yield* hostedCommandRecord(store, {
          taskId: request.taskId,
          placeId: request.placeId,
          attemptId: started.attemptId,
          matches: started.matches,
        })
        if (!exact || !exact.toolCallId) return unconfirmed
        if (operation.kind === "process.stop")
          return (yield* confirmKeptProcessStop(exact)) ? stopped : unconfirmed
        const read = {
          taskId: request.taskId,
          placeId: request.placeId,
          toolCallId: exact.toolCallId,
          exact,
        }
        const held =
          operation.kind === "process.status"
            ? yield* keptCommandStatus(store, read)
            : yield* keptWith(
                (db) =>
                  keptCommandRead(db, {
                    ...read,
                    from: operation.from,
                    maximumBytes: Math.min(
                      operation.maxBytes ?? PLACE_OUTPUT_READ_MAX_BYTES,
                      PLACE_OUTPUT_READ_MAX_BYTES,
                    ),
                    waitMs,
                  }),
                Option.none<KeptCommandRead>(),
              )
        if (Option.isNone(held) || held.value.kind !== "output")
          return unconfirmed
        const { exit, output } = held.value
        const answer =
          operation.kind === "process.status"
            ? { kind: "process.status" as const, exit }
            : { kind: "process.output" as const, exit, output }
        return {
          kind: "answered",
          result: { ok: true, answer },
        } satisfies PlacePeerReply
      }).pipe(
        Effect.orElseSucceed(
          () =>
            ({
              kind: "refused",
              message: "The original command's result is unconfirmed.",
            }) satisfies PlacePeerReply,
        ),
      )

    const host = (request: PlaceHostRequest): Effect.Effect<PlacePeerReply> =>
      Effect.gen(function* () {
        const action = request.action
        const transfer = commandTransferOperation(action)
        const now = yield* Clock.currentTimeMillis
        for (const [callId, call] of hostedCalls)
          if (now - call.startedAt > Duration.toMillis(Duration.minutes(30)))
            hostedCalls.delete(callId)
        if (
          action.kind !== "plugin_command" &&
          action.kind !== "plugin_handles" &&
          action.kind !== "plugin_stream" &&
          action.kind !== "cached_tools"
        ) {
          const ownedTask = yield* queries
            .getTask(request.taskId)
            .pipe(Effect.orElseSucceed(() => Option.none()))
          if (
            Option.isSome(ownedTask) &&
            ownedTask.value.identity.personId !== request.personId
          )
            return {
              kind: "refused" as const,
              message: "A computer passes on only its own person's calls.",
            }
          const existingHosted = hostedSessionOf(
            request.taskId,
            request.placeId,
          )
          if (
            (action.kind === "open" ||
              (action.kind === "call" &&
                !action.receiptAttemptId &&
                transfer?.kind !== "process.stop")) &&
            receipts &&
            (yield* receipts.closed(request))
          )
            return {
              kind: "refused",
              message: "This Task already closed its place.",
            } satisfies PlacePeerReply
          const grant = yield* OfflinePlace
          if (
            grant &&
            (!(yield* grant.valid) ||
              (existingHosted &&
                existingHosted.hostedFor !== request.fromComputer))
          )
            return {
              kind: "refused",
              message: "This place is unavailable to this offline Task.",
            } satisfies PlacePeerReply
          if (
            existingHosted !== undefined &&
            existingHosted.hostedPersonId != null &&
            existingHosted.hostedPersonId !== request.personId
          )
            return {
              kind: "refused" as const,
              message: "A computer passes on only its own person's calls.",
            }
        }
        switch (action.kind) {
          case "vm":
            return yield* hostVm(request, action).pipe(
              Effect.catchTag("PlaceFailure", (failure) =>
                Effect.succeed({
                  kind: "refused" as const,
                  message: failure.message,
                }),
              ),
            )
          case "content": {
            const store = request.content
            if (store === null)
              return {
                kind: "refused" as const,
                message: "This computer keeps no files for another computer.",
              }
            for (const piece of action.pieces) {
              const bytes = yield* Effect.fromResult(decodeBase64(piece.data))
              const held = arriving.get(piece.contentDigest) ?? {
                byteLength: piece.byteLength,
                parts: [],
                received: 0,
              }
              if (piece.offset !== held.received) continue
              held.parts.push(bytes)
              held.received += bytes.byteLength
              arriving.set(piece.contentDigest, held)
              if (held.received < held.byteLength) continue
              arriving.delete(piece.contentDigest)
              const whole = new Uint8Array(held.received)
              let at = 0
              for (const part of held.parts) {
                whole.set(part, at)
                at += part.byteLength
              }
              yield* store
                .receiveWhole([
                  { contentDigest: piece.contentDigest, bytes: whole },
                ])
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new PlaceFailure({
                        code: "failed",
                        message: `A file sent for this Task could not be kept: ${cause.message}`,
                      }),
                  ),
                )
            }
            yield* holdHosted(request, {
              arriving: action.pieces.map((piece) => piece.contentDigest),
            })
            return { kind: "kept" as const }
          }
          case "open": {
            if (request.hosted !== null && request.hosted !== undefined)
              yield* request.hosted.used(
                action.copies.flatMap((copy) => {
                  const folderId = folderOfCopyKey(copy.key)
                  return folderId === null ? [] : [folderId]
                }),
              )
            const listed = action.copies.flatMap((copy) => copy.entries)
            const missing = yield* missingContent(request.content, listed)
            if (missing.length > 0) {
              const lacking = new Set(missing)
              yield* holdHosted(request, {
                arriving: fileDigestsIn(listed).filter(
                  (digest) => !lacking.has(digest),
                ),
              })
              return { kind: "needs" as const, digests: missing }
            }
            yield* holdHosted(request, { opened: action.copies })
            if (request.hosted !== null && request.hosted !== undefined)
              for (const copy of action.copies) {
                const folderId = folderOfCopyKey(copy.key)
                if (folderId !== null)
                  yield* request.hosted.listed(
                    folderId,
                    fileDigestsIn(copy.entries),
                  )
              }
            const place = yield* hostedPlace(
              request.taskId,
              request.placeId,
              request.personId,
            )
            yield* hostedBasesNoted(request, place, action.copies)
            const existing = hostedSessionOf(request.taskId, place.key)
            if (existing !== undefined)
              yield* hostFollows(existing, request.fromComputer)
            if (
              existing !== undefined &&
              action.copies.every((copy) =>
                (existing.copied?.copies ?? []).some(
                  (held) => held.key === copy.key,
                ),
              ) &&
              (yield* hostedSessionKept(existing))
            ) {
              existing.lastCallAt = yield* Clock.currentTimeMillis
              return {
                kind: "opened" as const,
                folder: existing.folder,
                roots: hostedRootsOf(existing.copied),
              }
            }
            if (
              existing !== undefined &&
              (yield* joinedHere(existing, place, {
                taskId: request.taskId,
                personId: request.personId,
                bases: request.bases,
                fromComputer: request.fromComputer,
                copies: action.copies,
                names: new Map(action.names.map((named) => [named.key, named])),
                content: request.content,
                joining: action.joining ?? [],
              }))
            )
              return {
                kind: "opened" as const,
                folder: existing.folder,
                roots: hostedRootsOf(existing.copied),
                joined: true as const,
              }
            const madeHere = new Map<string, MadeHere>()
            const before =
              existing?.copied ??
              closedHosted.get(taskPlaceSlot(request.taskId, place.key))?.copied
            if (before !== null && before !== undefined)
              for (const copy of before.copies) {
                const made =
                  before.surface.madeHere === undefined
                    ? Option.none<MadeHere>()
                    : yield* before.surface
                        .madeHere(copy.key)
                        .pipe(Effect.option)
                if (
                  Option.isSome(made) &&
                  made.value.entries.length + made.value.removed.length > 0
                )
                  madeHere.set(copy.key, made.value)
              }
            if (existing !== undefined)
              yield* closeSession(
                existing,
                "its Task's computer opened it again",
              )
            const session = yield* open(request.taskId, place, undefined, {
              taskId: request.taskId,
              personId: request.personId,
              fromComputer: request.fromComputer,
              bases: request.bases,
              copies: action.copies,
              names: new Map(action.names.map((named) => [named.key, named])),
              madeHere,
              remembered: before !== null && before !== undefined,
              content: request.content,
              tell: tellHolder(request, place.key),
            }).pipe(
              Effect.tapError((cause) =>
                Effect.logWarning("A peer could not open a Task's place.", {
                  taskId: request.taskId,
                  placeId: request.placeId,
                  code: cause.code,
                  reason: cause.message,
                }),
              ),
            )
            closedHosted.delete(taskPlaceSlot(request.taskId, place.key))
            return {
              kind: "opened" as const,
              folder: session.folder,
              roots: hostedRootsOf(session.copied),
            }
          }
          case "call": {
            if (transfer)
              return yield* followTransferredCommand(request, transfer)
            const parked = parkedProcess(
              request.taskId,
              request.placeId,
              action.operation,
            )
            const session =
              parked &&
              parked.hostedFor === request.fromComputer &&
              parked.hostedPersonId === request.personId
                ? parked
                : hostedSessionOf(request.taskId, request.placeId)
            if (session === undefined) return { kind: "unopened" as const }
            if (action.programAttemptId !== undefined)
              attemptStartsAtFolder(session, action.programAttemptId)
            const described = yield* hostedDescription(
              session,
              action.operation,
            )
            if (described?.kind === "refused")
              return {
                kind: "answered" as const,
                result: {
                  ok: false as const,
                  code: "refused" as const,
                  message: described.message,
                },
              }
            if (described?.kind === "hand_over")
              return {
                kind: "ask" as const,
                choice: "ask_for_approval" as const,
                permission: HAND_OVER_PERMISSION,
                patterns: [described.say],
                described,
              }
            const outside = outsideSandboxRefusal(session, action.operation)
            if (outside !== null)
              return {
                kind: "answered" as const,
                result: {
                  ok: false as const,
                  code: "refused" as const,
                  message: outside,
                },
              }
            const judgedOperation = operationForJudging(
              session,
              described?.kind === "runs" && action.operation.kind === "mcp.call"
                ? {
                    ...action.operation,
                    judge: {
                      permission: "bash" as const,
                      command: described.command,
                    },
                  }
                : action.operation,
            )
            const asked =
              described?.kind === "looks"
                ? null
                : permissionFor(session, judgedOperation)
            const beyond =
              asked === null ||
              (action.operation.kind === "mcp.call" &&
                "serverId" in action.operation.server)
                ? null
                : yield* beyondReach(session, asked)
            if (beyond !== null)
              return {
                kind: "answered" as const,
                result: {
                  ok: false as const,
                  code: "refused" as const,
                  message: beyond,
                },
              }
            let authorizedOutsideSandbox: true | undefined
            if (asked !== null) {
              const review = describedReview(described)
              const decision = yield* request.judge.authorize({
                ...asked,
                place: session.place,
                review,
                ...(asked.permission === "bash"
                  ? {
                      scratch: scratchScopeOf(
                        session,
                        contextFolderOf(session, review, action.operation),
                      ),
                    }
                  : {}),
              })
              if (decision.asks !== undefined && action.granted !== true)
                return described === null
                  ? {
                      kind: "ask" as const,
                      choice: decision.asks,
                      permission: asked.permission,
                      patterns: asked.patterns,
                    }
                  : {
                      kind: "ask" as const,
                      choice: decision.asks,
                      permission: asked.permission,
                      patterns: asked.patterns,
                      described,
                    }
              if (!decision.allowed && decision.asks === undefined)
                return {
                  kind: "answered" as const,
                  result: {
                    ok: false as const,
                    code: "refused" as const,
                    message:
                      decision.message ??
                      `${session.place.name}'s rules did not approve this call.`,
                  },
                }
              if (decision.outsideSandbox === true)
                authorizedOutsideSandbox = true
            }
            if (action.receiptAttemptId !== undefined && receipts === undefined)
              return {
                kind: "refused",
                message:
                  "This computer cannot save a receipt for this operation.",
              } satisfies PlacePeerReply
            const admission =
              action.receiptAttemptId !== undefined &&
              recorded(action.operation)
                ? yield* (
                    receipts?.admit(
                      request,
                      action,
                      action.receiptAttemptId,
                      now,
                    ) ?? Effect.succeed(undefined)
                  )
                : undefined
            if (admission?.kind === "stop") return admission.reply
            if (admission?.kind === "duplicate" && receipts !== undefined) {
              const running = hostedCalls.get(admission.id)
              if (
                running !== undefined &&
                samePlaceCaller(running.caller, request) &&
                running.digest === admission.digest
              )
                return yield* heldOrPending(admission.id, running)
              return yield* receipts.replay(
                request,
                admission.id,
                admission.digest,
              )
            }
            const callId = admission?.id ?? crypto.randomUUID()
            const call: HostedCall = {
              caller: {
                personId: request.personId,
                taskId: request.taskId,
                placeId: request.placeId,
                fromComputer: request.fromComputer,
              },
              ...(admission === undefined ? {} : { digest: admission.digest }),
              done: yield* Deferred.make<PlaceCallResult>(),
              startedAt: now,
            }
            hostedCalls.set(callId, call)
            const starts = { started: 0 }
            let unopened = false
            yield* hostedCall({
              session,
              receiptAttemptId: action.receiptAttemptId,
              operation: action.operation,
              toolCallId: action.toolCallId,
              starts,
              authorizedOutsideSandbox,
            }).pipe(
              Effect.map((answer): PlaceCallResult => ({ ok: true, answer })),
              Effect.catchCause((cause) =>
                Effect.sync((): PlaceCallResult => {
                  const squashed = Cause.squash(cause)
                  if (squashed instanceof PlaceFailure) {
                    unopened = neverRan(squashed, action.operation, starts)
                    return {
                      ok: false,
                      code: squashed.code,
                      message: squashed.message,
                    }
                  }
                  if (Cause.hasInterruptsOnly(cause))
                    return {
                      ok: false,
                      code: "interrupted",
                      message: "The hosted call was interrupted.",
                    }
                  return {
                    ok: false,
                    code: "failed",
                    message:
                      squashed instanceof Error
                        ? squashed.message
                        : String(squashed),
                  }
                }),
              ),
              Effect.flatMap((result) =>
                admission !== undefined && receipts !== undefined
                  ? receipts.complete(call.caller, callId, result)
                  : Effect.succeed(result),
              ),
              Effect.flatMap((result) => Deferred.succeed(call.done, result)),
              Effect.forkIn(ownerScope),
            )
            const reply = yield* heldOrPending(callId, call)
            return reply.kind === "answered" && unopened
              ? { kind: "unopened" as const }
              : reply
          }
          case "cached_tools": {
            if (Option.isNone(database) || action.serverKeys.length === 0)
              return { kind: "cached_tools" as const, entries: [] }
            const rows = yield* database.value.db
              .select({
                serverKey: outerLearnedMcpTools.serverKey,
                toolsJson: outerLearnedMcpTools.toolsJson,
              })
              .from(outerLearnedMcpTools)
              .where(
                and(
                  eq(outerLearnedMcpTools.target, action.target),
                  inArray(outerLearnedMcpTools.serverKey, [
                    ...action.serverKeys,
                  ]),
                ),
              )
              .all()
              .pipe(Effect.orElseSucceed(() => []))
            return {
              kind: "cached_tools" as const,
              entries: rows.flatMap((row) =>
                Option.match(decodeCachedMcpTools(row.toolsJson), {
                  onNone: () => [],
                  onSome: (tools) =>
                    tools.length > 0
                      ? [{ serverKey: row.serverKey, tools }]
                      : [],
                }),
              ),
            }
          }
          case "tools": {
            const session = hostedSessionOf(request.taskId, request.placeId)
            if (session === undefined) return { kind: "unopened" as const }
            const server = action.server
            return yield* toolsIn(
              session,
              action.serverName,
              "spec" in server
                ? startedFrom(session, Effect.succeed({ spec: server.spec }))
                : request.holds
                  ? startedFrom(
                      session,
                      hostedPluginServer(
                        session,
                        request.taskId,
                        server.serverId,
                        "tools/list",
                      ),
                    )
                  : runningPluginServer(session, server.serverId),
            ).pipe(
              Effect.map((tools) => ({ kind: "tools" as const, tools })),
              Effect.catch((failure: PlaceFailure) =>
                Effect.succeed({
                  kind: "refused" as const,
                  message: failure.message,
                }),
              ),
            )
          }
          case "await": {
            const call = hostedCalls.get(action.callId)
            if (call === undefined && receipts !== undefined)
              return yield* receipts.replay(request, action.callId)
            if (call === undefined || !samePlaceCaller(call.caller, request))
              return {
                kind: "refused" as const,
                message: "This computer holds no such call any more.",
              }
            return yield* heldOrPending(action.callId, call)
          }
          case "close": {
            if (
              action.terminal &&
              action.settled &&
              receipts !== undefined &&
              !(yield* receipts.close(request, now))
            )
              return {
                kind: "refused",
                message:
                  "This computer could not record the Task's cancellation.",
              } satisfies PlacePeerReply
            const session = hostedSessionOf(request.taskId, request.placeId)
            if (action.settled)
              closedHosted.delete(
                taskPlaceSlot(request.taskId, request.placeId),
              )
            if (
              session !== undefined &&
              action.settled &&
              (yield* workspaceEnded(session.taskId))
            )
              yield* removeCheckoutWhenEnded(session)
            if (
              session !== undefined &&
              !action.settled &&
              (yield* hostedSessionKept(session))
            )
              return { kind: "kept" as const }
            if (session !== undefined) {
              if (action.settled)
                yield* endTaskInServers(
                  session,
                  "its Task's computer ended it",
                  "final",
                )
              yield* closeSession(
                session,
                TASK_COMPUTER_CLOSED,
                "kept",
                action.settled ? "dropped" : "kept",
              )
              const host = session.host
              if (
                action.settled &&
                host !== null &&
                host.vm !== undefined &&
                host.taskId === session.taskId &&
                host.guests.size === 0
              )
                yield* closeSession(
                  host,
                  TASK_COMPUTER_CLOSED,
                  "stopped",
                  "dropped",
                )
            }
            if (
              session === undefined &&
              action.settled &&
              !(yield* endHeldWithoutSession(request.taskId, request.placeId))
            )
              return { kind: "kept" as const }
            return { kind: "closed" as const }
          }
          case "port": {
            const session = hostedSessionOf(request.taskId, request.placeId)
            if (
              session === undefined ||
              session.hostedFor !== request.fromComputer
            )
              return { kind: "unopened" as const }
            if (action.open) {
              yield* recordHostedPort(session, action.port, action.web)
              return { kind: "port" as const, open: true }
            }
            const open = session.ports.get(action.port)
            if (open !== undefined)
              yield* closePortRecord(
                session,
                open,
                "the Task's computer closed it",
              )
            return { kind: "port" as const, open: false }
          }
          case "plugin_command": {
            const ownedTasks = new Set(
              yield* Effect.filter(action.tasks, (taskId) =>
                queries.getTask(taskId).pipe(
                  Effect.map(
                    (task) =>
                      Option.isSome(task) &&
                      task.value.identity.personId === request.personId,
                  ),
                  Effect.orElseSucceed(() => false),
                ),
              ),
            )
            const candidates = (yield* serversOf).filter(
              (server) =>
                server.client.alive() &&
                server.name.endsWith(`\u0000plugin:${action.serverId}`) &&
                server.owner.place.key === request.placeId &&
                (ownedTasks.has(server.owner.taskId) ||
                  [...server.tasks].some((taskId) => ownedTasks.has(taskId))),
            )
            const instances = yield* Effect.filter(candidates, (server) =>
              queries.getTask(server.owner.taskId).pipe(
                Effect.map(
                  (task) =>
                    Option.isSome(task) &&
                    task.value.identity.personId === request.personId,
                ),
                Effect.orElseSucceed(() => false),
              ),
            )
            return yield* hostedPluginStreams.command({
              fromComputer: request.fromComputer,
              personId: request.personId,
              place: instances[0]?.owner.place.name ?? request.placeId,
              instances: instances.map(commandServerOf),
              action,
            })
          }
          case "plugin_handles": {
            const rows = yield* handlesHeldHere({
              serverId: action.serverId,
              handleIds: action.handles,
              spaceIds: action.spaces,
              every: action.every,
            })
            const held = yield* Effect.filter(rows, (row) =>
              queries.getTask(row.taskId).pipe(
                Effect.map(
                  (task) =>
                    Option.isSome(task) &&
                    task.value.identity.personId === request.personId,
                ),
                Effect.orElseSucceed(() => false),
              ),
            )
            return {
              kind: "plugin_handles" as const,
              held: held.map((row) => ({
                spaceId: row.spaceId,
                taskId: row.taskId,
                place: row.placeKey,
                handleId: row.handleId,
              })),
            }
          }
          case "plugin_stream":
            return yield* hostedPluginStreams.step({
              fromComputer: request.fromComputer,
              personId: request.personId,
              action,
            })
          case "running": {
            const hosted = hostedSessionOf(request.taskId, request.placeId)
            const processes =
              hosted === undefined ? [] : yield* runningIn(hosted, true)
            const ownWork = yield* workIn(request.taskId, {
              placeId: request.placeId,
              computerId: localComputer,
            })
            return {
              kind: "running" as const,
              processes: processes.map((running) => ({
                processId: running.processId,
                command: running.command,
                startedAt: running.startedAt,
              })),
              holds:
                processes.length > 0 ||
                (hosted?.copied?.copies.length ?? 0) > 0 ||
                holdsThere(ownWork),
            }
          }
          default: {
            const session = hostedSessionOf(request.taskId, request.placeId)
            if (session === undefined || session.copied === null)
              return { kind: "unopened" as const }
            const surface = session.copied.surface
            session.lastCallAt = now
            const failed = (cause: PlaceError) =>
              new PlaceFailure({ code: "failed", message: cause.message })
            if (action.kind === "copy.update") {
              const missing = yield* missingContent(
                request.content,
                action.entries,
              )
              if (missing.length > 0)
                return { kind: "needs" as const, digests: missing }
              yield* holdHosted(request, {
                arriving: fileDigestsIn(action.entries),
              })
              const applied = yield* surface
                .update(action.key, {
                  entries: action.entries,
                  removed: action.removed,
                })
                .pipe(Effect.mapError(failed))
              if (applied.kind !== "clash")
                yield* holdHosted(request, {
                  changed: {
                    key: action.key,
                    entries: action.entries,
                    removed: action.removed,
                  },
                })
              return applied.kind === "clash"
                ? { kind: "clash" as const, paths: applied.paths }
                : { kind: "applied" as const }
            }
            if (action.kind === "copy.hold") {
              yield* surface
                .hold(action.key, {
                  entries: action.entries,
                  removed: action.removed,
                })
                .pipe(Effect.mapError(failed))
              return { kind: "held" as const }
            }
            if (action.kind === "copy.outputs")
              return {
                kind: "copy.outputs" as const,
                tops:
                  surface.surveyOutputs === undefined
                    ? []
                    : yield* surface
                        .surveyOutputs(action.key)
                        .pipe(Effect.mapError(failed)),
              }
            if (action.kind === "copy.image") {
              if (!(yield* hostedTaskIsPrewarm(request.taskId)))
                return {
                  kind: "refused" as const,
                  message:
                    "Only a Folder's prewarm saves its disk image, and this computer does not know this Task as one.",
                }
              return {
                kind: "copy.image" as const,
                image:
                  surface.saveDisk === undefined
                    ? null
                    : yield* surface
                        .saveDisk(action.key, action.image)
                        .pipe(Effect.mapError(failed)),
              }
            }
            if (action.kind === "copy.keep")
              return yield* hostKeptBase(request, session, action)
            if (action.kind === "copy.capture") {
              const capture = yield* surface
                .capture(action.key, action.since)
                .pipe(Effect.mapError(failed))
              yield* holdHosted(request, {
                changed: {
                  key: action.key,
                  entries: capture.materializations.flatMap(
                    (page) => page.entries,
                  ),
                  removed: capture.changes?.removed ?? null,
                },
              })
              return { kind: "captured" as const, capture }
            }
            if (action.kind !== "copy.read")
              return {
                kind: "refused" as const,
                message: "This computer does not know that step of a call.",
              }
            return {
              kind: "read" as const,
              data: Base64.encode(
                yield* surface
                  .read({
                    key: action.key,
                    path: action.path,
                    contentDigest: action.contentDigest,
                    offset: action.offset,
                  })
                  .pipe(Effect.mapError(failed)),
              ),
            }
          }
        }
      }).pipe(
        Effect.provide(ambient),
        Effect.catch((failure: PlaceFailure) =>
          Effect.succeed<PlacePeerReply>({
            kind: "refused",
            message: failure.message,
          }),
        ),
      )

    const placeSettingsOf = (input: {
      readonly placeId: string
      readonly computerId: string
      readonly check: TaskPlaceCheck | null
    }) =>
      spacePlacePermission({
        rules: input.check?.space.rules ?? null,
        placeId: input.placeId,
        computer: input.computerId,
        declared: input.check?.declaration ?? undefined,
        cap: managedCap(
          input.check?.managedPolicy,
          input.check?.declaration ?? null,
        ),
      })

    const placeSizeOf = (input: {
      readonly placeId: string
      readonly computerId: string
      readonly check: TaskPlaceCheck | null
      readonly vmFacts: Effect.Success<typeof readPublishedPlaceVmFacts>
    }): PlaceSizeView | undefined => {
      const declaration = input.check?.declaration ?? null
      if (declaration === null) return undefined
      if (declaration.confinement === "vm_confined") {
        const chosen = input.check?.attachment?.vmSize ?? null
        const size =
          chosen ??
          input.vmFacts.get(placeKey(input.placeId, input.computerId))?.vm
            .defaultSize ??
          null
        return size === null
          ? undefined
          : {
              cpuCount: size.cpuCount,
              memoryBytes: size.memoryBytes,
              of: chosen === null ? "vm_default" : "vm_chosen",
            }
      }
      return input.computerId === localComputer
        ? {
            cpuCount: availableParallelism(),
            memoryBytes: totalmem(),
            of: "computer",
          }
        : undefined
    }

    const isRunningLifecycleState = (state: PlaceLifecycleState) =>
      state === "ready" ||
      state === "attaching" ||
      state === "active" ||
      state === "detaching"

    const isStartingLifecycleState = (state: PlaceLifecycleState) =>
      state === "queued" || state === "allocating"

    const describeLocalWait = (input: {
      readonly spaceId: string
      readonly placeId: string
      readonly computerId: string
      readonly shown: string
      readonly check: TaskPlaceCheck | null
      readonly slot?: string
      readonly allocating: boolean
    }): Effect.Effect<{
      readonly starting: boolean
      readonly waiting: string | null
      readonly failure: string | null
    }> =>
      Effect.gen(function* () {
        if (input.computerId !== localComputer)
          return { starting: false, waiting: null, failure: null }
        const setup = yield* authority.settingUpCheck({
          spaceId: input.spaceId,
          placeId: input.placeId,
          check: input.check,
        })
        if (setup.kind === "waits")
          return {
            starting: true,
            waiting:
              setup.building === "setup"
                ? `This Space's VM setup for ${input.shown} is being built${setup.progress === null ? "" : `: ${setup.progress}`}, and this call runs there once it is ready.`
                : `${input.shown} is being set up on this computer${setup.progress === null ? "" : ` (${setup.progress})`}, and this call runs there once it is ready.`,
            failure: null,
          }
        if (setup.kind === "failed")
          return { starting: false, waiting: null, failure: setup.failure }
        const activeWait =
          input.slot === undefined ? null : slotWait(input.slot)
        const standing = yield* standingPlaceWait({
          spaceId: input.spaceId,
          placeId: input.placeId,
          taskId: input.slot,
        }).pipe(Effect.provide(ambient))
        const isOpening = input.slot !== undefined && opening.has(input.slot)
        const waiting = activeWait ?? standing ?? null
        if (waiting !== null || isOpening || input.allocating)
          return { starting: true, waiting, failure: null }
        return { starting: false, waiting: null, failure: null }
      })

    const describedMachine = (input: {
      readonly placeId: string
      readonly jobGpu?: string | undefined
      readonly computerId: string
      readonly name: string
      readonly check: TaskPlaceCheck | null
      readonly computers: Effect.Success<typeof computersNow>
      readonly size: PlaceSizeView | undefined
      readonly folder: string | null
      readonly running: boolean
      readonly starting?: boolean
      readonly waiting?: string | null
      readonly setupFailure?: string | null
      readonly isDefault: boolean
      readonly inUse: boolean
    }) =>
      Effect.gen(function* () {
        const { placeId, computerId, check } = input
        const declaration = check?.declaration ?? null
        const [os, architecture] =
          declaration === null ? [null, null] : declaration.target.split("-")
        const settings = placeSettingsOf(input)
        const computer =
          input.computers.find(
            (candidate) => candidate.computerId === computerId,
          )?.name ??
          declaration?.hostName ??
          computerId
        const local = computerId === localComputer
        const away =
          !local && Option.isSome(link)
            ? yield* link.value.away(computerId)
            : false
        const outOfStep =
          !local && Option.isSome(link)
            ? yield* link.value.apart({ computerId, computer })
            : Option.none<string>()
        const shown = declaration?.displayName ?? placeId
        const described: Types.Mutable<PlaceDescription> = {
          placeId: input.name,
          bareId: placeId,
          computerId,
          name: shown,
          spoken: local ? shown : `${shown} on ${computer}`,
          computer,
          os: os ?? null,
          architecture: architecture ?? null,
          shell: "/bin/sh",
          folder: input.folder,
          state: input.starting
            ? ("starting" as const)
            : input.running
              ? ("running" as const)
              : !local
                ? away
                  ? ("asleep" as const)
                  : Option.isSome(outOfStep) || Option.isNone(link)
                    ? ("unreachable" as const)
                    : ("idle" as const)
                : declaration?.power === "suspend" ||
                    declaration?.power === "stop"
                  ? ("asleep" as const)
                  : ("idle" as const),
          default: input.isDefault,
          inUse: input.inUse,
          permission: settings.choice,
          webAccess: check?.commandNetwork ?? false,
          refusal:
            check?.refusal?.message ??
            input.setupFailure ??
            Option.match(outOfStep, {
              onNone: () => null,
              onSome: (reason) => `${reason}.`,
            }),
        }
        if (input.waiting !== undefined && input.waiting !== null)
          described.waiting = input.waiting
        if (
          input.jobGpu &&
          !away &&
          (local || Option.isSome(link)) &&
          described.refusal === null &&
          described.state !== "asleep" &&
          described.state !== "starting" &&
          check?.author?.kind === "context_identity" &&
          (yield* gpuHostReady(computerId, check.author.contextIdentityId))
        )
          described.jobGpu = input.jobGpu
        if (input.size !== undefined) described.size = input.size
        if (declaration?.joined !== undefined)
          described.joined = {
            labels: declaration.joined.labels,
            state: declaration.joined.state,
          }
        return described
      })

    const describeSpace = (input: {
      readonly spaceId: string
      readonly personId: string
    }) =>
      Effect.gen(function* () {
        const space = yield* authority.space(input.spaceId)
        const author = personRef(input.personId)
        const attached = (space.places?.attached ?? []).map((entry) => ({
          placeId: entry.placeId,
          computerId: entry.computer.computerId,
        }))
        const pinned = yield* authority
          .pin({ spaceId: input.spaceId, author })
          .pipe(Effect.option)
        const pinnedComputer = Option.isNone(pinned)
          ? undefined
          : (pinned.value.host?.computerId ??
            attached.find(
              (entry) =>
                entry.placeId === pinned.value.placeId &&
                entry.computerId === localComputer,
            )?.computerId ??
            attached.find((entry) => entry.placeId === pinned.value.placeId)
              ?.computerId)
        const computers = yield* computersNow
        const snapshot = yield* runtime.snapshot
        const open = new Set(
          snapshot.flatMap((host) =>
            host.places
              .filter((entry) => isRunningLifecycleState(entry.state))
              .map((entry) => entry.placeId),
          ),
        )
        const starting = new Set(
          snapshot.flatMap((host) =>
            host.places
              .filter((entry) => isStartingLifecycleState(entry.state))
              .map((entry) => entry.placeId),
          ),
        )
        const vmFacts = yield* readPublishedPlaceVmFacts
        return yield* Effect.forEach(attached, ({ placeId, computerId }) =>
          Effect.gen(function* () {
            const check = yield* authority
              .check({
                spaceId: input.spaceId,
                author,
                choice: { placeId, host: { computerId }, source: "chosen" },
              })
              .pipe(Effect.orElseSucceed(() => null))
            const localWait = yield* describeLocalWait({
              spaceId: input.spaceId,
              placeId,
              computerId,
              shown: check?.declaration?.displayName ?? placeId,
              check,
              allocating: computerId === localComputer && starting.has(placeId),
            })
            return yield* describedMachine({
              placeId,
              computerId,
              name: placeNameOf({
                place: { placeId, computerId },
                places: attached,
                computers,
              }),
              check,
              computers,
              size: placeSizeOf({ placeId, computerId, check, vmFacts }),
              folder: null,
              running: computerId === localComputer && open.has(placeId),
              starting: localWait.starting,
              waiting: localWait.waiting,
              setupFailure: localWait.failure,
              isDefault:
                Option.isSome(pinned) &&
                pinned.value.placeId === placeId &&
                pinnedComputer === computerId,
              inUse: false,
            })
          }),
        )
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof Error ? cause : new Error(reasonOf(cause)),
        ),
      )

    const describe = (taskId: string, options?: PlaceDescribeOptions) =>
      Effect.gen(function* () {
        const found = yield* queries.getTask(taskId)
        if (Option.isNone(found))
          return yield* Effect.fail(
            new Error(`Task ${taskId} is not held here.`),
          )
        const task = found.value
        const space = yield* authority.space(task.spaceRef.spaceId)
        const order = yield* authority.launchOrder(taskId)
        const attached = (space.places?.attached ?? []).map((entry) => ({
          placeId: entry.placeId,
          computerId: entry.computer.computerId,
        }))
        const computerFor = (placeId: string, computerId?: string) =>
          computerId ??
          attached.find(
            (entry) =>
              entry.placeId === placeId && entry.computerId === localComputer,
          )?.computerId ??
          attached.find((entry) => entry.placeId === placeId)?.computerId ??
          localComputer
        const listed = [
          ...(order?.entries ?? []).map((entry) => ({
            placeId: entry.choice.placeId,
            computerId: computerFor(
              entry.choice.placeId,
              entry.choice.host?.computerId,
            ),
          })),
          ...attached,
        ]
        const seen = new Set<string>()
        const unique = listed.filter((pair) => {
          const named = `${pair.placeId}\u0000${pair.computerId}`
          if (seen.has(named)) return false
          seen.add(named)
          return true
        })
        const pairs = Option.isNone(database)
          ? unique
          : yield* Effect.filter(unique, (pair) =>
              joinedPlaceLeftSentence({
                spaceId: task.spaceRef.spaceId,
                placeId: pair.placeId,
              }).pipe(
                Effect.provideService(SqliteGatewayDatabase, database.value),
                Effect.map((left) => left === undefined),
              ),
            )
        const own = yield* runtime.current(taskId)
        const ownState = own === null ? null : yield* own.state
        const ownPlace =
          own !== null && ownState !== null && isRunningLifecycleState(ownState)
            ? own.selection.placeId
            : undefined
        const ownStartingPlace =
          own !== null &&
          ownState !== null &&
          isStartingLifecycleState(ownState)
            ? own.selection.placeId
            : undefined
        const inUseAt = yield* defaultPlaceAt(taskId)
        const spaceOrder = yield* authority
          .launchOrder(taskId, { spaceList: true })
          .pipe(Effect.orElseSucceed(() => null))
        const spaceChosen =
          launchCandidates(spaceOrder?.entries ?? [])[0]?.choice ??
          spaceOrder?.entries[0]?.choice
        const spaceDefault =
          spaceChosen === undefined
            ? undefined
            : yield* atOfChoice(taskId, spaceChosen)
        const computers = yield* computersNow
        const snapshot = yield* runtime.snapshot
        const kept = new Set(
          snapshot.flatMap((host) =>
            host.places
              .filter(
                (entry) =>
                  isRunningLifecycleState(entry.state) &&
                  (entry.taskId === taskId ||
                    entry.taskId === taskPlaceSlot(taskId, entry.placeId)),
              )
              .map((entry) => entry.placeId),
          ),
        )
        const startingKept = new Set(
          snapshot.flatMap((host) =>
            host.places
              .filter(
                (entry) =>
                  isStartingLifecycleState(entry.state) &&
                  (entry.taskId === taskId ||
                    entry.taskId === taskPlaceSlot(taskId, entry.placeId)),
              )
              .map((entry) => entry.placeId),
          ),
        )
        const named = pairs.map((pair) => ({
          ...pair,
          name: placeNameOf({ place: pair, places: attached, computers }),
        }))
        const only =
          options?.only === undefined
            ? undefined
            : yield* placeNamed(taskId, options.only).pipe(
                Effect.map(
                  (found) =>
                    found.place ??
                    pairs.find((pair) => pair.placeId === options.only),
                ),
                Effect.orElseSucceed(() => undefined),
              )
        const asked =
          options?.only === undefined
            ? named
            : named.filter(
                (pair) =>
                  pair.placeId === only?.placeId &&
                  pair.computerId === only.computerId,
              )
        const apps =
          Option.isNone(appPlaces) ||
          options?.machinesOnly === true ||
          (options?.only !== undefined && asked.length > 0)
            ? []
            : yield* appPlaces.value.describe(
                taskId,
                options?.only,
                options?.commands,
              )
        const unbound =
          options?.only && options.commands && !asked.length && !apps.length
            ? yield* authority
                .checkTask(taskId, {
                  placeId: options.only,
                  source: "chosen",
                })
                .pipe(Effect.orElseSucceed(() => null))
            : null
        if (
          unbound?.declaration?.unbound &&
          (!unbound.refusal || unbound.refusal.reason === "place_cannot_run") &&
          placeCannot(unbound.declaration, ["commands"]) !== undefined
        )
          asked.push({
            placeId: unbound.declaration.placeId,
            computerId: localComputer,
            name: unbound.declaration.placeId,
          })
        const declared = new Map<string, PlaceDeclaration | null>()
        const switchedOff = new Map<string, ReadonlyArray<string>>()
        const webOn = new Map<string, boolean>()
        const vmFacts = yield* readPublishedPlaceVmFacts
        const targets =
          options?.jobDevices &&
          spaceOrder &&
          !spaceOrder.refusal &&
          taskToolsAllow(task.tools, PROGRAM_RUN_ADDRESS)
            ? spaceOrder.entries.map(jobPlaceTarget)
            : []
        const machines = yield* Effect.forEach(
          asked,
          ({ placeId, computerId, name }) =>
            Effect.gen(function* () {
              const check =
                unbound ??
                (yield* authority
                  .checkTask(taskId, {
                    placeId,
                    host: { computerId },
                    source: "chosen",
                  })
                  .pipe(Effect.orElseSucceed(() => null)))
              const local = computerId === localComputer
              const session = local
                ? sessions.get(taskPlaceSlot(taskId, placeId))
                : undefined
              const remote = local
                ? undefined
                : remotes.get(
                    taskPlaceSlot(taskId, keyOf({ placeId, computerId })),
                  )
              declared.set(name, check?.declaration ?? null)
              switchedOff.set(name, check?.attachment?.toolServersOff ?? [])
              webOn.set(
                name,
                placeSettingsOf({ placeId, computerId, check }).webAccess
                  .enabled,
              )
              let jobGpu: string | undefined
              if (
                check?.declaration?.jobGpus &&
                !check.refusal &&
                targets.some(
                  (target) =>
                    target?.placeId === placeId &&
                    target.computerId === computerId,
                )
              ) {
                const current = yield* authority
                  .checkTask(
                    taskId,
                    {
                      placeId,
                      host: { computerId },
                      source: "chosen",
                    },
                    "current-rules",
                  )
                  .pipe(Effect.orElseSucceed(() => null))
                const run =
                  current?.space.rules.policies.callableAdmission?.entries.find(
                    (item) => item.address === PROGRAM_RUN_ADDRESS,
                  )
                if (
                  current &&
                  (!run ||
                    callableAdmissionExposure({
                      entry: run,
                      codeMode: true,
                    }) !== "off")
                )
                  jobGpu = allowedJobGpu(current)?.device
              }
              const slot = taskPlaceSlot(taskId, placeId)
              const localWait = yield* describeLocalWait({
                spaceId: task.spaceRef.spaceId,
                placeId,
                computerId,
                shown: check?.declaration?.displayName ?? placeId,
                check,
                slot,
                allocating:
                  local &&
                  (startingKept.has(placeId) || ownStartingPlace === placeId),
              })
              return yield* describedMachine({
                placeId,
                computerId,
                name,
                check,
                jobGpu,
                computers,
                size: placeSizeOf({ placeId, computerId, check, vmFacts }),
                folder: session?.cwd ?? remote?.cwd ?? null,
                running: local
                  ? session !== undefined ||
                    kept.has(placeId) ||
                    ownPlace === placeId
                  : remote !== undefined,
                starting: localWait.starting,
                waiting: localWait.waiting,
                setupFailure: localWait.failure,
                isDefault:
                  placeId === spaceDefault?.placeId &&
                  computerId === spaceDefault.computerId,
                inUse:
                  placeId === inUseAt?.placeId &&
                  computerId === inUseAt.computerId,
              })
            }),
        )
        const hosted =
          options?.hosted ??
          (options?.tools === true ? hostedByTask.get(taskId) : undefined)
        const placed = machines.map((place): PlaceDescription => {
          const declaration = declared.get(place.placeId) ?? null
          const described: Types.Mutable<PlaceDescription> = { ...place }
          if (options?.tools === true && declaration !== null)
            described.cannot = declaration.cannot.map((limit) => limit.sentence)
          const notHosting = options?.commands
            ? placeCannot(declaration, ["commands"])?.sentence
            : hosted === undefined
              ? undefined
              : hostedToolsRefusal(hosted, declaration)
          if (notHosting !== undefined) described.notHosting = notHosting
          return described
        })
        const lister =
          options?.tools === true ? yield* Ref.get(toolLister) : undefined
        if (lister === undefined) return [...placed, ...apps]
        const toolsOf = yield* lister.places({
          taskId,
          personId: task.identity.personId,
          spaceId: task.spaceRef.spaceId,
          places: placed.flatMap((place) => {
            const declaration = declared.get(place.placeId)
            return declaration === undefined ||
              declaration === null ||
              place.refusal !== null
              ? []
              : [
                  {
                    placeId: place.placeId,
                    declaration,
                    off: switchedOff.get(place.placeId) ?? [],
                    webAccess: webOn.get(place.placeId) ?? true,
                  },
                ]
          }),
        })
        const harnessGroup = (place: (typeof placed)[number]) =>
          hosted === undefined
            ? PLACE_BASIC_TOOLS
            : place.notHosting === undefined
              ? [{ name: hosted.tools.name, tools: hosted.tools.tools.length }]
              : []
        const harnessAbsent = (place: (typeof placed)[number]) =>
          hosted === undefined || place.notHosting === undefined
            ? []
            : [{ name: hosted.tools.name, reason: place.notHosting }]
        return [
          ...placed.map((place) => {
            const tools = toolsOf.get(place.placeId)
            if (tools === undefined && hosted === undefined) return place
            return {
              ...place,
              tools: [...harnessGroup(place), ...(tools?.groups ?? [])],
              toolsNotHere: [
                ...harnessAbsent(place),
                ...(tools?.notHere ?? []),
              ],
            }
          }),
          ...apps,
        ]
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof Error ? cause : new Error(reasonOf(cause)),
        ),
      )

    const idleHere = (session: PlaceSession) =>
      session.watches === 0 &&
      session.guests.size === 0 &&
      !checkingOut.has(session.taskId) &&
      ![...session.processes.values()].some(
        (placed) =>
          placed.exit === null &&
          placed.lost === null &&
          !placed.stopped &&
          !placed.toolServer,
      )
    const endUnread = (session: PlaceSession, placed: TaskPlaceProcess) =>
      Effect.gen(function* () {
        placed.stopped = true
        placed.endedUnread = PLACE_UNREAD_ENDED
        takePlaceOutput(placed.output)
        yield* freeHeld(placed)
        yield* Effect.logWarning(
          "A command in a place filled its output and nobody read it for 2 minutes, so the place ended it, as a command whose reader is lost is.",
          {
            taskId: session.taskId,
            placeId: session.place.placeId,
            processId: placed.processId,
          },
        )
        yield* placed.process.stop.pipe(
          Effect.ignore,
          Effect.forkIn(ownerScope),
        )
      })
    const detachedTold = new Map<string, ReadonlyArray<string>>()
    const joinedAway = (session: {
      readonly spaceId: string
      readonly place: Pick<PlaceRef, "placeId">
    }) =>
      Option.isNone(database)
        ? Effect.succeed(false)
        : joinedPlaceStateIn({
            spaceId: session.spaceId,
            placeId: session.place.placeId,
          }).pipe(
            Effect.provideService(SqliteGatewayDatabase, database.value),
            Effect.map((state) => state === "away"),
          )
    const joinedGone = (spaceId: string, placeId: string) =>
      Option.isNone(database)
        ? Effect.succeed(false)
        : joinedPlaceStateIn({ spaceId, placeId }).pipe(
            Effect.provideService(SqliteGatewayDatabase, database.value),
            Effect.map((state) => state === "gone"),
          )
    const heldWhileAway = new Set<PlaceSession>()
    const endingAfterReturn = new Set<PlaceSession>()
    const detachedFromItsSpace = (taskId: string, place: PlaceAt) =>
      authority
        .checkTask(taskId, {
          placeId: place.placeId,
          host: { computerId: place.computerId },
          source: "chosen",
        })
        .pipe(
          Effect.map(
            (check) => check?.refusal?.reason === "place_not_attached",
          ),
          Effect.orElseSucceed(() => false),
        )
    const letGoneFrom = (taskId: string, place: PlaceRef) =>
      Effect.gen(function* () {
        if (Option.isSome(database)) {
          const db = database.value
          const held = yield* releaseTaskPlaceVms(
            db,
            taskId,
            yield* Clock.currentTimeMillis,
            { placeId: place.placeId },
          ).pipe(Effect.orElseSucceed(() => []))
          for (const name of held)
            yield* dropVmIfFree(db, name, taskId, PLACE_DETACHED).pipe(
              Effect.ignore,
            )
        }
        const task = yield* queries
          .getTask(taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        const named = Option.exists(
          task,
          (found) => found.place?.list !== undefined,
        )
        const spaceId = Option.match(task, {
          onNone: () => undefined,
          onSome: (found) => found.spaceRef.spaceId,
        })
        const gone =
          spaceId !== undefined && (yield* joinedGone(spaceId, place.placeId))
        const why = gone
          ? `Outer: ${place.name} is gone: its machine left Outer, so Outer let go of what this Task ran there`
          : `Outer: ${place.name} was detached from this Space, so what this Task ran there was stopped and its files there are kept on the Gateway`
        const line = named
          ? `${why}. Name an available Place for new calls.`
          : `${why}. Name an available Place or start a new Attempt to use the Space’s default.`
        detachedTold.set(taskId, [
          ...(detachedTold.get(taskId) ?? []).filter((told) => told !== line),
          line,
        ])
        yield* Effect.logInfo(
          "A Task let go of a place that was detached from its Space.",
          {
            taskId,
            placeId: place.placeId,
            computerId: place.computerId,
          },
        )
      })
    const hostedSpaceGone = (session: PlaceSession) =>
      Option.isNone(database)
        ? Effect.succeed(false)
        : readSpaceIdentity(database.value, session.spaceId).pipe(
            Effect.map((row) => row === undefined),
            Effect.orElseSucceed(() => false),
          )
    const hostedPlaceGone = (session: PlaceSession) =>
      Effect.gen(function* () {
        if (yield* hostedSpaceGone(session))
          return "belongs to a Space that is gone"
        const prewarm = Option.exists(
          yield* queries
            .getTask(session.taskId)
            .pipe(Effect.orElseSucceed(() => Option.none())),
          (task) => task.declaration?.plugin === PREWARM_PLUGIN_ID,
        )
        const check = yield* authority
          .check({
            spaceId: session.spaceId,
            author: null,
            choice: {
              placeId: session.place.placeId,
              host: { computerId: session.place.computerId },
              source: "chosen",
            },
            ...(prewarm ? { prewarm, needs: ["program"] as const } : {}),
          })
          .pipe(Effect.option)
        if (Option.isNone(check)) return null
        const places = check.value.space.places
        if (
          places === null ||
          check.value.refusal?.reason !== "place_not_attached" ||
          check.value.attachment !== null ||
          places.attached.some(
            (attached) =>
              attached.placeId === session.place.placeId &&
              attached.computer.computerId === session.place.computerId,
          )
        )
          return null
        return "was detached from the Space"
      })
    const letGoDetached = (session: PlaceSession) =>
      Effect.gen(function* () {
        for (const placed of session.processes.values())
          if (placed.exit === null && !placed.stopped && !placed.toolServer) {
            placed.stopped = true
            yield* drop(session, placed)
          }
        yield* endKeptJobs(session)
        const detachedJobs = serverJobsOf(session).map(({ held }) => held)
        yield* endServerJobs(session)
        yield* closeBuiltInJobs(detachedJobs, session.place.key, PLACE_DETACHED)
        yield* endTaskInServers(session, PLACE_DETACHED, "stopped")
        const closed = yield* closedAfterSync(
          session,
          () => sessions.get(session.slot) === session,
          closeSession(session, PLACE_DETACHED),
          false,
        )
        if (closed) yield* letGoneFrom(session.taskId, session.place)
      })
    const closeEnded = (session: PlaceSession) =>
      Effect.gen(function* () {
        if (yield* workspaceEnded(session.taskId))
          yield* removeCheckoutWhenEnded(session)
        yield* forgetCloseTold(session.taskId)
        yield* closeSession(session, TASK_SETTLED, "kept", "dropped")
      })
    const endAfterReturn = (session: PlaceSession, why: string) =>
      Effect.gen(function* () {
        yield* endHandledPlaces(session.taskId, why, {
          final: true,
          wake: true,
        })
        yield* closeEnded(session)
        yield* Effect.logInfo(
          "A joined place came back after its Task ended, so Outer ended what the Task held there.",
          { taskId: session.taskId, placeId: session.place.placeId },
        )
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "A joined place came back after its Task ended, and not everything the Task held there could be ended.",
            {
              taskId: session.taskId,
              placeId: session.place.placeId,
              cause: Cause.pretty(cause),
            },
          ),
        ),
      )
    const takeDetachedTold = (taskId: string) =>
      Effect.sync(() => {
        const told = detachedTold.get(taskId) ?? []
        detachedTold.delete(taskId)
        return told
      })
    let carrySweptAt = 0
    const sweepEndedCarry = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      if (now - carrySweptAt < CARRY_SWEEP_EVERY_MS) return
      carrySweptAt = now
      const kept = yield* tasksWithCarriedPlaceState().pipe(
        Effect.orElseSucceed(() => new Set<string>()),
      )
      for (const taskId of [
        ...busyAskedAt.keys(),
        ...programToldMoved.keys(),
        ...remoteJobsLeft.keys(),
      ])
        kept.add(taskId)
      for (const taskId of kept)
        if (yield* taskEnded(taskId)) yield* forgetTaskPlaceState(taskId)
    })

    const sweep = Effect.gen(function* () {
      yield* sweepCheckoutRecords
      yield* sweepEndedCarry
      const sweptAt = yield* Clock.currentTimeMillis
      for (const [slot, held] of hostedHolds)
        if (
          hostedSessionOf(held.taskId, held.placeId) === undefined &&
          !closedHosted.has(slot) &&
          sweptAt - held.heldAt > Duration.toMillis(HOSTED_HOLD_GRACE)
        ) {
          hostedHolds.delete(slot)
          yield* held.release
        }
      for (const [slot, closed] of closedHosted) {
        const task = yield* queries
          .getTask(closed.taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (
          Option.isNone(task) ||
          task.value.settlement?.lifecycle === "terminal"
        )
          closedHosted.delete(slot)
      }
      const toldTasks = new Set(
        [...closeTold.keys()].map((key) => key.split("\u0000")[0] ?? key),
      )
      for (const taskId of toldTasks) {
        const told = yield* queries
          .getTask(taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (
          Option.isNone(told) ||
          told.value.settlement?.lifecycle === "terminal"
        )
          yield* forgetCloseTold(taskId)
      }
      for (const taskId of [...waitingPorts.keys(), ...bareNamesGiven.keys()]) {
        const waiting = yield* queries
          .getTask(taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (
          Option.isNone(waiting) ||
          waiting.value.settlement?.lifecycle === "terminal"
        ) {
          waitingPorts.delete(taskId)
          bareNamesGiven.delete(taskId)
        }
      }
      const now = yield* Clock.currentTimeMillis
      for (const session of sessions.values())
        for (const placed of session.processes.values())
          if (
            placed.exit === null &&
            placed.lost === null &&
            !placed.stopped &&
            placed.notice === null &&
            placed.collected === null &&
            placed.reads === 0 &&
            placeOutputFull(placed.output) &&
            !placed.toolServer &&
            now - placed.readAt >= PLACE_READER_RETURNS_WITHIN_MS
          )
            yield* endUnread(session, placed)
      for (const session of sessions.values()) {
        const task = yield* queries
          .getTask(session.taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        const watched =
          session.watches > 0 ||
          [...session.processes.values()].some(
            (placed) =>
              placed.notice !== null &&
              placed.exit === null &&
              placed.lost === null &&
              !placed.stopped,
          )
        const ended = Option.isSome(task)
          ? task.value.settlement?.lifecycle === "terminal" && !watched
          : !session.offlineBirthValid || !(yield* session.offlineBirthValid)
        if (ended) {
          if (endingAfterReturn.has(session)) continue
          if (yield* joinedAway(session)) {
            if (!heldWhileAway.has(session)) {
              heldWhileAway.add(session)
              yield* Effect.logInfo(
                "A Task ended while a joined place it holds things in was away, so Outer ends them there when the place comes back.",
                { taskId: session.taskId, placeId: session.place.placeId },
              )
            }
            continue
          }
          if (
            heldWhileAway.delete(session) &&
            !(yield* joinedGone(session.spaceId, session.place.placeId))
          ) {
            endingAfterReturn.add(session)
            yield* endAfterReturn(
              session,
              Option.isNone(task) ? TASK_GONE : TASK_SETTLED,
            ).pipe(
              Effect.ensuring(
                Effect.sync(() => endingAfterReturn.delete(session)),
              ),
              Effect.forkIn(ownerScope),
            )
            continue
          }
          yield* closeEnded(session)
          continue
        }
        if (
          session.hostedFor === null &&
          (yield* detachedFromItsSpace(session.taskId, session.place))
        ) {
          if (yield* joinedAway(session)) continue
          yield* letGoDetached(session)
          continue
        }
        for (const server of yield* serversOf)
          if (
            server.owner === session &&
            !serverHolds(server) &&
            server.inFlight === 0 &&
            server.streams.size === 0 &&
            now - server.lastCallAt >= Duration.toMillis(PLACE_SESSION_IDLE)
          )
            yield* stopServer(server, "idle")
        const running = [...session.processes.values()].some(
          (placed) =>
            placed.exit === null &&
            placed.lost === null &&
            !placed.stopped &&
            !placed.toolServer,
        )
        if (
          running ||
          session.inFlight > 0 ||
          (!session.leaving && transferHoldsOpen(session, now)) ||
          session.watches > 0 ||
          session.guests.size > 0 ||
          serverJobsOf(session).length > 0 ||
          (yield* serversOf).some(
            (server) => server.owner === session && serverHolds(server),
          ) ||
          (yield* jobsStillRunning(session)).length > 0
        )
          continue
        if (session.lastCallAt === Number.MAX_SAFE_INTEGER)
          session.lastCallAt = now
        if (
          session.leaving &&
          Option.isSome(task) &&
          task.value.status === "running"
        )
          continue
        if (
          session.leaving ||
          now - session.lastCallAt >=
            Duration.toMillis(
              session.hostedFor === null
                ? PLACE_SESSION_IDLE
                : HOSTED_PLACE_SESSION_IDLE,
            )
        )
          yield* closedAfterSync(
            session,
            () => sessions.get(session.slot) === session && idleHere(session),
            closeSession(
              session,
              session.leaving
                ? "the VM it ran in asked it to leave, to shut down or to free a share for another Task"
                : "idle",
            ),
            !session.leaving,
          )
      }
      yield* dropCarriedJobs
      yield* tellEndedTasks
      yield* stopReplacedServers
      yield* sweepVms
      for (const session of hosting) {
        const gone = yield* hostedPlaceGone(session)
        if (gone !== null && (yield* joinedAway(session))) continue
        if (gone !== null) {
          for (const server of [...(yield* serversOf), ...retiringServers])
            if (server.owner === session)
              yield* endStreamsOf(
                server,
                `${session.place.name} ${gone}, so this connection to its terminal closed.`,
              )
          yield* endSession(session, `its place ${gone}`)
          yield* Effect.logInfo(
            "A place session kept for the Space's tool servers closed, since its place is no longer the Space's.",
            {
              taskId: session.taskId,
              placeId: session.place.placeId,
              why: gone,
            },
          )
          continue
        }
        for (const server of yield* serversOf)
          if (
            server.owner === session &&
            (!server.client.alive() ||
              (!serverHolds(server) &&
                server.inFlight === 0 &&
                server.streams.size === 0 &&
                now - server.lastCallAt >=
                  Duration.toMillis(PLACE_SESSION_IDLE)))
          )
            yield* retireServer(server, "idle")
        if (
          ![...(yield* serversOf), ...retiringServers].some(
            (server) => server.owner === session,
          )
        ) {
          yield* endSession(session, "the tool servers it kept stopped")
          yield* Effect.logInfo(
            "A place session kept for the Space's tool servers closed.",
            {
              taskId: session.taskId,
              placeId: session.place.placeId,
              openMs: now - session.startedAt,
            },
          )
        }
      }
    })
    const sweepRemotes = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const heldForGuests = new Set<string>()
      for (const session of remotes.values()) {
        const holderTaskId = yield* holderTaskIdOf(session.taskId)
        if (holderTaskId !== session.taskId)
          heldForGuests.add(taskPlaceSlot(holderTaskId, session.place.key))
      }
      for (const session of remotes.values()) {
        yield* dropReadsNotAskedFor(
          session,
          now - PLACE_READER_RETURNS_WITHIN_MS,
        )
        const task = yield* queries
          .getTask(session.taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (
          Option.isNone(task) ||
          task.value.settlement?.lifecycle === "terminal"
        ) {
          yield* forgetCloseTold(session.taskId)
          yield* closeRemote(session, "its Task settled", "ending")
          continue
        }
        if (yield* detachedFromItsSpace(session.taskId, session.place)) {
          yield* closeRemote(session, PLACE_DETACHED, "ending")
          yield* letGoneFrom(session.taskId, session.place)
          continue
        }
        if (
          !heldForGuests.has(session.slot) &&
          session.inFlight === 0 &&
          session.running.size === 0 &&
          !transferHoldsOpen(session, now) &&
          now - session.lastCallAt >= Duration.toMillis(PLACE_SESSION_IDLE)
        )
          yield* closedAfterSync(
            session,
            () =>
              remotes.get(session.slot) === session &&
              session.running.size === 0,
            closeRemote(session, "idle", "if_idle"),
          )
      }
    })
    if (closures)
      yield* closures.retry.pipe(
        Effect.repeat(Schedule.spaced(PLACE_SWEEP_EVERY)),
        Effect.forkIn(ownerScope),
      )
    yield* sweepRemotes.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Places on other computers could not be swept.", {
          cause,
        }),
      ),
      Effect.repeat(Schedule.spaced(PLACE_SWEEP_EVERY)),
      Effect.forkIn(ownerScope),
    )
    const waitingTold = new Set<string>()
    const betweenTurns = <Held extends { readonly taskId: string }>(
      candidates: ReadonlyArray<Held>,
      waitingTasks: ReadonlySet<string>,
    ) =>
      Effect.filter(
        candidates,
        (held) =>
          waitingTasks.has(held.taskId)
            ? Effect.succeed(true)
            : queries.getTask(held.taskId).pipe(
                Effect.map(
                  (task) =>
                    Option.isSome(task) && !taskHasLiveAttempt(task.value),
                ),
                Effect.orElseSucceed(() => false),
              ),
        { concurrency: "unbounded" },
      )
    const withoutSession = (slot: string) =>
      !sessions.has(slot) &&
      !slotIsOpening(slot) &&
      ![...hosting].some((session) => session.slot === slot)
    const makeRoomIn = (
      hostId: string,
      source: string,
      queuedNow: Set<string>,
    ) =>
      Effect.gen(function* () {
        const host = (yield* runtime.snapshot).find(
          (entry) => entry.host === hostId,
        )
        if (host === undefined) return
        const kind = host.capacity.kinds.find(
          (entry) => entry.source === source,
        )
        const waiting = host.capacity.queued.filter(
          (request) => request.priority === "work" && request.source === source,
        )
        for (const request of waiting) queuedNow.add(request.id)
        const shortfall =
          kind?.places === undefined
            ? 0
            : kind.holding + waiting.length - kind.places
        let freedPlaces = 0
        const enough = () => freedPlaces >= shortfall
        if (waiting.length === 0 || enough()) return
        const why =
          "Work waited for a place of its kind on this computer, which holds as many places of that kind at once as it may"
        const reservations = new Map(
          host.capacity.held.map((entry) => [entry.taskId, entry]),
        )
        const ofGroup = (slot: string) =>
          reservations.get(slot)?.source === source
        const heldSlots = new Set(
          host.capacity.held
            .filter((entry) => ofGroup(entry.taskId))
            .map((entry) => entry.taskId),
        )
        const taken = new Set(
          host.capacity.held
            .filter((entry) => entry.state !== "idle")
            .map((entry) => entry.taskId),
        )
        const waitingTasks = new Set(
          waiting.flatMap((request) => {
            const slot = taskOfPlaceSlot(request.taskId)
            return slot === null ? [] : [slot.taskId]
          }),
        )
        const leftOpen = yield* betweenTurns(
          host.places.flatMap((entry) => {
            const slot = taskOfPlaceSlot(entry.taskId)
            return slot !== null &&
              entry.state === "ready" &&
              entry.attemptId === null &&
              taken.has(entry.taskId) &&
              ofGroup(entry.taskId) &&
              withoutSession(entry.taskId)
              ? [{ slot: entry.taskId, ...slot }]
              : []
          }),
          new Set(),
        )
        for (const left of leftOpen) {
          if (enough()) break
          if (!withoutSession(left.slot)) continue
          yield* runtime.close(left.slot).pipe(Effect.ignore)
          freedPlaces += 1
          yield* Effect.logInfo(
            `${why}, so the place a Task between its turns held there with no session open in it was closed to make room.`,
            {
              placeId: left.placeId,
              waiting: waiting.map((request) => request.taskId),
              closedTaskId: left.taskId,
            },
          )
        }
        if (enough()) return
        const idle = (yield* betweenTurns(
          [...sessions.values()].filter(
            (session) =>
              heldSlots.has(session.slot) &&
              session.guests.size === 0 &&
              session.inFlight === 0 &&
              session.watches === 0 &&
              (syncsPending.get(session) ?? 0) === 0 &&
              !checkingOut.has(session.taskId) &&
              session.keptJobs.size === 0 &&
              serverJobsOf(session).length === 0 &&
              ![...runningServers.values()].some(
                (server) => server.owner === session && serverHolds(server),
              ) &&
              ![...session.processes.values()].some(
                (placed) =>
                  placed.exit === null &&
                  placed.lost === null &&
                  !placed.toolServer,
              ),
          ),
          waitingTasks,
        )).toSorted((left, right) => left.lastCallAt - right.lastCallAt)
        for (const session of idle) {
          if (enough()) break
          const closed = yield* closedAfterSync(
            session,
            () => sessions.get(session.slot) === session && idleHere(session),
            closeSession(
              session,
              `work of another Task waited for room in ${session.place.name}`,
            ),
            false,
          )
          if (!closed) continue
          freedPlaces += 1
          yield* Effect.logInfo(
            `${why}, so the place session of a Task between its turns, idle there longest, was closed to make room.`,
            {
              placeId: session.place.placeId,
              waiting: waiting.map((request) => request.taskId),
              closedTaskId: session.taskId,
            },
          )
        }
        if (enough()) return
        const keeping = waiting.filter(
          (request) => request.keeping !== undefined,
        )
        if (keeping.length > 0) {
          yield* runtime.letKeepsGo(host.host)
          yield* Effect.logInfo(
            `${why} and no place session there was idle, so it may take the room of the spare it was to claim.`,
            {
              waiting: keeping.map((request) => request.taskId),
              spares: keeping.map((request) => request.keeping),
            },
          )
          return
        }
        const untold = waiting.filter((request) => !waitingTold.has(request.id))
        if (untold.length === 0) return
        for (const request of untold) waitingTold.add(request.id)
        const placeSlots = new Set(
          [...sessions.values()].map((session) => session.slot),
        )
        const holders = host.capacity.held
          .filter((entry) => ofGroup(entry.taskId))
          .map((entry) => ({
            taskId: entry.taskId,
            state: entry.state,
            placeSession: placeSlots.has(entry.taskId),
          }))
        yield* Effect.logWarning(
          "Work waits for a place of its kind on this computer: that kind already holds as many places at once as it may, so it starts when one of them ends.",
          {
            waiting: untold.map((request) => request.taskId),
            source,
            places: kind?.places,
            holding: kind?.holding,
            holders,
          },
        )
      })
    const makeRoom = Effect.gen(function* () {
      const queuedNow = new Set<string>()
      for (const host of yield* runtime.snapshot) {
        for (const source of new Set(
          host.capacity.queued.flatMap((request) =>
            request.source !== undefined ? [request.source] : [],
          ),
        ))
          yield* makeRoomIn(host.host, source, queuedNow)
      }
      for (const id of waitingTold)
        if (!queuedNow.has(id)) waitingTold.delete(id)
    })
    yield* makeRoom.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Room for waiting work could not be made.", {
          cause,
        }),
      ),
      Effect.andThen(
        Effect.raceFirst(
          Effect.sleep(PLACE_ROOM_CHECK_EVERY),
          runtime.roomWanted,
        ),
      ),
      Effect.forever,
      Effect.forkIn(ownerScope),
    )
    yield* sweep.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Place sessions could not be swept.", { cause }),
      ),
      Effect.repeat(Schedule.spaced(PLACE_SWEEP_EVERY)),
      (swept) => Effect.andThen(recordHostedFoldersHeld, swept),
      Effect.forkIn(ownerScope),
    )
    const endHeldOnQuit = Effect.gen(function* () {
      if (Option.isSome(database))
        for (const holder of yield* placeServerHolders(database.value).pipe(
          Effect.orElseSucceed(() => []),
        ))
          yield* stopRecordedHolder(holder, undefined, "quit").pipe(
            Effect.catchCause((cause) =>
              holderStoreWarning(Cause.pretty(cause)),
            ),
          )
      for (const taskId of new Set(yield* keptTasks))
        yield* releaseKeepers(taskId, QUIT_WHY)
      for (const kept of yield* heldEgressTasks.pipe(
        Effect.provide(captureServices),
      ))
        yield* releaseEgress(kept.taskId, kept.placeId, QUIT_WHY)
    }).pipe(
      Effect.timeoutOption(HELD_ENDED_ON_QUIT_WITHIN),
      Effect.flatMap((ended) =>
        Option.isSome(ended)
          ? Effect.void
          : Effect.logWarning(
              `Outer quit and could not end every place server it held for Tasks within ${Duration.format(HELD_ENDED_ON_QUIT_WITHIN)}.`,
            ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "Outer quit and could not end every place server it held for Tasks.",
          { cause: Cause.pretty(cause) },
        ),
      ),
    )
    yield* Effect.addFinalizer(() => onlyWhenQuitting(endHeldOnQuit))
    yield* Effect.addFinalizer(() =>
      unlessStoppingSilently(
        Effect.forEach(
          [...sessions.values(), ...parkedGuests.values(), ...vmHosts.values()],
          (session) =>
            closeSession(session, "the Gateway stopped", "stopped", "dropped"),
        ).pipe(
          Effect.andThen(
            Effect.forEach([...hosting], (session) =>
              endSession(session, "the Gateway stopped"),
            ),
          ),
        ),
      ),
    )

    const sameAsTaskCopy = (
      made: HeldCopyEntry | undefined,
      here: TaskCopyEntryOnDisk | undefined,
    ) => {
      if (made === undefined || here === undefined) return made === here
      if (made.kind === "file" && here.kind === "file")
        return made.contentDigest === `sha256:${here.contentDigest}`
      if (made.kind === "symlink" && here.kind === "symlink")
        return made.target === here.target
      return made.kind === here.kind
    }

    const takeBackHosted = (
      taskId: string,
      services: Context.Context<PlaceCopyServices>,
    ) =>
      Effect.gen(function* () {
        const held = copyServicesOf(services)
        if (held === null) return
        const holders = [
          ...[...sessions.values()].flatMap((session) =>
            session.taskId !== taskId ||
            session.hostedFor === null ||
            session.copied === null
              ? []
              : [
                  {
                    slot: session.slot,
                    place: session.place,
                    hostedFor: session.hostedFor,
                    copied: session.copied,
                    session,
                  },
                ],
          ),
          ...[...closedHosted]
            .filter(
              ([slot, closed]) =>
                closed.taskId === taskId && !sessions.has(slot),
            )
            .map(([slot, closed]) => ({ slot, ...closed, session: null })),
        ]
        for (const holder of holders) {
          const madeHere = holder.copied.surface.madeHere
          const kept: Array<{
            readonly folderId: string
            readonly kept: number
            readonly clashes: ReadonlyArray<string>
          }> = []
          if (madeHere !== undefined)
            for (const copy of holder.copied.copies) {
              const folderId = folderOfCopyKey(copy.key)
              if (folderId === null || copy.access !== "read_write") continue
              const made = yield* madeHere(copy.key)
              if (made.entries.length === 0 && made.removed.length === 0)
                continue
              const local = yield* taskHolderCopy({ taskId, folderId }).pipe(
                Effect.provide(services),
              )
              if (Option.isNone(local)) continue
              const here = yield* taskCopyEntriesAt(local.value.editCopy, [
                ...made.entries.map((entry) => entry.path),
                ...made.removed,
              ])
              const current = new Map(
                here.map((entry) => [entry.path, entry] as const),
              )
              const unchanged = (path: string) =>
                sameAsTaskCopy(made.was.get(path), current.get(path))
              const changed = made.entries.filter((entry) =>
                unchanged(entry.path),
              )
              const removed = made.removed.filter(unchanged)
              const clashes = [
                ...made.entries.map((entry) => entry.path),
                ...made.removed,
              ].filter((path) => !unchanged(path))
              if (changed.length > 0 || removed.length > 0)
                yield* held.folders.copyBackFromPlace({
                  taskId: local.value.holderTaskId,
                  folderId,
                  changes: { removed, changed },
                })
              kept.push({
                folderId,
                kept: changed.length + removed.length,
                clashes,
              })
            }
          if (holder.session !== null)
            yield* closeSession(
              holder.session,
              "its Task thinks on this computer now",
              "kept",
              "dropped",
            )
          closedHosted.delete(holder.slot)
          yield* Effect.logInfo(
            "A Task now thinking on the computer of a place it used from another computer kept the files its shell commands made in that place, in its copy here.",
            {
              taskId,
              placeId: holder.place.placeId,
              from: holder.hostedFor,
              open: holder.session !== null,
              kept,
            },
          )
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "The files a Task's shell commands made in a place on this computer, used from another computer, could not be kept in its copy here.",
            { taskId, cause },
          ),
        ),
      )

    const quoted = placeShellQuoted

    const commandsIn =
      (session: PlaceSession): PlaceCommandRun =>
      (command) =>
        script(session, command, [], undefined, "/").pipe(
          Effect.map((ran) => ({
            exitCode: ran.exitCode,
            stderr: new TextDecoder().decode(ran.stderr),
          })),
        )

    const commandsThere =
      (remote: RemoteSession, purpose: string): PlaceCommandRun =>
      (command) =>
        forward(remote, purpose, { kind: "run", command }, outerJudge).pipe(
          Effect.map((answer) =>
            answer.kind === "run"
              ? { exitCode: answer.exitCode, stderr: answer.stderr }
              : { exitCode: null, stderr: "" },
          ),
        )

    const movedAsideOf = (folderPath: string, run: PlaceCommandRun) =>
      run(
        [
          `set -- ${quoted(folderPath)}`,
          `for found in "$1"/*${BEFORE_CHECKOUT_SUFFIX}*; do if [ -e "$found" ] || [ -L "$found" ]; then printf "%s\\n" "$found" >&2; fi; done`,
          "exit 0",
        ].join("\n"),
      ).pipe(
        Effect.map((listed) =>
          listed.stderr
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.length > 0),
        ),
        Effect.orElseSucceed(() => []),
      )

    const linksRecordedIn = (root: string, relative: string) =>
      Option.isSome(hostFiles)
        ? (linked: string) =>
            Effect.gen(function* () {
              const held = yield* readTaskCopyText({ root, relative })
              yield* writeTaskCopyText({
                root,
                relative,
                text: `${held.text ?? ""}${linked}\n`,
              })
            }).pipe(Effect.ignore)
        : undefined

    const linksRecordedOnHost = (session: PlaceSession) =>
      session.confined
        ? linksRecordedIn(
            session.folder.slice(0, session.folder.lastIndexOf("/")),
            `${session.folder.slice(session.folder.lastIndexOf("/") + 1)}${CHECKOUT_LINKS_SUFFIX}`,
          )
        : undefined

    const privateFolderOf = (
      holderTaskId: string,
      services: Context.Context<PlaceCopyServices> | undefined,
    ) => {
      const held = copyServicesOf(services)
      return held === null
        ? Effect.succeed(undefined)
        : held.folders.taskFolder(holderTaskId).pipe(
            Effect.map(
              (folderPath): string | undefined => folderPath.privateFolder,
            ),
            Effect.orElseSucceed(() => undefined),
          )
    }

    const movedAsideIn = (
      holderTaskId: string,
      services: Context.Context<PlaceCopyServices> | undefined,
    ) => {
      const held = copyServicesOf(services)
      const none = Effect.succeed<ReadonlyArray<string>>([])
      return held === null || Option.isNone(hostFiles)
        ? Effect.succeed(none)
        : Effect.gen(function* () {
            const temporary = `${(yield* held.folders.taskFolder(holderTaskId)).folder}/${TASK_TEMPORARY}`
            const listed = hostFiles.value.readDirectory(temporary).pipe(
              Effect.map((names) =>
                names
                  .filter((name) => name.includes(BEFORE_CHECKOUT_SUFFIX))
                  .map((name) => `${temporary}/${name}`),
              ),
              Effect.orElseSucceed((): ReadonlyArray<string> => []),
            )
            const before = new Set(yield* listed)
            return listed.pipe(
              Effect.map((after) =>
                after.filter((entry) => !before.has(entry)).sort(),
              ),
            )
          }).pipe(Effect.orElseSucceed(() => none))
    }

    const linkAtDirectory = (input: {
      readonly folder: string
      readonly directory: string | undefined
      readonly name: string
      readonly recorded?: (linked: string) => Effect.Effect<void>
      readonly run: (
        command: string,
      ) => Effect.Effect<
        { readonly exitCode: number | null; readonly stderr: string },
        PlaceFailure
      >
    }) =>
      Effect.gen(function* () {
        const asked = input.directory
        const at =
          asked === undefined
            ? input.folder
            : asked.startsWith("/")
              ? normalizedPlacePath(asked)
              : normalizedPlacePath(`${input.folder}/${asked}`)
        if (at === input.folder) return null
        if (insideFolder(input.folder, at) || insideFolder(at, input.folder))
          return yield* new PlaceFailure({
            code: "refused",
            message: `${at} is inside the folder your tools start in in ${input.name}, ${input.folder}, which holds this Task's files already; name a new or empty directory outside it, or leave directory out.`,
          })
        const linked = yield* input.run(
          [
            `set -- ${quoted(at)} ${quoted(input.folder)}`,
            'if [ -L "$1" ]; then',
            '  if [ "$(readlink -- "$1")" = "$2" ]; then exit 0; fi',
            '  echo "$1 already exists as a link to somewhere else." >&2; exit 3',
            "fi",
            'if [ -e "$1" ]; then',
            '  rmdir -- "$1" 2>/dev/null || { echo "$1 already exists and is not an empty directory." >&2; exit 3; }',
            "fi",
            'mkdir -p -- "$(dirname -- "$1")" && ln -s -- "$2" "$1" || exit $?',
            ...(input.recorded === undefined
              ? [
                  `printf '%s\\n' "$1" >> "$2${CHECKOUT_LINKS_SUFFIX}" 2>/dev/null || true`,
                ]
              : []),
          ].join("\n"),
        )
        if (linked.exitCode !== 0)
          return yield* new PlaceFailure({
            code: "refused",
            message: `This Task's files were checked out at ${input.folder} in ${input.name}, the folder your tools start in, but not at ${at}: ${linked.stderr.trim().replace(/\.$/, "") || `the place refused it (exit ${String(linked.exitCode)})`}. Name a new or empty directory this Task may write there, or leave directory out.`,
          })
        if (input.recorded !== undefined) yield* input.recorded(at)
        return at
      })

    const outerJudge: PlaceJudge = {
      local: undefined,
      intend: () => Effect.succeed({ disposition: "recorded" }),
      authorize: () => Effect.succeed({ allowed: true }),
      finish: () => Effect.void,
    }

    const sentEntries = (copied: TaskPlaceCopies | null) =>
      (copied?.copies ?? []).reduce(
        (sum, copy) =>
          sum +
          (copy.given ?? []).reduce(
            (pages, page) => pages + page.entries.length,
            0,
          ),
        0,
      )

    const ownFilesIntoTaskFolder = (
      taskId: string,
      holderTaskId: string,
      services: Context.Context<PlaceCopyServices> | undefined,
    ) => {
      const held = copyServicesOf(services)
      return held === null
        ? Effect.void
        : held.folders
            .placeTaskOwnFiles({ taskId, holderTaskId })
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning(
                  "A Task's own files could not be put in its Task folder at its checkout; tools.files.task still reads them.",
                  { holderTaskId, cause: cause.message },
                ),
              ),
            )
    }

    const markCheckedOut = (
      holderTaskId: string,
      key: string,
      services: Context.Context<PlaceCopyServices> | undefined,
      holdsNext: (
        before: PlaceHolds,
      ) => Effect.Effect<PlaceHolds> = Effect.succeed,
    ) =>
      Effect.gen(function* () {
        const held = yield* checkoutsOf(holderTaskId, services)
        const before = held.get(key)
        const next = yield* holdsNext(before ?? new Map())
        if (before === next) return
        held.set(key, next)
        checkouts.set(holderTaskId, held)
        yield* keepCheckedOutMarks(holderTaskId, checkoutMarksOf(held)).pipe(
          Effect.ignore,
        )
        const file = yield* checkoutsFile(holderTaskId, services)
        if (file === null || Option.isNone(hostFiles)) return
        yield* hostFiles.value
          .makeDirectory(file.slice(0, file.lastIndexOf("/")), {
            recursive: true,
          })
          .pipe(
            Effect.andThen(
              hostFiles.value.writeFileString(
                file,
                JSON.stringify(checkoutMarksOf(held)),
              ),
            ),
            Effect.ignore,
          )
      })

    const checkoutIn = (input: PlaceCheckout) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          while (true) {
            const earlier = checkingOut.get(input.taskId)
            if (earlier === undefined) break
            yield* restore(Deferred.await(earlier))
          }
          const gate = yield* Deferred.make<void>()
          checkingOut.set(input.taskId, gate)
          return yield* restore(
            Effect.gen(function* () {
              const busy = () =>
                [
                  ...sessions.values(),
                  ...parkedGuests.values(),
                  ...remotes.values(),
                ].some(
                  (session) =>
                    session.taskId === input.taskId &&
                    session.inFlight > session.outputReads,
                )
              for (
                let waited = 0;
                busy() && waited < CHECKOUT_CALLS_WAIT_MS;
                waited += 20
              )
                yield* Effect.sleep(Duration.millis(20))
              return yield* checkoutCommitted(input)
            }),
          ).pipe(
            Effect.ensuring(
              Effect.suspend(() => {
                if (checkingOut.get(input.taskId) === gate)
                  checkingOut.delete(input.taskId)
                return Deferred.succeed(gate, undefined)
              }),
            ),
          )
        }),
      )
    const checkoutCommitted = (input: PlaceCheckout) =>
      Effect.gen(function* () {
        const reading = yield* Effect.forkChild(commitsOf(input.taskId))
        const placed = yield* checkoutInNow(input)
        const read = yield* Fiber.join(reading)
        const at = (yield* placeNamed(input.taskId, placed.placeId).pipe(
          Effect.orElseSucceed(() => ({ place: undefined })),
        )).place
        const session =
          at === undefined
            ? undefined
            : [...sessions.values(), ...remotes.values()].find(
                (held) =>
                  held.taskId === input.taskId &&
                  held.folder === placed.folder &&
                  held.place.placeId === at.placeId &&
                  held.place.computerId === at.computerId,
              )
        if (session !== undefined) yield* layCommitSettings(session, read)
        const missing = missingCommitters(read)
        if (input.declared === true)
          for (const says of noCommitterSentences(missing))
            noted(input.taskId, `Outer: ${says}`)
        const answer: PlaceCheckedOut = { ...placed, noCommitter: missing }
        return answer
      })

    const noCommitter = new Map<string, ReturnType<typeof missingCommitters>>()

    const noCommitterElsewhere = new Map<string, string>()

    const noteNoCommitter = (taskId: string, answer: PlaceAnswer) => {
      if (!saysNoCommitter(outputText(answer))) return
      const missing = noCommitterSentences(noCommitter.get(taskId) ?? [])
      const elsewhere = noCommitterElsewhere.get(taskId)
      for (const says of missing.length === 0 && elsewhere !== undefined
        ? [elsewhere]
        : missing) {
        const note = `Outer: ${says}`
        if (!(placeNotes.get(taskId) ?? []).includes(note)) noted(taskId, note)
      }
    }

    const commitsOf = (taskId: string) =>
      Effect.gen(function* () {
        const services = servicesByTask.get(taskId)
        const commits =
          services === undefined
            ? Option.none()
            : Context.getOption(services, FolderCommits)
        const holder = yield* queries.getTask(yield* holderTaskIdOf(taskId))
        if (Option.isNone(commits) || Option.isNone(holder)) return []
        const { spaceId } = holder.value.spaceRef
        const { personId } = holder.value.identity
        return yield* Effect.forEach(
          holder.value.folderBindings.bindings.flatMap((binding) =>
            binding.kind === "workspace" &&
            binding.status === "active" &&
            binding.access === "read_write"
              ? [binding]
              : [],
          ),
          (binding) =>
            commits.value
              .forFolder({
                spaceId,
                personId,
                folderId: binding.folderId,
                named: binding.folderName,
              })
              .pipe(
                Effect.map((found) => ({
                  folderId: binding.folderId,
                  folderName: binding.folderName,
                  commits: found,
                })),
              ),
          { concurrency: "unbounded" },
        )
      }).pipe(Effect.orElseSucceed(() => []))

    const missingElsewhereOf = (taskId: string) =>
      Effect.gen(function* () {
        const services = servicesByTask.get(taskId)
        const commits =
          services === undefined
            ? Option.none()
            : Context.getOption(services, FolderCommits)
        const holder = yield* queries.getTask(yield* holderTaskIdOf(taskId))
        if (Option.isNone(commits) || Option.isNone(holder))
          return Option.none<string>()
        return Option.some(
          yield* commits.value.missingElsewhere(holder.value.spaceRef.spaceId),
        )
      }).pipe(Effect.orElseSucceed(() => Option.none<string>()))

    const realPathIn = (session: PlaceSession | RemoteSession, path: string) =>
      askInPlace(session, `commit-settings:${session.slot}:real`, {
        kind: "file.realpath",
        path,
      }).pipe(
        Effect.map((answer) =>
          answer.kind === "file.realpath" && answer.path.length > 0
            ? answer.path
            : path,
        ),
        Effect.orElseSucceed(() => path),
      )

    const layCommitSettings = (
      session: PlaceSession | RemoteSession,
      read: Effect.Success<ReturnType<typeof commitsOf>>,
    ) =>
      Effect.gen(function* () {
        const taskFolder =
          "environment" in session ? settingsFolderOf(session) : session.folder
        const copied = session.copied?.copies
        noCommitter.set(session.taskId, missingCommitters(read))
        const elsewhere =
          read.find(({ commits }) => commits.committer !== null)?.commits
            .committer ?? null
        if (elsewhere === null) {
          const missing = yield* missingElsewhereOf(session.taskId)
          if (Option.isSome(missing))
            noCommitterElsewhere.set(session.taskId, missing.value)
        } else noCommitterElsewhere.delete(session.taskId)
        const copies = yield* Effect.forEach(
          read,
          (folder) =>
            Effect.gen(function* () {
              const { committer, missing } = folder.commits
              const path =
                copied === undefined
                  ? `${taskFolder}/${folder.folderName}`
                  : copied.find((copy) => copy.folderId === folder.folderId)
                      ?.root
              if (
                path === undefined ||
                (committer === null && missing === null)
              )
                return []
              return [
                {
                  paths: [...new Set([path, yield* realPathIn(session, path)])],
                  committer,
                  author: commitsMade(folder.commits)?.author ?? null,
                },
              ]
            }),
          { concurrency: "unbounded" },
        )
        const write = writeInPlace(session, `commit-settings:${session.slot}`)
        yield* Effect.forEach(
          commitSettingsFiles(taskFolder, copies.flat(), elsewhere),
          (file) => write(file.path, new TextEncoder().encode(file.text)),
          { concurrency: "unbounded", discard: true },
        )
        yield* Effect.logInfo("A Task's place knows whose commits it makes.", {
          taskId: session.taskId,
          placeId: session.place.placeId,
          computerId: session.place.computerId,
          folders: read.map(({ folderId, commits }) => ({
            folderId,
            committerFrom: commits.from,
            author: commits.author,
          })),
          elsewhere: elsewhere !== null,
        })
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "Whose commits a Task makes could not be written in its place.",
            {
              taskId: session.taskId,
              placeId: session.place.placeId,
              cause: Cause.pretty(cause),
            },
          ),
        ),
      )

    const commitSettingsWhenReopened = (
      session: PlaceSession | RemoteSession,
    ) =>
      checkingOut.has(session.taskId)
        ? Effect.void
        : commitsOf(session.taskId).pipe(
            Effect.flatMap((read) => layCommitSettings(session, read)),
          )

    const askInPlace = (
      session: PlaceSession | RemoteSession,
      toolCallId: string,
      operation: PlaceOperation,
    ) =>
      "physical" in session
        ? perform(session, operation, {}, toolCallId)
        : forward(session, toolCallId, operation, outerJudge)

    let placeWrites = 0
    const writeInPlace =
      (session: PlaceSession | RemoteSession, key: string) =>
      (path: string, content: Uint8Array, mode?: number) => {
        placeWrites += 1
        const operation: PlaceOperation = {
          kind: "file.write",
          path,
          content: Base64.encode(content),
          ...(mode === undefined ? {} : { mode }),
        }
        const toolCallId = `${key}:${String(placeWrites)}`
        return askInPlace(session, toolCallId, operation).pipe(Effect.asVoid)
      }
    const ownFilesToPlace = (taskId: string) =>
      Effect.gen(function* () {
        if (Option.isNone(hostFiles)) return []
        const files = hostFiles.value
        const held = copyServicesOf(servicesByTask.get(taskId))
        if (held === null) return []
        const holderTaskId = yield* holderTaskIdOf(taskId)
        const ownRoot = yield* held.folders.taskFolder(holderTaskId).pipe(
          Effect.map(
            (taskFolder): string | undefined =>
              `${taskFolder.ownFilesRoot}/${MESSAGE_FILES_DIRECTORY}`,
          ),
          Effect.orElseSucceed(() => undefined),
        )
        const own =
          ownRoot === undefined
            ? []
            : (yield* files
                .readDirectory(ownRoot, { recursive: true })
                .pipe(
                  Effect.orElseSucceed((): ReadonlyArray<string> => []),
                )).map((name) => ({
                root: ownRoot,
                name,
                relative: `${MESSAGE_FILES_DIRECTORY}/${name}`,
                made: true,
              }))
        const taken = new Set(own.map((file) => file.relative))
        const sources = (yield* ownSourceFiles(
          yield* held.folders.taskOwnFileSources({ taskId, holderTaskId }),
        ))
          .map((file) => ({
            root: file.source.slice(0, file.source.lastIndexOf("/")),
            name: file.source.slice(file.source.lastIndexOf("/") + 1),
            relative: `${MESSAGE_FILES_DIRECTORY}/${file.relative}`,
            made: false,
          }))
          .filter((file) => !taken.has(file.relative))
        const read = yield* Effect.forEach(
          [...own, ...sources],
          (file) =>
            Effect.gen(function* () {
              const content = file.made
                ? yield* readTaskCopyBytes({
                    root: file.root,
                    relative: file.name,
                  })
                : yield* files.readFile(`${file.root}/${file.name}`)
              if (content === null) return []
              const info = yield* files.stat(`${file.root}/${file.name}`)
              return [
                {
                  relative: file.relative,
                  content,
                  executable: (info.mode & 0o111) !== 0,
                },
              ]
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "One of this Task's own files or skills could not be read to put in its place.",
                  { taskId, path: file.relative, cause },
                ).pipe(Effect.as([])),
              ),
            ),
          { concurrency: PLACE_OWN_FILE_WRITES },
        )
        return read.flat()
      }).pipe(
        Effect.withSpan("task.place.own_files.prepare", {
          attributes: { taskId },
        }),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "This Task's own files and skills could not be read to put in its place.",
            { taskId, cause },
          ).pipe(Effect.as([])),
        ),
      )
    const ownFilesPut = (
      taskId: string,
      placeId: string,
      folder: string,
      files: ReadonlyArray<OwnFileToPlace>,
    ) =>
      Effect.gen(function* () {
        const slot = taskPlaceSlot(taskId, placeId)
        const session = remotes.get(slot) ?? sessions.get(slot)
        if (session === undefined) return
        if ("physical" in session && session.laidOut) {
          const placeable = files.filter((file) =>
            placeableOwnFile(file.relative),
          )
          const escaped = placeable.map((file) => ({
            file,
            text: printfEscaped(file.content),
          }))
          const inOneScript =
            placeable.length === files.length &&
            escaped.every(
              ({ text }) => text.length <= PLACE_OWN_FILE_IN_ONE_SCRIPT_BYTES,
            ) &&
            escaped.reduce((total, { text }) => total + text.length, 0) <=
              PLACE_OWN_FILES_IN_ONE_SCRIPT_BYTES
          const folders = inOneScript ? ownFileFolders(placeable) : []
          const ran = yield* script(
            session,
            PLACE_OWN_FILES_PUT,
            [
              folder,
              String(folders.length),
              ...folders,
              ...(inOneScript
                ? escaped.flatMap(({ file, text }) => [
                    file.relative,
                    file.executable ? "755" : "644",
                    text,
                  ])
                : []),
            ],
            undefined,
            "/",
          )
          if (ran.exitCode !== 0)
            yield* Effect.logWarning(
              "Some of this Task's own files or skills could not be put in its place.",
              {
                taskId,
                placeId,
                folder,
                stderr: new TextDecoder().decode(ran.stderr),
              },
            )
          if (inOneScript) return
        }
        const write = writeInPlace(session, `checkout-own-files:${taskId}`)
        yield* Effect.forEach(
          files,
          (file) =>
            write(
              `${folder}/${file.relative}`,
              file.content,
              file.executable ? 0o755 : undefined,
            ).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "One of this Task's own files or skills could not be put in its place.",
                  { taskId, placeId, path: file.relative, cause },
                ),
              ),
            ),
          { concurrency: PLACE_OWN_FILE_WRITES, discard: true },
        )
      }).pipe(
        Effect.withSpan("task.place.own_files.write", {
          attributes: { taskId, placeId, files: files.length },
        }),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "This Task's own files and skills could not all be put in its place.",
            { taskId, placeId, cause },
          ),
        ),
      )
    const ownFilesIntoPlaceFolder = (
      taskId: string,
      placeId: string,
      folder: string,
    ) =>
      ownFilesToPlace(taskId).pipe(
        Effect.flatMap((files) => ownFilesPut(taskId, placeId, folder, files)),
      )
    const ownFilesWhenReopened = (
      taskId: string,
      placeId: string,
      folder: string,
    ) =>
      checkingOut.has(taskId)
        ? Effect.void
        : ownFilesIntoPlaceFolder(taskId, placeId, folder).pipe(
            Effect.forkIn(ownerScope),
            Effect.asVoid,
          )
    const foldersItMayChange = (holderTaskId: string) =>
      queries.getTask(holderTaskId).pipe(
        Effect.map((found) => {
          if (Option.isNone(found)) return "some" as const
          const bound = found.value.folderBindings.bindings.filter(
            (binding) =>
              binding.kind === "workspace" && binding.status === "active",
          )
          if (
            !bound.some(
              (binding) =>
                binding.kind === "workspace" && binding.access === "read_write",
            )
          )
            return bound.length === 0
              ? ("none" as const)
              : ("read_only" as const)
          return taskRunsIsolatedOnly(found.value)
            ? ("isolated" as const)
            : ("some" as const)
        }),
        Effect.orElseSucceed(() => "some" as const),
      )
    const wholeFoldersOf = (holderTaskId: string) =>
      queries.getTask(holderTaskId).pipe(
        Effect.map(
          (found): ReadonlyMap<string, ReadonlyArray<string>> =>
            new Map(
              (Option.isNone(found)
                ? []
                : found.value.folderBindings.bindings
              ).flatMap((binding) =>
                binding.kind === "workspace" && binding.status === "active"
                  ? [[binding.folderId, []] as const]
                  : [],
              ),
            ),
        ),
        Effect.orElseSucceed(
          (): ReadonlyMap<string, ReadonlyArray<string>> => new Map(),
        ),
      )
    const sealReadOnlyCopies = (session: PlaceSession) =>
      Effect.gen(function* () {
        const roots = (session.copied?.copies ?? []).flatMap((copy) =>
          copy.access === "read_only" ? [copy.root] : [],
        )
        if (roots.length === 0) return
        const sealed = yield* script(
          session,
          `for root do find "$root" -path "$root/${TASK_OUTER}" -prune -o ! -type l -exec chmod a-w {} + || exit 1; done`,
          roots,
          undefined,
          "/",
        )
        if (sealed.exitCode !== 0)
          yield* Effect.logWarning(
            "A place's read-only copy of a Task's folder could not be made unwritable; nothing written there is taken back.",
            { taskId: session.taskId, placeId: session.place.placeId, roots },
          )
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "A place's read-only copy of a Task's folder could not be made unwritable; nothing written there is taken back.",
            { taskId: session.taskId, placeId: session.place.placeId, cause },
          ),
        ),
      )
    const refreshReadOnlyCopies = (
      session: PlaceSession,
      surface: PlaceCopies,
      services: Context.Context<PlaceCopyServices>,
      holds: ReadonlyMap<string, ReadonlyArray<string>>,
      named: CheckoutFolders,
    ) =>
      Effect.gen(function* () {
        const copied = session.copied
        if (
          copied === null ||
          copied.surface !== surface ||
          !copied.copies.some((copy) => copy.access === "read_only")
        )
          return 0
        const runtime = copyServicesOf(services)?.folders
        if (runtime === undefined) return 0
        const onDisk = yield* taskPlaceDiskCopies({
          taskId: session.taskId,
          place: session.packs.binding,
          checkedOut: "when_asked",
        }).pipe(Effect.provide(services))
        let sent = 0
        const refreshed = yield* Effect.forEach(copied.copies, (copy) =>
          Effect.gen(function* () {
            const fresh = onDisk.find(
              (candidate) =>
                candidate.access === "read_only" &&
                candidate.folderId === copy.folderId,
            )
            if (
              copy.access !== "read_only" ||
              !named.has(copy.folderId) ||
              fresh === undefined ||
              fresh.folder === null
            )
              return copy
            const leftOut = holds.get(copy.folderId) ?? []
            const given = yield* runtime
              .copyIntoPlace({
                taskId: fresh.holderTaskId,
                folderId: fresh.folderId,
                folder: fresh.folder,
                logicalTarget: fresh.logicalTarget,
                ownCopy: false,
              })
              .pipe(
                Effect.flatMap((whole) => withoutFolders(whole, leftOut)),
                Effect.provide(services),
              )
            const entries = given.flatMap((page) => page.entries)
            const opened = yield* surface.open({
              key: copy.key,
              logicalTarget: fresh.logicalTarget,
              entries,
              at: { folder: session.folder, name: fresh.folderName },
            })
            sent += entries.length
            const placed: PlaceCopy = {
              ...copy,
              root: opened.root,
              given,
              leftOut,
            }
            return placed
          }),
        )
        session.copied = { ...copied, copies: refreshed }
        yield* sealReadOnlyCopies(session)
        return sent
      }).pipe(
        Effect.mapError((cause) =>
          unreachable(
            session.place,
            `this Task's read-only folders could not be copied there again: ${reasonOf(cause)}`,
          ),
        ),
      )
    const ownFilesIntoPlace = (
      session: PlaceSession,
      holderTaskId: string,
      services: Context.Context<PlaceCopyServices> | undefined,
    ) =>
      Effect.gen(function* () {
        const held = copyServicesOf(services)
        if (held === null || Option.isNone(hostFiles)) return
        const root = `${(yield* held.folders.taskFolder(holderTaskId)).ownFilesRoot}/${MESSAGE_FILES_DIRECTORY}`
        const made = yield* hostFiles.value
          .readDirectory(root, { recursive: true })
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
        const sent = (yield* held.folders.taskOwnFileSources({
          taskId: session.taskId,
          holderTaskId,
        })).messages.filter((message) => !made.includes(message.name))
        for (const message of sent) {
          const content = yield* hostFiles.value.readFile(message.source)
          yield* perform(
            session,
            {
              kind: "file.write",
              path: `${session.folder}/${MESSAGE_FILES_DIRECTORY}/${message.name}`,
              content: Base64.encode(content),
            },
            {},
            `checkout-own-files:${session.taskId}`,
          )
        }
        for (const name of made) {
          const content = yield* readTaskCopyBytes({ root, relative: name })
          if (content === null) continue
          yield* perform(
            session,
            {
              kind: "file.write",
              path: `${session.folder}/${MESSAGE_FILES_DIRECTORY}/${name}`,
              content: Base64.encode(content),
            },
            {},
            `checkout-own-files:${session.taskId}`,
          )
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "This Task's own files could not all be put in its checkout.",
            { holderTaskId, placeId: session.place.key, cause },
          ),
        ),
      )
    const defaultPlaceOf = (taskId: string) =>
      defaultPlaceAt(taskId).pipe(
        Effect.map((own) =>
          own === undefined ? undefined : placeKey(own.placeId, own.computerId),
        ),
      )
    const checkoutInNow = (input: PlaceCheckout) =>
      Effect.gen(function* () {
        const placeId = input.placeId ?? (yield* defaultPlaceOf(input.taskId))
        if (placeId === undefined)
          return yield* new PlaceFailure({
            code: "refused",
            message:
              "This Task has no default Place available, so nothing was checked out: tools.files.task still reads, writes and merges without a checkout.",
          })
        if (
          Option.isSome(appPlaces) &&
          (yield* appPlaceNamed(input.taskId, placeId))
        )
          return yield* new PlaceFailure({
            code: "refused",
            message: `${placeId} is an app, which holds no files, so nothing was checked out there.`,
          })
        const { place } = yield* resolvePlace(input.taskId, placeId)
        const services = servicesByTask.get(input.taskId)
        const holderTaskId = yield* holderTaskIdOf(input.taskId)
        const plannedHolds = (
          marked: PlaceRef,
        ): Effect.Effect<{
          readonly next: PlaceHolds
          readonly folders: ReadonlyMap<string, ReadonlyArray<string>>
        }> =>
          Effect.gen(function* () {
            const before = yield* placeHoldsAt(
              holderTaskId,
              placeMark(marked),
              services,
            )
            const next = yield* holdsAfter(before ?? new Map(), input.folders)
            const folders =
              next === "all" ? yield* wholeFoldersOf(holderTaskId) : next
            return { next, folders }
          })
        const markHolds = (marked: PlaceRef) =>
          markCheckedOut(holderTaskId, placeMark(marked), services, (before) =>
            holdsAfter(before, input.folders),
          ).pipe(
            Effect.andThen(
              placeHoldsAt(holderTaskId, placeMark(marked), services),
            ),
            Effect.flatMap((holds) =>
              holds === undefined || holds === "all"
                ? wholeFoldersOf(holderTaskId)
                : Effect.succeed(holds),
            ),
          )
        const widenedIn = (session: PlaceCopyHolder) =>
          Effect.gen(function* () {
            const copied = session.copied
            if (copied === null || Option.isNone(copies)) return
            yield* copyChanged(input.taskId)
            const holds = yield* placeHoldsAt(
              holderTaskId,
              placeMark(session.place),
              services,
            )
            if (holds === undefined) return
            session.copied = {
              ...copied,
              copies: copied.copies.map((copy) => {
                const leftOut = leftOutOf(holds, copy.folderId)
                return copy.access === "read_only" || leftOut === null
                  ? copy
                  : { ...copy, leftOut }
              }),
            }
            for (const copy of session.copied.copies)
              if (copy.access === "read_write")
                yield* copies.value.widened({
                  taskId: input.taskId,
                  placeId: session.place.key,
                  folderId: copy.folderId,
                  leftOut: copy.leftOut ?? [],
                })
            yield* pulledInto({ taskId: input.taskId, place: session.place })
          })
        if (place.computerId !== localComputer) {
          if (yield* placeAsleep(place)) {
            const work =
              input.placeId === undefined
                ? yield* workIn(input.taskId, place)
                : undefined
            const kept =
              work !== undefined && holdsThere(work)
                ? ` ${heldSentence(work, place.computer)}. To work elsewhere, name an available Place and check out the files you need there.`
                : ""
            return yield* new PlaceFailure({
              code: "unreachable",
              message: `${placeNotReached(place.name, `${place.computer} is asleep or cannot be reached`)}${kept}`,
              notSent: true,
            })
          }
          const ownFilesRead = yield* Effect.forkChild(
            ownFilesToPlace(input.taskId),
          )
          yield* input.make
          const { next: nextHolds, folders: holds } = yield* plannedHolds(place)
          const before = remotes.get(taskPlaceSlot(input.taskId, place.key))
          const runIn = (remote: RemoteSession) =>
            commandsThere(remote, `checkout:${input.taskId}:${place.key}`)
          const asideBefore =
            before === undefined
              ? []
              : yield* movedAsideOf(before.folder, runIn(before))
          const held =
            before ??
            (yield* openRemote(input.taskId, place, services, nextHolds))
          const opening = [...holds.keys()].filter((folderId) => {
            const copy = held.copied?.copies.find(
              (candidate) => candidate.folderId === folderId,
            )
            return (
              copy === undefined ||
              (copy.access === "read_only" && input.folders.has(folderId))
            )
          })
          const session =
            opening.length === 0
              ? held
              : yield* joinRemote(
                  held,
                  holds,
                  new Set(opening),
                  services,
                  nextHolds,
                )
          if (session.copied === null && holds.size > 0)
            return yield* new PlaceFailure({
              code: "failed",
              message: `This Task's files could not be sent to ${place.name}, so nothing was checked out there.`,
            })
          yield* markHolds(place)
          yield* widenedIn(session)
          const remoteRun = runIn(session)
          if (session.copied !== null && startsInTaskFolder(session)) {
            const made = yield* remoteRun(
              [
                `set -- ${laidOutEntries(session.folder, true).map(quoted).join(" ")}`,
                PLACE_TASK_FOLDER_MADE,
              ].join("\n"),
            )
            if (made.exitCode !== 0)
              yield* Effect.logWarning(
                "A Task's .outer folder could not be made a real folder in its place; its own files may not arrive there.",
                {
                  taskId: input.taskId,
                  placeId: place.placeId,
                  folder: session.folder,
                  stderr: made.stderr,
                },
              )
          }
          const [linkedAt] = yield* Effect.all(
            [
              linkAtDirectory({
                folder: session.folder,
                directory: input.directory,
                name: place.name,
                run: remoteRun,
              }),
              Fiber.join(ownFilesRead).pipe(
                Effect.flatMap((files) =>
                  ownFilesPut(input.taskId, place.key, session.folder, files),
                ),
              ),
            ],
            { concurrency: 2 },
          )
          return {
            kind: "copied_in" as const,
            placeId: place.name,
            folder: session.folder,
            folders: checkedOutFolderPaths(session, prewarmTold),
            linkedAt,
            sent:
              before === undefined && opening.length === 0
                ? sentEntries(session.copied)
                : sentEntries(
                    session.copied === null
                      ? null
                      : {
                          ...session.copied,
                          copies: session.copied.copies.filter((copy) =>
                            opening.includes(copy.folderId),
                          ),
                        },
                  ),
            movedAside: (yield* movedAsideOf(session.folder, remoteRun)).filter(
              (found) => !asideBefore.includes(found),
            ),
          }
        }
        const session = yield* open(input.taskId, place, services)
        yield* session.checkoutReady
        if (sessions.get(session.slot) !== session)
          return yield* notSent(place, "its session closed before checkout")
        const run = commandsIn(session)
        const copiedIn =
          session.copied !== null || session.physical.placeCopies !== undefined
        const mayChange =
          session.onDisk === null
            ? yield* foldersItMayChange(holderTaskId)
            : "some"
        if (
          mayChange === "none" ||
          (mayChange === "read_only" && !copiedIn) ||
          (mayChange === "isolated" && !copiedIn)
        ) {
          if (mayChange === "isolated")
            yield* ownFilesIntoTaskFolder(input.taskId, holderTaskId, services)
          else yield* input.make
          yield* startReadiedServerAgain(session)
          if (copiedIn)
            yield* ownFilesIntoPlaceFolder(
              input.taskId,
              place.key,
              session.folder,
            )
          if (!copiedIn && session.folder !== session.taskFolder)
            yield* ownFilesIntoPlace(session, holderTaskId, services)
          return {
            kind: copiedIn ? ("copied_in" as const) : ("same_disk" as const),
            placeId: place.name,
            folder: session.folder,
            folders: [],
            linkedAt: null,
            sent: 0,
            movedAside: [],
          }
        }
        if (session.onDisk !== null) {
          const movedAside = yield* movedAsideIn(holderTaskId, services)
          const ownFilesPlaced = yield* Effect.forkChild(
            ownFilesIntoTaskFolder(input.taskId, holderTaskId, services),
          )
          yield* input.make
          yield* markHolds(place)
          yield* startReadiedServerAgain(session)
          yield* Fiber.join(ownFilesPlaced)
          const privateFolder = yield* privateFolderOf(holderTaskId, services)
          return {
            kind: "same_disk" as const,
            placeId: place.name,
            folder: session.folder,
            folders: [],
            linkedAt: yield* linkAtDirectory({
              folder: session.folder,
              directory: input.directory,
              name: place.name,
              run,
              recorded:
                privateFolder === undefined
                  ? undefined
                  : linksRecordedIn(privateFolder, CHECKOUT_LINKS_FILE),
            }),
            sent: 0,
            movedAside: yield* movedAside,
          }
        }
        const surface = session.physical.placeCopies
        if (
          session.copied === null &&
          (surface === undefined || services === undefined)
        )
          return yield* new PlaceFailure({
            code: "refused",
            message: `${place.name} cannot hold a copy of this Task's files, so nothing was checked out there.`,
          })
        const ownFilesRead = yield* Effect.forkChild(
          ownFilesToPlace(input.taskId),
        )
        const asideBefore =
          session.copied === null
            ? yield* movedAsideOf(session.folder, run)
            : undefined
        yield* input.make
        const holds = yield* markHolds(place)
        const copiedNow = Effect.gen(function* () {
          if (surface === undefined || services === undefined) return 0
          const copied = session.copied
          const refreshed =
            copied === null
              ? 0
              : yield* refreshReadOnlyCopies(
                  session,
                  surface,
                  services,
                  holds,
                  input.folders,
                )
          yield* widenedIn(session)
          const held = session.copied?.copies ?? []
          const opening = new Map(
            [...holds].filter(
              ([folderId]) => !held.some((copy) => copy.folderId === folderId),
            ),
          )
          if (opening.size === 0) return refreshed
          const opened = yield* openCopies({
            taskId: input.taskId,
            slot: session.slot,
            place,
            folder: session.folder,
            binding: session.packs.binding,
            holds: opening,
            surface,
            services,
          })
          session.copied =
            session.copied === null
              ? opened.held
              : {
                  ...session.copied,
                  copies: [...session.copied.copies, ...opened.copies],
                }
          yield* registerCopies(session, commandsIn(session), opened.copies)
          yield* checkoutRecorded(session)
          yield* sealReadOnlyCopies(session)
          return refreshed + sentEntries(opened.held)
        })
        const ownFilesNow = Fiber.join(ownFilesRead).pipe(
          Effect.flatMap((files) =>
            ownFilesPut(input.taskId, place.key, session.folder, files),
          ),
        )
        const [sent] = yield* Effect.all([copiedNow, ownFilesNow], {
          concurrency: 2,
        })
        return {
          kind: "copied_in" as const,
          placeId: place.name,
          folder: session.folder,
          folders: checkedOutFolderPaths(session, prewarmTold),
          linkedAt: yield* linkAtDirectory({
            folder: session.folder,
            directory: input.directory,
            name: place.name,
            run,
            recorded: linksRecordedOnHost(session),
          }),
          sent,
          movedAside:
            asideBefore === undefined
              ? []
              : (yield* movedAsideOf(session.folder, run)).filter(
                  (found) => !asideBefore.includes(found),
                ),
        }
      })

    const api: TaskPlacesApi = {
      call: (input) =>
        Effect.gen(function* () {
          const checkingOutNow = checkingOut.get(input.taskId)
          if (checkingOutNow !== undefined)
            yield* Deferred.await(checkingOutNow)
          heldServices(input.taskId, input.services)
          const result = yield* call(input)
          if (result.ok) noteNoCommitter(input.taskId, result.answer)
          if (!result.ok && result.code === "unreachable")
            return {
              ...result,
              message: `${result.message}${yield* placesUpSentence(input.taskId, result.message)}`,
            }
          if (
            !result.ok ||
            !(
              result.answer.kind === "run" ||
              (result.answer.kind === "process.output" &&
                result.answer.exit !== null &&
                input.operation.kind === "process.output" &&
                input.operation.waitMs !== undefined)
            )
          )
            return result
          const notes = yield* takeNotes(input.taskId)
          if (notes.length === 0) return result
          if (result.answer.kind === "process.output")
            return {
              ...result,
              answer: {
                ...result.answer,
                notes: `\n${notes.join("\n")}\n`,
              },
            }
          const stderr = result.answer.stderr
          return {
            ...result,
            answer: {
              ...result.answer,
              stderr: `${stderr}${stderr.length === 0 || stderr.endsWith("\n") ? "" : "\n"}${notes.join("\n")}`,
            },
          }
        }),
      handleOf,
      syncsSettled: (taskId) => syncsSettled(taskId),
      showingRunnerRoomWait: (input, ready) =>
        showingWait(
          input.taskId,
          (shown) =>
            showRunnerRoomWait(input.taskId, input.computerName, shown),
          ready,
        ),
      takeNotes,
      takeDetachedTold,
      automaticPlace,
      agentDefault,
      upInsteadOfAsleep: programUpInstead,
      copyChanged,
      checkoutIn,
      checkedOutPlaces,
      busyPlaces,
      holdServices: (taskId, services) =>
        Effect.sync(() => {
          heldServices(taskId, services)
          for (const session of sessions.values())
            if (session.taskId === taskId && session.services === undefined)
              session.services = services
        }),
      prepareProgramCommands: (input) =>
        Effect.gen(function* () {
          if (input.computerId !== localComputer) return false
          const key = taskPlaceSlot(input.taskId, keyOf(input))
          const held = sessions.get(key)
          if (
            !held?.physical.prepareCommands ||
            !held.confined ||
            held.hostedFor !== null ||
            held.place.placeId !== input.placeId ||
            held.place.computerId !== input.computerId ||
            held.physical.confinesCommands !== true
          )
            return false
          const { environment, cwd } = held
          const prepared = yield* held.physical
            .prepareCommands(cwd)
            .pipe(Effect.isSuccess)
          return (
            prepared &&
            sessions.get(key) === held &&
            held.environment === environment &&
            held.cwd === cwd
          )
        }),
      lookupExecutable: (input) =>
        Effect.gen(function* () {
          const key = taskPlaceSlot(input.taskId, keyOf(input))
          const { worker } = input
          if (
            worker &&
            input.computerId === localComputer &&
            !sessions.has(key)
          ) {
            const pending = opening.get(key)
            if (pending) yield* Deferred.await(pending).pipe(Effect.ignore)
          }
          const held = worker
            ? [...sessions.values(), ...hosting].find(
                (session) =>
                  session.spaceId === worker.spaceId &&
                  session.taskId === input.taskId &&
                  session.place.placeId === input.placeId &&
                  session.place.computerId === input.computerId &&
                  session.confined &&
                  session.physical.confinesCommands &&
                  (session.hostedFor === null ||
                    (session.hostedFor === worker.holder &&
                      session.hostedPersonId === worker.personId)),
              )
            : sessions.get(key)
          if (
            !held?.physical.lookupExecutable ||
            held.place.placeId !== input.placeId ||
            held.place.computerId !== input.computerId ||
            held.physical.confinesCommands !== true ||
            (!worker && held.hostedFor !== null) ||
            held.place.computerId !== localComputer
          )
            return "unknown" as const
          const { environment, cwd } = held
          const current = () =>
            (worker
              ? registered(held) || hosting.has(held)
              : sessions.get(key) === held) &&
            held.environment === environment &&
            held.cwd === cwd
          const lookup = held.physical.lookupExecutable({
            discoveryScope: worker?.discoveryScope,
            name: input.name,
            environment,
            cwd,
          })
          const first = yield* lookup
          if (!current()) return "unknown" as const
          if (!worker || first !== "unknown") return first
          yield* Effect.sleep("100 millis")
          if (!current()) return "unknown" as const
          const confirmed = yield* lookup
          return current() ? confirmed : ("unknown" as const)
        }),
      beyondReach: (input) => {
        const session = [...sessions.values()].find(
          (held) =>
            held.taskId === input.taskId &&
            held.place.placeId === input.placeId &&
            held.place.computerId === input.computerId,
        )
        return session === undefined
          ? Effect.succeed(null)
          : beyondReach(session, {
              permission: input.permission,
              patterns: input.patterns.filter((pattern) =>
                pattern.startsWith("/"),
              ),
            })
      },
      admitShown: (input) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((now) => shown.admit({ ...input, now })),
        ),
      forgetShown: (taskId, toolCallId) =>
        Effect.sync(() => shown.forget(taskId, toolCallId)),
      warm: (input) =>
        Effect.sync(() => heldServices(input.taskId, input.services)).pipe(
          Effect.andThen(resolvePlace(input.taskId, input.placeId)),
          Effect.flatMap(({ place }) =>
            place.computerId === localComputer &&
            !(input.existingMachineOnly && place.vms === true)
              ? open(input.taskId, place, input.services)
              : Effect.void,
          ),
          Effect.ignore,
        ),
      takeBackHosted,
      openPort: (input) =>
        Effect.gen(function* () {
          const { asked, session, remote } = yield* resolvePortTarget(
            input.taskId,
            input.placeId,
          )
          if (session !== undefined)
            return yield* openSessionPort(
              session,
              input.port,
              input.web,
              input.refused,
            )
          if (remote !== undefined)
            return yield* openRemotePort(remote, input.port, input.web)
          if (input.refused.includes(input.port))
            return yield* new PlaceFailure({
              code: "refused",
              message: `Port ${String(input.port)} is this computer's Outer Gateway, which a Task's port never serves.`,
            })
          const waiting = waitingPorts.get(input.taskId) ?? new Map()
          waiting.set(portKey(asked?.exact ?? asked?.name, input.port), {
            placeId: asked?.name,
            exact: asked?.exact,
            port: input.port,
            web: input.web,
            refused: input.refused,
          })
          waitingPorts.set(input.taskId, waiting)
          return {
            taskId: input.taskId,
            placeId: asked?.name ?? null,
            port: input.port,
            web: input.web,
            state: "waiting" as const,
            hostPort: null,
            listening: null,
            openedAt: null,
          }
        }),
      closePort: (input) =>
        Effect.gen(function* () {
          const asked = yield* portPlace(input)
          const waiting = waitingPorts.get(input.taskId)
          const matchedWaiting =
            waiting === undefined
              ? []
              : [...waiting.entries()].filter(
                  ([, entry]) =>
                    entry.port === input.port &&
                    (asked === undefined ||
                      (entry.exact === undefined &&
                        entry.placeId === undefined) ||
                      entry.exact === asked.exact ||
                      entry.placeId === asked.name ||
                      entry.placeId === asked.exact),
                )
          const found = [
            ...sessionsOfTask(input.taskId, asked?.exact),
            ...remotesOfTask(input.taskId, asked?.exact),
          ].filter((session) => session.ports.has(input.port))
          const otherWaiting = matchedWaiting.filter(
            ([, entry]) =>
              !found.some((entrySession) =>
                placeMatches(entrySession, entry.exact ?? entry.placeId),
              ),
          )
          if (found.length + otherWaiting.length > 1)
            return yield* new PlaceFailure({
              code: "refused",
              message: `Port ${String(input.port)} is open in ${[
                ...found.map((entry) => entry.place.name),
                ...otherWaiting.map(([, entry]) => entry.placeId ?? "a place"),
              ].join(" and ")}; name the place.`,
            })
          const session = found[0]
          const open = session?.ports.get(input.port)
          if (session === undefined || open === undefined) {
            const firstWaiting = matchedWaiting[0]
            if (waiting !== undefined && firstWaiting !== undefined) {
              const [waitingKey, waited] = firstWaiting
              waiting.delete(waitingKey)
              if (waiting.size === 0) waitingPorts.delete(input.taskId)
              return {
                taskId: input.taskId,
                placeId: waited.placeId ?? asked?.name ?? null,
                port: input.port,
                web: waited.web,
                state: "closed" as const,
                hostPort: null,
                listening: null,
                openedAt: null,
              }
            }
            return yield* new PlaceFailure({
              code: "refused",
              message: `Port ${String(input.port)} is not open for this Task.`,
            })
          }
          if (waiting !== undefined) {
            for (const [waitingKey, entry] of matchedWaiting)
              if (placeMatches(session, entry.exact ?? entry.placeId))
                waiting.delete(waitingKey)
            if (waiting.size === 0) waitingPorts.delete(input.taskId)
          }
          if ("running" in session)
            yield* sendTo(session, {
              kind: "port",
              port: input.port,
              web: open.web,
              open: false,
            }).pipe(Effect.ignore)
          yield* closePortRecord(session, open, "the Task closed it")
          return { ...portState(session, open, null), state: "closed" as const }
        }),
      portsOf: (taskId) =>
        Effect.sync(() => [
          ...[
            ...[...sessions.values(), ...parkedGuests.values()].filter(
              (session) =>
                session.hostedFor === null &&
                (session.taskId === taskId || session.host?.taskId === taskId),
            ),
            ...[...remotes.values()].filter(
              (session) => session.taskId === taskId,
            ),
          ].flatMap((session) =>
            [...session.ports.values()].map((open) =>
              portState(session, open, null),
            ),
          ),
          ...[...(waitingPorts.get(taskId)?.values() ?? [])].map(
            (entry): ServedPortState => ({
              taskId,
              placeId: entry.placeId ?? null,
              port: entry.port,
              web: entry.web,
              state: "waiting",
              hostPort: null,
              listening: null,
              openedAt: null,
            }),
          ),
        ]),
      discoverListeningPort: (input) =>
        Effect.gen(function* () {
          const { session } = yield* resolvePortTarget(
            input.taskId,
            input.placeId,
          )
          if (session === undefined) return null
          const dial = session.physical.connectPort
          const envPort = validHttpPort(
            session.environment[TASK_HTTP_PORT_ENVIRONMENT],
          )
          if (
            envPort !== undefined &&
            !input.refused.includes(envPort) &&
            (yield* portListens(dial, envPort)) === true
          )
            return envPort
          const tracked = [
            ...session.processes.values(),
            ...session.keptJobs.values(),
          ].filter(
            (placed) =>
              !placed.stopped &&
              !placed.toolServer &&
              !scriptProcesses.has(placed.processId) &&
              (placed.exit === null || placed.jobs),
          )
          const roots = new Set<number>(
            tracked
              .map((placed) => placed.process.processGroup)
              .filter(
                (pid): pid is number =>
                  pid !== undefined && Number.isInteger(pid) && pid > 1,
              ),
          )
          if (roots.size === 0) return null
          const rows = yield* readProcessRows.pipe(
            Effect.orElseSucceed((): ReadonlyArray<ProcessRow> => []),
          )
          const pids = new Set<number>(roots)
          for (const root of roots)
            for (const child of descendantsOf(rows, root)) pids.add(child.pid)
          for (const row of rows) if (roots.has(row.pgid)) pids.add(row.pid)
          const candidates = yield* discoveredLocalListeningPorts(pids).pipe(
            Effect.provide(captureServices),
          )
          for (const port of candidates)
            if (
              !input.refused.includes(port) &&
              (dial === undefined || (yield* portListens(dial, port)) === true)
            )
              return port
          return null
        }),
      scratchScope: (input) =>
        Effect.sync(() => {
          const session = hostedSessionOf(input.taskId, input.placeId)
          return session === undefined ? undefined : scratchScopeOf(session)
        }),
      exposePortsWith: (given) =>
        Effect.gen(function* () {
          exposure = given
          for (const session of sessions.values()) {
            const dial = session.physical.connectPort
            if (dial === undefined) continue
            for (const open of session.ports.values())
              yield* exposePort(session, open, dial)
          }
          for (const session of remotes.values()) {
            const dial = yield* remoteDial(session).pipe(Effect.option)
            if (dial._tag === "None") continue
            for (const open of session.ports.values())
              yield* exposePort(session, open, dial.value)
          }
        }),
      dialPeerPortsWith: (dial) =>
        Effect.sync(() => {
          peerPortDial = dial
        }),
      hostedPort: (input) =>
        Effect.gen(function* () {
          const session = hostedSessionOf(input.taskId, input.placeId)
          const open = session?.ports.get(input.port)
          const holder =
            (yield* claimHolderOf(input.taskId)) ?? session?.hostedFor
          if (
            session === undefined ||
            open === undefined ||
            holder !== input.asking
          )
            return {
              kind: "refused" as const,
              message: `Port ${String(input.port)} is not open for this Task in ${input.placeId} here.`,
            }
          const dial = session.physical.connectPort
          if (dial === undefined)
            return {
              kind: "refused" as const,
              message: `${session.place.name} cannot open a port to its inside.`,
            }
          return {
            kind: "open" as const,
            dialed: yield* dial(input.port).pipe(
              Effect.catch((failure) =>
                Effect.succeed({
                  kind: "refused" as const,
                  refusal: "timed_out" as const,
                }).pipe(
                  Effect.tap(() =>
                    Effect.logWarning(
                      "A port of a Task on another computer could not be dialed in its place.",
                      { taskId: input.taskId, message: failure.message },
                    ),
                  ),
                ),
              ),
            ),
            closed: Deferred.await(open.closed),
          }
        }),
      servedPort: (input) =>
        Effect.sync(() => {
          for (const session of [
            ...sessionsOfTask(input.taskId, input.placeId),
            ...remotesOfTask(input.taskId, input.placeId),
          ]) {
            const open = session.ports.get(input.port)
            if (open !== undefined) return portState(session, open, null)
          }
          return null
        }),
      sessions: Effect.sync(() =>
        [...sessions.values()].map((session) => ({
          taskId: session.taskId,
          placeId: session.place.placeId,
          folder: session.cwd,
          startedAt: session.startedAt,
          lastCallAt: session.lastCallAt,
          runningProcesses: [...session.processes.values()].filter(
            (placed) => placed.exit === null && placed.lost === null,
          ).length,
        })),
      ),
      listTools,
      cachedTools,
      openForWork: (taskId, placeId) =>
        resolvePlace(taskId, placeId).pipe(
          Effect.map(({ place }) => heldForWork(taskId, place)),
          Effect.orElseSucceed(() => false),
        ),
      whenOpenedForWork: (taskId, hook) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            openedHooks.set(taskId, hook)
          }),
          () =>
            Effect.sync(() => {
              if (openedHooks.get(taskId) === hook) openedHooks.delete(taskId)
            }),
        ),
      handOver: (input) =>
        Effect.gen(function* () {
          const slot = taskPlaceSlot(input.taskId, keyOf(input.place))
          const common = {
            key: input.key,
            attemptId: input.attemptId,
            command: input.command,
            processId: input.processId,
            earlier: input.earlier,
            from: input.from,
          }
          const remote = remotes.get(slot)
          const process = remote?.running.get(input.processId)
          if (remote && process) {
            if (
              process.toolServer ||
              process.attemptId !== input.attemptId ||
              process.toolCallId !== input.toolCallId ||
              process.command !== input.command
            )
              return undefined
            const reported = yield* sendTo(remote, { kind: "running" }).pipe(
              Effect.timeout(PLACE_RUNNING_ASK_WITHIN),
              Effect.orElseSucceed(() => undefined),
            )
            const started =
              reported?.kind === "running"
                ? reported.processes.find(
                    (r) =>
                      r.processId === input.processId &&
                      r.command === input.command,
                  )
                : undefined
            if (
              !started ||
              remotes.get(slot) !== remote ||
              remote.running.get(input.processId) !== process
            )
              return undefined
            const receipt = placeReceiptId(
              {
                fromComputer: localComputer,
                personId: remote.personId,
                taskId: input.taskId,
                placeId: remote.place.placeId,
              },
              remote.place.computerId,
              {
                toolCallId: input.toolCallId,
                operation: { kind: "process.start" },
              },
              input.attemptId,
            )
            const key =
              "command-adopt:" +
              receipt +
              ":" +
              processStamp(input.processId, started.startedAt)
            const checked = yield* sendTo(remote, {
              kind: "call",
              toolCallId: "follow-" + key,
              operation: { kind: "process.status", processId: key },
            }).pipe(
              Effect.timeout(PLACE_RUNNING_ASK_WITHIN),
              Effect.orElseSucceed(() => undefined),
            )
            if (
              checked?.kind !== "answered" ||
              !checked.result.ok ||
              checked.result.answer.kind !== "process.status" ||
              checked.result.answer.exit !== null ||
              remotes.get(slot) !== remote ||
              remote.running.get(input.processId) !== process
            )
              return undefined
            remote.running.delete(input.processId)
            const held = handedOverRemote.get(input.taskId) ?? []
            held.push({
              ...common,
              key,
              place: remote.place,
              holderSlot: remote.slot,
              process,
            })
            handedOverRemote.set(input.taskId, held)
            return key
          }
          const from = sessions.get(slot)
          const placed = from?.processes.get(input.processId)
          if (
            !from ||
            !placed ||
            placed.toolServer ||
            placed.stopped ||
            placed.exit !== null ||
            placed.lost !== null ||
            placed.attemptId !== input.attemptId ||
            placed.toolCallId !== input.toolCallId ||
            placed.command !== input.command
          )
            return undefined
          from.processes.delete(input.processId)
          placed.promised = false
          const held = handedOver.get(input.taskId) ?? []
          const key =
            input.key + ":" + processStamp(input.processId, placed.startedAt)
          placed.adoptionKey = key
          stoppingCommands.set(key, placed)
          held.push({ ...common, key, place: from.place, placed })
          handedOver.set(input.taskId, held)
          return key
        }),
      confirmCommandStop: (input) =>
        Effect.gen(function* () {
          const { placeId, computerId } = input.place
          if (computerId === localComputer) {
            const local = stoppingCommands.get(input.key)
            if (!local || local.lost !== null) {
              if (Option.isNone(database)) return false
              const stopped = yield* confirmKeptCommandStop(database.value, {
                taskId: input.taskId,
                placeId,
              }).pipe(
                Effect.timeout(PLACE_RUNNING_ASK_WITHIN),
                Effect.orElseSucceed(() => false),
              )
              if (stopped) stoppingCommands.delete(input.key)
              return stopped
            }
            if (
              local.owner.place.placeId !== placeId ||
              (local.owner.taskId !== input.taskId &&
                local.owner.taskId !== input.holderTaskId)
            )
              return false
            return yield* stopAdoptedProcess(local)
          }
          return yield* stopRemoteCommand(input)
        }).pipe(
          Effect.timeout(PLACE_RUNNING_ASK_WITHIN),
          Effect.orElseSucceed(() => false),
        ),
      adoptionPlace: (input) =>
        Effect.sync(
          () =>
            [
              ...(handedOver.get(input.holderTaskId) ?? []),
              ...(handedOverRemote.get(input.holderTaskId) ?? []),
            ].find(
              (entry) =>
                entry.key === input.key &&
                entry.command === input.command &&
                entry.attemptId === input.attemptId,
            )?.place,
        ),
      adopt: (input) =>
        Effect.gen(function* () {
          const matches = (entry: CommandHandOver) =>
            entry.key === input.key && entry.command === input.command
          const remoteHeld = handedOverRemote.get(input.holderTaskId) ?? []
          const remoteIndex = remoteHeld.findIndex(matches)
          const remoteEntry = remoteHeld[remoteIndex]
          if (remoteEntry) {
            const holder = remotes.get(remoteEntry.holderSlot)
            if (
              !holder ||
              !remotes.has(taskPlaceSlot(input.taskId, remoteEntry.place.key))
            )
              return Option.none<PlaceAdopted>()
            remoteHeld.splice(remoteIndex, 1)
            if (remoteHeld.length === 0)
              handedOverRemote.delete(input.holderTaskId)
            if (input.taskId === input.holderTaskId)
              holder.running.set(remoteEntry.processId, remoteEntry.process)
            else {
              const adopted =
                adoptedRemote.get(input.taskId) ??
                new Map<string, AdoptedRemote>()
              adopted.set(remoteEntry.processId, {
                key: remoteEntry.key,
                holder,
              })
              adoptedRemote.set(input.taskId, adopted)
            }
            return Option.some({
              processId: remoteEntry.processId,
              earlier: remoteEntry.earlier,
              from: remoteEntry.from,
            })
          }
          const held = handedOver.get(input.holderTaskId) ?? []
          const index = held.findIndex(matches)
          const entry = held[index]
          if (!entry) return Option.none<PlaceAdopted>()
          const guest = sessions.get(
            taskPlaceSlot(input.taskId, entry.place.key),
          )
          if (!guest) return Option.none<PlaceAdopted>()
          held.splice(index, 1)
          if (held.length === 0) handedOver.delete(input.holderTaskId)
          if (input.taskId === input.holderTaskId) {
            stoppingCommands.delete(input.key)
            entry.placed.adoptionKey = undefined
          }
          entry.placed.owner = guest
          guest.processes.set(entry.processId, entry.placed)
          const reown = entry.placed.process.reown
          if (reown !== undefined && input.taskId !== input.holderTaskId)
            yield* reown({
              taskId: input.taskId,
              placeId: guest.place.placeId,
              toolCallId: "command",
              command: input.command,
            })
          return Option.some({
            processId: entry.processId,
            earlier: entry.earlier,
            from: entry.from,
          })
        }),
      runningOf: (taskId) =>
        Effect.gen(function* () {
          const running: Array<PlaceRunningProcess> = []
          for (const session of [
            ...sessions.values(),
            ...parkedGuests.values(),
          ].filter((session) => session.taskId === taskId))
            running.push(...(yield* runningIn(session)))
          for (const remote of [...remotes.values(), ...closingRemotes].filter(
            (session) => session.taskId === taskId,
          ))
            running.push(...(yield* runningRemote(remote)))
          for (const { server, job } of sharedJobsAway(taskId))
            running.push({
              placeId: server.owner.place.placeId,
              place: server.owner.place.name,
              processId: job.held.job,
              command: job.held.command,
              startedAt: job.held.startedAt,
            })
          return running
        }),
      heldPlaces: (taskId) =>
        Effect.gen(function* () {
          const order = yield* authority
            .launchOrder(taskId)
            .pipe(Effect.orElseSucceed(() => null))
          const defaultId =
            order?.pinned?.placeId ?? order?.entries[0]?.choice.placeId
          const nameOf = yield* namesFor(taskId)
          const held = [...sessions.values(), ...remotes.values()]
            .filter((session) => session.taskId === taskId)
            .toSorted(
              (left, right) =>
                right.lastChangeAt - left.lastChangeAt ||
                Number(right.place.placeId === defaultId) -
                  Number(left.place.placeId === defaultId) ||
                right.lastCallAt - left.lastCallAt,
            )
          const linked = yield* Effect.forEach(held, (session) =>
            temporaryLinkName({
              taskId: session.taskId,
              placeId: session.place.placeId,
            }).pipe(
              Effect.provide(captureServices),
              Effect.orElseSucceed(() => ""),
              Effect.map(
                (temporaryLinkName): HeldTaskPlace => ({
                  place: placeKey(
                    session.place.placeId,
                    session.place.computerId,
                  ),
                  key: session.place.key,
                  name: nameOf(session.place),
                  changedAt: session.lastChangeAt,
                  inTaskFolder: startsInTaskFolder(session),
                  elsewhere: session.place.computerId !== localComputer,
                  folder: session.folder,
                  temporaryLinkName,
                  temporaryTarget:
                    ("temporaryLink" in session
                      ? session.temporaryLink?.target
                      : undefined) ?? `${session.folder}/${TASK_TEMPORARY}`,
                }),
              ),
            ),
          )
          return [
            ...new Map(linked.map((entry) => [entry.place, entry])).values(),
          ]
        }),
      stopTask: (taskId, why, reach) =>
        stoppedOnceCommitted(
          `${taskId}\u0000${why}`,
          Effect.gen(function* () {
            for (const session of [
              ...sessions.values(),
              ...parkedGuests.values(),
            ].filter((session) => session.taskId === taskId)) {
              const running = [...session.processes.values()].filter(
                (placed) => placed.exit === null && !placed.toolServer,
              )
              for (const placed of running) {
                if (placed.adoptionKey && !(yield* stopAdoptedProcess(placed)))
                  continue
                placed.stopped = true
                yield* drop(session, placed)
              }
              const jobs = yield* endKeptJobs(session)
              const serverJobs = yield* endServerJobs(session)
              if (running.length > 0 || jobs > 0 || serverJobs > 0)
                yield* Effect.logInfo("A Task's processes in a place ended.", {
                  taskId,
                  placeId: session.place.placeId,
                  why,
                  processes: running.length,
                  backgroundJobs: jobs,
                  toolServerJobs: serverJobs,
                })
              yield* endTaskInServers(session, why, "stopped")
            }
            const unadopted = handedOver.get(taskId)
            if (unadopted !== undefined) {
              handedOver.delete(taskId)
              for (const entry of unadopted) {
                if (yield* stopAdoptedProcess(entry.placed))
                  yield* Scope.close(entry.placed.scope, Exit.void)
              }
            }
            handedOverRemote.delete(taskId)
            const away = sharedJobsAway(taskId)
            const endedAway = yield* endHeldJobs(away.map(({ job }) => job))
            if (endedAway > 0)
              yield* Effect.logInfo(
                "A Task's jobs in tool servers it shares ended.",
                { taskId, why, toolServerJobs: endedAway },
              )
            for (const server of new Set(away.map((entry) => entry.server)))
              if (server.tasks.delete(taskId)) {
                server.turns.delete(taskId)
                yield* server.client.notify(PLACE_TASK_ENDED_MCP_METHOD, {
                  task: taskId,
                  why,
                })
              }
            const final = yield* taskEnded(taskId)
            if (!final) yield* markStopOwed(taskId, why)
            yield* endHandledPlaces(taskId, why, { final, wake: true })
            if (final) yield* tellTaskEnded(taskId, why)
            if (reach === "everywhere")
              for (const session of [...remotes.values()].filter(
                (session) => session.taskId === taskId,
              ))
                yield* closeRemote(session, why, "ending")
            if (Option.isSome(appPlaces))
              yield* appPlaces.value.closeTask(taskId)
            if (Option.isSome(handleService))
              yield* final
                ? handleService.value.onTaskEnded(taskId, "settled")
                : handleService.value.onTaskStopped(taskId, why)
          }),
        ),
      beforeOperation: (hook) => Ref.set(before, hook),
      tellJobsWith: (notices) => Ref.set(jobNotices, notices),
      keepPromise: (call) =>
        Effect.sync(() => {
          for (const session of sessions.values()) {
            if (session.taskId !== call.taskId) continue
            for (const placed of session.processes.values())
              if (
                placed.toolCallId === call.toolCallId &&
                placed.exit === null &&
                placed.lost === null &&
                !placed.stopped
              ) {
                placed.promised = true
                return true
              }
          }
          return false
        }),
      serveToolServersWith: (resolver) => Ref.set(toolServers, resolver),
      wakeServersWith: (services) => Ref.set(wakeServices, services),
      placeCameBack: (placeId) =>
        reviveHeldIn(api, placeId).pipe(
          Effect.forkIn(ownerScope),
          Effect.asVoid,
        ),
      pluginCommand: (input) =>
        Effect.gen(function* () {
          const instances = (yield* serversOf).filter(
            (server) =>
              server.owner.spaceId === input.spaceId &&
              server.name.endsWith(`\u0000plugin:${input.serverId}`) &&
              server.client.alive(),
          )
          const local = yield* askPluginServers(
            instances.map(commandServerOf),
            input,
          )
          if (local.kind === "stream") return local
          const outputs = [...local.outputs]
          for (const target of yield* remotePluginTargets(input)) {
            const asked = yield* askRemotePluginServers(input, target)
            if (asked.kind === "stream") return asked
            outputs.push(...asked.outputs)
          }
          return { kind: "outputs" as const, outputs }
        }),
      pluginHandles,
      retirePlugin: (input) =>
        Effect.gen(function* () {
          const waking = input.servers.flatMap((server) =>
            server.wake === undefined
              ? []
              : [{ serverId: server.serverId, tool: server.wake }],
          )
          const now = yield* Clock.currentTimeMillis
          if (waking.length > 0)
            yield* Effect.forEach(
              input.wakeAs,
              (as) =>
                Effect.gen(function* () {
                  const described = yield* describe(as.taskId).pipe(
                    Effect.orElseSucceed(
                      (): ReadonlyArray<PlaceDescription> => [],
                    ),
                  )
                  yield* Effect.forEach(
                    described
                      .filter(
                        (place) =>
                          place.refusal === null && place.app === undefined,
                      )
                      .flatMap((place) =>
                        waking.map((woken) => ({ place, woken })),
                      ),
                    ({ place, woken }) =>
                      call({
                        taskId: as.taskId,
                        toolCallId: `plugin-retired:${place.placeId}:${woken.serverId}:${String(now)}`,
                        placeId: place.placeId,
                        person: as.personId,
                        operation: {
                          kind: "mcp.call",
                          server: { serverId: woken.serverId },
                          name: woken.tool,
                          arguments: {},
                        },
                        judge: personJudge,
                      }),
                    { concurrency: "unbounded", discard: true },
                  )
                }),
              { discard: true },
            )
          const instances = (yield* serversOf).filter(
            (server) =>
              (input.spaceId === null ||
                server.owner.spaceId === input.spaceId) &&
              input.servers.some((retired) =>
                server.name.endsWith(`\u0000plugin:${retired.serverId}`),
              ) &&
              server.client.alive(),
          )
          const said = input.reason.replace(/\.$/u, "")
          yield* Effect.forEach(
            instances,
            (server) =>
              Effect.gen(function* () {
                const answered = yield* server.client
                  .request(PLUGIN_RETIRED_MCP_METHOD, { reason: input.reason })
                  .pipe(
                    Effect.timeoutOption(PLUGIN_RETIRED_ANSWERED_WITHIN),
                    Effect.orElseSucceed(() => Option.none<Schema.Json>()),
                  )
                const ended = Option.flatMap(answered, (value) =>
                  Schema.decodeUnknownOption(PluginRetiredAnswerSchema)(value),
                )
                const where = server.owner.place.name
                yield* Effect.logInfo(
                  Option.isSome(ended)
                    ? `${said}: its server in ${where} ended ${String(ended.value.ended)} things it held.`
                    : `${said}: its server in ${where} did not answer within 10 seconds, so what it held may still be running.`,
                  { server: server.key, spaceId: server.owner.spaceId },
                )
                yield* stopServer(server, input.reason)
              }),
            { concurrency: "unbounded", discard: true },
          )
        }),
      toolsWith: (lister) => Ref.set(toolLister, lister),
      toolServersIn: (input) =>
        Ref.get(toolLister).pipe(
          Effect.flatMap((lister) =>
            lister === undefined ? Effect.undefined : lister.space(input),
          ),
        ),
      gatewayTools: (taskId) =>
        Effect.gen(function* () {
          const lister = yield* Ref.get(toolLister)
          if (lister === undefined) return []
          const found = yield* queries.getTask(taskId)
          if (Option.isNone(found)) return []
          return yield* lister.gateway({
            taskId,
            personId: found.value.identity.personId,
            spaceId: found.value.spaceRef.spaceId,
          })
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof Error ? cause : new Error(reasonOf(cause)),
          ),
        ),
      host,
      notice: (input) =>
        Effect.gen(function* () {
          if (input.key.startsWith(PLACE_COPY_NOTE_KEY)) {
            const clash = decodeNotedClash(
              input.key.slice(PLACE_COPY_NOTE_KEY.length),
            )
            const key = Option.isNone(clash)
              ? null
              : `${input.taskId}\u0000${clash.value.placeId}\u0000${clash.value.computerId}`
            const told = key === null ? undefined : closeTold.get(key)
            const paths = Option.isNone(clash) ? [] : clash.value.paths
            const already =
              told !== undefined &&
              paths.length > 0 &&
              paths.every((path) => told.has(path))
            if (key !== null) closeTold.delete(key)
            if (!already) noted(input.taskId, input.text)
            return true
          }
          const told = yield* Ref.get(jobNotices)
          if (told === undefined) return false
          yield* told(input)
          return true
        }),
      declarationOf: (taskId, placeId, options) =>
        options?.refusedToo === true
          ? Effect.gen(function* () {
              const found = yield* placeNamed(taskId, placeId)
              const check = yield* authority.checkTask(
                taskId,
                found.place === undefined
                  ? {
                      placeId: parsePlaceName(placeId).place,
                      source: "chosen",
                    }
                  : {
                      placeId: found.place.placeId,
                      host: { computerId: found.place.computerId },
                      source: "chosen",
                    },
              )
              return check?.declaration ?? null
            }).pipe(Effect.orElseSucceed(() => null))
          : resolvePlace(taskId, placeId).pipe(
              Effect.map((resolved) => resolved.check.declaration ?? null),
              Effect.orElseSucceed(() => null),
            ),
      toolServersOffIn: (taskId, placeId) =>
        resolvePlace(taskId, placeId).pipe(
          Effect.map(
            (resolved): ReadonlyArray<string> =>
              resolved.check.attachment?.toolServersOff ?? [],
          ),
          Effect.orElseSucceed(() => []),
        ),
      webAccessIn: (taskId, placeId) =>
        resolvePlace(taskId, placeId).pipe(
          Effect.map(
            (resolved): boolean | undefined =>
              placeSettingsOf({
                placeId: resolved.place.placeId,
                computerId: resolved.place.computerId,
                check: resolved.check,
              }).webAccess.enabled,
          ),
          Effect.orElseSucceed(() => undefined),
        ),
      describe,
      describeSpace,
      noteHostedTools: (taskId, hosted) =>
        Effect.sync(() => {
          if (hosted === undefined) hostedByTask.delete(taskId)
          else hostedByTask.set(taskId, hosted)
        }),
      appPlace: appPlaceNamed,
      ownPlace: (placeId) => placeKey(placeId, localComputer),
      keyOf: (taskId, named) =>
        placeNamed(taskId, named).pipe(
          Effect.map((found) =>
            found.place === undefined ? named : keyOf(found.place),
          ),
        ),
      nameOf: (taskId, key) =>
        namesFor(taskId).pipe(Effect.map((nameOf) => nameOf(atKey(key)))),
      giveName: (taskId, key) => giveName(taskId, atKey(key)),
      defaultPlace: (taskId) =>
        Effect.gen(function* () {
          const own = yield* defaultPlaceAt(taskId)
          return own === undefined ? undefined : yield* giveName(taskId, own)
        }),
      inUse: (taskId) =>
        defaultPlaceAt(taskId).pipe(
          Effect.map((own) => (own === undefined ? undefined : keyOf(own))),
        ),
      namedVmRefusal,
      spaceVms,
      vms: vmViews,
      vmsOfOtherSpaces: otherSpacesVmViews,
      claim: claimVm,
      release: releaseVm,
      closeTaskSessions: (taskId, why) =>
        Effect.gen(function* () {
          yield* forgetTaskPlaceState(taskId)
          const own = [
            ...sessions.values(),
            ...parkedGuests.values(),
            ...vmHosts.values(),
          ].filter((session) => session.taskId === taskId)
          const hosts = new Set(
            own.flatMap((session) =>
              session.host === null ? [] : [session.host],
            ),
          )
          for (const session of own)
            yield* closeSession(session, why, "stopped", "dropped")
          for (const host of hosts)
            if (host.guests.size === 0)
              yield* closeSession(host, why, "stopped", "dropped")
          for (const session of [...remotes.values()].filter(
            (session) => session.taskId === taskId,
          ))
            yield* closeRemote(session, why, "ending_answered")
        }).pipe(Effect.ignore),
      remoteVmLines,
      spareVmLines: (taskId) => readySpareVmLines(taskId),
    }
    if (Option.isSome(link))
      yield* link.value.reachChanged.pipe(
        Stream.runForEach((computerId) =>
          tasksUnknownOn(computerId).pipe(
            Effect.orElseSucceed((): ReadonlyArray<string> => []),
            Effect.flatMap((taskIds) =>
              Effect.forEach(
                taskIds,
                (taskId) => learnBusyOn(taskId, computerId),
                { discard: true },
              ),
            ),
          ),
        ),
        Effect.forkIn(ownerScope),
      )
    yield* Effect.forkDetach(endEndedHandles)
    yield* wakeHeldServers(api).pipe(Effect.forkIn(ownerScope))
    return TaskPlaces.of(api)
  }),
)

export { TaskPlaces }
