import type { GatewayJsonValue } from "@outer/gate/contracts/common"
import {
  ownerPrincipalRefsEqual,
  type ContextIdentityOwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import type { SpaceFolder } from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { FolderUnpinnedSchema } from "@outer/services/folder-kind"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Clock, Data, Effect, Option, Predicate, Schema } from "effect"
import { currentCollectiveMembers } from "#outer/collectives/collective-standing"
import { sha256Hex } from "#outer/crypto/hash"
import { OuterInteractionRepository } from "#outer/runtime/interaction-repository"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { openDeclaredRoots } from "#outer/spaces/default-root"
import { readRulesSpace } from "#outer/spaces/space-rules-read"
import { RequestTaskService } from "#outer/task/core/request-task"
import { TaskCommandService } from "#outer/task/commands/service"
import { TaskInteractionService } from "#outer/task/ingress/interaction-delivery"
import { OWNER_FOLDER_PIN_REQUEST_PREFIX } from "#outer/task/core/dependency-gates"

const OWNER_FOLDER_PIN_REQUESTER = "owner-folder-pin"
const OWNER_FOLDER_PIN_PAYLOAD_KEY = "ownerFolderPin"

export class OwnerFolderPinError extends Data.TaggedError(
  "OwnerFolderPinError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

function pinFailure(message: string) {
  return (cause: unknown) =>
    new OwnerFolderPinError({
      message: Predicate.hasProperty(cause, "message")
        ? `${message} ${String(cause.message)}`
        : message,
      cause,
    })
}

export type FolderUnpinned = Schema.Schema.Type<typeof FolderUnpinnedSchema>

export type OwnerFolderPin = {
  readonly descriptor: SpaceFolder["descriptor"]
  readonly next: number
  readonly pending: string | null
}

const OwnerFolderPinAskedSchema = Schema.Struct({
  folderId: Schema.NonEmptyString,
  spaceId: Schema.NonEmptyString,
  lost: Schema.Unknown,
  candidates: FolderUnpinnedSchema.fields.candidates,
})

const decodeAsked = Schema.decodeUnknownOption(OwnerFolderPinAskedSchema)

function pinRequestId(folderId: string, sequence: number) {
  return sha256Hex([
    "outer.owner-folder-pin.v1\0",
    canonicalJson({ folderId, sequence }),
  ]).pipe(Effect.map((digest) => `${OWNER_FOLDER_PIN_REQUEST_PREFIX}${digest}`))
}

export function settledOwnerFolderPin(requestTaskId: string) {
  return OuterInteractionRepository.use((interactions) =>
    interactions.findInteraction({ requestTaskId }),
  ).pipe(
    Effect.map((asked) =>
      asked === null ||
      asked.status === "pending" ||
      !asked.id.startsWith(OWNER_FOLDER_PIN_REQUEST_PREFIX)
        ? Option.none<string>()
        : Option.map(
            decodeAsked(asked.payload[OWNER_FOLDER_PIN_PAYLOAD_KEY]),
            (payload) => payload.folderId,
          ),
    ),
  )
}

const decodeChoice = Schema.decodeUnknownOption(
  Schema.Struct({ optionId: Schema.String.check(Schema.isPattern(/^\d+$/)) }),
)

export function ownerFolderPin(folder: SpaceFolder) {
  return Effect.gen(function* () {
    const interactions = yield* OuterInteractionRepository
    let descriptor = folder.descriptor
    for (let sequence = 1; ; sequence += 1) {
      const asked = yield* interactions.findInteraction({
        requestId: yield* pinRequestId(folder.folderId, sequence),
      })
      if (asked === null)
        return {
          descriptor,
          next: sequence,
          pending: null,
        } satisfies OwnerFolderPin
      if (asked.status === "pending")
        return {
          descriptor,
          next: sequence,
          pending: asked.requestTaskId,
        } satisfies OwnerFolderPin
      const payload = decodeAsked(asked.payload[OWNER_FOLDER_PIN_PAYLOAD_KEY])
      const chosen =
        asked.status !== "resolved" ||
        Option.isNone(payload) ||
        payload.value.folderId !== folder.folderId ||
        canonicalJson(payload.value.lost) !== canonicalJson(descriptor)
          ? Option.none<GatewayJsonValue>()
          : Option.flatMap(decodeChoice(asked.response), (choice) =>
              Option.fromUndefinedOr(
                payload.value.candidates[Number(choice.optionId)]?.descriptor,
              ),
            )
      if (Option.isSome(chosen)) descriptor = chosen.value
    }
  }).pipe(
    Effect.mapError(
      pinFailure("The answers that pin the owner's folder are unreadable."),
    ),
  )
}

function askerOf(spaceId: string) {
  return openDeclaredRoots(spaceId).pipe(
    Effect.map((roots) =>
      Option.fromUndefinedOr(
        roots.find(
          (root) =>
            root.declaration.withoutGoal === true &&
            root.declaration.default === true,
        ) ??
          roots.find((root) => root.declaration.withoutGoal === true) ??
          roots[0],
      ),
    ),
  )
}

function folderAsker(folder: SpaceFolder) {
  return Effect.gen(function* () {
    const registered = yield* askerOf(folder.spaceId)
    if (Option.isSome(registered)) return registered
    const repository = yield* SpaceFolderRepository
    const owner = yield* repository.ownerForFolder(folder.folderId)
    const sharing = yield* repository.sharing(owner, folder.folderId)
    const database = yield* SqliteGatewayDatabase
    for (const { spaceId } of sharing.attachments) {
      const space = yield* readRulesSpace(database, spaceId)
      if (!ownerPrincipalRefsEqual(space.owner, owner)) continue
      const attached = yield* askerOf(spaceId)
      if (Option.isSome(attached)) return attached
    }
    return registered
  })
}

function addresseeOf(spaceId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const space = yield* readRulesSpace(database, spaceId)
    if (space.owner.kind === "context_identity") return Option.some(space.owner)
    return Option.map(
      Option.fromUndefinedOr(
        (yield* currentCollectiveMembers(
          database,
          space.owner.collectiveContextId,
        ))
          .filter((member) => member.admin)
          .map((member) => member.contextIdentityId)
          .toSorted()[0],
      ),
      (contextIdentityId): ContextIdentityOwnerPrincipalRef => ({
        kind: "context_identity",
        contextIdentityId,
      }),
    )
  })
}

export function askOwnerFolderPin(input: {
  readonly folder: SpaceFolder
  readonly pin: OwnerFolderPin
  readonly unpinned: FolderUnpinned
}) {
  return Effect.gen(function* () {
    const { folder, pin, unpinned } = input
    if (unpinned.candidates.length === 0) return false
    const requestId = yield* pinRequestId(folder.folderId, pin.next)
    if (
      (yield* (yield* OuterInteractionRepository).findInteraction({
        requestId,
      })) !== null
    )
      return true
    const asker = yield* folderAsker(folder)
    const addressee = yield* addresseeOf(folder.spaceId)
    if (Option.isNone(asker) || Option.isNone(addressee)) return false
    const commands = yield* TaskCommandService
    return yield* commands.withTaskLease(
      asker.value.taskId,
      Effect.gen(function* () {
        if (
          (yield* (yield* OuterInteractionRepository).findInteraction({
            requestId,
          })) !== null
        )
          return true
        const at = new Date(yield* Clock.currentTimeMillis).toISOString()
        yield* (yield* TaskInteractionService).request({
          requester: OWNER_FOLDER_PIN_REQUESTER,
          forTask: asker.value.taskId,
          forTaskWaits: false,
          review: false,
          interaction: {
            personId: asker.value.identity.personId,
            id: requestId,
            kind: "choice",
            status: "pending",
            response: null,
            createdAt: at,
            updatedAt: at,
            payload: {
              addressee: { kind: "person", principals: [addressee.value] },
              [OWNER_FOLDER_PIN_PAYLOAD_KEY]: {
                folderId: folder.folderId,
                spaceId: folder.spaceId,
                lost: pin.descriptor,
                candidates: unpinned.candidates,
              },
              presentation: {
                title: `Where should ${folder.displayName} take merges now?`,
                message: unpinned.message,
                options: unpinned.candidates.map((candidate, index) => ({
                  id: String(index),
                  label: candidate.label,
                })),
              },
            },
          },
        })
        return true
      }),
    )
  }).pipe(
    Effect.mapError(
      pinFailure("Where the owner's folder takes merges could not be asked."),
    ),
  )
}

export function closeOwnerFolderPin(pin: OwnerFolderPin) {
  const pending = pin.pending
  return pending === null
    ? Effect.void
    : RequestTaskService.use((requests) => requests.closeRequest(pending)).pipe(
        Effect.mapError(
          pinFailure(
            "The question where the owner's folder takes merges could not be closed.",
          ),
        ),
      )
}
