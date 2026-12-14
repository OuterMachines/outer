import {
  shortTemporaryPathOf,
  throughShortTemporary,
} from "#outer/execution-host/short-temporary"
import { liveCopiesOf } from "#outer/folders/copy-on-edit/copies"
import { inLeftOut } from "#outer/folders/copy-on-edit/place-holds"
import { layerStateAt } from "@outermachines/holo/layers"
import { heldLayerOf } from "#outer/task/composition/held-layer"
import {
  readRunnerFilePages,
  type RunnerFilePage,
  writeRunnerFileFrom,
} from "#outer/task/invocation/runtime/place-runner-service"
import {
  RUNNER_FILE_ABSENT,
  RUNNER_FILE_NOT_ORDINARY,
} from "@outer/invocation-runtime-protocol"
import { MESSAGE_FILES_DIRECTORY } from "@outer/gate/contracts/message-send"
import { ARTIFACT_MEDIA_TYPE } from "@outer/gate/contracts/artifact"
import {
  ARTIFACT_SOURCE_BYTES_MAX,
  ArtifactInvalid,
  compileArtifact,
} from "@outer/artifact-runtime/compile"
import { SpaceFolderIdSchema } from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Data, Duration, Effect, Option, Schema, Stream } from "effect"
import { PeerCallMoved } from "#outer/fleet/peer-call-watch"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import {
  MAX_MESSAGE_FILE_BYTES as MAX_TASK_MESSAGE_FILE_BYTES,
  MessageFileStore,
} from "#outer/conversation/message-file-store"
import { mediaTypeOfTracks } from "#outer/conversation/media-tracks"
import { FleetBlobPeerClient } from "#outer/fleet/blob-peer-client"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { taskMessageFiles } from "#outer/conversation/task-message-files"
import { answeredFilesOf } from "#outer/conversation/task-answered-files"
import {
  type MessageFile,
  messageFilePath,
  messageFilesNamedApart,
} from "#outer/conversation/turn-attachments"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import type { MessageFileSource } from "#outer/task/invocation/runtime/own-task-files"
import {
  makeTaskCopyDirectory,
  placeTaskCopyFileFrom,
  readTaskCopyChunk,
  taskCopyEntry,
} from "#outer/folders/task-copy-entry"
import { storedTask } from "#outer/task/composition/task-delivery"
import {
  notInTaskFolder,
  taskFolderNamesOf,
  taskFolderPathOf,
} from "#outer/task/composition/task-folder-file"

export class TaskMessageFilesError extends Data.TaggedError(
  "TaskMessageFilesError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

function filesOfTask(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const task = yield* storedTask(database, taskId)
    return Option.isNone(task)
      ? []
      : messageFilesNamedApart([
          ...(yield* taskMessageFiles({
            conversations: yield* ConversationReader,
            task: task.value,
          })),
          ...(yield* answeredFilesOf(database, taskId)),
        ])
  })
}

export function fetchMissingMessageFiles(taskId: string) {
  return Effect.gen(function* () {
    const blobs = yield* Effect.serviceOption(FleetBlobPeerClient)
    const computers = yield* Effect.serviceOption(LocalComputerIdentity)
    if (Option.isNone(blobs) || Option.isNone(computers)) return
    const store = yield* MessageFileStore
    const local = (yield* computers.value.current()).computerId
    const items = yield* (yield* ConversationReader)
      .taskConversation({ taskId })
      .pipe(Effect.orElseSucceed(() => []))
    for (const item of items) {
      if (item.kind !== "turn" && item.kind !== "message") continue
      const peerComputerId = item.entry.writtenBy.computer.computerId
      if (peerComputerId === local) continue
      const named: ReadonlyArray<MessageFile> =
        item.kind === "turn" ? item.attached : item.files
      const missing = yield* Effect.filter(named, (file) =>
        store.has(file).pipe(Effect.map((held) => !held)),
      )
      if (missing.length === 0) continue
      yield* blobs.value
        .fetchMessageFiles({
          peerComputerId,
          entryId: item.entry.entryId,
          files: missing.map((file) => ({ sha256: file.sha256 })),
        })
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              "A message's files could not be brought from the paired computer that holds them.",
              { taskId, cause: cause.message },
            ),
          ),
        )
    }
  }).pipe(Effect.orElseSucceed(() => undefined))
}

export function placeMessageFilesIn(input: {
  readonly root: string
  readonly files: ReadonlyArray<MessageFile>
}) {
  return Effect.gen(function* () {
    const store = yield* MessageFileStore
    yield* makeTaskCopyDirectory({
      root: input.root,
      relative: MESSAGE_FILES_DIRECTORY,
    })
    for (const file of input.files) {
      const source = yield* store.file(file)
      if (Option.isNone(source)) continue
      yield* placeTaskCopyFileFrom({
        root: input.root,
        relative: messageFilePath(file),
        source: source.value,
        sizeBytes: file.sizeBytes,
      })
    }
  })
}

export function taskMessageFileSources(input: {
  readonly taskId: string
  readonly holderTaskId: string
}) {
  return Effect.gen(function* () {
    const store = yield* MessageFileStore
    const asked =
      input.holderTaskId === input.taskId
        ? [input.taskId]
        : [input.taskId, input.holderTaskId]
    const listed = messageFilesNamedApart(
      (yield* Effect.forEach(asked, filesOfTask)).flat(),
    )
    const missing = yield* Effect.filter(listed, (file) =>
      store.has(file).pipe(Effect.map((held) => !held)),
    )
    if (missing.length > 0)
      yield* Effect.forEach(asked, fetchMissingMessageFiles, {
        discard: true,
      })
    const sources = yield* Effect.forEach(listed, (file) =>
      store.file(file).pipe(
        Effect.map((source) =>
          Option.match(source, {
            onNone: (): ReadonlyArray<MessageFileSource> => [],
            onSome: (held) => [
              { name: file.name, sizeBytes: file.sizeBytes, source: held },
            ],
          }),
        ),
      ),
    )
    return sources.flat()
  }).pipe(
    Effect.withSpan("task.message_files.sources"),
    Effect.orElseSucceed((): ReadonlyArray<MessageFileSource> => []),
  )
}

function taskFoldersOf(taskId: string) {
  return SpaceFolderRepository.pipe(
    Effect.flatMap((repository) => repository.getTaskRecord(taskId)),
    Effect.map((task) => ({
      folders: taskFolderNamesOf(task.folderBindings),
      holder: task.place?.parentWorkspace ?? taskId,
    })),
  )
}

export function copyMessageFilesIntoPlace(input: {
  readonly attemptId: string
  readonly files: ReadonlyArray<{
    readonly file: MessageFile
    readonly path: string
  }>
}) {
  return Effect.gen(function* () {
    const store = yield* MessageFileStore
    for (const { file, path } of input.files) {
      if (!(yield* store.has(file)))
        return yield* Effect.fail(
          new TaskMessageFilesError({
            message: `The bytes of ${file.name} are unavailable; the running Attempt was not steered.`,
          }),
        )
      yield* writeRunnerFileFrom({
        attemptId: input.attemptId,
        path,
        sizeBytes: file.sizeBytes,
        sha256: file.sha256,
        chunks: store.stream(file),
      })
    }
    return yield* Effect.void
  })
}

export type TaskMessageFilesRequirements = Effect.Services<
  ReturnType<typeof taskMessageFileSources>
>

const TASK_FILE_PAGE_BYTES = 1_048_576

function pagedFile<E, R>(input: {
  readonly first: RunnerFilePage
  readonly page: (offset: number) => Effect.Effect<RunnerFilePage, E, R>
}): Stream.Stream<Uint8Array, E | Error, R> {
  const checked = (offset: number, page: RunnerFilePage) =>
    page.sizeBytes !== input.first.sizeBytes ||
    page.revision !== input.first.revision
      ? Effect.fail(
          new Error("The named file changed while its bytes were being sent."),
        )
      : page.bytes.length === 0
        ? Effect.fail(new Error("The place returned an incomplete file."))
        : offset + page.bytes.length > page.sizeBytes
          ? Effect.fail(
              new Error(
                "The place returned more bytes than the named file contains.",
              ),
            )
          : Effect.succeed(page.bytes)
  return Stream.unfold(0, (offset) =>
    offset === 0
      ? Effect.map(
          input.first.sizeBytes === 0
            ? Effect.succeed(input.first.bytes)
            : checked(0, input.first),
          (bytes) =>
            bytes.length === 0 ? undefined : ([bytes, bytes.length] as const),
        )
      : offset === input.first.sizeBytes
        ? Effect.succeed(undefined)
        : input.page(offset).pipe(
            Effect.flatMap((page) => checked(offset, page)),
            Effect.map((bytes) => [bytes, offset + bytes.length] as const),
          ),
  )
}

type FilePages = {
  readonly first: RunnerFilePage
  readonly page: (offset: number) => Effect.Effect<RunnerFilePage, Error>
}

type TaskFileUnfound = {
  readonly unfound: true
  readonly linked: boolean
  readonly place?: string
}

export class TaskFileUnsent extends Data.TaggedError("TaskFileUnsent")<{
  readonly message: string
}> {}

const PLACE_FILE_ANSWER_WITHIN = Duration.seconds(5)
const PLACE_ELSEWHERE_FILE_ANSWER_WITHIN = Duration.seconds(30)

const placeFileAnswerWithin = (held: Pick<HeldPlace, "elsewhere">) =>
  held.elsewhere ? PLACE_ELSEWHERE_FILE_ANSWER_WITHIN : PLACE_FILE_ANSWER_WITHIN

function unlessQuietFor<A, E, R>(
  quiet: Duration.Duration,
  read: Effect.Effect<A, E, R>,
) {
  return Effect.gen(function* () {
    const clock = yield* Clock.Clock
    let movedAt = clock.currentTimeMillisUnsafe()
    const quietSince = Effect.gen(function* () {
      for (;;) {
        const left =
          movedAt + Duration.toMillis(quiet) - clock.currentTimeMillisUnsafe()
        if (left <= 0) return Option.none<A>()
        yield* Effect.sleep(Duration.millis(left))
      }
    })
    return yield* Effect.raceFirst(
      read.pipe(
        Effect.provideService(PeerCallMoved, () => {
          movedAt = clock.currentTimeMillisUnsafe()
        }),
        Effect.map(Option.some),
      ),
      quietSince,
    )
  })
}
const TEMPORARY_FILE_ANSWER_WITHIN = Duration.minutes(1)

function taskCopyPages(input: {
  readonly root: string
  readonly relative: string
}): Effect.Effect<FilePages | null> {
  const page = (offset: number) =>
    readTaskCopyChunk({ ...input, offset, length: TASK_FILE_PAGE_BYTES }).pipe(
      Effect.flatMap((held) =>
        held === null
          ? Effect.fail(
              new Error(
                "The named file changed while its bytes were being sent.",
              ),
            )
          : Effect.succeed(held),
      ),
    )
  return readTaskCopyChunk({
    ...input,
    offset: 0,
    length: TASK_FILE_PAGE_BYTES,
  }).pipe(
    Effect.orElseSucceed(() => null),
    Effect.map((first) => (first === null ? null : { first, page })),
  )
}

function ownFilePages(input: {
  readonly taskId: string
  readonly holderTaskId: string
  readonly path: string
}) {
  return Effect.gen(function* () {
    const runtime = yield* SpaceFolderRuntimeService
    const folder = yield* runtime.taskFolder(input.holderTaskId)
    const own = yield* taskCopyPages({
      root: folder.ownFilesRoot,
      relative: input.path,
    })
    if (own !== null || folder.ownFilesInTaskFolder) return own
    const inside = input.path.slice(MESSAGE_FILES_DIRECTORY.length + 1)
    const sources = yield* runtime.taskOwnFileSources(input)
    const message = sources.messages.find((held) => held.name === inside)
    if (message !== undefined)
      return yield* taskCopyPages(fileIn(message.source))
    const skill = sources.skills.find((held) =>
      inside.startsWith(`${held.at}/`),
    )
    return skill === undefined
      ? null
      : yield* taskCopyPages({
          root: skill.folder,
          relative: inside.slice(skill.at.length + 1),
        })
  }).pipe(Effect.orElseSucceed(() => null))
}

function fileIn(source: string) {
  const slash = source.lastIndexOf("/")
  return { root: source.slice(0, slash), relative: source.slice(slash + 1) }
}

function taskCopyLinked(input: {
  readonly root: string
  readonly relative: string
}) {
  return taskCopyEntry(input).pipe(
    Effect.map((entry) => entry.state === "blocked"),
    Effect.orElseSucceed(() => false),
  )
}

type TaskPlaceFileReadError = Error & {
  readonly reason: "absent" | "linked" | "failed"
}

type HeldPlace = {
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

type PathInPlace = (held: HeldPlace) => string | undefined

type TaskPlaceFiles = {
  readonly held: Effect.Effect<ReadonlyArray<HeldPlace>>
  readonly keyOf: (named: string) => Effect.Effect<string, Error>
  readonly defaultPlace: Effect.Effect<string | undefined>
  readonly read: (input: {
    readonly place: string
    readonly path: string
    readonly offset: number
  }) => Effect.Effect<RunnerFilePage, TaskPlaceFileReadError>
}

type PlaceFirstPage =
  | { readonly kind: "held"; readonly first: RunnerFilePage }
  | { readonly kind: "absent" | "linked" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "silent" }

function placeFirstPage(
  places: TaskPlaceFiles,
  held: Pick<HeldPlace, "place" | "elsewhere">,
  path: string,
  within = placeFileAnswerWithin(held),
) {
  return places.read({ place: held.place, path, offset: 0 }).pipe(
    Effect.map((first): PlaceFirstPage => ({ kind: "held", first })),
    Effect.catch((unread) =>
      Effect.succeed<PlaceFirstPage>(
        unread.reason === "failed"
          ? { kind: "failed", message: unread.message }
          : { kind: unread.reason },
      ),
    ),
    (read) => unlessQuietFor(within, read),
    Effect.map((answered) =>
      Option.getOrElse(answered, (): PlaceFirstPage => ({ kind: "silent" })),
    ),
  )
}

function samePage(left: RunnerFilePage, right: RunnerFilePage) {
  return (
    left.sizeBytes === right.sizeBytes &&
    left.bytes.length === right.bytes.length &&
    left.bytes.every((byte, index) => byte === right.bytes[index])
  )
}

function unreadPhrase(input: {
  readonly name: string
  readonly elsewhere: boolean
  readonly answer: PlaceFirstPage
}) {
  return input.answer.kind === "silent"
    ? `${input.name} did not answer within ${Duration.format(placeFileAnswerWithin(input))}`
    : `${input.name} could not be read (${input.answer.kind === "failed" ? input.answer.message.replace(/\.$/u, "") : "no answer"})`
}

type PlacesRead = {
  readonly pages: FilePages | null
  readonly notice: string | undefined
  readonly linked: boolean
}

function placePages(
  places: TaskPlaceFiles,
  path: string,
  inPlace: PathInPlace,
) {
  return Effect.gen(function* () {
    const held = yield* places.held
    const answers = yield* Effect.forEach(
      held.flatMap((place) => {
        const at = inPlace(place)
        return at === undefined ? [] : [{ ...place, at }]
      }),
      (place) =>
        Effect.map(placeFirstPage(places, place, place.at), (answer) => ({
          ...place,
          answer,
        })),
      { concurrency: "unbounded" },
    )
    const unread = answers.filter(
      (entry) =>
        entry.answer.kind === "failed" || entry.answer.kind === "silent",
    )
    const answered = answers.filter((entry) => !unread.includes(entry))
    const newestAnswered = Math.max(
      0,
      ...answered.map((entry) => entry.changedAt),
    )
    const newer = unread.filter((entry) => entry.changedAt > newestAnswered)
    if (newer.length > 0)
      return yield* new TaskFileUnsent({
        message: `file_unreadable: ${path} was not sent, because this Task changed files in ${newer.map((entry) => entry.name).join(" and ")} after every place that answered, and ${newer.map(unreadPhrase).join("; ")}. Name the place to send it from with the file's place, or try again. Nothing was sent.`,
      })
    const holding = answers.flatMap((entry) =>
      entry.answer.kind === "held"
        ? [{ ...entry, first: entry.answer.first }]
        : [],
    )
    const [newest, ...others] = holding
    const differing =
      newest === undefined
        ? []
        : others
            .filter((other) => !samePage(newest.first, other.first))
            .map((other) => other.name)
    const told = [
      ...(newest === undefined
        ? []
        : [
            differing.length === 0
              ? undefined
              : `${path} was sent from ${newest.name}; ${differing.join(" and ")} ${differing.length === 1 ? "holds" : "hold"} a different ${path}, which was not sent.`,
          ]),
      unread.length === 0
        ? undefined
        : `${unread.map(unreadPhrase).join("; ")}, so ${path} was sent without ${unread.length === 1 ? "its copy" : "their copies"}.`,
    ].filter((text) => text !== undefined)
    return {
      pages:
        newest === undefined
          ? null
          : {
              first: newest.first,
              page: (offset: number) =>
                places.read({ place: newest.place, path: newest.at, offset }),
            },
      notice: told.length === 0 ? undefined : told.join(" "),
      linked: answers.some((entry) => entry.answer.kind === "linked"),
    } satisfies PlacesRead
  })
}

function namedPlacePages(
  places: TaskPlaceFiles,
  named: string,
  path: string,
  inPlace: PathInPlace,
) {
  return Effect.gen(function* () {
    const held = yield* places.held
    const key = yield* places.keyOf(named).pipe(
      Effect.mapError(
        (failure) =>
          new TaskFileUnsent({
            message: `file_unreadable: ${failure.message}`,
          }),
      ),
    )
    const holding = held.find((entry) => entry.key === key)
    if (holding === undefined)
      return yield* new TaskFileUnsent({
        message: `file_unreadable: ${named} is not one of this Task's places; it holds: ${held.length === 0 ? "none" : held.map((entry) => entry.name).join(", ")}. Nothing was sent.`,
      })
    const place = holding.place
    const at = inPlace(holding)
    if (at === undefined)
      return {
        unfound: true,
        linked: false,
        place: holding.name,
      } satisfies TaskFileUnfound
    const answer = yield* placeFirstPage(places, holding, at)
    if (answer.kind === "held")
      return {
        first: answer.first,
        page: (offset: number) => places.read({ place, path: at, offset }),
      } satisfies FilePages
    if (answer.kind === "absent" || answer.kind === "linked")
      return {
        unfound: true,
        linked: answer.kind === "linked",
        place: holding.name,
      } satisfies TaskFileUnfound
    return yield* new TaskFileUnsent({
      message: `file_unreadable: ${unreadPhrase({ name: holding.name, elsewhere: holding.elsewhere, answer })}, so ${path} was not sent. Nothing was sent.`,
    })
  })
}

function withoutPrivate(path: string) {
  return path.startsWith("/private/") ? path.slice("/private".length) : path
}

function insideOf(folderPath: string, path: string) {
  const folder = withoutPrivate(folderPath).replace(/\/+$/u, "")
  const asked = withoutPrivate(path)
  return asked.startsWith(`${folder}/`)
    ? asked.slice(folder.length + 1)
    : undefined
}

function pathInTaskFolder(input: {
  readonly holderTaskId: string
  readonly path: string
  readonly place: string | undefined
  readonly places: TaskPlaceFiles | undefined
}) {
  return Effect.gen(function* () {
    if (!input.path.startsWith("/"))
      return { path: input.path, place: input.place }
    const asked = yield* throughShortTemporary(input.path)
    const open = input.places === undefined ? [] : yield* input.places.held
    const named = open.filter(
      (held) =>
        input.place === undefined ||
        held.name === input.place ||
        held.place === input.place,
    )
    const linked = shortTemporaryPathOf(input.path)
    const linkedHeld =
      linked === undefined
        ? undefined
        : named.find((held) => held.temporaryLinkName === linked.name)
    const throughLink =
      linked === undefined || linkedHeld === undefined
        ? undefined
        : insideOf(
            linkedHeld.folder,
            `${linkedHeld.temporaryTarget}${linked.rest}`,
          )
    if (linkedHeld !== undefined && throughLink !== undefined)
      return { path: throughLink, place: input.place ?? linkedHeld.name }
    const here = yield* (yield* SpaceFolderRuntimeService)
      .taskFolder(input.holderTaskId)
      .pipe(
        Effect.map((held): string | undefined => held.folder),
        Effect.orElseSucceed(() => undefined),
      )
    const inHere = here === undefined ? undefined : insideOf(here, asked)
    if (inHere !== undefined) return { path: inHere, place: input.place }
    for (const held of named) {
      const inside = insideOf(held.folder, asked)
      if (inside !== undefined)
        return { path: inside, place: input.place ?? held.name }
    }
    return undefined
  })
}

function temporaryPages(input: {
  readonly holderTaskId: string
  readonly path: string
  readonly place: string | undefined
  readonly places: TaskPlaceFiles | undefined
}) {
  return Effect.gen(function* () {
    const { path, places } = input
    const place = input.place ?? (yield* places?.defaultPlace ?? Effect.void)
    if (places === undefined || place === undefined) {
      const held = yield* (yield* SpaceFolderRuntimeService).taskFolder(
        input.holderTaskId,
      )
      const pages = yield* taskCopyPages({ root: held.folder, relative: path })
      return (
        pages ?? ({ unfound: true, linked: false } satisfies TaskFileUnfound)
      )
    }
    const answer = yield* placeFirstPage(
      places,
      { place, elsewhere: false },
      path,
      TEMPORARY_FILE_ANSWER_WITHIN,
    )
    if (answer.kind === "held")
      return {
        first: answer.first,
        page: (offset: number) => places.read({ place, path, offset }),
      } satisfies FilePages
    if (answer.kind === "absent" || answer.kind === "linked")
      return {
        unfound: true,
        linked: answer.kind === "linked",
        place,
      } satisfies TaskFileUnfound
    return yield* new TaskFileUnsent({
      message: `file_unreadable: ${answer.kind === "failed" ? `${place} could not be read (${answer.message.replace(/\.$/u, "")})` : `${place} did not answer within ${Duration.format(TEMPORARY_FILE_ANSWER_WITHIN)}`}, so ${path} was not sent. Nothing was sent.`,
    })
  })
}

function runnerPages(input: {
  readonly attemptId: string
  readonly path: string
}) {
  return readRunnerFilePages(input).pipe(
    Effect.map((pages): FilePages | { readonly linked: boolean } => pages),
    Effect.catch((cause) =>
      cause.message === RUNNER_FILE_ABSENT
        ? Effect.succeed({ linked: false })
        : cause.message === RUNNER_FILE_NOT_ORDINARY
          ? Effect.succeed({ linked: true })
          : Effect.fail(
              new TaskFileUnsent({
                message: `file_unreadable: ${input.path} could not be read in this Task's folder: ${cause.message} Nothing was sent.`,
              }),
            ),
    ),
  )
}

function folderFileRoots(input: {
  readonly taskId: string
  readonly holderTaskId: string
  readonly folderId: string
  readonly relative: string
}) {
  return Effect.gen(function* () {
    const runtime = yield* SpaceFolderRuntimeService
    const folderId = Schema.decodeUnknownSync(SpaceFolderIdSchema)(
      input.folderId,
    )
    const live = (yield* liveCopiesOf(input.holderTaskId)).find(
      (copy) => copy.folderId === input.folderId && copy.scope === "task",
    )
    const inCopy =
      live !== undefined && !inLeftOut(live.base.leftOut ?? [], input.relative)
    if (inCopy) return { copy: live.path, held: undefined, origin: undefined }
    const branch = (yield* runtime.heldFiles(input.holderTaskId)).find(
      (held) => held.folderId === input.folderId,
    )
    const state = layerStateAt(
      branch === undefined ? null : heldLayerOf(branch).changed,
      input.relative,
    )
    const held = state.kind === "file" ? branch?.files : undefined
    const origin =
      state.kind === "beneath"
        ? (yield* runtime.originAt(folderId)).path
        : undefined
    return { copy: undefined, held, origin }
  })
}

function taskFilePages(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly path: string
  readonly place?: string | undefined
  readonly placeOwnsCopy: boolean
  readonly places?: TaskPlaceFiles | undefined
}) {
  return Effect.gen(function* () {
    const { folders, holder } = yield* taskFoldersOf(input.taskId).pipe(
      Effect.orElseSucceed(() => ({
        folders: [],
        holder: input.taskId,
      })),
    )
    const names = folders.map((folder) => folder.folderName)
    const asked = yield* pathInTaskFolder({
      holderTaskId: holder,
      path: input.path,
      place: input.place,
      places: input.places,
    })
    const named =
      asked === undefined ? undefined : taskFolderPathOf(asked.path, names)
    if (
      asked === undefined ||
      (named === undefined && (names.length > 0 || input.path.startsWith("/")))
    )
      return yield* new TaskFileUnsent({
        message: `file_unreadable: ${notInTaskFolder(input.path, names)} Nothing was sent.`,
      })
    if (named?.kind === "temporary")
      return {
        found: yield* temporaryPages({
          holderTaskId: holder,
          path: named.path,
          place: asked.place,
          places: input.places,
        }),
        notice: undefined,
      }
    const at = named ?? { kind: "loose" as const, path: asked.path }
    const folder =
      at.kind === "folder"
        ? folders.find((candidate) => candidate.folderName === at.folderName)
        : undefined
    const path =
      at.kind !== "folder"
        ? at.path
        : at.relative === ""
          ? at.folderName
          : `${at.folderName}/${at.relative}`
    const inPrimary =
      at.kind !== "folder"
        ? path
        : folder?.primary === true
          ? at.relative
          : undefined
    const inPlace: PathInPlace = (held) =>
      at.kind === "own" || held.inTaskFolder ? path : inPrimary
    if (asked.place !== undefined) {
      if (input.places === undefined)
        return yield* new TaskFileUnsent({
          message: `file_unreadable: this Task cannot read files from ${asked.place}, so ${path} was not sent. Nothing was sent.`,
        })
      const named = yield* namedPlacePages(
        input.places,
        asked.place,
        path,
        inPlace,
      )
      return { found: named, notice: undefined }
    }
    const placed =
      input.places === undefined
        ? undefined
        : yield* placePages(input.places, path, inPlace)
    const notice = placed?.notice
    if (placed?.pages !== null && placed?.pages !== undefined)
      return { found: placed.pages, notice }
    const unfound = (linked: boolean) => ({
      found: {
        unfound: true,
        linked: linked || placed?.linked === true,
      } satisfies TaskFileUnfound,
      notice,
    })
    const inRunner =
      at.kind === "folder" && input.placeOwnsCopy ? inPrimary : path
    const inEnvironment =
      inRunner === undefined
        ? Effect.succeed({ linked: false })
        : runnerPages({ attemptId: input.attemptId, path: inRunner })
    if (at.kind === "own") {
      const own = yield* ownFilePages({
        taskId: input.taskId,
        holderTaskId: holder,
        path: at.path,
      })
      if (own !== null) return { found: own, notice }
      const fallback = yield* inEnvironment
      return "first" in fallback
        ? { found: fallback, notice }
        : unfound(fallback.linked)
    }
    const kept =
      folder === undefined || at.kind !== "folder"
        ? null
        : yield* folderFileRoots({
            taskId: input.taskId,
            holderTaskId: holder,
            folderId: folder.folderId,
            relative: at.relative,
          })
    if (kept?.copy !== undefined && at.kind === "folder") {
      const fromCopy = yield* taskCopyPages({
        root: kept.copy,
        relative: at.relative,
      })
      if (fromCopy !== null) return { found: fromCopy, notice }
      return unfound(
        yield* taskCopyLinked({ root: kept.copy, relative: at.relative }),
      )
    }
    if (kept?.held !== undefined && at.kind === "folder") {
      const held = yield* taskCopyPages({
        root: kept.held,
        relative: at.relative,
      })
      if (held !== null) return { found: held, notice }
    }
    const fallback = yield* inEnvironment
    if ("first" in fallback) return { found: fallback, notice }
    if (kept?.origin === undefined || at.kind !== "folder")
      return unfound(fallback.linked)
    const fromOrigin = { root: kept.origin, relative: at.relative }
    const pages = yield* taskCopyPages(fromOrigin)
    return pages === null
      ? unfound(fallback.linked || (yield* taskCopyLinked(fromOrigin)))
      : { found: pages, notice }
  })
}

function readTaskFileBytes(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly path: string
  readonly place?: string | undefined
  readonly placeOwnsCopy: boolean
  readonly places?: TaskPlaceFiles | undefined
}) {
  return Effect.gen(function* () {
    const { found } = yield* taskFilePages(input)
    if ("unfound" in found) return Option.none<Uint8Array>()
    if (found.first.sizeBytes > ARTIFACT_SOURCE_BYTES_MAX)
      return yield* new ArtifactInvalid({
        message: `${input.path} is larger than ${ARTIFACT_SOURCE_BYTES_MAX / 1024 / 1024} MiB.`,
      })
    const chunks = yield* Stream.runCollect(pagedFile(found))
    const bytes = new Uint8Array(found.first.sizeBytes)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    return Option.some(bytes)
  })
}

export function stageTaskArtifact(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly folder: string
  readonly slug: string
  readonly place?: string | undefined
  readonly placeOwnsCopy: boolean
  readonly places?: TaskPlaceFiles | undefined
}) {
  return Effect.gen(function* () {
    const compiled = yield* compileArtifact({
      slug: input.slug,
      read: (relative) =>
        readTaskFileBytes({
          ...input,
          path: `${input.folder}/${relative}`,
        }),
    })
    const bytes = new TextEncoder().encode(compiled.document)
    const staged = yield* (yield* MessageFileStore).stageStream({
      mediaType: ARTIFACT_MEDIA_TYPE,
      chunks: Stream.make(bytes),
      sizeBytes: bytes.byteLength,
    })
    return { ...staged, title: compiled.title }
  })
}

export function stageTaskFile(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly path: string
  readonly place?: string | undefined
  readonly mediaType: string
  readonly placeOwnsCopy: boolean
  readonly places?: TaskPlaceFiles | undefined
}) {
  return Effect.gen(function* () {
    const read: {
      readonly found: FilePages | TaskFileUnfound
      readonly notice: string | undefined
    } = yield* taskFilePages(input)
    const { found, notice } = read
    if ("unfound" in found) return found
    if (found.first.sizeBytes > MAX_TASK_MESSAGE_FILE_BYTES) {
      return yield* new TaskFileUnsent({
        message: `File ${input.path} is ${found.first.sizeBytes} bytes, above the ${MAX_TASK_MESSAGE_FILE_BYTES}-byte message file limit.`,
      })
    }
    const { holder } = yield* taskFoldersOf(input.taskId).pipe(
      Effect.orElseSucceed(() => ({ holder: input.taskId })),
    )
    const named = yield* pathInTaskFolder({
      holderTaskId: holder,
      path: input.path,
      place: input.place,
      places: input.places,
    })
    const path = named?.path ?? input.path
    const mediaType = mediaTypeOfTracks({
      mediaType: input.mediaType,
      head: found.first.bytes,
    })
    const staged = yield* (yield* MessageFileStore).stageStream({
      mediaType,
      chunks: pagedFile(found),
      sizeBytes: found.first.sizeBytes,
    })
    return notice === undefined
      ? { ...staged, path, mediaType }
      : { ...staged, path, mediaType, notice }
  })
}
