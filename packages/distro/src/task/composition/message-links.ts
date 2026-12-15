import type {
  MessageLink,
  MessageSentLink,
} from "@outer/gate/contracts/message-send"
import type { ServedPortRef } from "@outer/gate/contracts/served-port"
import { Effect, Option, Predicate } from "effect"
import { fetchLinkPreview } from "#outer/conversation/link-preview"
import { TaskPlaces } from "#outer/execution-host/task-places"
import { servedPortKey } from "#outer/network-options/served-ports"
import { NetworkOptions } from "#outer/network-options/service"
import type { StoredTask } from "#outer/task/persistence/task-attempts"
import { taskVerbRefusal } from "#outer/task/composition/schema-refusal"
import type { TaskQueryApi } from "#outer/task/queries/service"

function servedPortPlainAddress(ref: ServedPortRef) {
  return Effect.gen(function* () {
    const places = yield* Effect.serviceOption(TaskPlaces)
    const networkOptions = yield* Effect.serviceOption(NetworkOptions)
    if (Option.isNone(places) || Option.isNone(networkOptions))
      return Option.none<string>()
    const state = yield* places.value.servedPort(ref)
    if (state === null) return Option.none<string>()
    return yield* networkOptions.value.servedPorts.plainAddress(
      servedPortKey({ ...ref, placeId: state.placeId ?? ref.placeId }),
    )
  })
}

function refusal(message: string) {
  return taskVerbRefusal(message)
}

function defaultPlaceOf(taskId: string) {
  return Effect.gen(function* () {
    const places = yield* Effect.serviceOption(TaskPlaces)
    return Option.isNone(places)
      ? undefined
      : yield* places.value.defaultPlace(taskId)
  })
}

function namedPlaceOf(taskId: string, named: string) {
  return Effect.gen(function* () {
    const places = yield* Effect.serviceOption(TaskPlaces)
    if (Option.isNone(places)) return named
    const key = yield* places.value
      .keyOf(taskId, named)
      .pipe(
        Effect.mapError(
          (failure) => new Error(`link_place_unknown: ${failure.message}`),
        ),
      )
    return yield* places.value.nameOf(taskId, key)
  })
}

function openPlaceOf(taskId: string, port: number) {
  return Effect.gen(function* () {
    const places = yield* Effect.serviceOption(TaskPlaces)
    if (Option.isNone(places)) return undefined
    const open = (yield* places.value.portsOf(taskId)).flatMap((state) =>
      state.taskId === taskId && state.port === port && state.placeId !== null
        ? [state.placeId]
        : [],
    )
    return open.length === 1 ? open[0] : undefined
  })
}

function servedPortLink(input: {
  readonly taskQueries: Pick<TaskQueryApi, "getTask">
  readonly sender: StoredTask
  readonly link: Extract<MessageLink, { readonly port: number }>
}) {
  return Effect.gen(function* () {
    const taskId = input.link.taskId ?? input.sender.taskId
    if (taskId !== input.sender.taskId) {
      const runs = yield* input.taskQueries
        .getTask(taskId)
        .pipe(
          Effect.mapError((cause) =>
            Predicate.isError(cause) ? cause : new Error(String(cause)),
          ),
        )
      if (
        Option.isNone(runs) ||
        runs.value.identity.personId !== input.sender.identity.personId
      )
        return yield* refusal(
          `link_task_unknown: ${taskId} is not a Task of the person this Task runs as, so its port cannot be linked. Nothing was sent.`,
        )
    }
    const placeId =
      (input.link.placeId === undefined
        ? undefined
        : yield* namedPlaceOf(taskId, input.link.placeId)) ??
      (yield* openPlaceOf(taskId, input.link.port)) ??
      (yield* defaultPlaceOf(taskId))
    if (placeId === undefined)
      return yield* refusal(
        `link_place_unknown: Task ${taskId} has no default Place to read here; name the place its server runs in with placeId. Nothing was sent.`,
      )
    return {
      kind: "port",
      port: { taskId, placeId, port: input.link.port },
      title: input.link.title,
    } satisfies MessageSentLink
  })
}

export function resolveMessageLinks(input: {
  readonly taskQueries: Pick<TaskQueryApi, "getTask">
  readonly sender: StoredTask
  readonly attemptId: string
  readonly toolCallId?: string
  readonly links: ReadonlyArray<MessageLink>
}) {
  return Effect.forEach(
    input.links,
    (link, index) =>
      "port" in link
        ? servedPortLink({
            taskQueries: input.taskQueries,
            sender: input.sender,
            link,
          })
        : fetchLinkPreview({
            taskId: input.sender.taskId,
            attemptId: input.attemptId,
            ...(input.toolCallId === undefined
              ? {}
              : { toolCallId: input.toolCallId }),
            spaceId: input.sender.identity.spaceId,
            url: link.url,
            index,
          }).pipe(
            Effect.map(
              (preview): MessageSentLink => ({
                kind: "web",
                url: link.url,
                title: link.title ?? preview.title,
                image: preview.image,
                ...(preview.icon === null ? {} : { icon: preview.icon }),
              }),
            ),
          ),
    { concurrency: 4 },
  )
}

export function linksAsText(links: ReadonlyArray<MessageSentLink>) {
  return Effect.forEach(links, (link) =>
    link.kind === "web"
      ? Effect.succeed(
          link.title === null ? link.url : `${link.title}: ${link.url}`,
        )
      : servedPortPlainAddress(link.port).pipe(
          Effect.map((address) =>
            Option.isSome(address)
              ? `${link.title}: ${address.value}`
              : link.title,
          ),
        ),
  ).pipe(Effect.map((lines) => lines.join("\n")))
}

export function textWithLinks(
  text: string,
  links: ReadonlyArray<MessageSentLink> | undefined,
) {
  return links === undefined || links.length === 0
    ? Effect.succeed(text)
    : linksAsText(links).pipe(Effect.map((lines) => `${text}\n\n${lines}`))
}
