import { personRef } from "@outer/gate/contracts/context-identity"
import type { TaskView } from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option, Schedule } from "effect"
import { ComputerServiceCalls } from "#outer/fleet/computer-services"
import {
  childGatewayHandles,
  unconfirmedGatewayAttachment,
} from "#outer/handles/child-attachments"
import { observedPaths } from "#outer/handles/file-access"
import { bindHandleHome, handleHome } from "#outer/handles/home"
import {
  GatewayHandleHost,
  type HandleRequest,
  type HandleReply,
  type CheckAttachment,
  offersHandles,
  sendHandleRequest,
  unavailable,
} from "#outer/handles/peer"
import type {
  HandleServiceApi,
  HandleTurnDelivery,
} from "#outer/handles/service"
import {
  liveGatewayHandlesOfTask,
  settledGatewayTasks,
} from "#outer/handles/store"
import { LeadClients, LeadSigner } from "#outer/lead/lead-client"
import { LeadFeedMembers } from "#outer/lead/lead-feed-members"
import { TaskHolders } from "#outer/lead/task-holders"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import { keptAccess } from "#outer/spaces/space-member-access"
import { spaceStanding } from "#outer/spaces/space-standing"
import { parentTaskIdOf } from "#outer/task/core/task-parent"
import { TaskQueryService } from "#outer/task/queries/service"

type Endpoint = Pick<
  CheckAttachment,
  "serverId" | "pluginId" | "fingerprint"
> & {
  readonly argument: string
  readonly list: string | undefined
  readonly tools: ReadonlyArray<string>
  readonly routable: boolean
}
type ResolveEndpoint = (
  task: TaskView,
  serverId: string,
) => Effect.Effect<Endpoint | undefined, Error>
type Turn = Parameters<HandleTurnDelivery>[0]
type Packet<T> = T extends HandleRequest
  ? Omit<T, "protocol" | "taskId" | "spaceId" | "hostComputerId">
  : never
type Body = Packet<HandleRequest>
const refused = (message: string) => ({ kind: "refused" as const, message })
const ok = { kind: "ok" } as const
const notAvailable = () =>
  new Error(
    "The original Gateway cannot confirm this Task’s handle. Check the connection and attachment before retrying.",
  )
const failure = (answer: HandleReply) =>
  Effect.fail(
    answer.kind === "refused" ? new Error(answer.message) : notAvailable(),
  )
const sameEndpoint = (
  endpoint: Endpoint | undefined,
  attachment: Pick<CheckAttachment, "pluginId" | "fingerprint">,
) =>
  endpoint?.routable === true &&
  endpoint.pluginId === attachment.pluginId &&
  endpoint.fingerprint === attachment.fingerprint

export function routeGatewayHandles(
  local: HandleServiceApi,
  endpoint: ResolveEndpoint,
) {
  return Effect.gen(function* () {
    const db = yield* SqliteGatewayDatabase
    const holders = yield* TaskHolders
    const queries = yield* TaskQueryService
    const host = yield* GatewayHandleHost
    const context = yield* Effect.context<
      | SqliteGatewayDatabase
      | TaskHolders
      | TaskQueryService
      | GatewayHandleHost
      | LeadClients
      | LeadSigner
      | ComputerServiceCalls
      | LeadFeedMembers
    >()
    const here = yield* holders.computer.pipe(Effect.orDie)
    const locations = new Map<string, string>()
    const taskFor = (taskId: string) =>
      Effect.gen(function* () {
        const task = yield* queries.getTask(taskId)
        if (Option.isNone(task)) return yield* Effect.fail(notAvailable())
        return task.value
      }).pipe(Effect.mapError(notAvailable))
    const homeOf = (task: TaskView, create = false) =>
      Effect.gen(function* () {
        const remembered = locations.get(task.taskId)
        if (remembered) return remembered
        const home = yield* (
          create ? bindHandleHome(task) : handleHome(task)
        ).pipe(Effect.provide(context))
        if (home) locations.set(task.taskId, home)
        return home
      })
    const ownerOf = (task: TaskView) =>
      holders
        .holder({
          owner: personRef(task.identity.personId),
          taskId: task.taskId,
        })
        .pipe(Effect.map(Option.getOrUndefined))
    const permitted = (task: TaskView) =>
      Effect.gen(function* () {
        const { spaceId, personId } = task.identity
        const membership = yield* spaceStanding(db, {
          spaceId,
          contextIdentityId: personId,
        })
        if (!membership) return false
        if (
          membership.kind === "member" &&
          (yield* keptAccess(db, { spaceId, memberId: personId }))?.paused
        )
          return false
        return true
      }).pipe(Effect.orElseSucceed(() => false))
    const remote = (task: TaskView, computerId: string, body: Body) =>
      sendHandleRequest(task.identity.personId, computerId, {
        protocol: 1,
        spaceId: task.identity.spaceId,
        taskId: task.taskId,
        hostComputerId: body.kind === "deliver" ? here : computerId,
        ...body,
      }).pipe(Effect.provide(context))
    const attachments = (task: TaskView, onHost = false) =>
      Effect.gen(function* () {
        const active = yield* liveGatewayHandlesOfTask(db, task.taskId)
        const bound: Array<CheckAttachment> = []
        for (const { handle, attachment } of active) {
          const offer = yield* endpoint(task, handle.serverId)
          if (
            !offer ||
            (!onHost && !offer.routable) ||
            handle.spaceId !== task.identity.spaceId ||
            handle.personId !== task.identity.personId ||
            handle.pluginId !== offer.pluginId ||
            handle.blocksSettle ||
            attachment.releaseOn !== "task_end"
          )
            return undefined
          bound.push({
            pluginId: offer.pluginId,
            serverId: offer.serverId,
            fingerprint: offer.fingerprint,
            handleId: handle.handleId,
            attachedAtMillis: attachment.attachedAtMillis,
          })
        }
        return bound
      })
    const accepts = (
      task: TaskView,
      bindings: ReadonlyArray<CheckAttachment>,
    ) =>
      Effect.gen(function* () {
        if (!(yield* permitted(task))) return false
        for (const item of bindings)
          if (!sameEndpoint(yield* endpoint(task, item.serverId), item))
            return false
        return true
      }).pipe(Effect.orElseSucceed(() => false))
    let deliver: HandleTurnDelivery | undefined
    const turn = (notice: Turn) =>
      Effect.gen(function* () {
        if (!deliver) return false
        const task = yield* taskFor(notice.taskId)
        const original = yield* homeOf(task)
        if (original === undefined) return yield* deliver(notice)
        if (original !== here || !(yield* permitted(task))) return false
        const holder = yield* ownerOf(task)
        const onHost = !holder || holder.computer === here
        const binding = (yield* attachments(task, onHost))?.find(
          (item) =>
            item.handleId === notice.handleId &&
            item.serverId === notice.serverId,
        )
        if (!binding) return false
        if (onHost) return yield* deliver(notice)
        if (notice.mode === "interrupt") return false
        const reply = yield* remote(task, holder.computer, {
          kind: "deliver",
          mode: notice.mode,
          serverId: notice.serverId,
          handleId: notice.handleId,
          key: notice.key,
          text: notice.text,
          holderVersion: holder.version,
        })
        return reply.kind === "ok"
      }).pipe(Effect.orElseSucceed(() => false))
    const receive = (
      personId: string,
      peer: string,
      request: HandleRequest,
    ): Effect.Effect<HandleReply> =>
      Effect.gen(function* () {
        const task = yield* taskFor(request.taskId)
        const {
          taskId,
          identity: { spaceId },
        } = task
        if (
          personId !== task.identity.personId ||
          request.spaceId !== spaceId ||
          !(yield* permitted(task)) ||
          !(yield* offersHandles(personId, peer).pipe(Effect.provide(context)))
        )
          return unavailable
        const home = yield* homeOf(task)
        if (home !== request.hostComputerId) return unavailable
        const ended = task.settlement?.lifecycle === "terminal"
        if (request.kind === "check") {
          if (
            home !== here ||
            ended ||
            request.digest !== task.origin.metadata?.childGatewayHandleDigest ||
            !task.place?.list?.some((place) => place.host?.computerId === peer)
          )
            return unavailable
          const status = yield* childGatewayHandles(task).pipe(
            Effect.provide(context),
          )
          if (status === null || status === unconfirmedGatewayAttachment)
            return unavailable
          if (status !== "ready") return refused(status.refusal)
          const bindings = yield* attachments(task)
          if (!bindings?.length) return unavailable
          return {
            kind: "checked",
            attachments: bindings,
            digest: request.digest,
          } satisfies HandleReply
        }
        const holder = yield* ownerOf(task)
        if (request.kind === "deliver") {
          if (
            !deliver ||
            ended ||
            home !== peer ||
            holder?.computer !== here ||
            !holders.holdsHere(taskId) ||
            holder.version !== request.holderVersion ||
            !(yield* endpoint(task, request.serverId))?.routable
          )
            return unavailable
          return (yield* deliver({
            taskId,
            serverId: request.serverId,
            handleId: request.handleId,
            mode: request.mode,
            key: request.key,
            text: request.text,
          }))
            ? ok
            : unavailable
        }
        if (home !== here) return unavailable
        if (request.kind === "end" && ended) {
          yield* local.onTaskEnded(
            taskId,
            task.settlement?.terminalOutcome?.kind === "canceled"
              ? "canceled"
              : "settled",
          )
          return ok
        }
        if (ended || holder?.computer !== peer) return unavailable
        const current = task.attempts.at(-1)
        if (request.kind === "context" || request.kind === "call") {
          if (
            !current ||
            current.execution.attemptRef.attemptId !== request.attemptId ||
            ![
              "running",
              "waiting",
              "blocked",
              "starting",
              "queued",
              "planned",
            ].includes(current.status)
          )
            return unavailable
        }
        const active = yield* attachments(task)
        if (!active) return unavailable
        switch (request.kind) {
          case "end":
            return unavailable
          case "select": {
            const digest = yield* local.childGatewayHandleDigest({
              parentTaskId: taskId,
              identity: task.identity,
              override: request.override,
            })
            return { kind: "selected", digest } satisfies HandleReply
          }
          case "validate": {
            const message = yield* local.validateCreateNodeHandles({
              creator: task,
              nodeKey: "child",
              override: request.override,
              restricted: false,
            })
            return message ? refused(message) : ok
          }
          case "inherit": {
            const child = yield* taskFor(request.childTaskId)
            if (
              parentTaskIdOf(child) !== taskId ||
              child.identity.personId !== personId ||
              child.identity.spaceId !== spaceId ||
              child.rootRef.taskId !== task.rootRef.taskId ||
              child.settlement?.lifecycle === "terminal" ||
              (child.origin.metadata?.childGatewayHandleDigest ?? null) !==
                (request.digest ?? null)
            )
              return unavailable
            if (
              request.digest &&
              child.origin.metadata?.childGatewayComputerId !== here
            )
              return unavailable
            yield* local.inheritHandlesForTask({
              parentTaskId: taskId,
              childTask: child,
              override: request.override,
              ...(request.digest === undefined
                ? {}
                : { expectedGatewayDigest: request.digest }),
            })
            return ok
          }
          case "list": {
            const handles = (yield* local.listTaskHandles(taskId))
              .filter((item) => item.location === "gateway")
              .map((item) => ({ ...item, hostComputerId: here }))
            return { kind: "listed", handles } satisfies HandleReply
          }
          case "call": {
            const server = yield* endpoint(task, request.serverId)
            if (
              !server ||
              !sameEndpoint(server, request) ||
              !server.tools.includes(request.toolName)
            )
              return unavailable
            const id = request.args[server.argument]
            if (
              id !== undefined &&
              !active.some(
                (item) =>
                  item.serverId === request.serverId && item.handleId === id,
              )
            )
              return refused(
                "The requested Gateway handle is not attached to this Task.",
              )
            const result = yield* local.callGatewayHandleTool({
              personId,
              spaceId,
              taskId,
              attemptId: request.attemptId,
              serverId: server.serverId,
              toolName: request.toolName,
              args: request.args,
              toolCallId: request.callId,
            })
            if (Option.isNone(result)) return unavailable
            return { kind: "result", ...result.value } satisfies HandleReply
          }
          case "context": {
            const content = yield* local.contextForAttemptStart({
              taskId,
              attemptId: request.attemptId,
              turn: request.turn,
            })
            return {
              kind: "context",
              ...(content ? { content } : {}),
            } satisfies HandleReply
          }
          case "observe":
            yield* local.observeToolActivity({
              taskId,
              toolName: request.toolName,
              input: request.input,
            })
            return ok
          case "trailers":
            return {
              kind: "trailers",
              items: yield* local.drainTrailers(taskId, request.operationId),
            } satisfies HandleReply
          case "flush":
            yield* local.flushTrailersOnAttemptEnd(taskId)
            return ok
          case "settling":
            yield* local.onTaskSettling(taskId)
            return ok
          case "stop":
            yield* local.onTaskStopped(taskId, request.reason)
            return ok
          default:
            return unavailable
        }
      }).pipe(
        Effect.catch((cause) =>
          Effect.succeed(refused(messageFromUnknown(cause))),
        ),
      )
    yield* host.bind({ receive, accepts })
    const route = (taskId: string, body: Body) =>
      Effect.gen(function* () {
        const task = yield* taskFor(taskId)
        const home = yield* homeOf(task)
        if (!home || home === here) return undefined
        return yield* remote(task, home, body)
      })
    const hooks = (taskId: string, body: Body) =>
      Effect.gen(function* () {
        const address = locations.get(taskId)
        if (!address || address === here) return undefined
        return yield* route(taskId, body)
      }).pipe(Effect.orElseSucceed(() => undefined))
    const api: HandleServiceApi = {
      ...local,
      gatewayHome: (taskId) =>
        taskFor(taskId).pipe(Effect.flatMap((task) => homeOf(task))),
      setTurnDelivery: (receiver) =>
        Effect.gen(function* () {
          deliver = receiver
          yield* local.setTurnDelivery(turn)
        }),
      callGatewayHandleTool: (input) =>
        Effect.gen(function* () {
          const task = yield* taskFor(input.taskId)
          if (
            task.identity.spaceId !== input.spaceId ||
            task.identity.personId !== input.personId
          )
            return yield* Effect.fail(notAvailable())
          const server = yield* endpoint(task, input.serverId)
          if (!server) {
            if (
              input.explicitHandle &&
              task.origin.metadata?.childGatewayComputerId &&
              task.origin.metadata.childGatewayComputerId !== here
            )
              return yield* Effect.fail(notAvailable())
            return yield* local.callGatewayHandleTool(input)
          }
          if (!(yield* permitted(task)))
            return yield* Effect.fail(notAvailable())
          const create =
            input.toolName !== server.list &&
            input.args[server.argument] === undefined
          const home = yield* homeOf(task, create)
          if (!home || home === here)
            return yield* local.callGatewayHandleTool(input)
          if (!server.routable || !server.tools.includes(input.toolName))
            return yield* Effect.fail(
              new Error(
                "This handle requires its original computer. Run this Task on that computer to use it.",
              ),
            )
          const body = {
            kind: "call",
            serverId: server.serverId,
            pluginId: server.pluginId,
            fingerprint: server.fingerprint,
            attemptId: input.attemptId,
            callId: input.toolCallId ?? crypto.randomUUID(),
            toolName: input.toolName,
            args: input.args,
          } satisfies Body
          const answer = yield* remote(task, home, body).pipe(
            Effect.retry({ times: 1, schedule: Schedule.spaced("300 millis") }),
          )
          if (answer.kind !== "result") return yield* failure(answer)
          return Option.some({
            content: answer.content,
            isError: answer.isError,
            ...(answer.structuredContent
              ? { structuredContent: answer.structuredContent }
              : {}),
          })
        }),
      validateCreateNodeHandles: (input) =>
        Effect.gen(function* () {
          if (!input.override?.attach?.length) return undefined
          const response = yield* route(input.creator.taskId, {
            kind: "validate",
            override: input.override,
          })
          if (!response) return yield* local.validateCreateNodeHandles(input)
          return response.kind === "ok"
            ? undefined
            : response.kind === "refused"
              ? response.message
              : notAvailable().message
        }).pipe(Effect.orElseSucceed(() => notAvailable().message)),
      childGatewayHandleDigest: (input) =>
        Effect.gen(function* () {
          if (
            input.override?.inherit === false &&
            !input.override.attach?.length
          )
            return null
          const parent = yield* taskFor(input.parentTaskId)
          if (
            parent.identity.personId !== input.identity.personId ||
            parent.identity.spaceId !== input.identity.spaceId
          )
            return yield* Effect.fail(notAvailable())
          const answer = yield* route(input.parentTaskId, {
            kind: "select",
            ...(input.override ? { override: input.override } : {}),
          })
          if (!answer) return yield* local.childGatewayHandleDigest(input)
          if (answer.kind !== "selected") return yield* failure(answer)
          return answer.digest
        }),
      inheritHandlesForTask: (input) =>
        Effect.gen(function* () {
          if (
            input.expectedGatewayDigest === null &&
            input.override?.inherit === false &&
            !input.override.attach?.length
          )
            return
          const home = yield* api.gatewayHome(input.parentTaskId)
          if (!home || home === here) {
            yield* local.inheritHandlesForTask(input)
            if (
              home === here &&
              input.expectedGatewayDigest === undefined &&
              (yield* liveGatewayHandlesOfTask(db, input.childTask.taskId).pipe(
                Effect.mapError(notAvailable),
              )).length
            )
              yield* homeOf(input.childTask, true)
            return
          }
          const answer = yield* route(input.parentTaskId, {
            kind: "inherit",
            childTaskId: input.childTask.taskId,
            ...(input.override && { override: input.override }),
            ...(input.expectedGatewayDigest !== undefined && {
              digest: input.expectedGatewayDigest,
            }),
          })
          if (!answer || answer.kind !== "ok")
            yield* failure(answer ?? unavailable)
        }),
      listTaskHandles: (taskId) =>
        Effect.gen(function* () {
          const own = yield* local.listTaskHandles(taskId)
          const answer = yield* route(taskId, { kind: "list" })
          if (!answer)
            return own.map((item) =>
              item.location === "gateway"
                ? { ...item, hostComputerId: here }
                : item,
            )
          return [
            ...own.filter((item) => item.location !== "gateway"),
            ...(answer.kind === "listed" ? answer.handles : []),
          ]
        }).pipe(Effect.orElseSucceed(() => [])),
      contextForAttemptStart: (input) =>
        Effect.gen(function* () {
          const reply = yield* route(input.taskId, {
            kind: "context",
            attemptId: input.attemptId,
            turn: input.turn,
          })
          if (!reply) return yield* local.contextForAttemptStart(input)
          return reply.kind === "context" ? reply.content : undefined
        }).pipe(Effect.orElseSucceed(() => undefined)),
      hasHookWork: (taskId) =>
        locations.has(taskId) && locations.get(taskId) !== here
          ? Effect.succeed(true)
          : local.hasHookWork(taskId),
      observeToolActivity: (input) =>
        Effect.gen(function* () {
          if (
            locations.get(input.taskId) &&
            locations.get(input.taskId) !== here
          ) {
            const paths = observedPaths(input.input)
            const safe = {
              ...(typeof input.input.action === "string" && {
                action: input.input.action.slice(0, 64),
              }),
              files: paths.map((path) =>
                typeof path === "string"
                  ? path
                  : { alias: path.alias, path: path.path },
              ),
            }
            if (paths.length > 0)
              yield* hooks(input.taskId, {
                kind: "observe",
                toolName: input.toolName,
                input: safe,
              })
            return
          }
          yield* local.observeToolActivity(input)
        }),
      drainTrailers: (taskId, operationId) =>
        Effect.gen(function* () {
          const answer = yield* hooks(taskId, {
            kind: "trailers",
            operationId: operationId ?? crypto.randomUUID(),
          })
          if (!answer) return yield* local.drainTrailers(taskId, operationId)
          return answer.kind === "trailers" ? answer.items : []
        }),
      flushTrailersOnAttemptEnd: (taskId) =>
        Effect.gen(function* () {
          yield* hooks(taskId, { kind: "flush" })
          yield* local.flushTrailersOnAttemptEnd(taskId)
        }),
      onTaskSettling: (taskId) =>
        Effect.gen(function* () {
          yield* route(taskId, { kind: "settling" }).pipe(Effect.ignore)
          yield* local.onTaskSettling(taskId)
        }),
      onTaskStopped: (taskId, reason) =>
        Effect.gen(function* () {
          yield* route(taskId, { kind: "stop", reason }).pipe(Effect.ignore)
          yield* local.onTaskStopped(taskId, reason)
        }),
      onTaskEnded: (taskId, reason) =>
        Effect.gen(function* () {
          yield* route(taskId, { kind: "end", reason }).pipe(Effect.ignore)
          yield* local.onTaskEnded(taskId, reason)
          locations.delete(taskId)
        }),
    }
    yield* Effect.gen(function* () {
      for (const { taskId } of yield* settledGatewayTasks(db)) {
        const task = yield* taskFor(taskId).pipe(Effect.option)
        if (
          Option.isNone(task) ||
          task.value.settlement?.lifecycle !== "terminal"
        )
          continue
        yield* local.onTaskEnded(
          taskId,
          task.value.settlement?.terminalOutcome?.kind === "canceled"
            ? "canceled"
            : "settled",
        )
        locations.delete(taskId)
      }
    }).pipe(
      Effect.ignore,
      Effect.repeat(Schedule.spaced("3 seconds")),
      Effect.forkScoped,
    )
    return api
  })
}
