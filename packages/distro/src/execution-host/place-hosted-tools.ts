import type {
  PlaceDeclaration,
  PlaceHostedTools,
} from "@outer/gate/contracts/place"
import type { PlaceToolServerSpec } from "@outer/services/place"
import { placeHostRefusal } from "@outer/gate/contracts/space-places"
import type {
  PlaceDescription,
  TaskPlacesApi,
} from "#outer/execution-host/task-places"
import { Effect } from "effect"

export type HostedToolsAsked = {
  readonly tools: PlaceHostedTools
  readonly revision: string
  readonly toolServer?: PlaceToolServerSpec
}

type CounterpartFailure = {
  readonly reason: string
  readonly revision: string
}

const counterpartFailures = new Map<string, CounterpartFailure>()
const matchesPerSystem = new Map<string, string | null>()
const MATCHES_KEPT = 512

const counterpartKey = (runtimePack: string, target: string) =>
  `${runtimePack}\u0000${target}`

function noteCounterpartFailed(input: {
  readonly runtimePack: string
  readonly target: string
  readonly reason: string
  readonly revision: string
}) {
  counterpartFailures.set(counterpartKey(input.runtimePack, input.target), {
    reason: input.reason,
    revision: input.revision,
  })
}

function counterpartFailure(input: {
  readonly runtimePack: string | undefined
  readonly target: string
  readonly revision: string
}) {
  if (input.runtimePack === undefined) return undefined
  const key = counterpartKey(input.runtimePack, input.target)
  const failed = counterpartFailures.get(key)
  if (failed === undefined) return undefined
  if (failed.revision === input.revision) return failed.reason
  counterpartFailures.delete(key)
  return undefined
}

function matchOnSystem(
  tools: PlaceHostedTools,
  place: Pick<PlaceDeclaration, "target" | "cannot" | "displayName">,
) {
  const key = JSON.stringify([
    tools.targets,
    tools.needs,
    place.target,
    place.displayName,
    place.cannot,
  ])
  const kept = matchesPerSystem.get(key)
  if (kept !== undefined) return kept ?? undefined
  const refusal = placeHostRefusal(tools, place)
  if (matchesPerSystem.size >= MATCHES_KEPT) matchesPerSystem.clear()
  matchesPerSystem.set(key, refusal ?? null)
  return refusal
}

export function hostedToolsRefusal(
  asked: HostedToolsAsked,
  place: Pick<PlaceDeclaration, "target" | "cannot" | "displayName"> | null,
) {
  if (place === null) return undefined
  return (
    matchOnSystem(asked.tools, place) ??
    counterpartFailure({
      runtimePack: asked.tools.runtimePack,
      target: place.target,
      revision: asked.revision,
    })
  )
}

const article = (word: string) => (/^[aeiou]/iu.test(word) ? "an" : "a")

function runsIn(tool: string, group: boolean, hosts: ReadonlyArray<string>) {
  if (hosts.length === 0) return `no place in this Space hosts ${tool}.`
  const listed =
    hosts.length === 1
      ? hosts[0]
      : `${hosts.slice(0, -1).join(", ")} and ${hosts.at(-1)}`
  return `${tool} ${group ? "run" : "runs"} in ${listed}.`
}

export function notHostedSentence(input: {
  readonly tool: string
  readonly group: boolean
  readonly place: string
  readonly app: string | undefined
  readonly reason: string | undefined
  readonly hosts: ReadonlyArray<string>
}) {
  const where = runsIn(input.tool, input.group, input.hosts)
  if (input.app !== undefined)
    return `${input.place} is ${article(input.app)} ${input.app} app, so it runs only its own tools; ${where}`
  const reason = (input.reason ?? "").trim()
  const why =
    reason.length === 0
      ? `${input.place} does not host ${input.tool}`
      : /^[A-Z]/u.test(reason)
        ? `${input.place} does not host ${input.tool}. ${reason.replace(/[.]$/u, "")}`
        : `${input.place} does not host ${input.tool}: ${reason.replace(/[.]$/u, "")}`
  return `${why}, so nothing ran; ${where}`
}

export function hostedCallRefusal(input: {
  readonly places: TaskPlacesApi
  readonly taskId: string
  readonly placeId: string
  readonly shown: string | undefined
  readonly tool: string
  readonly hosted: HostedToolsAsked
}) {
  return Effect.gen(function* () {
    const app = yield* input.places.appPlace(input.taskId, input.placeId)
    const reason = app
      ? undefined
      : hostedToolsRefusal(
          input.hosted,
          yield* input.places.declarationOf(input.taskId, input.placeId, {
            refusedToo: true,
          }),
        )
    if (!app && reason === undefined) return undefined
    const shown =
      input.shown ?? (yield* input.places.giveName(input.taskId, input.placeId))
    const machines = yield* input.places
      .describe(input.taskId, { hosted: input.hosted, machinesOnly: true })
      .pipe(Effect.orElseSucceed((): ReadonlyArray<PlaceDescription> => []))
    const hosts = machines.flatMap((place) =>
      place.notHosting === undefined && place.refusal === null
        ? [place.placeId]
        : [],
    )
    const kind = app
      ? ((yield* input.places
          .describe(input.taskId, { only: shown })
          .pipe(
            Effect.orElseSucceed((): ReadonlyArray<PlaceDescription> => []),
          )).find((place) => place.app !== undefined)?.app ?? "outside")
      : undefined
    const named = input.hosted.tools.tools.includes(input.tool)
    return notHostedSentence({
      tool: named ? input.tool : input.hosted.tools.name,
      group: !named,
      place: shown,
      app: kind,
      reason,
      hosts,
    })
  })
}

export function noteCounterpartFailure(input: {
  readonly places: TaskPlacesApi
  readonly taskId: string
  readonly placeId: string
  readonly hosted: HostedToolsAsked
  readonly message: string
}) {
  const pack = input.hosted.tools.runtimePack
  if (
    pack === undefined ||
    !input.message.startsWith(`${pack} could not be made ready in `)
  )
    return Effect.void
  return input.places.declarationOf(input.taskId, input.placeId).pipe(
    Effect.map((declaration) => {
      if (declaration !== null)
        noteCounterpartFailed({
          runtimePack: pack,
          target: declaration.target,
          reason: input.message,
          revision: input.hosted.revision,
        })
    }),
  )
}

const listingFailures = new Map<string, string>()
const LISTING_FAILURES_KEPT = 512

export function listingKey(input: {
  readonly server: unknown
  readonly place: {
    readonly target: string
    readonly cannot?: unknown
    readonly folders?: unknown
  }
}) {
  return JSON.stringify([
    input.server,
    input.place.target,
    input.place.cannot ?? null,
    input.place.folders ?? null,
  ])
}

export function listingFailure(key: string) {
  return listingFailures.get(key)
}

export function noteListingFailure(key: string, reason: string) {
  if (listingFailures.size >= LISTING_FAILURES_KEPT) listingFailures.clear()
  listingFailures.set(key, reason)
}

const listingsUnderway = new Set<string>()

export function beginListing(key: string) {
  if (listingsUnderway.has(key) || listingFailures.has(key)) return false
  listingsUnderway.add(key)
  return true
}

export function endListing(key: string) {
  listingsUnderway.delete(key)
}
