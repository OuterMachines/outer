import type {
  CopyMergeCommand,
  FolderMergeCommand,
  TaskRunCommand,
  SeatHandoffCommand,
  SpaceRulesChangeCommand,
} from "@outer/gate/contracts/journal-command-kinds"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Schema } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"

function commandIdentity(prefix: string, domain: string, canonical: string) {
  return durableIdentityDigest(domain, [canonical]).pipe(
    Effect.map((digest) => `${prefix}:sha256:${digest}`),
  )
}

export function seatHandoffCommandId(
  input: Omit<SeatHandoffCommand, "schemaVersion" | "commandId">,
) {
  return commandIdentity(
    "seat-handoff",
    "outer.seat-handoff-command.v1",
    canonicalJson({
      family: input.family,
      objectId: input.objectId,
      spaceId: input.spaceId,
      owner: input.owner,
      requester: input.requester.computerId,
      holder: input.holder.computerId,
      holderEpoch: input.holderEpoch,
      seatTransitionId: input.seatTransitionId,
      attempt: input.attempt,
    }),
  )
}

export function spaceRulesReplayCommandId(input: {
  readonly spaceId: string
  readonly owner: SpaceRulesChangeCommand["owner"]
  readonly requester: SpaceRulesChangeCommand["requester"]
  readonly replayOf: string
  readonly attempt: number
}) {
  return commandIdentity(
    "space-rules-change",
    "outer.space-rules-replay-command.v1",
    canonicalJson({
      spaceId: input.spaceId,
      owner: input.owner,
      requester: input.requester.computerId,
      replayOf: input.replayOf,
      attempt: input.attempt,
    }),
  )
}

export function spaceRulesChangeCommandId(
  input: Omit<SpaceRulesChangeCommand, "schemaVersion" | "commandId">,
) {
  if (input.replayOf !== null)
    return spaceRulesReplayCommandId({ ...input, replayOf: input.replayOf })
  return commandIdentity(
    "space-rules-change",
    "outer.space-rules-change-command.v1",
    canonicalJson({
      spaceId: input.spaceId,
      owner: input.owner,
      requester: input.requester.computerId,
      holder: input.holder.computerId,
      author: input.author,
      text: input.text,
      instructions: input.instructions,
      files: input.files,
      base: input.base,
      baseVersionId: input.baseVersionId,
      attempt: input.attempt,
    }),
  )
}

export function folderMergeCommandId(
  input: Omit<FolderMergeCommand, "schemaVersion" | "commandId">,
) {
  return commandIdentity(
    "folder-merge",
    "outer.folder-merge-command.v1",
    canonicalJson({
      owner: input.owner,
      spaceId: input.spaceId,
      taskId: input.taskId,
      requester: input.requester.computerId,
      holder: input.holder.computerId,
      changes: input.changes,
      preview: input.preview,
      options: input.options,
      resolutions: input.resolutions,
      attempt: input.attempt,
    }),
  )
}

export function copyMergeCommandId(
  input: Omit<CopyMergeCommand, "schemaVersion" | "commandId">,
) {
  return commandIdentity(
    "copy-merge",
    "outer.copy-merge-command.v1",
    canonicalJson({
      owner: input.owner,
      spaceId: input.spaceId,
      taskId: input.taskId,
      requester: input.requester.computerId,
      holder: input.holder.computerId,
      requestedBy: input.requestedBy,
      action: input.action,
      paths: input.paths,
      preview: input.preview,
      options: input.options,
      resolutions: input.resolutions,
      attempt: input.attempt,
    }),
  )
}

export function taskRunCommandId(
  input: Pick<
    TaskRunCommand,
    | "owner"
    | "spaceId"
    | "taskId"
    | "attemptId"
    | "requester"
    | "target"
    | "seatTransitionId"
    | "place"
    | "attempt"
  >,
) {
  return commandIdentity(
    "task-run",
    "outer.task-run-command.v1",
    canonicalJson({
      owner: input.owner,
      spaceId: input.spaceId,
      taskId: input.taskId,
      attemptId: input.attemptId,
      requester: input.requester.computerId,
      target: input.target.computerId,
      seatTransitionId: input.seatTransitionId,
      place: input.place,
      attempt: input.attempt,
    }),
  )
}

export function asCommandPayload<A, I>(schema: Schema.Codec<A, I>, value: A) {
  return Schema.encodeEffect(schema)(value).pipe(
    Effect.flatMap((encoded) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.JsonObject))(
        JSON.stringify(encoded),
      ),
    ),
  )
}
