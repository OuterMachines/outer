import { GatewayJsonObjectSchema } from "@outer/gate/contracts/common"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Clock, Effect, Option, Schema, type Types } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"
import type { RuntimeInteractionRecord } from "#outer/runtime/interaction-repository"
import {
  ACCOUNT_AUTHORITY_CHANGE_PAYLOAD_KEY,
  AccountAuthority,
  type AccountAuthorityRemoval,
  AccountAuthorityChangeSchema,
  type AccountSpaceChange,
  type AccountComputerChange,
} from "#outer/users/account-authority"
import { answerApproves } from "#outer/task/authority/request-approval"
import { findRequestTask } from "#outer/task/core/request-review"
import { RequestDomainRefusal } from "#outer/task/core/request-task"
import {
  type RequestAnswerer,
  TaskInteractionService,
} from "#outer/task/ingress/interaction-delivery"
import { TaskQueryService } from "#outer/task/queries/service"
import type { AccountFolderChange } from "#outer/users/account-folders"

function describeComputerChange(change: AccountComputerChange): string {
  const parts: Array<string> = []
  if (change.enabled !== undefined) {
    parts.push(
      `${change.enabled ? "enable" : "disable"} public webhook reception on ${change.computerId}`,
    )
  }
  if (change.leadKeepsFiles !== undefined) {
    parts.push(
      `${change.leadKeepsFiles ? "keep" : "stop keeping"} lead files on ${change.computerId}`,
    )
  }
  if (change.leadHistoryRevisions !== undefined) {
    parts.push(
      change.leadHistoryRevisions === null
        ? `reset lead history retention to default on ${change.computerId}`
        : `set lead history retention to ${change.leadHistoryRevisions} revisions on ${change.computerId}`,
    )
  }
  return parts.length > 0
    ? parts.join(" and ")
    : `update settings on ${change.computerId}`
}

function describe(removal: AccountAuthorityRemoval) {
  switch (removal.kind) {
    case "computer":
      return `remove the computer ${removal.computerId}`
    case "group":
      return `leave the group ${removal.collectiveId}`
  }
  return removal satisfies never
}

function describeSpace(change: AccountSpaceChange) {
  switch (change.kind) {
    case "create":
      return `create a new Space of yours named ${change.name}, mounted under ${change.under}`
    case "mount":
      return `mount the Space ${change.spaceId} under ${change.under}`
    case "unmount":
      return change.owned
        ? `unmount and archive your Space ${change.spaceId}, keeping its data`
        : `unmount the Space ${change.spaceId}, leaving your membership as it is`
  }
  return change satisfies never
}

function describeFolder(change: AccountFolderChange) {
  if (change.kind === "rename")
    return `rename the Folder ${change.before.folderId} to ${change.displayName} (@${change.mentionHandle})`
  if (change.kind === "cancel")
    return `stop preparing the Folder ${change.folderId}`
  const source = change.definition.source
  return `register the Folder ${change.definition.displayName} from ${canonicalJson(change.definition.descriptor)}${source === undefined ? "" : ` using ${source.path} on computer ${source.computerId}`}`
}

export function requestAccountAuthorityChange(input: {
  readonly attemptId: string
  readonly taskId: string
  readonly owner: { readonly contextIdentityId: string }
  readonly removals: ReadonlyArray<AccountAuthorityRemoval>
  readonly spaces: ReadonlyArray<AccountSpaceChange>
  readonly computers?: ReadonlyArray<AccountComputerChange>
  readonly folders?: ReadonlyArray<AccountFolderChange>
}) {
  return Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const interactions = yield* TaskInteractionService
    const task = yield* queries.getTask(input.taskId)
    if (
      Option.isNone(task) ||
      !task.value.attempts.some(
        (attempt) => attempt.attemptId === input.attemptId,
      )
    )
      return yield* Effect.fail(
        new Error("The change does not name an admitted asking Attempt."),
      )
    const author = yield* queries.getTaskAuthor(task.value.taskId)
    if (author?.contextIdentityId !== input.owner.contextIdentityId)
      return yield* Effect.fail(
        new Error(
          "Only the person's own Task asks to change their account's authority.",
        ),
      )
    const change: Types.Mutable<typeof AccountAuthorityChangeSchema.Type> = {
      removals: input.removals,
    }
    if (input.spaces.length > 0) change.spaces = input.spaces
    if (input.computers !== undefined && input.computers.length > 0)
      change.computers = input.computers
    if (input.folders !== undefined && input.folders.length > 0)
      change.folders = input.folders
    const id = `account-authority:${yield* durableIdentityDigest(
      "account-authority-request.v1",
      [input.attemptId, canonicalJson(change)],
    )}`
    const existing = yield* findRequestTask({
      rootId: task.value.rootRef.taskId,
      requestId: id,
    })
    if (Option.isSome(existing)) return id
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* interactions.request({
      review: false,
      requester: "account-settings",
      interaction: {
        id,
        personId: task.value.identity.personId,
        kind: "permission",
        status: "pending",
        response: null,
        createdAt: at,
        updatedAt: at,
        payload: {
          addressee: {
            kind: "person",
            principals: [
              {
                kind: "context_identity",
                contextIdentityId: input.owner.contextIdentityId,
              },
            ],
          },
          scope: { taskId: task.value.taskId, attemptId: input.attemptId },
          wait: true,
          [ACCOUNT_AUTHORITY_CHANGE_PAYLOAD_KEY]:
            yield* Schema.decodeUnknownEffect(
              Schema.fromJsonString(GatewayJsonObjectSchema),
            )(canonicalJson(change)),
          presentation: {
            message: `Your agent asks to ${[
              ...input.removals.map(describe),
              ...input.spaces.map(describeSpace),
              ...(input.folders ?? []).map(describeFolder),
              ...(input.computers ?? []).map(describeComputerChange),
            ].join(", ")}. Allow it?`,
            options: [
              { id: "approve", label: "Allow" },
              { id: "deny", label: "Deny" },
            ],
          },
          optionResolution: {
            approve: { outcome: "grant" },
            deny: { outcome: "reject" },
          },
        },
      },
    })
    return id
  })
}

export function applyAccountAuthorityAnswer(
  interaction: RuntimeInteractionRecord,
  answerer: RequestAnswerer,
) {
  return Effect.gen(function* () {
    const raw = interaction.payload[ACCOUNT_AUTHORITY_CHANGE_PAYLOAD_KEY]
    if (raw === undefined || !answerApproves(interaction.response))
      return yield* Effect.void
    const change = yield* Schema.decodeUnknownEffect(
      AccountAuthorityChangeSchema,
    )(raw).pipe(
      Effect.mapError(
        () =>
          new RequestDomainRefusal({
            code: "failed",
            message: "The account change in this request is not readable.",
          }),
      ),
    )
    const addressee = interaction.addressing.addressees[0]?.principal
    if (
      answerer.kind !== "person" ||
      addressee === undefined ||
      answerer.principal.kind !== "context_identity" ||
      addressee.kind !== "context_identity" ||
      answerer.principal.contextIdentityId !== addressee.contextIdentityId
    )
      return yield* new RequestDomainRefusal({
        code: "not_authorized",
        message:
          "Only the person whose account it is approves changes to their computers, groups, permissions, Spaces or Folders.",
      })
    const authority = yield* AccountAuthority
    yield* authority
      .perform({
        personId: addressee.contextIdentityId,
        owner: addressee,
        removals: change.removals,
        key: interaction.id,
      })
      .pipe(
        Effect.andThen(
          authority.performComputers({
            personId: addressee.contextIdentityId,
            owner: addressee,
            computers: change.computers ?? [],
            key: interaction.id,
          }),
        ),
        Effect.andThen(
          authority.performSpaces({
            owner: addressee,
            spaces: change.spaces ?? [],
          }),
        ),
        Effect.andThen(
          authority.performFolders({
            owner: addressee,
            folders: change.folders ?? [],
          }),
        ),
        Effect.mapError(
          (cause) =>
            new RequestDomainRefusal({
              code:
                cause.reason === "space_name_taken" ? "base_changed" : "failed",
              message: cause.message,
            }),
        ),
      )
    return yield* Effect.void
  })
}
