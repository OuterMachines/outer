import {
  ACCOUNT_AUTHORITY_PATHS,
  ACCOUNT_COPY_DIRECTORY,
  type AccountSettingsFile,
} from "@outer/gate/contracts/account-settings"
import { personRef } from "@outer/gate/contracts/context-identity"
import { SPACE_RULES_PATH } from "@outer/gate/contracts/space-rules"
import { SpaceFolderSpaceIdSchema } from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Data, Effect, FileSystem, Option, Schema } from "effect"
import { outerAccountDataRevisions } from "#outer/database/account-data-revision-schema"
import { AccountAuthority } from "#outer/users/account-authority"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import {
  type HeldTaskCopyEntry,
  readTaskCopyText,
  removeAccountCopyDirectory,
  removeStrayTaskCopyEntries,
  removeTaskCopyEntry,
  taskCopyEntry,
  writeTaskCopyText,
} from "#outer/folders/task-copy-entry"
import { spaceOwnerOf, spaceStanders } from "#outer/spaces/space-standing"
import { readTaskSpaceId } from "#outer/roots/root-space"
import {
  accountEditOnto,
  accountTextsAgree,
} from "#outer/users/account-edit-onto"
import { accountFiles } from "#outer/users/account-files"
import {
  AccountSettingsError,
  accountStoredRevision,
} from "#outer/users/account-settings"
import {
  accountFolderFiles,
  accountSettingsChange,
} from "#outer/users/account-settings-view"
import { findRequestTask } from "#outer/task/core/request-review"
import { TaskCommandService } from "#outer/task/commands/service"
import type { AccountEditNotAskedFact } from "#outer/task/projections/messages"
import { TaskQueryService } from "#outer/task/queries/service"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

export class AccountTaskCopyError extends Data.TaggedError(
  "AccountTaskCopyError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

function copyFailed(message: string) {
  return (cause: unknown) =>
    cause instanceof AccountTaskCopyError
      ? cause
      : new AccountTaskCopyError({ message, cause })
}

const ACCOUNT_COPY_PATHS: ReadonlyArray<string> = [
  SPACE_RULES_PATH,
  ...accountFiles.map((file) => file.path),
  ...ACCOUNT_AUTHORITY_PATHS,
]

function accountCopyPerson(input: {
  readonly taskId: string
  readonly folderId: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const space = yield* readTaskSpaceId({ taskId: input.taskId })
    if (space === undefined) return null
    const author = yield* (yield* TaskQueryService).getTaskAuthor(input.taskId)
    if (author === null) return null
    const owner = yield* spaceOwnerOf(database, space.spaceId)
    if (
      owner === undefined ||
      owner.kind !== "context_identity" ||
      owner.id !== author.contextIdentityId
    )
      return null
    const standers = yield* spaceStanders(database, space.spaceId)
    if (
      standers.some(
        (stander) => stander.contextIdentityId !== author.contextIdentityId,
      )
    )
      return null
    const folderPath = yield* (yield* SpaceFolderRepository).spaceFolder(
      Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(space.spaceId),
    )
    if (folderPath === null || folderPath.folderId !== input.folderId)
      return null
    return { personId: author.contextIdentityId }
  })
}

function headFiles(person: { readonly personId: string }) {
  return accountFolderFiles(person).pipe(
    Effect.map((folderPath) =>
      Option.some<ReadonlyArray<AccountSettingsFile>>(folderPath.files),
    ),
    Effect.catchIf(
      (cause) =>
        cause instanceof AccountSettingsError &&
        (cause.code === "not_found" || cause.code === "not_authorized"),
      () => Effect.succeed(Option.none<ReadonlyArray<AccountSettingsFile>>()),
    ),
  )
}

function putText(root: string, file: string, text: string | null) {
  return text === null
    ? removeTaskCopyEntry({ root, relative: file }).pipe(Effect.asVoid)
    : writeTaskCopyText({ root, relative: file, text })
}

const inCopy = (file: string) => `${ACCOUNT_COPY_DIRECTORY}/${file}`

function writeFromHead(input: {
  readonly copy: string
  readonly base: string
  readonly file: string
  readonly head: string | null
}) {
  return Effect.gen(function* () {
    yield* putText(input.base, input.file, input.head)
    yield* putText(input.copy, inCopy(input.file), input.head)
  })
}

function removeAccountCopy(input: {
  readonly copy: string | null
  readonly base: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    if (!(yield* fileSystem.exists(input.base))) return
    if (input.copy !== null) yield* removeAccountCopyDirectory(input.copy)
    yield* fileSystem.remove(input.base, { recursive: true, force: true })
  })
}

function inTheWayReason(entry: HeldTaskCopyEntry) {
  if (entry.state === "blocked" && entry.by === "link")
    return "It is a link, and a link is never read or written through, so nothing behind it was read as an account file and the link was removed from the Task's folder copy."
  if (entry.state === "directory")
    return "It was replaced by a directory, which is never read as an account file."
  return "It is not a directory, so no account file could be read under it, and it was removed from the Task's folder copy."
}

function accountDataRevision() {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const held = yield* db
      .select({ revision: outerAccountDataRevisions.revision })
      .from(outerAccountDataRevisions)
      .get()
    return held?.revision ?? 0
  })
}

export function accountCopyRevision(input: {
  readonly taskId: string
  readonly folderId: string
  readonly started: string
}) {
  return Effect.gen(function* () {
    const person = yield* accountCopyPerson(input)
    if (person === null) return null
    const owner = personRef(person.personId)
    const stored = yield* accountStoredRevision(owner).pipe(
      Effect.map(Option.some),
      Effect.catchIf(
        (cause) =>
          cause instanceof AccountSettingsError &&
          (cause.code === "not_found" || cause.code === "not_authorized"),
        () => Effect.succeed(Option.none<string>()),
      ),
    )
    if (Option.isNone(stored)) return null
    const data = yield* accountDataRevision()
    const reachable = yield* (yield* AccountAuthority).reachableComputerIds({
      personId: person.personId,
      owner,
    })
    const digest = yield* (yield* Crypto.Crypto).digest(
      "SHA-256",
      new TextEncoder().encode(
        JSON.stringify({
          stored: stored.value,
          data,
          reachable,
          started: input.started,
        }),
      ),
    )
    return {
      personId: person.personId,
      revision: Hex.encode(digest),
    }
  }).pipe(
    Effect.mapError(
      copyFailed("The revision of the person's account files was not read."),
    ),
  )
}

export function writeAccountCopy(input: {
  readonly taskId: string
  readonly folderId: string
  readonly copy: string | null
  readonly base: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const person = yield* accountCopyPerson(input)
    const head =
      person === null
        ? Option.none<ReadonlyArray<AccountSettingsFile>>()
        : yield* headFiles(person)
    if (Option.isNone(head)) return yield* removeAccountCopy(input)
    const headText = (file: string) =>
      head.value.find((candidate) => candidate.path === file)?.content ?? null
    const copyRoot = input.copy
    if (copyRoot === null)
      return yield* Effect.forEach(
        ACCOUNT_COPY_PATHS,
        (file) => putText(input.base, file, headText(file)),
        { discard: true },
      )
    const written = yield* fileSystem.exists(input.base)
    const held = yield* taskCopyEntry({
      root: copyRoot,
      relative: ACCOUNT_COPY_DIRECTORY,
    })
    if (held.state === "blocked" || held.state === "file")
      return yield* Effect.void
    if (!written && held.state === "directory") return yield* Effect.void
    yield* fileSystem.makeDirectory(input.base, { recursive: true })
    yield* Effect.forEach(
      ACCOUNT_COPY_PATHS,
      (file) =>
        Effect.gen(function* () {
          const base = yield* readTaskCopyText({
            root: input.base,
            relative: file,
          })
          const copy = yield* readTaskCopyText({
            root: copyRoot,
            relative: inCopy(file),
          })
          if (copy.inTheWay !== null || copy.text !== base.text) return
          yield* writeFromHead({
            copy: copyRoot,
            base: input.base,
            file,
            head: headText(file),
          })
        }),
      { discard: true },
    )
    return yield* Effect.void
  }).pipe(
    Effect.mapError(
      copyFailed(
        "The Task's copy of its person's account files was not written.",
      ),
    ),
  )
}

function tellNotAsked(input: {
  readonly taskId: string
  readonly notAsked: ReadonlyArray<AccountEditNotAskedFact>
}) {
  return Effect.gen(function* () {
    if (input.notAsked.length === 0) return
    const recordedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* (yield* TaskCommandService).recordLandingNotes({
      taskId: input.taskId,
      notes: input.notAsked.map((fact) => ({
        kind: "account_edit_not_asked" as const,
        ...fact,
        recordedAt,
      })),
    })
  })
}

export function askAccountCopyChanges(taskId: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const folders = yield* SpaceFolderRepository
    const runtime = yield* SpaceFolderRuntimeService
    const space = yield* readTaskSpaceId({ taskId })
    if (space === undefined) return false
    const folderPath = yield* folders.spaceFolder(
      Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(space.spaceId),
    )
    if (folderPath === null) return false
    const base = yield* runtime.taskAccountBase({
      taskId,
      folderId: folderPath.folderId,
    })
    if (!(yield* fileSystem.exists(base))) return false
    const copy = yield* runtime.taskAccountCopy({
      taskId,
      folderId: folderPath.folderId,
    })
    if (copy === null) return false
    const person = yield* accountCopyPerson({
      taskId,
      folderId: folderPath.folderId,
    })
    if (person === null) {
      yield* removeAccountCopy({ copy, base })
      return false
    }
    let head: Option.Option<ReadonlyArray<AccountSettingsFile>> | undefined
    const headRead = Effect.gen(function* () {
      if (head === undefined) head = yield* headFiles(person)
      if (Option.isSome(head)) return head.value
      yield* removeAccountCopy({ copy, base })
      return null
    })
    const task = yield* folders.getTaskRecord(taskId)
    const held = yield* taskCopyEntry({
      root: copy,
      relative: ACCOUNT_COPY_DIRECTORY,
    })
    if (held.state === "blocked" || held.state === "file") {
      if ((yield* headRead) === null) return false
      yield* removeAccountCopy({ copy, base })
      yield* tellNotAsked({
        taskId,
        notAsked: [{ path: held.path, reason: inTheWayReason(held) }],
      })
      return false
    }
    const requestIds: Array<string> = []
    const notAsked: Array<AccountEditNotAskedFact> = []
    if (held.state === "directory")
      for (const stray of yield* removeStrayTaskCopyEntries({
        root: copy,
        under: ACCOUNT_COPY_DIRECTORY,
        files: ACCOUNT_COPY_PATHS,
      }))
        notAsked.push({
          path: inCopy(stray.path),
          stray: true,
          reason:
            "It is not one of the account's files, so it is never asked of the person and never lands with the folder; it was removed from the Task's folder copy.",
        })
    for (const file of ACCOUNT_COPY_PATHS) {
      const before = yield* readTaskCopyText({ root: base, relative: file })
      const after = yield* readTaskCopyText({
        root: copy,
        relative: inCopy(file),
      })
      if (after.inTheWay === null && after.text === before.text) continue
      const files = yield* headRead
      if (files === null) return false
      const current =
        files.find((candidate) => candidate.path === file)?.content ?? null
      const proposed =
        after.inTheWay === null
          ? accountEditOnto({
              path: file,
              base: before.text,
              edited: after.text,
              head: current,
            })
          : current
      if (after.inTheWay !== null)
        notAsked.push({
          path: after.inTheWay.path,
          reason: inTheWayReason(after.inTheWay),
        })
      if (!accountTextsAgree(proposed, current)) {
        const asking = task.attempts.at(-1)
        if (asking === undefined)
          return yield* new AccountTaskCopyError({
            message:
              "Only an Attempt asks for an account change; this Task changed its account files without one.",
          })
        const asked = yield* accountSettingsChange({
          personId: person.personId,
          author: {
            kind: "attempt",
            attemptId: asking.execution.attemptRef.attemptId,
            taskId,
          },
          files: [{ path: file, content: proposed }],
        }).pipe(
          Effect.map((result) => ({
            requestIds: result.requestIds,
            refused: result.refused.map((refusal) => refusal.message),
            restTaken: result.applied || result.requestIds.length > 0,
          })),
          Effect.catchIf(
            (cause) =>
              cause instanceof AccountSettingsError &&
              (cause.code === "invalid" ||
                cause.code === "not_authorized" ||
                cause.code === "base_changed"),
            (cause) =>
              Effect.succeed<{
                readonly requestIds: ReadonlyArray<string>
                readonly refused: ReadonlyArray<string>
                readonly restTaken: boolean
              }>({
                requestIds: [],
                refused: [cause.message],
                restTaken: false,
              }),
          ),
        )
        requestIds.push(...asked.requestIds)
        notAsked.push(
          ...asked.refused.map((reason) => ({
            path: inCopy(file),
            reason,
            ...(asked.restTaken ? { restTaken: true } : {}),
          })),
        )
      }
      yield* writeFromHead({ copy, base, file, head: current })
    }
    if (notAsked.length > 0 && (yield* headRead) === null) return false
    yield* tellNotAsked({ taskId, notAsked })
    const requests = yield* Effect.forEach(requestIds, (requestId) =>
      findRequestTask({ rootId: task.rootRef.taskId, requestId }),
    )
    return requests.some(
      (request) =>
        Option.isSome(request) &&
        request.value.settlement?.lifecycle !== "terminal",
    )
  }).pipe(
    Effect.mapError(
      copyFailed(
        "The Task's edits to its copy of its person's account files could not be asked of them.",
      ),
    ),
  )
}

export type AccountTaskCopyRequirements =
  | Effect.Services<ReturnType<typeof accountCopyRevision>>
  | Effect.Services<ReturnType<typeof writeAccountCopy>>
  | Effect.Services<ReturnType<typeof askAccountCopyChanges>>
