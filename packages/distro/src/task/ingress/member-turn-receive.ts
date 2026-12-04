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
  relayMemberTurn,
} from "#outer/task/ingress/member-turn"
import { taskDecisionRoute } from "#outer/journal/person-command"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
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
import { managerComputerForNewTasks } from "#outer/task/composition/task-create-on-manager-computer"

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
    const commandKey = turnSteerCommandKey(keyCarriedFrom(turn.key))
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
      for (const upload of waiting) {
        const held = yield* messageFiles.sizeOf(upload.contentSha256)
        if (Option.isSome(held)) heldHere.set(upload.contentSha256, held.value)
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

const CARRIED_KEY_SUFFIX = ":carried"

function keyCarriedFrom(key: string) {
  return key.endsWith(CARRIED_KEY_SUFFIX)
    ? key.slice(0, -CARRIED_KEY_SUFFIX.length)
    : key
}

function carryToTaskHolder(input: {
  readonly payload: Schema.Schema.Type<typeof MemberTurnPayloadSchema>
  readonly from: string
}) {
  return Effect.gen(function* () {
    const { payload } = input
    const to = payload.turn.to
    if (to.kind !== "task" || payload.turn.key.endsWith(CARRIED_KEY_SUFFIX))
      return Option.none<Schema.Schema.Type<typeof Schema.JsonObject>>()
    const route = yield* taskDecisionRoute({
      taskId: to.taskId,
      spaceId: payload.spaceId,
    })
    if (route.kind !== "remote" || route.computer.computerId === input.from)
      return Option.none<Schema.Schema.Type<typeof Schema.JsonObject>>()
    return yield* carriedOn(payload, to.taskId)
  })
}

function carryToManagerComputer(input: {
  readonly payload: Schema.Schema.Type<typeof MemberTurnPayloadSchema>
  readonly from: string
}) {
  return Effect.gen(function* () {
    const { payload } = input
    if (
      payload.turn.to.kind === "task" ||
      payload.turn.key.endsWith(CARRIED_KEY_SUFFIX)
    )
      return Option.none<Schema.Schema.Type<typeof Schema.JsonObject>>()
    const managerComputer = yield* managerComputerForNewTasks(payload.spaceId)
    if (Option.isNone(managerComputer) || managerComputer.value === input.from)
      return Option.none<Schema.Schema.Type<typeof Schema.JsonObject>>()
    return yield* carriedOn(payload, undefined)
  })
}

function carriedOn(
  payload: Schema.Schema.Type<typeof MemberTurnPayloadSchema>,
  addressedTaskId: string | undefined,
) {
  return Effect.gen(function* () {
    const here = yield* (yield* LocalComputerIdentity).current()
    const author = yield* (yield* FleetFactRepository)
      .resolveCurrentCertifiedComputerAuthor({
        context: payload.person,
        computer: here,
      })
      .pipe(Effect.option)
    if (Option.isNone(author))
      return Option.none<Schema.Schema.Type<typeof Schema.JsonObject>>()
    const carried = yield* relayMemberTurn({
      person: payload.person,
      spaceId: payload.spaceId,
      ...(addressedTaskId === undefined ? {} : { addressedTaskId }),
      turn: {
        ...payload.turn,
        key: `${payload.turn.key}${CARRIED_KEY_SUFFIX}`,
      },
    })
    if (carried.kind === "awaiting")
      return yield* new JournalCommandRelayError({
        message:
          addressedTaskId === undefined
            ? "The turn was carried on to the computer this Space's Tasks think on and awaits its answer there."
            : "The turn was carried on to the computer that holds its Task and awaits its answer there.",
      })
    return Option.some(carried.received)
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
    }).pipe(Effect.result)
    if (Result.isFailure(carried)) {
      if (carried.failure instanceof JournalCommandRelayError)
        return yield* carried.failure
      return yield* refused(carried.failure.message)
    }
    const turn = { ...payload.turn, submission: carried.success.submission }
    const submitted: Types.Mutable<TurnIntakeInput> = {
      key: keyCarriedFrom(turn.key),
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
        key: keyCarriedFrom(turn.key),
      }).pipe(Effect.flatMap(memberTurnTaskId))
    if (turn.title !== undefined) submitted.title = turn.title
    if (turn.evidenceRefs !== undefined)
      submitted.evidenceRefs = turn.evidenceRefs
    if (turn.taskMetadata !== undefined)
      submitted.taskMetadata = turn.taskMetadata
    const onManagerComputer = yield* carryToManagerComputer({
      payload: { ...payload, turn },
      from: input.sourceComputer.computerId,
    })
    if (Option.isSome(onManagerComputer))
      return { result: onManagerComputer.value }
    const outcome = yield* intake.value.submit(submitted).pipe(Effect.result)
    if (Result.isSuccess(outcome)) {
      yield* Effect.forEach(carried.success.uploadIds, uploads.release, {
        discard: true,
      })
      return yield* decided(outcome.success)
    }
    const failure = outcome.failure
    const carriedOn =
      failure.code === "failed"
        ? yield* carryToTaskHolder({
            payload: { ...payload, turn },
            from: input.sourceComputer.computerId,
          })
        : Option.none<Schema.Schema.Type<typeof Schema.JsonObject>>()
    if (Option.isSome(carriedOn)) return { result: carriedOn.value }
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
