import type { TaskTriggerEvent } from "@outer/gate/contracts/task-trigger"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option, Predicate } from "effect"
import {
  type LoadedPlugin,
  type LoadedPluginsApi,
  LoadedPluginsBinding,
} from "#outer/plugins/loaded-plugins-service"
import { pluginAccountRows } from "#outer/plugins/plugin-accounts"
import { spaceStanders } from "#outer/spaces/space-standing"

export type DeliverySenderAccount = {
  readonly personId: string
}

type SourceActor = {
  readonly linkedSetting: string | null
  readonly linkedAccount: boolean
  readonly lowercase: boolean
  readonly stripPrefix: RegExp | null
}

function senderIdOf(event: TaskTriggerEvent) {
  return event.kind === "source" &&
    Predicate.isObject(event.actor) &&
    Predicate.hasProperty(event.actor, "id") &&
    Predicate.isString(event.actor.id)
    ? Option.some(event.actor.id)
    : Option.none<string>()
}

function sourceActorOf(
  plugin: LoadedPlugin,
  source: { readonly bundle: string; readonly event?: string },
): Option.Option<SourceActor> {
  const actor =
    plugin.artifact.contributions.contributes.triggerSurface?.contribution.sources.find(
      (candidate) =>
        candidate.bundle === source.bundle &&
        (source.event === undefined
          ? candidate.actor?.linkedSetting !== undefined ||
            candidate.actor?.linkedAccount === true
          : candidate.event === source.event),
    )?.actor
  if (actor?.linkedSetting === undefined && actor?.linkedAccount !== true)
    return Option.none()
  const stripPrefix = actor.idNormalization?.stripPrefix
  return Option.some({
    linkedSetting: actor.linkedSetting ?? null,
    linkedAccount: actor.linkedAccount === true,
    lowercase: actor.idNormalization?.lowercase === true,
    stripPrefix:
      stripPrefix === undefined ? null : new RegExp(`^(?:${stripPrefix})`, "u"),
  })
}

function normalizedId(actor: SourceActor, id: string) {
  const trimmed = id.trim()
  const cased = actor.lowercase ? trimmed.toLowerCase() : trimmed
  return actor.stripPrefix === null
    ? cased
    : cased.replace(actor.stripPrefix, "")
}

function linkedIds(plugin: LoadedPlugin, setting: string | null) {
  if (setting === null) return []
  const listed = plugin.places.find((place) => place.account)?.options?.[
    setting
  ]
  return Array.isArray(listed) ? listed.filter(Predicate.isString) : []
}

function accountLogins(input: {
  readonly person: string
  readonly plugin: LoadedPlugin
  readonly actor: SourceActor
}) {
  return input.actor.linkedAccount
    ? pluginAccountRows(input.person, input.plugin.pluginId).pipe(
        Effect.map((rows) => rows.map((row) => row.identity)),
      )
    : Effect.succeed([])
}

function personLinked(input: {
  readonly loaded: LoadedPluginsApi
  readonly person: string
  readonly event: { readonly bundle: string; readonly event?: string }
  readonly sender: string
}) {
  return Effect.gen(function* () {
    const pins = yield* input.loaded.accountPinsFor({ person: input.person })
    const sources = pins.flatMap((pin) =>
      "artifact" in pin
        ? Option.match(sourceActorOf(pin, input.event), {
            onNone: () => [],
            onSome: (actor) => [{ pin, actor }],
          })
        : [],
    )
    const linked = yield* Effect.forEach(sources, ({ pin, actor }) =>
      accountLogins({ person: input.person, plugin: pin, actor }).pipe(
        Effect.map((logins) =>
          [...linkedIds(pin, actor.linkedSetting), ...logins].some(
            (login) =>
              normalizedId(actor, login) === normalizedId(actor, input.sender),
          ),
        ),
      ),
    )
    return linked.includes(true)
  })
}

export function linkedOnChannel(input: {
  readonly person: string
  readonly channel: string
  readonly sender: string
}) {
  return Effect.gen(function* () {
    const binding = yield* Effect.serviceOption(LoadedPluginsBinding)
    const loaded = Option.isSome(binding)
      ? yield* binding.value.poll
      : Option.none<LoadedPluginsApi>()
    if (Option.isNone(loaded)) return false
    return yield* personLinked({
      loaded: loaded.value,
      person: input.person,
      event: { bundle: input.channel },
      sender: input.sender,
    })
  })
}

export function deliverySenderAccount(input: {
  readonly personId: string
  readonly spaceId: string
  readonly event: TaskTriggerEvent
}) {
  return Effect.gen(function* () {
    const none = Option.none<DeliverySenderAccount>()
    const event = input.event
    const sender = senderIdOf(event)
    if (event.kind !== "source" || Option.isNone(sender)) return none
    const binding = yield* Effect.serviceOption(LoadedPluginsBinding)
    const loaded = Option.isSome(binding)
      ? yield* binding.value.poll
      : Option.none<LoadedPluginsApi>()
    if (Option.isNone(loaded)) return none
    const linkedBy = (person: string) =>
      personLinked({
        loaded: loaded.value,
        person,
        event,
        sender: sender.value,
      })
    if (yield* linkedBy(input.personId))
      return Option.some({ personId: input.personId })
    const standers = yield* spaceStanders(
      yield* SqliteGatewayDatabase,
      input.spaceId,
    )
    const linkers = yield* Effect.filter(
      standers
        .map((stander) => stander.contextIdentityId)
        .filter((person) => person !== input.personId),
      linkedBy,
    )
    const [only] = linkers
    if (only === undefined || linkers.length > 1) return none
    return Option.some({ personId: only })
  })
}
