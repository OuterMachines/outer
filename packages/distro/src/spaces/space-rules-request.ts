import { managedRulesRefusal } from "#outer/spaces/space-managed-writes"
import { spaceRulesChangeSummary } from "#outer/spaces/space-rules-change-summary"
import { GatewayJsonObjectSchema } from "@outer/gate/contracts/common"
import {
  decodeSpaceRules,
  isAccountSpace,
  SPACE_INSTRUCTIONS_PATH,
  type SpaceRules,
  spaceRulesText,
} from "@outer/gate/contracts/space-rules"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Clock, Effect, Option, Schema } from "effect"
import { currentCollectiveMembers } from "#outer/collectives/collective-standing"
import { spaceAdministrator, spaceStanding } from "#outer/spaces/space-standing"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { assertNoRedactionLeaks } from "#outer/redaction/shared"
import { executionAttempts } from "#outer/execution-core/schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import type { RuntimeInteractionRecord } from "#outer/runtime/interaction-repository"
import { findRequestTask } from "#outer/task/core/request-review"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { answerApproves } from "#outer/task/authority/request-approval"
import {
  type SpaceRulesCommitError,
  SpaceRulesService,
} from "#outer/spaces/services/space-rules-service"
import {
  type OfferedPlaceDeclaration,
  SpaceRulesStore,
} from "#outer/spaces/space-rules"
import {
  ownerOnlyChangesRefusal,
  ownerOnlyChangesRefused,
  withoutOwnerOnlyChanges,
} from "#outer/spaces/owner-only-settings"
import { spaceOwnerLabel } from "#outer/users/person-label"
import {
  changesOnlyOwnPlaces,
  spacePermissionWidenings,
} from "#outer/spaces/space-permission-widenings"
import type { PlacePermissionFact } from "#outer/spaces/space-place-permissions"
import {
  SpaceRulesError,
  spaceRulesFailure,
} from "#outer/spaces/space-rules-read"
import { RequestDomainRefusal } from "#outer/task/core/request-task"
import {
  type RequestAnswerer,
  TaskInteractionService,
} from "#outer/task/ingress/interaction-delivery"
import { TaskQueryService } from "#outer/task/queries/service"

const SpaceRulesRequestSchema = Schema.Struct({
  spaceId: Schema.String,
  spaceSlug: Schema.String,
  text: Schema.String,
  base: Schema.Struct({ digest: Schema.NullOr(Schema.String) }),
  files: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      content: Schema.NullOr(Schema.String),
      before: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
})

type SpaceRulesRequest = Schema.Schema.Type<typeof SpaceRulesRequestSchema>

function asksForItsSpace(input: {
  readonly space: {
    readonly id: string
    readonly slug: string
    readonly ownerPrincipalKind: string
    readonly ownerPrincipalId: string
  }
  readonly task: { readonly taskId: string; readonly spaceId: string }
}) {
  return Effect.gen(function* () {
    if (input.space.id === input.task.spaceId) return true
    if (
      !isAccountSpace(input.space) ||
      input.space.ownerPrincipalKind !== "context_identity"
    )
      return false
    const author = yield* (yield* TaskQueryService).getTaskAuthor(
      input.task.taskId,
    )
    return author?.contextIdentityId === input.space.ownerPrincipalId
  })
}

function ownerRequired(message: string) {
  return spaceRulesFailure("place_owner_required", message)
}

function placeOwnerAnswering(input: {
  readonly spaceId: string
  readonly rules: SpaceRules
  readonly files: ReadonlyArray<{ readonly path: string }>
  readonly widened: ReadonlyArray<PlacePermissionFact>
}) {
  return Effect.gen(function* () {
    const unowned = input.widened.filter((fact) => fact.owner === null)
    if (unowned.length > 0)
      return yield* ownerRequired(
        `No owner can be found for ${unowned.map((fact) => `${fact.placeId} on ${fact.computer}`).join(", ")}, so no one may widen its permissions in this Space.`,
      )
    const owners = [
      ...new Map(
        input.widened.flatMap((fact) =>
          fact.owner === null
            ? []
            : [[fact.owner.contextIdentityId, fact.owner] as const],
        ),
      ).values(),
    ]
    const [owner] = owners
    if (owner === undefined || owners.length > 1)
      return yield* ownerRequired(
        "A rules change that widens the permissions of several people's places is asked as one change per owner.",
      )
    const standing = yield* spaceStanding(yield* SqliteGatewayDatabase, {
      spaceId: input.spaceId,
      contextIdentityId: owner.contextIdentityId,
    })
    if (standing === null)
      return yield* ownerRequired(
        "The change widens a place whose owner is not a member of this Space, so no one here may approve it.",
      )
    if (
      !standing.administers &&
      !(yield* changesOnlyOwnPlaces({
        spaceId: input.spaceId,
        rules: input.rules,
        person: owner,
        files: input.files,
      }))
    )
      return yield* ownerRequired(
        "The place's owner may only change their own places' permissions in this Space, so ask for the widening as a change to those permissions alone.",
      )
    return owner.contextIdentityId
  })
}

export function requestSpaceRulesChange(
  input: SpaceRulesRequest & { readonly attemptId: string },
) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const queries = yield* Effect.serviceOption(TaskQueryService)
    const interactions = yield* Effect.serviceOption(TaskInteractionService)
    if (Option.isNone(queries) || Option.isNone(interactions))
      return yield* Effect.fail(
        new Error("Space rules requests require the Task services."),
      )
    const operation = yield* database.db
      .select({ taskId: executionAttempts.taskId })
      .from(executionAttempts)
      .where(eq(executionAttempts.attemptId, input.attemptId))
      .get()
    const task =
      operation === undefined
        ? Option.none()
        : yield* queries.value.getTask(operation.taskId)
    if (Option.isNone(task))
      return yield* spaceRulesFailure(
        "not_authorized",
        "The rules change does not name an admitted asking Attempt.",
      )
    return yield* requestSpaceRulesChangeFor({
      spaceId: input.spaceId,
      text: input.text,
      base: input.base,
      files: input.files,
      attemptId: input.attemptId,
      taskId: task.value.taskId,
      askedOncePerTask: false,
    })
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof SpaceRulesError
        ? cause
        : new Error("The Space rules request could not be created.", { cause }),
    ),
  )
}

export function requestSpaceRulesChangeFor(
  input: Omit<SpaceRulesRequest, "spaceSlug"> & {
    readonly taskId: string
    readonly attemptId: string
    readonly askedOncePerTask: boolean
  },
) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const queries = yield* TaskQueryService
    const interactions = yield* TaskInteractionService
    const task = yield* queries.getTask(input.taskId)
    if (Option.isNone(task))
      return yield* spaceRulesFailure(
        "not_authorized",
        "The rules change does not name an admitted asking Task.",
      )
    const space = yield* database.db
      .select()
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.id, input.spaceId))
      .get()
    if (
      space === undefined ||
      !(yield* asksForItsSpace({
        space,
        task: {
          taskId: task.value.taskId,
          spaceId: task.value.spaceRef.spaceId,
        },
      }))
    )
      return yield* spaceRulesFailure(
        "not_authorized",
        "The asking Task must belong to the Space whose rules change, or be its author's own Task asking about their account.",
      )
    const ownerId = yield* spaceAdministrator(yield* SqliteGatewayDatabase, {
      kind: space.ownerPrincipalKind,
      id: space.ownerPrincipalId,
    })
    if (ownerId === undefined)
      return yield* Effect.fail(
        new Error(
          "The Space has no current owner or collective admin to answer.",
        ),
      )
    yield* assertNoRedactionLeaks({
      value: { text: input.text, files: input.files },
    }).pipe(
      Effect.mapError((cause) =>
        spaceRulesFailure(
          "secret_in_rules",
          `The proposed change to the rules of Space ${space.id} holds a value that looks like a secret, such as an API key, and a Space's rules never hold secrets, so no approval was requested. Keep secrets in the Space's secrets instead.`,
          cause,
        ),
      ),
    )
    const proposed = yield* decodeSpaceRules(input.text).pipe(
      Effect.mapError((cause) =>
        spaceRulesFailure(
          "rules_invalid",
          "The proposed space.json is invalid; no approval was requested.",
          cause,
        ),
      ),
    )
    const stored = yield* (yield* SpaceRulesStore)
      .current(input.spaceId)
      .pipe(Effect.orElseSucceed(() => null))
    const setupComputersBefore = new Map(
      (stored?.file.plugins ?? []).map((pin) => [
        pin.id,
        JSON.stringify(pin.setupComputers),
      ]),
    )
    if (
      proposed.plugins.some(
        (pin) =>
          JSON.stringify(pin.setupComputers) !==
          setupComputersBefore.get(pin.id),
      )
    )
      return yield* spaceRulesFailure(
        "not_authorized",
        "Which computers set a plugin up is for the person to choose on the plugin's page, so no approval was requested.",
      )
    const asker = yield* spaceStanding(database, {
      spaceId: input.spaceId,
      contextIdentityId: task.value.identity.personId,
    })
    const current =
      asker?.administers === true
        ? null
        : yield* (yield* SpaceRulesStore)
            .current(input.spaceId)
            .pipe(Effect.orElseSucceed(() => null))
    const kept =
      asker?.administers === true
        ? {
            rules: proposed,
            refused: { plugins: [], agent: false, managerComputers: false },
          }
        : withoutOwnerOnlyChanges({
            before: current?.file ?? null,
            proposed,
          })
    const summary = spaceRulesChangeSummary(stored?.file ?? null, kept.rules)
    const leftOut = !ownerOnlyChangesRefused(kept.refused)
      ? null
      : ownerOnlyChangesRefusal({
          owner: (yield* spaceOwnerLabel(input.spaceId)).name,
          refused: kept.refused,
        })
    const text = leftOut === null ? input.text : spaceRulesText(kept.rules)
    if (
      leftOut !== null &&
      current !== null &&
      text === spaceRulesText(current.file) &&
      input.files.length === 0
    )
      return yield* spaceRulesFailure("not_authorized", leftOut)
    const rulesStore = yield* SpaceRulesStore
    const { policy } = yield* rulesStore.managedPolicies.forSpaceId(
      input.spaceId,
    )
    if (policy !== null) {
      const before =
        current ??
        (yield* rulesStore
          .current(input.spaceId)
          .pipe(Effect.orElseSucceed(() => null)))
      const refusal = managedRulesRefusal({
        policy,
        before: before?.file ?? null,
        after: kept.rules,
      })
      if (refusal !== undefined)
        return yield* spaceRulesFailure("managed_policy", refusal)
    }
    const widened = yield* spacePermissionWidenings({
      spaceId: input.spaceId,
      rules: kept.rules,
    })
    const addresseeId =
      widened.length === 0
        ? ownerId
        : yield* placeOwnerAnswering({
            spaceId: input.spaceId,
            rules: kept.rules,
            files: input.files,
            widened,
          })
    const request = yield* Schema.decodeUnknownEffect(SpaceRulesRequestSchema)({
      spaceId: input.spaceId,
      spaceSlug: space.slug,
      text,
      base: input.base,
      files: input.files,
    })
    const requestBody = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(GatewayJsonObjectSchema),
    )(canonicalJson(request))
    const id = `space-rules:${yield* durableIdentityDigest("space-rules-request.v2", [input.askedOncePerTask ? input.taskId : input.attemptId, canonicalJson(request)])}`
    const existing = yield* findRequestTask({
      rootId: task.value.rootRef.taskId,
      requestId: id,
    })
    if (Option.isSome(existing)) return id
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* interactions.request({
      requester: "space-rules",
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
              { kind: "context_identity", contextIdentityId: addresseeId },
            ],
          },
          scope: {
            taskId: task.value.taskId,
            attemptId: input.attemptId,
          },
          wait: true,
          spaceRulesChange: requestBody,
          presentation: isAccountSpace(space)
            ? {
                message: "Allow the proposed change to your account settings?",
                options: [
                  { id: "approve", label: "Allow the change" },
                  { id: "deny", label: "Deny" },
                ],
              }
            : {
                message: [
                  summary.length > 0
                    ? `Allow a Task to change Space "${space.slug}": ${summary.join("; ")}?`
                    : `Allow the proposed rules change in Space "${space.slug}"?`,
                  ...(widened.length > 0
                    ? [
                        `It widens what your ${widened.map((fact) => fact.placeId).join(", ")} place may do there.`,
                      ]
                    : []),
                  ...(leftOut === null ? [] : [leftOut]),
                ].join(" "),
                options: [
                  { id: "approve", label: "Allow rules change" },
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

export function prepareSpaceRulesAnswer(interaction: RuntimeInteractionRecord) {
  return Effect.gen(function* () {
    if (
      interaction.payload.spaceRulesChange === undefined ||
      !answerApproves(interaction.response)
    )
      return undefined
    const change = yield* Schema.decodeUnknownEffect(SpaceRulesRequestSchema)(
      interaction.payload.spaceRulesChange,
    )
    const proposed = yield* Effect.option(decodeSpaceRules(change.text))
    if (Option.isNone(proposed)) return undefined
    const service = yield* SpaceRulesService
    const offeredPlaces = yield* service.offeredPlaces(proposed.value)
    yield* service
      .holdSeat({
        spaceId: change.spaceId,
        text: change.text,
        offeredPlaces,
      })
      .pipe(
        Effect.catchIf(
          (cause) =>
            cause.code === "space_missing" ||
            cause.code === "rules_missing" ||
            cause.code === "rules_invalid",
          () => Effect.void,
        ),
      )
    return offeredPlaces
  })
}

const refusedRulesChangeCodes: ReadonlySet<SpaceRulesCommitError["code"]> =
  new Set([
    "base_changed",
    "not_authorized",
    "rules_invalid",
    "secret_in_rules",
    "place_owner_required",
    "managed_policy",
  ])

export function settleSpaceRulesChange(
  interaction: RuntimeInteractionRecord,
  answerer: RequestAnswerer,
  offeredPlaces: ReadonlyArray<OfferedPlaceDeclaration> | undefined,
) {
  return Effect.gen(function* () {
    if (
      interaction.payload.spaceRulesChange === undefined ||
      !answerApproves(interaction.response)
    )
      return yield* Effect.void
    const change = yield* Schema.decodeUnknownEffect(SpaceRulesRequestSchema)(
      interaction.payload.spaceRulesChange,
    )
    const addressee = interaction.addressing.addressees[0]?.principal
    const person =
      addressee === undefined
        ? null
        : { identity: addressee, personId: addressee.contextIdentityId }
    if (person === null)
      return yield* new RequestDomainRefusal({
        code: "not_authorized",
        message:
          "The rules answer must belong to its current addressed person.",
      })
    const database = yield* SqliteGatewayDatabase
    const queries = yield* TaskQueryService
    const task = yield* queries.getTask(interaction.taskId)
    if (Option.isNone(task))
      return yield* new RequestDomainRefusal({
        code: "failed",
        message: "The asking Task no longer exists.",
      })
    const space = yield* database.db
      .select()
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.id, change.spaceId))
      .get()
    if (
      space === undefined ||
      space.slug !== change.spaceSlug ||
      !(yield* asksForItsSpace({
        space,
        task: {
          taskId: task.value.taskId,
          spaceId: task.value.spaceRef.spaceId,
        },
      }))
    )
      return yield* new RequestDomainRefusal({
        code: "failed",
        message: "The rules answer does not name its asking Space.",
      })
    const owner =
      space.ownerPrincipalKind === "context_identity"
        ? space.ownerPrincipalId === person.identity.contextIdentityId
        : (yield* currentCollectiveMembers(
            database,
            space.ownerPrincipalId,
          )).some(
            (member) =>
              member.admin &&
              member.contextIdentityId === person.identity.contextIdentityId,
          )
    const rules = yield* decodeSpaceRules(change.text).pipe(
      Effect.mapError(
        () =>
          new RequestDomainRefusal({
            code: "failed",
            message: "The requested rules file is not valid.",
          }),
      ),
    )
    const instructions = change.files.find(
      (file) => file.path === SPACE_INSTRUCTIONS_PATH,
    )
    if (
      !owner &&
      !(yield* changesOnlyOwnPlaces({
        spaceId: change.spaceId,
        rules,
        person: person.identity,
        files: change.files,
      }))
    )
      return yield* new RequestDomainRefusal({
        code: "not_authorized",
        message:
          "The rules answer requires the current Space owner or collective admin, or the owner of the places whose permissions alone it changes.",
      })
    const result = yield* (yield* SpaceRulesService)
      .commit({
        personId: person.personId,
        spaceId: change.spaceId,
        rules,
        ...(instructions === undefined
          ? {}
          : { instructions: instructions.content }),
        author:
          answerer.kind === "reviewer"
            ? { kind: "reviewer", taskId: answerer.taskId }
            : { kind: "person" },
        base: change.base,
        files: change.files.filter(
          (file) => file.path !== SPACE_INSTRUCTIONS_PATH,
        ),
        offeredPlaces,
      })
      .pipe(
        Effect.catchIf(
          (cause) => refusedRulesChangeCodes.has(cause.code),
          (cause) =>
            Effect.fail(
              new RequestDomainRefusal({
                code:
                  cause.code === "base_changed" ||
                  cause.code === "not_authorized"
                    ? cause.code
                    : cause.code === "place_owner_required" ||
                        cause.code === "managed_policy"
                      ? "not_authorized"
                      : "failed",
                message: cause.message,
              }),
            ),
        ),
      )
    if (
      !result.applied &&
      !result.diagnostics.some(
        (diagnostic) =>
          diagnostic.severity === "warning" &&
          (diagnostic.code === "space_rules.queued_at_holder" ||
            diagnostic.code === "space_rules.committed_at_holder"),
      )
    )
      return yield* new RequestDomainRefusal({
        code: "failed",
        message: `The approved rules could not be applied: ${result.diagnostics
          .filter((diagnostic) => diagnostic.severity === "error")
          .map((diagnostic) => diagnostic.message)
          .join(" ")}`,
      })
    return yield* Effect.void
  })
}
