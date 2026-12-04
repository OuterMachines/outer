import { CONTRACT_EVERY_ITEM } from "@outer/gate/contracts/contract-rule"
import {
  carryFolderOf,
  readJson,
  writeAtomically,
} from "#outer/fleet/carry-files"
import { folderNamesOf, keepLeftBehind } from "#outer/fleet/carry-left-behind"
import {
  branchesToCarry,
  branchVersionsArrive,
  forgetCarriedCopies,
  keepCarriedCopies,
  storeAddress,
  type TaskBranchToCarry,
} from "#outer/fleet/task-branch-carry"
import {
  peerWireAsksUnderstanding,
  peerWireUnitsHeld,
  PEER_MUST_UNDERSTAND,
  peerWireNotUnderstood,
  type PeerMustUnderstand,
} from "@outer/gate/contracts/peer-wire"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  HARNESS_SESSION_MAX_BYTES,
  HARNESS_SESSION_MAX_FILES,
  HARNESS_SESSION_MAX_VALUES,
  HARNESS_SESSION_PEER_PATH,
  HARNESS_SESSION_PEER_SCHEMA_VERSION,
  HARNESS_SESSION_PIECE_BYTES,
  type HarnessSessionFile,
  type HarnessSessionOffer,
  type HarnessSessionPeerAction,
  type HarnessSessionPeerReply,
  HarnessSessionHeldSchema,
  HarnessSessionOfferSchema,
  HarnessSessionPeerRequestSchema,
  type HarnessSessionPeerRequest,
  type TaskCopyCarried,
  type TaskValueCarried,
} from "@outer/gate/contracts/harness-session-peer"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { FolderContentService } from "@outer/services/folder-content"
import { and, eq, isNull } from "drizzle-orm"
import {
  Clock,
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
  Result,
  Schema,
} from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { platform } from "#outer/fleet/harness-carry-platform"
import {
  attemptInHarnessSession,
  type HarnessSessionHeld,
} from "#outer/execution-core/harness-context"
import { attemptsOfTask } from "#outer/execution-core/rows"
import { executionAttempts } from "#outer/execution-core/schema"
import { makeStoredValues } from "#outer/execution-core/stored-values"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  askComputer,
  ComputerPeerRequestError,
  pairedComputerOf,
} from "#outer/fleet/computer-peer-request"
import { peerHeard, peerProtocolInUse } from "#outer/fleet/peer-protocol"
import { liveCopiesOf } from "#outer/folders/copy-on-edit/copies"
import * as Crypto from "@outer/utils/crypto"
import * as Base64 from "effect/encoding/Base64"

const LEFT_OUT = new Set([
  "tmp",
  "copy-requests",
  "command-environment",
  "skills",
  "hosts",
])
const CARRY_WITHIN = Duration.seconds(30)
const ASK_WITHIN = Duration.seconds(20)

const WhereSchema = Schema.fromJsonString(
  Schema.Struct({
    executorId: Schema.String,
    processorDir: Schema.String,
  }),
)
const HeldSchema = Schema.fromJsonString(
  Schema.Struct({
    executorId: Schema.String,
    attempts: Schema.Array(Schema.String),
    excluded: Schema.Array(Schema.String),
  }),
)
const CarriedSchema = Schema.fromJsonString(
  Schema.Struct({
    session: HarnessSessionHeldSchema,
    fromComputerId: Schema.String,
  }),
)
const BROUGHT_FROM_FILE = "copies-brought-from.json"
const BroughtFromSchema = Schema.fromJsonString(
  Schema.Struct({
    from: Schema.Array(
      Schema.Struct({
        computerId: Schema.String,
        attempts: Schema.Array(
          Schema.Struct({
            attemptId: Schema.String,
            carried: Schema.Array(Schema.String),
          }),
        ),
        heldBack: Schema.Array(Schema.String),
      }),
    ),
  }),
)

export function copiesBroughtFrom(taskId: string) {
  return platform(
    Effect.gen(function* () {
      const path = yield* Path.Path
      const brought = yield* readJson(
        path.join(yield* carryFolderOf(taskId), BROUGHT_FROM_FILE),
        BroughtFromSchema,
      )
      return Option.match(brought, {
        onNone: () => [],
        onSome: (value) => value.from,
      })
    }),
  ).pipe(Effect.orElseSucceed(() => []))
}

const CarriedCheckoutsSchema = Schema.fromJsonString(
  Schema.Struct({
    checkouts: Schema.Array(Schema.String),
    fromComputerId: Schema.String,
  }),
)
const OfferFileSchema = Schema.fromJsonString(HarnessSessionOfferSchema)

type OfferToSend = {
  -readonly [Key in keyof HarnessSessionOffer]: HarnessSessionOffer[Key]
}

const known = new Map<string, string>()

export function recordHarnessSessionFolder(input: {
  readonly taskId: string
  readonly executorId: string
  readonly processorDir: string
}) {
  const text = JSON.stringify({
    executorId: input.executorId,
    processorDir: input.processorDir,
  })
  if (known.get(input.taskId) === text) return Effect.void
  return platform(
    Effect.gen(function* () {
      const path = yield* Path.Path
      yield* writeAtomically(
        path.join(yield* carryFolderOf(input.taskId), "where.json"),
        text,
      )
      known.set(input.taskId, text)
    }),
  )
}

const heldIn = (folderPath: string, executorId: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const held = yield* readJson(path.join(folderPath, "held.json"), HeldSchema)
    return Option.isSome(held) && held.value.executorId === executorId
      ? ({
          attempts: new Set(held.value.attempts),
          excluded: new Set(held.value.excluded),
        } satisfies HarnessSessionHeld)
      : undefined
  })

const attemptsHeld = (input: {
  readonly taskId: string
  readonly executorId: string
  readonly computerId: string
  readonly session: HarnessSessionHeld | undefined
}) =>
  attemptsOfTask(input.taskId).pipe(
    Effect.map((attempts) =>
      attempts.flatMap((attempt) =>
        attemptInHarnessSession({
          attempt,
          executorId: input.executorId,
          computerId: input.computerId,
          session: input.session,
        })
          ? [attempt.attemptId]
          : [],
      ),
    ),
  )

const insideFolder = (relative: string) =>
  relative.length > 0 &&
  !relative.startsWith("/") &&
  relative.split("/").every((part) => part !== ".." && part !== "")

const sessionsText = (relative: string) => relative.startsWith("sessions/")

export function adoptCarriedHarnessSession(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly executorId: string
  readonly processorDir: string
  readonly computerId: string
}) {
  return platform(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const folderPath = yield* carryFolderOf(input.taskId)
      const carriedFile = path.join(folderPath, "carried.json")
      const carried = yield* readJson(carriedFile, CarriedSchema)
      const held = yield* heldIn(folderPath, input.executorId)
      if (Option.isNone(carried)) return held
      const offer = carried.value.session
      const drop = fileSystem.remove(carriedFile, { force: true }).pipe(
        Effect.andThen(
          fileSystem.remove(path.join(folderPath, "blobs"), {
            recursive: true,
            force: true,
          }),
        ),
      )
      if (offer.executorId !== input.executorId) {
        yield* drop
        return held
      }
      const attempts = yield* attemptsOfTask(input.taskId)
      const order = new Map(
        attempts.map((attempt, index) => [attempt.attemptId, index]),
      )
      const newest = (ids: ReadonlyArray<string>) =>
        Math.max(-1, ...ids.map((id) => order.get(id) ?? -1))
      const local = (yield* attemptsHeld({
        taskId: input.taskId,
        executorId: input.executorId,
        computerId: input.computerId,
        session: held,
      })).filter((attemptId) => attemptId !== input.attemptId)
      if (newest(offer.attempts) < newest(local)) {
        yield* drop
        yield* Effect.logInfo(
          "A harness session handed to this computer is older than the one it holds for the Task, so it keeps its own.",
          { taskId: input.taskId, executorId: input.executorId },
        )
        return held
      }
      for (const file of offer.files) {
        if (!insideFolder(file.path)) continue
        const target = path.join(input.processorDir, file.path)
        const bytes = yield* fileSystem.readFile(
          path.join(folderPath, "blobs", file.contentDigest),
        )
        yield* fileSystem.makeDirectory(path.dirname(target), {
          recursive: true,
        })
        if (sessionsText(file.path)) {
          const text = new TextDecoder().decode(bytes)
          yield* fileSystem.writeFileString(
            target,
            text.replaceAll(offer.folder, input.processorDir),
          )
        } else yield* fileSystem.writeFile(target, bytes)
      }
      const carriedAttempts = new Set(offer.attempts)
      const adopted: HarnessSessionHeld = {
        attempts: carriedAttempts,
        excluded: new Set(
          attempts.flatMap((attempt) =>
            attempt.executorId === input.executorId &&
            attempt.computerId === input.computerId &&
            attempt.attemptId !== input.attemptId &&
            !carriedAttempts.has(attempt.attemptId)
              ? [attempt.attemptId]
              : [],
          ),
        ),
      }
      yield* writeAtomically(
        path.join(folderPath, "held.json"),
        JSON.stringify({
          executorId: input.executorId,
          attempts: [...adopted.attempts],
          excluded: [...adopted.excluded],
        }),
      )
      yield* drop
      yield* Effect.logInfo(
        "This computer took up the harness session another computer handed it with the Task, so the Task's next turn continues the same conversation.",
        {
          taskId: input.taskId,
          executorId: input.executorId,
          from: carried.value.fromComputerId,
          attempts: offer.attempts.length,
          files: offer.files.length,
        },
      )
      return adopted
    }),
  )
}

const filesOf = (root: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const found: Array<HarnessSessionFile & { readonly full: string }> = []
    let total = 0
    const folderPaths: Array<{
      readonly folder: string
      readonly relative: string
    }> = [{ folder: root, relative: "" }]
    for (
      let next = folderPaths.pop();
      next !== undefined;
      next = folderPaths.pop()
    ) {
      for (const name of (yield* fileSystem.readDirectory(
        next.folder,
      )).toSorted()) {
        if (next.relative === "" && LEFT_OUT.has(name)) continue
        if (name.endsWith("-tmp")) continue
        const full = path.join(next.folder, name)
        if (Option.isSome(yield* fileSystem.readLink(full).pipe(Effect.option)))
          continue
        const inside = next.relative === "" ? name : `${next.relative}/${name}`
        const info = yield* fileSystem.stat(full)
        if (info.type === "Directory") {
          folderPaths.push({ folder: full, relative: inside })
          continue
        }
        if (info.type !== "File") continue
        const size = Number(info.size)
        total += size
        if (
          total > HARNESS_SESSION_MAX_BYTES ||
          found.length >= HARNESS_SESSION_MAX_FILES
        )
          return Option.none<typeof found>()
        found.push({
          path: inside,
          full,
          byteLength: size,
          contentDigest: yield* sha256Hex([yield* fileSystem.readFile(full)]),
        })
      }
    }
    return Option.some(found)
  })

const CARRY_CHECKED_AT = ["action", "offer", "copies", "*", "leftOut"]

const carryUnchecked = (agreed: number): PeerMustUnderstand => ({
  id: "carry-unchecked",
  message: "harness-session.request",
  peerProtocol: agreed + 1,
  at: [],
  what: "this Task's hand-over, which this computer could not check against it",
  withheld: "unit",
})

export function carryNotUnderstood(input: {
  readonly taskId: string
  readonly computerId: string
  readonly successorId: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const agreed = peerProtocolInUse(database, input.successorId)
    if (!peerWireAsksUnderstanding("harness-session.request", agreed))
      return Option.none<PeerMustUnderstand>()
    const unseen = PEER_MUST_UNDERSTAND.find(
      (entry) =>
        entry.message === "harness-session.request" &&
        entry.withheld === "unit" &&
        agreed < entry.peerProtocol &&
        entry.at.join("/") !== CARRY_CHECKED_AT.join("/"),
    )
    if (unseen !== undefined) return Option.some(unseen)
    const copies = (yield* liveCopiesOf(input.taskId)).filter(
      (copy) => copy.scope === "task" && copy.computerId === input.computerId,
    )
    return Option.fromUndefinedOr(
      peerWireNotUnderstood("harness-session.request", agreed, {
        action: {
          kind: "offer",
          offer: {
            copies: copies.map((copy) =>
              (copy.base.leftOut ?? []).length === 0
                ? {}
                : { leftOut: copy.base.leftOut },
            ),
          },
        },
      }),
    )
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "This computer could not check whether a computer would understand this idle Task's hand-over, so the Task stays here for now instead of moving there.",
        { taskId: input.taskId, computer: input.successorId, cause },
      ).pipe(
        Effect.andThen(SqliteGatewayDatabase),
        Effect.map((database) =>
          Option.some(
            carryUnchecked(peerProtocolInUse(database, input.successorId)),
          ),
        ),
      ),
    ),
  )
}

export const carryNotUnderstoodReason = (input: {
  readonly computer: string
  readonly rule: PeerMustUnderstand
}) =>
  `${input.computer} runs an Outer that would not understand ${input.rule.what}, so this idle Task stays on this computer for now instead of moving there; update Outer there.`

const sessionToCarry = (input: {
  readonly taskId: string
  readonly computerId: string
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const fileSystem = yield* FileSystem.FileSystem
    const folderPath = yield* carryFolderOf(input.taskId)
    const where = yield* readJson(
      path.join(folderPath, "where.json"),
      WhereSchema,
    )
    if (
      Option.isNone(where) ||
      !(yield* fileSystem.exists(where.value.processorDir))
    )
      return { kind: "none" as const }
    const executorId = where.value.executorId
    const attempts = yield* attemptsHeld({
      taskId: input.taskId,
      executorId,
      computerId: input.computerId,
      session: yield* heldIn(folderPath, executorId),
    })
    if (attempts.length === 0) return { kind: "none" as const }
    const files = yield* filesOf(where.value.processorDir)
    if (Option.isNone(files)) return { kind: "too_large" as const }
    return {
      kind: "held" as const,
      executorId,
      attempts,
      folder: where.value.processorDir,
      files: files.value,
    }
  })

const valuesToCarry = (taskId: string) =>
  Effect.gen(function* () {
    const rows = yield* makeStoredValues(yield* SqliteGatewayDatabase).rows(
      taskId,
    )
    const encoder = new TextEncoder()
    const values = yield* Effect.forEach(rows, (row) =>
      Effect.gen(function* () {
        const bytes = encoder.encode(row.valueJson)
        return {
          key: row.key,
          attemptId: row.attemptId,
          storedAt: row.storedAt,
          contentDigest: yield* sha256Hex([bytes]),
          byteLength: bytes.byteLength,
          bytes,
        }
      }),
    )
    const total = values.reduce((sum, value) => sum + value.byteLength, 0)
    return values.length > HARNESS_SESSION_MAX_VALUES ||
      total > HARNESS_SESSION_MAX_BYTES
      ? Option.none<typeof values>()
      : Option.some(values)
  })

export function carryHarnessSession(input: {
  readonly taskId: string
  readonly personId: string
  readonly successorId: string
  readonly computer: string
  readonly computerId: string
  readonly checkouts: ReadonlyArray<string>
  readonly withheld?: (note: string) => Effect.Effect<void>
}) {
  return platform(
    Effect.gen(function* () {
      const database = yield* SqliteGatewayDatabase
      if (!peerHeard(database, input.successorId)) return "not_heard" as const
      const fileSystem = yield* FileSystem.FileSystem
      const agreed = peerProtocolInUse(database, input.successorId)
      const branches = yield* branchesToCarry({ taskId: input.taskId })
      const ready = branches.carried
      const heldCopies = peerWireUnitsHeld(
        "harness-session.request",
        agreed,
        ["action", "offer", "copies", CONTRACT_EVERY_ITEM],
        ready.map((branch) => branch.offered),
      )
      const heldFolderIds = [
        ...heldCopies.flatMap((held) => {
          const folderId = ready[held.index]?.offered.folderId
          return folderId === undefined ? [] : [folderId]
        }),
        ...branches.staying.map((staying) => staying.folderId),
      ]
      const heldNames = yield* folderNamesOf(heldFolderIds)
      for (const held of heldCopies) {
        const folderId = ready[held.index]?.offered.folderId ?? ""
        yield* (input.withheld ?? (() => Effect.void))(
          `${input.computer} runs an Outer that would not understand ${held.rule.what}, so the Task's copy of ${heldNames.get(folderId) ?? folderId} stays on this computer with its edits; the rest of the Task goes there; update Outer there.`,
        )
      }
      for (const staying of branches.staying) {
        yield* Effect.logWarning(
          "A Task's copy of a Folder could not be sealed for the computer taking its seat, so it stays here.",
          {
            taskId: input.taskId,
            folderId: staying.folderId,
            why: staying.why,
          },
        )
        yield* (input.withheld ?? (() => Effect.void))(
          `The Task's copy of ${heldNames.get(staying.folderId) ?? staying.folderId} stays on this computer with its edits, because it could not be sealed: ${staying.why}. The rest of the Task goes to ${input.computer}.`,
        )
      }
      const copies: ReadonlyArray<TaskBranchToCarry> = ready.filter(
        (_, index) => !heldCopies.some((held) => held.index === index),
      )
      const offeredSession = yield* sessionToCarry(input)
      const heldSession =
        offeredSession.kind === "held" &&
        peerWireUnitsHeld(
          "harness-session.request",
          agreed,
          ["action", "offer", "session"],
          [
            {
              executorId: offeredSession.executorId,
              attempts: offeredSession.attempts,
              folder: offeredSession.folder,
              files: offeredSession.files.map(
                ({ full: _full, ...file }) => file,
              ),
            },
          ],
        ).length > 0
      if (heldSession)
        yield* (input.withheld ?? (() => Effect.void))(
          `${input.computer} runs an Outer that would not understand the Task's harness session, so the session stays on this computer and the Task continues there from Outer's record of its conversation; update Outer there.`,
        )
      const session = heldSession ? ({ kind: "none" } as const) : offeredSession
      const heldCheckouts =
        input.checkouts.length > 0 &&
        peerWireUnitsHeld(
          "harness-session.request",
          agreed,
          ["action", "offer", "checkouts"],
          [input.checkouts],
        ).length > 0
      if (heldCheckouts)
        yield* (input.withheld ?? (() => Effect.void))(
          `${input.computer} runs an Outer that would not understand the Task's place checkouts, so they stay on this computer and the Task checks its places out again there; update Outer there.`,
        )
      else if (heldFolderIds.length > 0 && input.checkouts.length > 0)
        yield* (input.withheld ?? (() => Effect.void))(
          `The Task's place checkouts stay on this computer too, since a place checked out there would be given the folder without the edits that stay here; the Task checks its places out again there.`,
        )
      const checkouts =
        heldCheckouts || heldFolderIds.length > 0 ? [] : input.checkouts
      const storedValues = yield* valuesToCarry(input.taskId)
      if (Option.isNone(storedValues))
        yield* (input.withheld ?? (() => Effect.void))(
          `The Task's stored values stay on this computer, since they are more than a hand-over carries; its programs run on ${input.computer} without them.`,
        )
      const values = Option.getOrElse(storedValues, () => [])
      if (
        session.kind !== "held" &&
        values.length === 0 &&
        copies.length === 0 &&
        checkouts.length === 0 &&
        heldFolderIds.length === 0
      )
        return session.kind
      const carryId = yield* (yield* Crypto.Crypto).randomUUIDv4
      const send = (action: HarnessSessionPeerAction) =>
        Effect.gen(function* () {
          const request: HarnessSessionPeerRequest = {
            schemaVersion: HARNESS_SESSION_PEER_SCHEMA_VERSION,
            person: personRef(input.personId),
            taskId: input.taskId,
            action,
          }
          return yield* askComputer({
            person: personRef(input.personId),
            computerId: input.successorId,
            computerName: input.computer,
            path: HARNESS_SESSION_PEER_PATH,
            body: JSON.stringify(
              yield* Schema.encodeEffect(HarnessSessionPeerRequestSchema)(
                request,
              ),
            ),
            request: "harness-session.request",
            reply: "harness-session.reply",
            timeout: ASK_WITHIN,
          })
        })
      const offer: OfferToSend = {
        copies: copies.map((branch) => branch.offered),
      }
      if (session.kind === "held")
        offer.session = {
          executorId: session.executorId,
          attempts: session.attempts,
          folder: session.folder,
          files: session.files.map(({ full: _full, ...file }) => file),
        }
      if (checkouts.length > 0) offer.checkouts = checkouts
      if (values.length > 0)
        offer.values = values.map(({ bytes: _bytes, ...value }) => value)
      if (heldFolderIds.length > 0)
        offer.heldBack = heldFolderIds.map(
          (folderId) => heldNames.get(folderId) ?? folderId,
        )
      const offered = yield* send({ kind: "offer", carryId, offer })
      if (offered.kind !== "need") return "refused" as const
      const needed = new Set(offered.contentDigests)
      const sources = [
        ...(session.kind === "held"
          ? session.files.map((file) => ({
              contentDigest: file.contentDigest,
              bytes: fileSystem.readFile(file.full),
            }))
          : []),
        ...values.map((value) => ({
          contentDigest: value.contentDigest,
          bytes: Effect.succeed(value.bytes),
        })),
        ...copies.flatMap((branch) =>
          branch.sources.flatMap((entry) =>
            entry.kind === "file" ? [entry] : [],
          ),
        ),
      ]
      let bytes = 0
      for (const file of sources) {
        if (!needed.has(file.contentDigest)) continue
        needed.delete(file.contentDigest)
        const content = yield* file.bytes
        for (
          let offset = 0;
          offset < content.byteLength || offset === 0;
          offset += HARNESS_SESSION_PIECE_BYTES
        ) {
          const stored = yield* send({
            kind: "piece",
            carryId,
            contentDigest: file.contentDigest,
            offset,
            data: Base64.encode(
              content.subarray(offset, offset + HARNESS_SESSION_PIECE_BYTES),
            ),
          })
          if (stored.kind !== "stored") return "refused" as const
          if (content.byteLength === 0) break
        }
        bytes += content.byteLength
      }
      const kept = yield* send({ kind: "commit", carryId })
      if (kept.kind !== "kept") return "refused" as const
      yield* forgetCarriedCopies(input.taskId)
      yield* Effect.logInfo(
        "This computer handed a Task's harness session and its branches to the computer taking its seat.",
        {
          taskId: input.taskId,
          executorId: session.kind === "held" ? session.executorId : null,
          computer: input.successorId,
          attempts: session.kind === "held" ? session.attempts.length : 0,
          files: session.kind === "held" ? session.files.length : 0,
          values: values.length,
          copies: copies.map(({ offered }) => ({
            folderId: offered.folderId,
            entries: offered.entries.length,
            branch: offered.branch,
          })),
          sentBytes: bytes,
        },
      )
      return "carried" as const
    }),
  ).pipe(
    Effect.timeout(CARRY_WITHIN),
    Effect.catchIf(
      (failure) =>
        failure instanceof ComputerPeerRequestError &&
        (failure.fieldsUnknown === true || failure.notUnderstood === true),
      (failure) =>
        Effect.logInfo(
          "The computer taking a Task's seat refused its harness session by name, since it does not know a field in it; the Task goes there without its session, its copies or its place checkouts and continues from Outer's record of its conversation, and its own edits stay in its copy on this computer.",
          { taskId: input.taskId, computer: input.successorId, failure },
        ).pipe(Effect.as({ fieldsUnknown: failure.message })),
    ),
    Effect.catchIf(
      (failure) =>
        failure instanceof ComputerPeerRequestError &&
        failure.callUnknown === true,
      (failure) =>
        Effect.logInfo(
          "The computer taking a Task's seat runs an Outer that does not know this step of a harness session's hand-over, so the Task continues there from Outer's record of its conversation and the files that computer holds.",
          { taskId: input.taskId, computer: input.successorId, failure },
        ).pipe(Effect.as("call_unknown" as const)),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "A Task's harness session and copies could not be handed to the computer taking its seat; the Task continues there from Outer's record of its conversation and the files that computer holds.",
        { taskId: input.taskId, computer: input.successorId, cause },
      ).pipe(Effect.as("failed" as const)),
    ),
  )
}

const refused = (reason: string): HarnessSessionPeerReply => ({
  kind: "refused",
  reason,
})

const takenHere = (copy: TaskCopyCarried) => copy.branch !== undefined

const copyFilesOf = (copies: ReadonlyArray<TaskCopyCarried>) =>
  copies
    .filter(takenHere)
    .flatMap((copy) =>
      copy.entries.flatMap((entry) => (entry.kind === "file" ? [entry] : [])),
    )

const takeUpValues = (input: {
  readonly taskId: string
  readonly values: ReadonlyArray<TaskValueCarried>
  readonly blobs: string
  readonly keep: ReadonlySet<string>
}) =>
  Effect.gen(function* () {
    if (input.values.length === 0) return
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const decoder = new TextDecoder()
    const rows = yield* Effect.forEach(input.values, (value) =>
      fileSystem.readFile(path.join(input.blobs, value.contentDigest)).pipe(
        Effect.map((bytes) => ({
          key: value.key,
          attemptId: value.attemptId,
          storedAt: value.storedAt,
          valueJson: decoder.decode(bytes),
        })),
      ),
    )
    yield* makeStoredValues(yield* SqliteGatewayDatabase).takeUp({
      taskId: input.taskId,
      rows,
    })
    for (const value of input.values)
      if (!input.keep.has(value.contentDigest))
        yield* fileSystem.remove(path.join(input.blobs, value.contentDigest), {
          force: true,
        })
  })

export function answerHarnessSessionFromPeer(input: {
  readonly personId: string
  readonly fromComputer: string
  readonly request: HarnessSessionPeerRequest
}) {
  return platform(
    Effect.gen(function* () {
      const database = yield* SqliteGatewayDatabase
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const content = yield* Effect.serviceOption(FolderContentService)
      const { request } = input
      if (request.person.contextIdentityId !== input.personId)
        return refused("A harness session is taken only from its own person.")
      const task = yield* database.db
        .select({ personId: taskRows.personId })
        .from(taskRows)
        .where(eq(taskRows.taskId, request.taskId))
        .get()
      if (task === undefined || task.personId !== input.personId)
        return refused("This computer holds no such Task of this person.")
      const live = yield* database.db
        .select({ computerId: executionAttempts.computerId })
        .from(executionAttempts)
        .where(
          and(
            eq(executionAttempts.taskId, request.taskId),
            isNull(executionAttempts.outcome),
          ),
        )
        .get()
      const folderPath = yield* carryFolderOf(request.taskId)
      const blobs = path.join(folderPath, "blobs")
      const offers = path.join(folderPath, "offers")
      const action = request.action
      const offerFile = path.join(
        offers,
        `${yield* sha256Hex([action.carryId])}.json`,
      )
      const inStore = (contentDigest: string) =>
        Option.isNone(content)
          ? Effect.succeed(false)
          : content.value
              .has(storeAddress(contentDigest))
              .pipe(Effect.orElseSucceed(() => false))
      if (action.kind === "offer") {
        if (live !== undefined && live.computerId !== input.fromComputer)
          return refused(
            "This Task is running on a computer other than the one handing its session over.",
          )
        const offered = action.offer
        if (
          !(offered.session?.files ?? []).every((file) =>
            insideFolder(file.path),
          ) ||
          !offered.copies.every((copy) =>
            copy.entries.every((entry) => insideFolder(entry.path)),
          )
        )
          return refused("A file of the session lies outside its folder.")
        if (offered.copies.length > 0 && Option.isNone(content))
          return refused(
            "This computer keeps no Folder content, so it cannot take the Task's copies.",
          )
        yield* fileSystem.makeDirectory(blobs, { recursive: true })
        yield* writeAtomically(offerFile, JSON.stringify(offered))
        const held = new Set(yield* fileSystem.readDirectory(blobs))
        const needed = new Set(
          (offered.session?.files ?? [])
            .map((file) => file.contentDigest)
            .filter((digest) => !held.has(digest)),
        )
        for (const value of offered.values ?? [])
          if (!held.has(value.contentDigest)) needed.add(value.contentDigest)
        for (const file of copyFilesOf(offered.copies))
          if (
            !held.has(file.contentDigest) &&
            !needed.has(file.contentDigest) &&
            !(yield* inStore(file.contentDigest))
          )
            needed.add(file.contentDigest)
        return {
          kind: "need",
          contentDigests: [...needed],
        } satisfies HarnessSessionPeerReply
      }
      const offer = yield* readJson(offerFile, OfferFileSchema)
      if (Option.isNone(offer))
        return refused("This computer was offered no such harness session.")
      const everyFile = [
        ...(offer.value.session?.files ?? []),
        ...(offer.value.values ?? []),
        ...copyFilesOf(offer.value.copies),
      ]
      if (action.kind === "piece") {
        const file = everyFile.find(
          (entry) => entry.contentDigest === action.contentDigest,
        )
        if (file === undefined)
          return refused("That piece belongs to no file of the offer.")
        const piece = Base64.decode(action.data)
        if (Result.isFailure(piece)) return refused("The piece is not base64.")
        const partial = path.join(blobs, `${action.contentDigest}.part`)
        if (action.offset === 0)
          yield* fileSystem.writeFile(partial, piece.success)
        else {
          const sofar = yield* fileSystem.stat(partial)
          if (Number(sofar.size) !== action.offset)
            return refused("A piece of the session arrived out of order.")
          yield* fileSystem.writeFile(partial, piece.success, { flag: "a" })
        }
        if (action.offset + piece.success.byteLength >= file.byteLength) {
          const whole = yield* fileSystem.readFile(partial)
          if ((yield* sha256Hex([whole])) !== action.contentDigest)
            return refused("A file of the session arrived changed.")
          yield* fileSystem.rename(
            partial,
            path.join(blobs, action.contentDigest),
          )
        }
        return { kind: "stored" } satisfies HarnessSessionPeerReply
      }
      const held = new Set(yield* fileSystem.readDirectory(blobs))
      if (
        !(offer.value.session?.files ?? []).every((file) =>
          held.has(file.contentDigest),
        )
      )
        return refused("Some files of the session did not arrive.")
      for (const file of copyFilesOf(offer.value.copies)) {
        if (yield* inStore(file.contentDigest)) continue
        if (!held.has(file.contentDigest) || Option.isNone(content))
          return refused("Some files of the Task's copies did not arrive.")
        const stored = yield* content.value.importFile(
          path.join(blobs, file.contentDigest),
        )
        if (stored.contentDigest !== storeAddress(file.contentDigest))
          return refused("A file of the Task's copies arrived changed.")
      }
      const values = offer.value.values ?? []
      if (!values.every((value) => held.has(value.contentDigest)))
        return refused("Some of the Task's stored values did not arrive.")
      yield* takeUpValues({
        taskId: request.taskId,
        values,
        blobs,
        keep: new Set(
          [
            ...(offer.value.session?.files ?? []),
            ...copyFilesOf(offer.value.copies),
          ].map((file) => file.contentDigest),
        ),
      })
      const session = offer.value.session
      if (session !== undefined)
        yield* writeAtomically(
          path.join(folderPath, "carried.json"),
          JSON.stringify({ session, fromComputerId: input.fromComputer }),
        )
      const from = yield* pairedComputerOf({
        personId: input.personId,
        computerId: input.fromComputer,
      })
      const branches = offer.value.copies.filter(takenHere)
      const arrived = yield* branchVersionsArrive({
        copies: branches,
        pairId: Option.match(from, {
          onNone: () => null,
          onSome: (pair) => pair.pairId,
        }),
      })
      const unread = offer.value.copies
        .filter((copy) => !takenHere(copy))
        .map((copy) => copy.folderId)
      const unreadNames = yield* folderNamesOf(unread)
      const leftBehind = [
        ...(offer.value.heldBack ?? []),
        ...unread.map((folderId) => unreadNames.get(folderId) ?? folderId),
      ]
      if (unread.length > 0)
        yield* Effect.logWarning(
          "A computer handed over a Task's copy in a form this computer does not take up, so what the Task wrote in it stays on that computer.",
          {
            taskId: request.taskId,
            from: input.fromComputer,
            folderIds: unread,
          },
        )
      yield* keepCarriedCopies(request.taskId, {
        copies: branches,
        fromComputerId: input.fromComputer,
        leftBehind,
        session: session === undefined,
      })
      yield* keepLeftBehind({
        taskId: request.taskId,
        fromComputer: Option.match(from, {
          onNone: () => "the computer it ran on before",
          onSome: (pair) => pair.peer.displayName,
        }),
        folders: leftBehind,
        session: session === undefined,
      })
      yield* Effect.gen(function* () {
        const ranThere = (yield* attemptsOfTask(request.taskId)).flatMap(
          (attempt) =>
            attempt.computerId === input.fromComputer
              ? [attempt.attemptId]
              : [],
        )
        const broughtFile = path.join(folderPath, BROUGHT_FROM_FILE)
        const earlier = Option.match(
          yield* readJson(broughtFile, BroughtFromSchema),
          { onNone: () => [], onSome: (value) => value.from },
        )
        const before = earlier.find(
          (entry) => entry.computerId === input.fromComputer,
        )
        const covered = new Set(
          (before?.attempts ?? []).map((attempt) => attempt.attemptId),
        )
        const carried = [...arrived]
        yield* writeAtomically(
          broughtFile,
          JSON.stringify({
            from: [
              ...earlier.filter(
                (entry) => entry.computerId !== input.fromComputer,
              ),
              {
                computerId: input.fromComputer,
                attempts: [
                  ...(before?.attempts ?? []),
                  ...[...new Set([...(session?.attempts ?? []), ...ranThere])]
                    .filter((attemptId) => !covered.has(attemptId))
                    .map((attemptId) => ({ attemptId, carried })),
                ],
                heldBack: [
                  ...new Set([...(before?.heldBack ?? []), ...leftBehind]),
                ],
              },
            ],
          }),
        )
      }).pipe(Effect.ignore)
      const checkouts = offer.value.checkouts ?? []
      if (checkouts.length > 0)
        yield* writeAtomically(
          path.join(folderPath, "carried-checkouts.json"),
          JSON.stringify({ checkouts, fromComputerId: input.fromComputer }),
        )
      yield* fileSystem.remove(offers, { recursive: true, force: true })
      yield* Effect.logInfo(
        "This computer keeps a harness session and branches another computer handed it for a Task's next turn here.",
        {
          taskId: request.taskId,
          from: input.fromComputer,
          session: session !== undefined,
          values: values.length,
          copies: branches.map((copy) => ({
            folderId: copy.folderId,
            branch: copy.branch,
            here: arrived.has(copy.folderId),
          })),
          at: new Date(yield* Clock.currentTimeMillis).toISOString(),
        },
      )
      return { kind: "kept" } satisfies HarnessSessionPeerReply
    }),
  ).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "A harness session another computer handed over could not be kept.",
        { taskId: input.request.taskId, cause },
      ).pipe(Effect.as(refused("This computer could not keep the session."))),
    ),
  )
}

export function takeCarriedCheckouts(taskId: string) {
  return platform(
    Effect.gen(function* () {
      const path = yield* Path.Path
      const file = path.join(
        yield* carryFolderOf(taskId),
        "carried-checkouts.json",
      )
      const carried = yield* readJson(file, CarriedCheckoutsSchema)
      if (Option.isSome(carried))
        yield* (yield* FileSystem.FileSystem).remove(file, { force: true })
      return Option.match(carried, {
        onNone: () => [],
        onSome: (value) => value.checkouts,
      })
    }),
  )
}
