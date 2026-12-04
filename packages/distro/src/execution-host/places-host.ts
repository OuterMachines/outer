import type {
  PlaceNoticePeerReply,
  PlaceNoticePeerRequest,
  PlacePeerReply,
  PlacePeerRequest,
} from "@outer/gate/contracts/place-peer"
import { OUTSIDE_SANDBOX_PERMISSION } from "@outer/gate/contracts/place-server"
import { FolderContentService } from "@outer/services/folder-content"
import { Effect, Option } from "effect"
import { AppPlaces } from "#outer/app-places/app-places"
import {
  askedCommandsText,
  commandPermission,
} from "#outer/execution-host/command-permissions"
import { TaskPlaces } from "#outer/execution-host/task-places"
import { placePermission } from "#outer/runtime/services/permission-authorization"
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

export function answerPlaceFromPeer(input: {
  readonly personId: string
  readonly fromComputer: string
  readonly request: PlacePeerRequest
}) {
  return Effect.gen(function* () {
    if (input.request.person.contextIdentityId !== input.personId)
      return {
        kind: "refused",
        message: "A computer passes on only its own person's calls.",
      } satisfies PlacePeerReply
    const action = input.request.action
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
    const context = yield* Effect.context<
      Effect.Services<ReturnType<typeof placePermission>> | TaskQueryService
    >()
    return yield* places.host({
      fromComputer: input.fromComputer,
      personId: input.personId,
      taskId: input.request.taskId,
      placeId: input.request.placeId,
      action,
      content: Option.getOrNull(content),
      judge: {
        authorize: (asked) =>
          Effect.gen(function* () {
            const task = yield* taskOfPerson(
              input.request.taskId,
              input.personId,
            )
            if (task === null)
              return {
                allowed: false,
                message: `This computer holds no Task ${input.request.taskId} of this person to run a call for.`,
              }
            const resolved = yield* placePermission({
              taskId: task.taskId,
              spaceId: task.spaceRef.spaceId,
              placeId: asked.place.placeId,
              computerId: asked.place.computerId,
            })
            if (resolved.kind === "refused")
              return { allowed: false, message: resolved.message }
            const choice = resolved.settings.choice
            const outside = asked.permission === OUTSIDE_SANDBOX_PERMISSION
            if (asked.permission === "bash" || outside) {
              const decided = yield* commandPermission({
                commands: asked.patterns,
                settings: resolved.settings,
              })
              if (decided.decision === "forbidden")
                return {
                  allowed: false,
                  message: `Permission denied: a command rule of ${asked.place.name} forbids ${askedCommandsText({ commands: asked.patterns, asked: decided.asked })}.`,
                }
              if (decided.decision === "allow")
                return choice === "full_access" ||
                  (!outside && asked.review?.full !== true)
                  ? { allowed: true }
                  : { allowed: false, asks: choice }
              if (choice === "full_access")
                return {
                  allowed: false,
                  message: `Full access asks no one, so a command a command rule of ${asked.place.name} asks about is refused.`,
                }
              return { allowed: false, asks: choice }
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
  })
}

export function answerPlaceNoticeFromPeer(input: {
  readonly personId: string
  readonly request: PlaceNoticePeerRequest
}) {
  return Effect.gen(function* () {
    if (input.request.person.contextIdentityId !== input.personId)
      return { kind: "unknown" } satisfies PlaceNoticePeerReply
    const task = yield* taskOfPerson(input.request.taskId, input.personId)
    if (task === null) return { kind: "unknown" } satisfies PlaceNoticePeerReply
    const told = yield* (yield* TaskPlaces).notice({
      taskId: task.taskId,
      key: input.request.key,
      text: input.request.text,
    })
    return { kind: told ? "told" : "unknown" } satisfies PlaceNoticePeerReply
  })
}
