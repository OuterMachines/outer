import { uploadOfPart } from "#outer/conversation/turn-attachments"
import { COMPUTER_REMOVED } from "#outer/computers/removed-computer-starts"
import { readRulesSpace } from "#outer/spaces/space-rules-read"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Data, Effect, Option, Result, Schema, type Types } from "effect"
import { PairedUploadService } from "#outer/apps/paired-upload-service"
import { FleetBlobPeerClient } from "#outer/fleet/blob-peer-client"
import { MessageFileStore } from "#outer/conversation/message-file-store"
import {
  JournalCommandRelayError,
  type JournalCommandReceiveInput,
} from "#outer/fleet/journal-command-relay"
import { personCommandRequestedKind } from "#outer/journal/command-kinds"
import { spaceOwnerOf, spaceStanding } from "#outer/spaces/space-standing"
import {
  MemberTurnPayloadSchema,
  MemberTurnResultSchema,
  type MemberTurnResult,
} from "@outer/gate/contracts/journal-command-kinds"
import {
  memberTurnCommandId,
  memberTurnOriginRefusal,
  MEMBER_CALL_REFUSAL,
  memberTurnTaskId,
} from "#outer/task/ingress/member-turn"
import {
  steeringTurnMatches,
  taskSteeredByCommand,
} from "#outer/task/ingress/person-steer-window"
import {
  type TurnIntakeInput,
  type TurnIntakeOutcome,
  TurnIntake,
  turnChoices,
  turnSteerCommandKey,
} from "#outer/task/ingress/turn-intake"
import { TaskQueryService } from "#outer/task/queries/service"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"

function encodeResult(result: MemberTurnResult) {
  return Schema.encodeEffect(MemberTurnResultSchema)(result).pipe(
    Effect.flatMap((encoded) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.JsonObject))(
        JSON.stringify(encoded),
      ),
    ),
    Effect.map((result) => ({ result })),
  )
}

function decided(outcome: TurnIntakeOutcome) {
  return encodeResult({
    kind: "decided",
    outcome: {
      kind: outcome.kind,
      spaceId: outcome.spaceId,
      spaceSlug: outcome.spaceSlug,
      rootId: outcome.rootId,
      taskId: outcome.taskId,
      admittedAt: outcome.admittedAt,
      replayed: outcome.replayed,
    },
  })
}

function namedSpaces(
  turn: Schema.Schema.Type<typeof MemberTurnPayloadSchema>["turn"],
) {
  return Effect.gen(function* () {
    const to = turn.to
    const queries = yield* TaskQueryService
    const tasks = [
      ...(to.kind !== "task"
        ? []
        : [
            to.taskId,
            ...(to.lineage === undefined ? [] : [to.lineage.taskId]),
          ]),
      ...(turn.evidenceRefs ?? []).map((ref) => ref.taskId),
      ...turn.submission.parts.flatMap((part) =>
        part.ref === undefined ? [] : [part.ref.taskId],
      ),
    ]
    const spaces: Array<string | undefined> =
      to.kind === "task" ? [] : [to.spaceId]
    for (const taskId of tasks)
      spaces.push(
        Option.getOrUndefined(yield* queries.getTask(taskId))?.spaceRef.spaceId,
      )
    return spaces
  })
}

function committedFollowUp(
  turn: Schema.Schema.Type<typeof MemberTurnPayloadSchema>["turn"],
) {
  return Effect.gen(function* () {
    if (turn.to.kind !== "task") return Option.none()
    const commandKey = turnSteerCommandKey(turn.key)
    const queries = yield* TaskQueryService
    const pending = [turn.to.taskId]
    const visited = new Set<string>()
    for (const taskId of pending) {
      if (visited.has(taskId)) continue
      visited.add(taskId)
      const found = yield* queries.getTask(taskId)
      if (Option.isNone(found)) continue
      const task = found.value
      if (
        Option.isSome(taskSteeredByCommand([task], commandKey)) &&
        steeringTurnMatches(task, commandKey, turn.submission)
      )
        return found
      pending.push(
        ...(yield* queries.listContinuingRootIds({
          rootId: taskId,
          identity: task.identity,
        })),
      )
    }
    return Option.none()
  })
}

class CarriedUploadRefusal extends Data.TaggedError("CarriedUploadRefusal")<{
  readonly message: string
}> {}

function carryUploads(input: {
  readonly payload: Schema.Schema.Type<typeof MemberTurnPayloadSchema>
  readonly sourceComputerId: string
  readonly sourceEntryId: string
  readonly fromOwnersComputer: boolean
}) {
  return Effect.gen(function* () {
    const { payload } = input
    const submission = payload.turn.submission
    const named = submission.parts.flatMap((part) =>
      Option.toArray(uploadOfPart(part)),
    )
    if (named.length === 0) return { submission, uploadIds: [] }
    const uploads = yield* PairedUploadService
    const database = yield* SqliteGatewayDatabase
    const personId = payload.person.contextIdentityId
    const carriedId = (uploadId: string) => `${payload.commandId}:${uploadId}`
    const waiting = yield* Effect.filter(named, (upload) =>
      uploads
        .attachedFile({
          uploadId: carriedId(upload.uploadId),
          personId,
          spaceId: payload.spaceId,
          contentSha256: upload.contentSha256,
        })
        .pipe(
          Effect.map(Option.isNone),
          Effect.orElseSucceed(() => true),
        ),
    )
    if (waiting.length > 0) {
      const messageFiles = yield* MessageFileStore
      const heldHere = new Map<string, number>()
      if (input.fromOwnersComputer) {
        for (const upload of waiting) {
          const held = yield* messageFiles.sizeOf(upload.contentSha256)
          if (Option.isSome(held))
            heldHere.set(upload.contentSha256, held.value)
        }
      }
      const fetching = waiting.filter(
        (upload) => !heldHere.has(upload.contentSha256),
      )
      const fetched = [
        ...[...heldHere].map(([sha256, sizeBytes]) => ({ sha256, sizeBytes })),
        ...(fetching.length === 0
          ? []
          : yield* (yield* FleetBlobPeerClient)
              .fetchMessageFiles({
                personId,
                peerComputerId: input.sourceComputerId,
                entryId: input.sourceEntryId,
                files: fetching.map((upload) => ({
                  sha256: upload.contentSha256,
                })),
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new JournalCommandRelayError({
                      message:
                        "The turn's uploaded files could not be fetched from the member's computer yet.",
                      cause,
                    }),
                ),
              )),
      ]
      const spaceSlug = (yield* readRulesSpace(database, payload.spaceId)).slug
      for (const upload of waiting) {
        const sizeBytes = fetched.find(
          (file) => file.sha256 === upload.contentSha256,
        )?.sizeBytes
        if (sizeBytes === undefined)
          return yield* new CarriedUploadRefusal({
            message: `The member's computer did not send the uploaded file ${upload.fileName}.`,
          })
        yield* uploads
          .carry({
            uploadId: carriedId(upload.uploadId),
            connectionId: payload.commandId,
            personId,
            ownerPrincipal: payload.person,
            spaceId: payload.spaceId,
            spaceSlug,
            fileName: upload.fileName,
            mediaType: upload.mediaType,
            contentSha256: upload.contentSha256,
            content: { kind: "held", sizeBytes },
          })
          .pipe(
            Effect.mapError((cause) =>
              cause._tag === "PairedUploadPolicyError" &&
              cause.code === "storage_failure"
                ? new JournalCommandRelayError({
                    message:
                      "The owner's computer could not store the turn's uploaded files yet.",
                    cause,
                  })
                : new CarriedUploadRefusal({
                    message: `The uploaded file ${upload.fileName} was not taken: ${cause.message}`,
                  }),
            ),
          )
      }
    }
    return {
      submission: {
        ...submission,
        parts: submission.parts.map((part) =>
          Option.match(uploadOfPart(part), {
            onNone: () => part,
            onSome: (upload) => ({
              ...part,
              metadata: {
                ...part.metadata,
                pairedUpload: {
                  ...upload,
                  uploadId: carriedId(upload.uploadId),
                },
              },
            }),
          }),
        ),
      },
      uploadIds: named.map((upload) => carriedId(upload.uploadId)),
    }
  })
}

function sentByOwnersComputer(input: {
  readonly owner: { readonly kind: string; readonly id: string }
  readonly person: string
  readonly sourceComputerId: string
}) {
  return Effect.gen(function* () {
    if (input.owner.kind !== "context_identity") return false
    if (input.owner.id === input.person) return true
    const pairings = yield* Effect.serviceOption(OuterComputerPairingRepository)
    if (Option.isNone(pairings)) return false
    return (yield* pairings.value.listActivePairedComputers({
      personId: input.owner.id,
    })).some(
      (pair) =>
        pair.peer.computerId === input.sourceComputerId &&
        pair.status === "active" &&
        pair.revokedAt === null,
    )
  })
}

export function receiveMemberTurn(input: JournalCommandReceiveInput) {
  return Effect.gen(function* () {
    const uploads = yield* PairedUploadService
    const payload = yield* Schema.decodeUnknownEffect(MemberTurnPayloadSchema)(
      input.command.payload,
      { onExcessProperty: "error" },
    )
    if (
      input.sourceEntry.kind !== personCommandRequestedKind.kind ||
      input.sourceEntry.subject !== payload.commandId ||
      input.command.commandId !== payload.commandId ||
      input.command.target !== payload.spaceId ||
      input.target.subject !== payload.spaceId ||
      input.target.spaceId !== payload.spaceId ||
      payload.commandId !==
        (yield* memberTurnCommandId({
          person: payload.person,
          spaceId: payload.spaceId,
          key: payload.turn.key,
        }))
    )
      return yield* new JournalCommandRelayError({
        code: "refused",
        message:
          "The member's turn changed its signed source entry or its Space.",
      })
    const refused = (message: string) =>
      encodeResult({ kind: "refused", code: "refused", message })
    if (!ownerPrincipalRefsEqual(payload.person, input.sourceOwner))
      return yield* refused(
        "The turn names a person other than the one whose computer signed it.",
      )
    const database = yield* SqliteGatewayDatabase
    const owner = yield* spaceOwnerOf(database, payload.spaceId)
    if (
      owner === undefined ||
      (owner.kind === "context_identity" &&
        !ownerPrincipalRefsEqual(input.target.owner, {
          kind: "context_identity",
          contextIdentityId: owner.id,
        }))
    )
      return yield* refused(
        `Space ${payload.spaceId} is not a Space this computer's person owns or shares with the sender.`,
      )
    if (
      payload.turn.call === true &&
      owner.kind === "context_identity" &&
      owner.id !== payload.person.contextIdentityId
    )
      return yield* refused(MEMBER_CALL_REFUSAL)
    const fromOwnersComputer = yield* sentByOwnersComputer({
      owner,
      person: payload.person.contextIdentityId,
      sourceComputerId: input.sourceComputer.computerId,
    })
    const originRefusal = fromOwnersComputer
      ? Option.none<string>()
      : memberTurnOriginRefusal(payload.turn)
    if (Option.isSome(originRefusal)) return yield* refused(originRefusal.value)
    if (
      (payload.turn.taskMetadata !== undefined ||
        (payload.turn.to.kind === "new_root" &&
          payload.turn.to.rootMetadata !== undefined)) &&
      !fromOwnersComputer
    )
      return yield* refused(
        `Space ${payload.spaceId} takes a member's turn with its text and choices, not Task settings; only its owner's own computers send those.`,
      )
    if (
      (yield* namedSpaces(payload.turn)).some(
        (spaceId) => spaceId !== payload.spaceId,
      )
    )
      return yield* refused(
        `The turn names a Task that Space ${payload.spaceId} does not hold.`,
      )
    if (
      (yield* spaceStanding(database, {
        spaceId: payload.spaceId,
        contextIdentityId: payload.person.contextIdentityId,
      })) === null
    )
      return yield* refused(
        `The sender no longer stands in Space ${payload.spaceId}.`,
      )
    const intake = yield* Effect.serviceOption(TurnIntake)
    if (Option.isNone(intake))
      return yield* new JournalCommandRelayError({
        message: "This computer cannot take turns yet.",
      })
    const carried = yield* carryUploads({
      payload,
      sourceComputerId: input.sourceComputer.computerId,
      sourceEntryId: input.sourceEntry.entryId,
      fromOwnersComputer,
    }).pipe(Effect.result)
    if (Result.isFailure(carried)) {
      if (carried.failure instanceof JournalCommandRelayError)
        return yield* carried.failure
      return yield* refused(carried.failure.message)
    }
    const turn = { ...payload.turn, submission: carried.success.submission }
    const submitted: Types.Mutable<TurnIntakeInput> = {
      receivedFromComputer: true,
      key: turn.key,
      author: payload.person,
      to: turn.to,
      origin: turn.origin,
      sentBy: turn.sentBy,
      submission: turn.submission,
      requestedAt: turn.requestedAt,
      start: turn.start,
      ...turnChoices(turn),
    }
    if (turn.call !== true)
      submitted.taskId = yield* memberTurnCommandId({
        person: payload.person,
        spaceId: payload.spaceId,
        key: turn.key,
      }).pipe(Effect.flatMap(memberTurnTaskId))
    if (turn.title !== undefined) submitted.title = turn.title
    if (turn.evidenceRefs !== undefined)
      submitted.evidenceRefs = turn.evidenceRefs
    if (turn.taskMetadata !== undefined)
      submitted.taskMetadata = turn.taskMetadata
    const outcome = yield* intake.value.submit(submitted).pipe(Effect.result)
    if (Result.isSuccess(outcome)) {
      yield* Effect.forEach(carried.success.uploadIds, uploads.release, {
        discard: true,
      })
      return yield* decided(outcome.success)
    }
    const failure = outcome.failure
    if (failure.committedTaskId !== undefined) {
      const task = yield* (yield* TaskQueryService).getTask(
        failure.committedTaskId,
      )
      if (Option.isSome(task))
        return yield* decided({
          kind: "task_created",
          spaceId: task.value.spaceRef.spaceId,
          spaceSlug: (yield* readRulesSpace(
            database,
            task.value.spaceRef.spaceId,
          )).slug,
          rootId: task.value.rootRef.taskId,
          taskId: task.value.taskId,
          originEvidenceRef: null,
          admittedAt: task.value.createdAt,
          replayed: false,
        })
    }
    if (
      failure.code === "failed" ||
      failure.code === "peer_protocol_mismatch"
    ) {
      const followedUp = yield* committedFollowUp(turn)
      if (Option.isSome(followedUp))
        return yield* decided({
          kind: "task_steered",
          spaceId: followedUp.value.spaceRef.spaceId,
          spaceSlug: (yield* readRulesSpace(
            database,
            followedUp.value.spaceRef.spaceId,
          )).slug,
          rootId: followedUp.value.rootRef.taskId,
          taskId: followedUp.value.taskId,
          originEvidenceRef: null,
          admittedAt: turn.requestedAt,
          replayed: false,
        })
      return yield* new JournalCommandRelayError({
        message: "The Space owner's computer could not take the turn yet.",
        cause: failure,
      })
    }
    return yield* encodeResult({
      kind: "refused",
      code: failure.code === COMPUTER_REMOVED ? "refused" : failure.code,
      message: failure.message,
    })
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof JournalCommandRelayError
        ? cause
        : new JournalCommandRelayError({
            message:
              "The Space owner's computer could not decide the turn yet.",
            cause,
          }),
    ),
  )
}
