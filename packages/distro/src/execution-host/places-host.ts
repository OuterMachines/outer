import { activeOfflineBirth } from "#outer/lead/offline-task"
import { OfflinePlace } from "#outer/execution-host/task-place"
import { approveOfflinePlace } from "#outer/execution-host/offline-place"
import type { OfflineScope } from "#outer/lead/offline-access"
import {
  gatewayIsStopping,
  GATEWAY_STOPPING_MESSAGE,
} from "#outer/runtime/gateway-started"
import type {
  PlaceNoticePeerReply,
  PlaceNoticePeerRequest,
  PlacePeerReply,
  PlacePeerRequest,
} from "@outer/gate/contracts/place-peer"
import { OUTSIDE_SANDBOX_PERMISSION } from "@outer/gate/contracts/place-server"
import { FolderContentService } from "@outer/services/folder-content"
import {
  leadTaskHolderKey,
  LeadTaskHolderSchema,
} from "@outer/gate/contracts/lead"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Clock, Duration, Effect, Option, Schema } from "effect"
import { AppPlaces } from "#outer/app-places/app-places"
import {
  askedCommandsText,
  commandPermission,
} from "#outer/execution-host/command-permissions"
import {
  changesWork,
  commandTransferOperation,
  copiedTaskRelease,
} from "#outer/execution-host/places-peer-link"
import { TaskPlaces } from "#outer/execution-host/task-places"
import { outerLeadObjects } from "#outer/lead/lead-schema"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import {
  checkedPlaceSettings,
  placePermission,
} from "#outer/runtime/services/permission-authorization"
import { TaskQueryService } from "#outer/task/queries/service"

const taskOfPerson = (taskId: string, personId: string) =>
  Effect.gen(function* () {
    const found = yield* (yield* TaskQueryService)
      .getTask(taskId)
      .pipe(Effect.orElseSucceed(() => Option.none()))
    return Option.isSome(found) && found.value.identity.personId === personId
      ? found.value
      : null
  })

const CLAIM_REACHED_WITHIN_MILLIS = 5_000
const CLAIM_POLL = Duration.millis(100)

const decodeHolder = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadTaskHolderSchema),
)

const claimRefusal = (input: {
  readonly exact: boolean
  readonly endingFor: string | undefined
  readonly taskId: string
  readonly fromComputer: string
  readonly claim:
    | { readonly revision: number; readonly owner?: string }
    | undefined
}) =>
  Effect.gen(function* () {
    const claim = input.claim
    if (claim === undefined)
      return `${input.fromComputer} no longer holds Task ${input.taskId}, so this computer changed nothing for it here.`
    const database = yield* SqliteGatewayDatabase
    const read = database.db
      .select({
        valueJson: outerLeadObjects.valueJson,
        revision: outerLeadObjects.revision,
      })
      .from(outerLeadObjects)
      .where(
        claim.owner === undefined
          ? eq(outerLeadObjects.key, leadTaskHolderKey(input.taskId))
          : and(
              eq(outerLeadObjects.owner, claim.owner),
              eq(outerLeadObjects.key, leadTaskHolderKey(input.taskId)),
            ),
      )
      .all()
      .pipe(Effect.orElseSucceed(() => []))
    const reached = (rows: ReadonlyArray<{ readonly revision: number }>) =>
      rows.some((row) => row.revision >= claim.revision)
    let rows = yield* read
    const startedAt = yield* Clock.currentTimeMillis
    while (
      !reached(rows) &&
      (yield* Clock.currentTimeMillis) - startedAt < CLAIM_REACHED_WITHIN_MILLIS
    ) {
      yield* Effect.sleep(CLAIM_POLL)
      rows = yield* read
    }
    if (!reached(rows))
      return `This computer's copy did not reach the claim on Task ${input.taskId} the call was made under within ${CLAIM_REACHED_WITHIN_MILLIS / 1000} seconds, so nothing ran here.`
    if (input.endingFor !== undefined) {
      if (!rows.some((row) => row.revision === claim.revision))
        return "The Task's holder changed after this computer was asked to close its place."
      if (rows.some((row) => row.valueJson === "null")) {
        const task = yield* taskOfPerson(input.taskId, input.endingFor)
        if (task?.settlement?.lifecycle === "terminal") {
          const released = yield* copiedTaskRelease(
            input.taskId,
            input.fromComputer,
          )
          if (
            released !== undefined &&
            released.owner === claim.owner &&
            released.revision === claim.revision
          )
            return null
        }
        return "This computer has not confirmed the Task ended and its holder released it, so the place stayed open."
      }
    }
    const holds = rows.some(
      (row) =>
        (!input.exact || row.revision === claim.revision) &&
        Option.match(decodeHolder(row.valueJson), {
          onNone: () => false,
          onSome: (holder) => holder.computer === input.fromComputer,
        }),
    )
    return holds
      ? null
      : `${input.fromComputer} no longer holds Task ${input.taskId}; this computer's copy shows another computer holding it, so nothing was changed here.`
  })

export function answerPlaceFromPeer(input: {
  readonly personId: string
  readonly fromComputer: string
  readonly offline?: OfflineScope
  readonly request: PlacePeerRequest
}) {
  return Effect.gen(function* () {
    if (input.request.person.contextIdentityId !== input.personId)
      return {
        kind: "refused",
        message: "A computer passes on only its own person's calls.",
      } satisfies PlacePeerReply
    const knownTask = yield* (yield* TaskQueryService)
      .getTask(input.request.taskId)
      .pipe(Effect.orElseSucceed(() => null))
    if (knownTask === null)
      return {
        kind: "refused",
        message: "This computer could not verify the Task's owner.",
      } satisfies PlacePeerReply
    const approved =
      input.offline === undefined
        ? undefined
        : yield* approveOfflinePlace({
            request: input.request,
            offline: input.offline,
            fromComputer: input.fromComputer,
            spaceId: Option.getOrUndefined(knownTask)?.spaceRef.spaceId,
          })
    if (
      (input.offline !== undefined ||
        input.request.offlineBirth !== undefined) &&
      !approved
    )
      return {
        kind: "refused",
        message:
          "Offline execution requires a current grant for this Task, Space, sandboxed place and its files.",
      } satisfies PlacePeerReply
    if (
      Option.isSome(knownTask) &&
      knownTask.value.identity.personId !== input.personId
    )
      return {
        kind: "refused",
        message: "A computer passes on only its own person's calls.",
      } satisfies PlacePeerReply
    const action = input.request.action
    const changes = changesWork(action)
    if (changes && action.kind !== "close" && (yield* gatewayIsStopping))
      return {
        kind: "refused",
        message: GATEWAY_STOPPING_MESSAGE,
      } satisfies PlacePeerReply
    const closingConfirmedBirth =
      action.kind === "close" &&
      action.settled &&
      action.terminal &&
      input.request.claim === undefined &&
      Option.isSome(knownTask) &&
      knownTask.value.settlement?.lifecycle === "terminal" &&
      (yield* activeOfflineBirth(
        yield* SqliteGatewayDatabase,
        input.personId,
        input.request.taskId,
        input.fromComputer,
        "confirmed",
      ).pipe(Effect.orElseSucceed(() => undefined))) !== undefined
    const refusal =
      approved?.fresh !== true &&
      !closingConfirmedBirth &&
      (approved !== undefined || changes || action.kind === "tools")
        ? yield* claimRefusal({
            exact:
              approved !== undefined ||
              commandTransferOperation(action) !== undefined,
            endingFor:
              action.kind === "close" && action.settled
                ? input.personId
                : undefined,
            taskId: input.request.taskId,
            fromComputer: input.fromComputer,
            claim: input.request.claim,
          })
        : null
    if ((changes || approved !== undefined) && refusal !== null)
      return { kind: "refused", message: refusal } satisfies PlacePeerReply
    if (
      action.kind === "app_place" ||
      action.kind === "app_place.await" ||
      action.kind === "app_place.read"
    ) {
      const apps = yield* Effect.serviceOption(AppPlaces)
      return Option.isNone(apps)
        ? ({
            kind: "refused",
            message: "This computer runs no apps as places.",
          } satisfies PlacePeerReply)
        : yield* apps.value.host({
            personId: input.personId,
            taskId: input.request.taskId,
            placeId: input.request.placeId,
            action,
          })
    }
    const places = yield* TaskPlaces
    const content = yield* Effect.serviceOption(FolderContentService)
    const folders = yield* Effect.serviceOption(SpaceFolderRuntimeService)
    const context = yield* Effect.context<
      Effect.Services<ReturnType<typeof placePermission>> | TaskQueryService
    >()
    const hosted = Option.isNone(folders)
      ? null
      : {
          used: (folderIds: ReadonlyArray<string>) =>
            taskOfPerson(input.request.taskId, input.personId).pipe(
              Effect.flatMap((task) =>
                task === null
                  ? Effect.void
                  : folders.value.hostedFolderFill.used({
                      personId: input.personId,
                      spaceId: task.spaceRef.spaceId,
                      folderIds,
                    }),
              ),
              Effect.provide(context),
            ),
          listed: folders.value.hostedFolderFill.listed,
          hold: folders.value.hostedFolderFill.hold,
          release: folders.value.hostedFolderFill.release,
        }
    return yield* places
      .host({
        fromComputer: input.fromComputer,
        personId: input.personId,
        taskId: input.request.taskId,
        placeId: input.request.placeId,
        action,
        holds: refusal === null,
        content: Option.getOrNull(content),
        hosted,
        bases: Option.isSome(folders)
          ? {
              apply:
                approved === undefined &&
                input.request.claim !== undefined &&
                refusal === null
                  ? folders.value.applyHostedFolderBase
                  : () => Effect.succeed(undefined),
              keep: folders.value.keepHostedFolderBase,
              used: folders.value.hostedFolderBasesUsed,
            }
          : null,
        judge: {
          authorize: (asked) =>
            Effect.gen(function* () {
              const task = yield* taskOfPerson(
                input.request.taskId,
                input.personId,
              )
              if (
                approved &&
                (!(yield* approved.valid) ||
                  asked.permission === OUTSIDE_SANDBOX_PERMISSION ||
                  asked.place.placeId !== approved.placeId)
              )
                return {
                  allowed: false,
                  message: "This call is outside the offline permission.",
                }
              if (task === null && !approved)
                return {
                  allowed: false,
                  message: `This computer holds no Task ${input.request.taskId} of this person to run a call for.`,
                }
              const resolved =
                task === null
                  ? approved === undefined
                    ? {
                        kind: "refused" as const,
                        message: "This computer cannot verify this Task.",
                      }
                    : {
                        kind: "resolved" as const,
                        ...(yield* checkedPlaceSettings(approved)),
                      }
                  : yield* placePermission({
                      taskId: task.taskId,
                      spaceId: task.spaceRef.spaceId,
                      placeId: asked.place.placeId,
                      computerId: asked.place.computerId,
                    })
              if (resolved.kind === "refused")
                return { allowed: false, message: resolved.message }
              const choice = resolved.settings.choice
              const unconfinedCommand =
                "placeCheck" in resolved &&
                resolved.placeCheck.managedPolicy?.limits.commandSandbox !==
                  "workspace_write"
              const outside = asked.permission === OUTSIDE_SANDBOX_PERMISSION
              if (asked.permission === "bash" || outside) {
                const decided = yield* commandPermission(
                  asked.scratch === undefined
                    ? {
                        commands: asked.patterns,
                        settings: resolved.settings,
                      }
                    : {
                        commands: asked.patterns,
                        settings: resolved.settings,
                        scratch: asked.scratch,
                      },
                )
                if (decided.decision === "forbidden")
                  return {
                    allowed: false,
                    message: `Permission denied: a command rule of ${asked.place.name} forbids ${askedCommandsText({ commands: asked.patterns, asked: decided.asked })}.`,
                  }
                if (decided.decision === "allow")
                  return choice === "full_access" ||
                    (!outside && asked.review?.full !== true)
                    ? unconfinedCommand
                      ? { allowed: true, outsideSandbox: true as const }
                      : { allowed: true }
                    : unconfinedCommand
                      ? {
                          allowed: false,
                          asks: choice,
                          outsideSandbox: true as const,
                        }
                      : { allowed: false, asks: choice }
                if (choice === "full_access")
                  return {
                    allowed: false,
                    message: `Full access asks no one, so a command a command rule of ${asked.place.name} asks about is refused.`,
                  }
                return unconfinedCommand
                  ? {
                      allowed: false,
                      asks: choice,
                      outsideSandbox: true as const,
                    }
                  : { allowed: false, asks: choice }
              }
              if (choice === "full_access") return { allowed: true }
              return { allowed: false, asks: choice }
            }).pipe(
              Effect.provide(context),
              Effect.catchCause(() =>
                Effect.succeed({
                  allowed: false,
                  message: `${asked.place.name}'s rules could not decide on this call.`,
                }),
              ),
            ),
        },
      })
      .pipe(Effect.provideService(OfflinePlace, approved))
  })
}

export function answerPlaceNoticeFromPeer(input: {
  readonly personId: string
  readonly offline?: OfflineScope
  readonly fromComputer?: string
  readonly request: PlaceNoticePeerRequest
}) {
  return Effect.gen(function* () {
    if (input.request.person.contextIdentityId !== input.personId)
      return { kind: "unknown" } satisfies PlaceNoticePeerReply
    const task = yield* taskOfPerson(input.request.taskId, input.personId)
    if (
      task === null ||
      (input.offline &&
        (input.offline.host !== input.fromComputer ||
          !input.offline.noticesOnly ||
          !(yield* input.offline.valid) ||
          !input.offline.spaces.some(
            (space) =>
              space.spaceId === task.spaceRef.spaceId &&
              space.placeIds.length > 0,
          )))
    )
      return { kind: "unknown" } satisfies PlaceNoticePeerReply
    const told = yield* (yield* TaskPlaces).notice({
      taskId: task.taskId,
      key: input.request.key,
      text: input.request.text,
    })
    return { kind: told ? "told" : "unknown" } satisfies PlaceNoticePeerReply
  })
}
