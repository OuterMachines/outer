import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { outerServerSettings } from "#outer/database/identity-auth-schema"
import { hostname } from "node:os"
import {
  APP_PLACE_CALL_META,
  APP_PLACE_DESCRIBE_METHOD,
  APP_PLACE_END_SESSION_METHOD,
  APP_PLACE_FILES_META,
  APP_PLACE_LIST_METHOD,
  APP_PLACE_PAIR_METHOD,
  type AppPlaceDeclaration,
  type AppPlaceInSpace,
  AppPlaceDeclarationSchema,
  AppPlaceFileSchema,
  AppPlaceDescribeResultSchema,
  type AppPlaceListed,
  AppPlaceListResultSchema,
  AppPlacePairResultSchema,
  type AppPlaceOffer as AppPlaceOfferSummary,
  type AppPlaceSettings,
  AppPlaceSettingsSchema,
  type AppPlaceSummary,
} from "@outer/gate/contracts/app-place"
import {
  type ManagedMcpServerTarget,
  ManagedMcpServerTargetSchema,
} from "@outer/gate/contracts/mcp"
import {
  PLACE_PEER_CONTENT_BYTES,
  PLACE_PEER_HOLD_MS,
  type PlacePeerAction,
  type PlacePeerAppPlaceMethod,
  type PlacePeerReply,
} from "@outer/gate/contracts/place-peer"
import {
  placeNameOf,
  resolveComputer,
  resolvePlaceName,
  sharedPlaceRefusal,
} from "@outer/gate/contracts/space-places"
import type { PlaceCallResult, PlaceOperation } from "@outer/services/place"
import { HostExecServers, hostPlaceTarget } from "@outer/services/host-process"
import {
  Cause,
  Clock,
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Schedule,
  Schema,
  Scope,
  type Types,
} from "effect"
import {
  openPlaceToolServer,
  type PlaceToolServerClient,
} from "#outer/execution-host/place-tool-servers"
import {
  type PlacePeerFailure,
  PlacesPeerLink,
} from "#outer/execution-host/places-peer-link"
import { TaskPlaceAuthority } from "#outer/execution-host/task-place"
import { forgetEndedTurns } from "#outer/execution-host/task-turns"
import type {
  PlaceDescription,
  PlaceJudge,
  PlaceSecretSend,
} from "#outer/execution-host/task-places"
import { placeNotReached } from "#outer/execution-host/place-not-reached"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { mcpCallPattern } from "#outer/apps/mcp-call-pattern"
import { mcpReviewIsReused } from "#outer/apps/services/mcp-tool-admission"
import {
  recordAnsweredCall,
  reviewedCall,
  scoreReusedCall,
} from "#outer/runtime/services/review-scores"
import { reviewablePayload } from "#outer/task/core/request-review"
import { listActiveGatewayPluginRuntimeSourcesForUser } from "#outer/plugins/plugin-sources"
import {
  type GatewayPluginArtifactRuntimeSource,
  sourceProviderCapabilities,
} from "#outer/plugins/runtime-source-schema"
import { capturePluginRuntimePackLocator } from "#outer/runtime-packs/plugin-runtime-pack-locator"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"
import { computerReadiness } from "#outer/fleet/computer-readiness"
import { placeMcpServerOf } from "#outer/spaces/services/managed-mcp-servers"
import { recordTaskArtifact } from "#outer/task/artifacts/record-task-artifact"
import { RequestTaskService } from "#outer/task/core/request-task"
import { TaskInteractionService } from "#outer/task/ingress/interaction-delivery"
import { TaskQueryService } from "#outer/task/queries/service"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { latestOwnAttempt } from "#outer/task/core/progress"
import { ConversationJournal } from "#outer/conversation/conversation-journal"
import {
  beginRecordedToolCall,
  type CrashedRunCalls,
  startedBeforeCrash,
} from "#outer/task/invocation/runtime/runner-tool-intent"
import type {
  RunnerToolIntentPayload,
  RunnerToolIntentResult,
} from "@outer/services/sandbox"
import { toolCallRerunKey } from "@outer/services/tool"
import { buildMcpToolName } from "@outer/tools/mcp-proxy"
import { personRef } from "@outer/gate/contracts/context-identity"
import { LOGIN_STAND_IN_PATTERN } from "@outer/gate/contracts/passwords"
import type { GatewayRecord } from "@outer/gate/contracts/common"
import { createRuntimeEvent } from "#outer/runtime/events"
import { Path } from "effect/Path"
import * as Crypto from "@outer/utils/crypto"
import * as Base64 from "effect/encoding/Base64"

const APP_PLACE_SESSION_IDLE = Duration.minutes(5)
const APP_PLACE_SWEEP_EVERY = Duration.seconds(15)
const APP_PLACE_LIST_WITHIN = Duration.seconds(20)
const APP_PLACE_REMOTE_DESCRIBE_WITHIN = Duration.seconds(5)
const TASK_NAME_TITLE_LENGTH = 48
const MAX_APP_PLACE_FILE_BYTES = 64 * 1024 * 1024

export class AppPlaceFailure extends Data.TaggedError("AppPlaceFailure")<{
  readonly code: "unreachable" | "refused" | "interrupted" | "failed"
  readonly message: string
  readonly slow?: boolean
}> {}

type AppPlaceServer = {
  readonly key: string
  readonly identity: string
  readonly pluginId: string
  readonly serverId: string
  readonly declaration: AppPlaceDeclaration
  readonly folder: string
  readonly client: PlaceToolServerClient
  readonly scope: Scope.Closeable
  readonly turns: Map<string, string>
  inFlight: number
}

type AppPlaceOffer = {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly serverId: string
  readonly declaration: AppPlaceDeclaration
  readonly targets: ReadonlyArray<ManagedMcpServerTarget>
  readonly ownTools: { readonly name: string; readonly tools: number | null }
}

type AttachedAppPlace = AppPlaceOffer & {
  readonly placeId: string
  readonly computerId: string
  readonly computer: string
  readonly name: string
  readonly settings: AppPlaceSettings
}

type AppPlaceHandle = {
  readonly key: string
  readonly request: (
    method: PlacePeerAppPlaceMethod,
    params: Readonly<Record<string, Schema.Json>>,
  ) => Effect.Effect<Schema.Json, AppPlaceFailure>
  readonly read: (path: string) => Effect.Effect<Uint8Array, AppPlaceFailure>
  readonly alive: () => boolean
}

type AppPlaceSession = {
  readonly key: string
  readonly taskId: string
  readonly placeId: string
  readonly handle: AppPlaceHandle
  readonly session: string
  lastCallAt: number
  inFlight: number
}

type Computer = { readonly computerId: string; readonly name: string }

type AttachedRead = {
  readonly personId: string | null
  readonly label: string | undefined
  readonly turn: string | undefined
  readonly places: ReadonlyArray<AttachedAppPlace>
  readonly computers: ReadonlyArray<Computer>
}

const nothingAttached: AttachedRead = {
  personId: null,
  label: undefined,
  turn: undefined,
  places: [],
  computers: [],
}

const decodeDeclaration = Schema.decodeUnknownOption(AppPlaceDeclarationSchema)
const decodeTargets = Schema.decodeUnknownOption(
  Schema.Array(ManagedMcpServerTargetSchema),
)
const decodeSettings = Schema.decodeUnknownOption(AppPlaceSettingsSchema)
const decodeList = Schema.decodeUnknownEffect(AppPlaceListResultSchema)
const decodePair = Schema.decodeUnknownEffect(AppPlacePairResultSchema)
const decodeDescribe = Schema.decodeUnknownEffect(AppPlaceDescribeResultSchema)

const ExtensionIdsSchema = Schema.Struct({
  extensionIds: Schema.optional(Schema.Array(Schema.String)),
})

const ToolResultSchema = Schema.Struct({
  content: Schema.Array(Schema.Record(Schema.String, Schema.Json)),
  isError: Schema.optional(Schema.Boolean),
})

const ImageContentSchema = Schema.Struct({
  type: Schema.Literal("image"),
  data: Schema.String,
  mimeType: Schema.String,
})

const SelectionSchema = Schema.Struct({ optionId: Schema.String })

const GivenCallMetaSchema = Schema.Struct({
  [APP_PLACE_CALL_META]: Schema.optional(
    Schema.Struct({
      rules: Schema.optional(
        Schema.Struct({
          session: Schema.optional(Schema.String),
          label: Schema.optional(Schema.String),
        }),
      ),
    }),
  ),
})

const KeptFilesSchema = Schema.Struct({
  _meta: Schema.Struct({
    [APP_PLACE_FILES_META]: Schema.Array(AppPlaceFileSchema),
  }),
})

function reasonOf(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause)
}

const declaredOffersKept = new WeakMap<
  GatewayPluginArtifactRuntimeSource["providers"],
  ReadonlyArray<Omit<AppPlaceOffer, "source">>
>()

function declaredOffersOf(source: GatewayPluginArtifactRuntimeSource) {
  const kept = declaredOffersKept.get(source.providers)
  if (kept !== undefined) return kept
  const declared = sourceProviderCapabilities(
    source,
    "managed_mcp_server",
  ).flatMap((record): ReadonlyArray<Omit<AppPlaceOffer, "source">> => {
    const declaration = decodeDeclaration(record.appPlace)
    const targets = decodeTargets(record.targets)
    const serverId =
      typeof record.serverId === "string" ? record.serverId : undefined
    return Option.isNone(declaration) ||
      Option.isNone(targets) ||
      serverId === undefined
      ? []
      : [
          {
            serverId,
            declaration: declaration.value,
            targets: targets.value,
            ownTools: {
              name: typeof record.name === "string" ? record.name : serverId,
              tools: Array.isArray(record.tools) ? record.tools.length : null,
            },
          },
        ]
  })
  declaredOffersKept.set(source.providers, declared)
  return declared
}

function offersOf(
  source: GatewayPluginArtifactRuntimeSource,
): ReadonlyArray<AppPlaceOffer> {
  return declaredOffersOf(source).map((offer) => ({ ...offer, source }))
}

function keyOf(offer: AppPlaceOffer) {
  return `${offer.source.pluginId}:${offer.serverId}`
}

function extensionIdsOf(offer: AppPlaceOffer) {
  return Option.match(
    Schema.decodeUnknownOption(ExtensionIdsSchema)(
      offer.source.userSettings ?? {},
    ),
    {
      onNone: () => [],
      onSome: (settings) =>
        (settings.extensionIds ?? []).filter((id) =>
          /^[a-p]{32}$/u.test(id.trim()),
        ),
    },
  )
}

function identityOf(offer: AppPlaceOffer) {
  return JSON.stringify([
    offer.source.artifactFingerprint ?? offer.source.artifactRoot,
    extensionIdsOf(offer),
  ])
}

function offeredInSpace(
  offers: ReadonlyArray<AppPlaceOffer>,
  spaceId: string,
): ReadonlyArray<AppPlaceOffer> {
  const pinnedHere = (offer: AppPlaceOffer) =>
    offer.source.pinnedIn?.some(
      (pin) => pin.spaceId === spaceId && !pin.account,
    ) === true
  const here = new Set(
    offers.flatMap((offer) => (pinnedHere(offer) ? [keyOf(offer)] : [])),
  )
  return offers.filter((offer) => pinnedHere(offer) || !here.has(keyOf(offer)))
}

function siteAllowed(site: string, allowed: ReadonlyArray<string>) {
  const url = URL.canParse(site)
    ? Option.some(new URL(site))
    : Option.none<URL>()
  const host = Option.isSome(url) ? url.value.hostname : site
  return allowed.some((entry) => {
    const rule = entry.trim().toLowerCase()
    if (rule.length === 0) return false
    if (rule.includes("://"))
      return (
        Option.isSome(url) && url.value.origin === rule.replace(/\/+$/u, "")
      )
    if (rule.startsWith("*.")) return host.endsWith(rule.slice(1))
    const [ruleHost, rulePort] = rule.split(":")
    return (
      host === ruleHost &&
      (rulePort === undefined ||
        (Option.isSome(url) && url.value.port === rulePort))
    )
  })
}

function reviewedAppPlaceOf(input: {
  readonly place: AttachedAppPlace
  readonly shown: string
  readonly computers: ReadonlyArray<Computer>
}): GatewayRecord {
  const { place, computers } = input
  const allowedSites = place.settings.allowedSites ?? []
  const reviewed: GatewayRecord = {
    name: `${input.shown} on ${place.computer}`,
    kind: `An app on the computer (${place.declaration.kind}), the person's own: a call there uses that app's own data and sign-ins.`,
    computer: {
      name: place.computer,
      owner: computers.some(
        (computer) => computer.computerId === place.computerId,
      )
        ? "The author's own computer."
        : "Outer does not know whose computer this is.",
    },
  }
  if (allowedSites.length > 0)
    reviewed.cannot = [
      `It may open only ${allowedSites.join(", ")} in this Space.`,
    ]
  return reviewed
}

function sentArguments(
  input: AppPlaceCall,
  args: Readonly<Record<string, Schema.Json>>,
) {
  if (input.secret === undefined || input.operation.kind !== "mcp.call")
    return args
  const sent = input.secret.fill({ ...input.operation, arguments: args })
  return sent.kind === "mcp.call" ? (sent.arguments ?? {}) : args
}

function taskNamed(task: {
  readonly title?: string | null | undefined
  readonly shortId: string
}) {
  const title = task.title?.trim() ?? ""
  if (title.length === 0) return `Task ${task.shortId}`
  const cut =
    title.length > TASK_NAME_TITLE_LENGTH
      ? `${title.slice(0, TASK_NAME_TITLE_LENGTH - 3)}...`
      : title
  return `${cut} (${task.shortId})`
}

const UNSEEN_IN_CARDS =
  /(?:(?! )\p{Zs})|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu
const LOGIN_STAND_IN = new RegExp(LOGIN_STAND_IN_PATTERN.source, "u")

function holdsLoginStandIn(given: Readonly<Record<string, Schema.Json>>) {
  return LOGIN_STAND_IN.test(JSON.stringify(given))
}

function seen(text: string) {
  return text.replaceAll(
    UNSEEN_IN_CARDS,
    (unseen) =>
      `\\u{${(unseen.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}}`,
  )
}

function literalCode(text: string) {
  const longest = Math.max(
    0,
    ...[...text.matchAll(/`+/gu)].map((run) => run[0].length),
  )
  const fence = "`".repeat(longest + 1)
  const padded = text.startsWith("`") || text.endsWith("`") ? ` ${text} ` : text
  return `${fence}${padded}${fence}`
}

function actionAsked(action: string, spoken: string, runs: string | undefined) {
  const said = `${seen(action)}, in ${spoken}.`
  return runs === undefined ? said : `${said}\n${literalCode(seen(runs))}`
}

function sessionOf(taskId: string) {
  return `Outer ${taskId}`
}

function joined(parts: ReadonlyArray<Uint8Array>) {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    all.set(part, at)
    at += part.length
  }
  return all
}

function onComputer(shown: string, computer: string) {
  return shown.toLowerCase().includes(computer.trim().toLowerCase())
    ? shown
    : `${shown} on ${computer}`
}

function keptFileNote(input: {
  readonly taskId: string
  readonly contentAddress: string
  readonly described: string
}) {
  return `Kept as a file of this Task: ${input.contentAddress} (${input.described}); tools.tasks.sendMessage attaches it as {task: "${input.taskId}", file: "${input.contentAddress}"}.`
}

type AppPlaceHostAction = Extract<
  PlacePeerAction,
  { readonly kind: "app_place" | "app_place.await" | "app_place.read" }
>

type HostedAppPlaceCall = {
  readonly done: Deferred.Deferred<PlacePeerReply>
  doneAt: number | null
}

type AppPlaceCall = {
  readonly taskId: string
  readonly placeId: string
  readonly localOnly?: boolean | undefined
  readonly operation: PlaceOperation
  readonly judge: PlaceJudge
  readonly secret?: PlaceSecretSend | undefined
}

type HeldAppPlaceIntent = {
  readonly inputDigest: string | undefined
}

type AppPlacesApi = {
  readonly attached: (
    taskId: string,
  ) => Effect.Effect<
    ReadonlyArray<{ readonly name: string; readonly serverId: string }>
  >
  readonly holds: (taskId: string, placeId: string) => Effect.Effect<boolean>
  readonly host: (input: {
    readonly personId: string
    readonly taskId: string
    readonly placeId: string
    readonly action: AppPlaceHostAction
  }) => Effect.Effect<PlacePeerReply>
  readonly offers: (taskId: string) => Effect.Effect<
    ReadonlyArray<{
      readonly serverId: string
      readonly kind: string
      readonly name: string
      readonly pairs: boolean
    }>
  >
  readonly holdIntent: (
    taskId: string,
    toolCallId: string,
    held: HeldAppPlaceIntent,
  ) => Effect.Effect<void>
  readonly takeIntent: (
    taskId: string,
    toolCallId: string,
  ) => Effect.Effect<HeldAppPlaceIntent | undefined>
  readonly call: (input: AppPlaceCall) => Effect.Effect<PlaceCallResult>
  readonly describe: (
    taskId: string,
    only?: string,
    inventoryOnly?: boolean,
  ) => Effect.Effect<ReadonlyArray<PlaceDescription>>
  readonly closeTask: (taskId: string) => Effect.Effect<void>
  readonly inSpace: (input: {
    readonly personId: string
    readonly spaceId: string
  }) => Effect.Effect<ReadonlyArray<AppPlaceInSpace>>
  readonly list: (personId: string) => Effect.Effect<
    {
      readonly offers: ReadonlyArray<AppPlaceOfferSummary>
      readonly places: ReadonlyArray<AppPlaceSummary>
    },
    Error
  >
  readonly pair: (input: {
    readonly personId: string
    readonly pluginId: string
  }) => Effect.Effect<
    Schema.Schema.Type<typeof AppPlacePairResultSchema> & {
      readonly computer: string
    },
    Error
  >
}

export class AppPlaces extends Context.Service<AppPlaces, AppPlacesApi>()(
  "@outer/distro/AppPlaces",
) {}

export const appPlacesLayer = Layer.effect(
  AppPlaces,
  Effect.gen(function* () {
    const ownerScope = yield* Effect.scope
    const queries = yield* TaskQueryService
    const localComputer = (yield* (yield* LocalComputerIdentity).current())
      .computerId
    const authority = yield* Effect.serviceOption(TaskPlaceAuthority)
    const link = yield* Effect.serviceOption(PlacesPeerLink)
    const locate = yield* capturePluginRuntimePackLocator
    const ambient = yield* Effect.context<
      | HostExecServers
      | FileSystem.FileSystem
      | Path
      | TaskInteractionService
      | RequestTaskService
      | SpaceRulesStore
      | SqliteGatewayDatabase
      | Effect.Services<ReturnType<typeof recordTaskArtifact>>
      | Effect.Services<
          ReturnType<typeof listActiveGatewayPluginRuntimeSourcesForUser>
        >
      | Effect.Services<ReturnType<typeof placeMcpServerOf>>
    >()
    const computer = hostname()
    const servers = new Map<string, AppPlaceServer>()
    const starting = new Map<string, Deferred.Deferred<AppPlaceServer, Error>>()
    const sessions = new Map<string, AppPlaceSession>()
    const heldIntents = new Map<string, HeldAppPlaceIntent>()
    const hostedCalls = new Map<string, HostedAppPlaceCall>()

    const isHostOwner = (personId: string) =>
      Effect.gen(function* () {
        const row = yield* (yield* SqliteGatewayDatabase).db
          .select({ personId: outerServerSettings.hostOwnerPersonId })
          .from(outerServerSettings)
          .get()
        return (
          row?.personId !== undefined &&
          row.personId !== null &&
          row.personId === personId
        )
      }).pipe(
        Effect.provide(ambient),
        Effect.orElseSucceed(() => false),
      )

    const sourcesOf = (personId: string) =>
      listActiveGatewayPluginRuntimeSourcesForUser(personId).pipe(
        Effect.map((sources) =>
          sources.flatMap((source) =>
            source.sourceKind === "artifact" ? [source] : [],
          ),
        ),
        Effect.provide(ambient),
        Effect.mapError((cause) => new Error(reasonOf(cause))),
      )

    const offersFor = (personId: string) =>
      sourcesOf(personId).pipe(
        Effect.map((sources) => sources.flatMap(offersOf)),
      )

    const inUse = (server: AppPlaceServer) =>
      forgetEndedTurns(queries, server.turns).pipe(
        Effect.map(() => server.inFlight + server.turns.size > 0),
      )

    const usedInTurn = (
      serverKey: string,
      taskId: string,
      turn: string | undefined,
    ) =>
      Effect.sync(() => {
        if (turn !== undefined) servers.get(serverKey)?.turns.set(taskId, turn)
      })

    const startServer = (offer: AppPlaceOffer) =>
      Effect.gen(function* () {
        const extensionIds = extensionIdsOf(offer)
        const key = keyOf(offer)
        const identity = identityOf(offer)
        const held = servers.get(key)
        if (
          held !== undefined &&
          held.client.alive() &&
          (held.identity === identity || (yield* inUse(held)))
        )
          return held
        if (held !== undefined) {
          servers.delete(key)
          yield* held.client.close
          yield* Scope.close(held.scope, Exit.void)
        }
        const server = yield* placeMcpServerOf({
          managedPackageRoot: offer.source.artifactRoot,
          serverId: offer.serverId,
          targets: offer.targets,
          tools: undefined,
          needs: undefined,
          screenLook: undefined,
          runsIn: undefined,
          gateway: undefined,
          toolsFrom: undefined,
          runtimePacks: [],
          args: [],
          environment: {},
          sourceVersion: offer.source.artifactFingerprint,
        }).pipe(Effect.provide(ambient))
        const target = hostPlaceTarget()
        const entry = server.targets.find(
          (candidate) => candidate.target === target,
        )
        if (entry === undefined)
          return yield* Effect.fail(
            new Error(
              `${offer.source.pluginId} has no place server for this computer's target, ${target}.`,
            ),
          )
        const spaceId =
          offer.source.pinnedIn?.find((place) => !place.account)?.spaceId ??
          "app-places"
        const scope = yield* Scope.make()
        const started = yield* Effect.gen(function* () {
          const programUse = yield* Scope.fork(scope)
          const releaseProgram = Scope.close(programUse, Exit.void)
          const declared = offer.declaration.program
          const program =
            declared === undefined
              ? undefined
              : yield* locate(
                  {
                    pluginId: offer.source.pluginId,
                    sources: [offer.source],
                    spaceId,
                    operationId: `app-place.${offer.source.pluginId}`,
                  },
                  declared,
                  programUse,
                )
          const path = yield* Path.pipe(Effect.provide(ambient))
          const folder = path.join(
            outerRuntimeRoots(path).dataRoot,
            "app-places",
            offer.source.pluginId,
          )
          const exec = yield* Effect.gen(function* () {
            const execServers = yield* HostExecServers
            const opened = yield* execServers.open
            return yield* opened.spawn({
              command: process.execPath,
              args: [
                entry.entryHostPath,
                "--folder",
                folder,
                ...(program === undefined ? [] : ["--program", program.path]),
                "--computer",
                computer,
                ...extensionIds.flatMap((id) => ["--extension-id", id.trim()]),
              ],
              cwd: server.packageRootHostPath,
              env: {
                PATH: process.env.PATH ?? "/usr/bin:/bin",
                HOME: process.env.HOME ?? folder,
                LANG: "C.UTF-8",
                BUN_BE_BUN: "1",
                ...(process.env.XDG_RUNTIME_DIR === undefined
                  ? {}
                  : { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR }),
              },
              admission: new TextEncoder().encode(
                JSON.stringify({ mcpServer: offer.serverId }),
              ),
            })
          }).pipe(
            Effect.provide(ambient),
            Scope.provide(scope),
            Effect.mapError(
              (cause) =>
                new Error(
                  `${offer.source.pluginId}'s place server could not start on this computer: ${reasonOf(cause)}`,
                ),
            ),
          )
          const client = yield* openPlaceToolServer({
            name: `${offer.source.pluginId}'s place server`,
            process: {
              write: (bytes) =>
                exec
                  .write(bytes)
                  .pipe(Effect.mapError((cause) => new Error(cause.message))),
              next: exec.output.pipe(
                Effect.map((output) =>
                  output.kind === "exit"
                    ? {
                        stdout: [],
                        ended: `it exited (${String(output.exitCode)})`,
                      }
                    : output.kind === "stdout"
                      ? { stdout: [output.payload], ended: null }
                      : { stdout: [], ended: null },
                ),
                Effect.orElseSucceed(() => ({
                  stdout: [],
                  ended: "its output could not be read",
                })),
                Effect.tap((output) =>
                  output.ended === null ? Effect.void : releaseProgram,
                ),
              ),
              stop: exec.stop.pipe(Effect.ignore),
            },
          })
          return {
            key,
            identity,
            pluginId: offer.source.pluginId,
            serverId: offer.serverId,
            declaration: offer.declaration,
            folder,
            client,
            scope,
            turns: new Map(),
            inFlight: 0,
          } satisfies AppPlaceServer
        }).pipe(Effect.onError(() => Scope.close(scope, Exit.void)))
        servers.set(key, started)
        return started
      })

    const serverFor = (offer: AppPlaceOffer) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const key = keyOf(offer)
          const pending = starting.get(key)
          if (pending !== undefined)
            return yield* restore(Deferred.await(pending))
          const own = yield* Deferred.make<AppPlaceServer, Error>()
          starting.set(key, own)
          const exit = yield* restore(startServer(offer)).pipe(Effect.exit)
          if (starting.get(key) === own) starting.delete(key)
          yield* Deferred.done(own, exit)
          return yield* exit
        }),
      )

    const failureOf = (cause: unknown) =>
      cause instanceof AppPlaceFailure
        ? cause
        : new AppPlaceFailure({ code: "failed", message: reasonOf(cause) })

    const localHandle = (server: AppPlaceServer): AppPlaceHandle => ({
      key: server.key,
      request: (method, params) =>
        Effect.suspend(() => {
          server.inFlight += 1
          return server.client.request(method, params)
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              server.inFlight -= 1
            }),
          ),
          Effect.mapError(failureOf),
        ),
      read: (path) =>
        Effect.gen(function* () {
          const files = yield* FileSystem.FileSystem
          const paths = yield* Path
          const root = yield* files
            .realPath(server.folder)
            .pipe(Effect.orElseSucceed(() => server.folder))
          const real = yield* files.realPath(path)
          if (!real.startsWith(`${root}${paths.sep}`))
            return yield* new AppPlaceFailure({
              code: "refused",
              message: `it is outside ${server.pluginId}'s own folder`,
            })
          const info = yield* files.stat(real)
          if (info.type !== "File")
            return yield* new AppPlaceFailure({
              code: "refused",
              message: `it is not a regular file in ${server.pluginId}'s own folder`,
            })
          if (Number(info.size) > MAX_APP_PLACE_FILE_BYTES)
            return yield* new AppPlaceFailure({
              code: "refused",
              message: `it exceeds the ${Math.floor(MAX_APP_PLACE_FILE_BYTES / (1024 * 1024))} MiB file limit`,
            })
          return yield* files.readFile(real)
        }).pipe(Effect.provide(ambient), Effect.mapError(failureOf)),
      alive: () => server.client.alive(),
    })

    const reachOf = (failure: PlacePeerFailure) =>
      new AppPlaceFailure({
        slow: failure.slow === true,
        code:
          failure.callUnknown === true
            ? "refused"
            : failure.reached === "no"
              ? "unreachable"
              : "interrupted",
        message: failure.message,
      })

    const remoteHandle = (
      place: AttachedAppPlace,
      personId: string,
      taskId: string,
    ): AppPlaceHandle => {
      const send = (action: AppPlaceHostAction) =>
        Option.isNone(link)
          ? Effect.fail(
              new AppPlaceFailure({
                code: "unreachable",
                message: "this computer cannot reach its other computers",
              }),
            )
          : link.value
              .send({
                computerId: place.computerId,
                computer: place.computer,
                personId,
                taskId,
                placeId: place.placeId,
                action,
              })
              .pipe(Effect.mapError(reachOf))
      const unexpected = (reply: PlacePeerReply) =>
        new AppPlaceFailure({
          code: "refused",
          message:
            reply.kind === "refused"
              ? reply.message
              : `${place.computer} answered with ${reply.kind}`,
        })
      const readFrom = (
        path: string,
        parts: Array<Uint8Array>,
        offset: number,
      ): Effect.Effect<Uint8Array, AppPlaceFailure> =>
        send({
          kind: "app_place.read",
          pluginId: place.source.pluginId,
          serverId: place.serverId,
          path,
          offset,
        }).pipe(
          Effect.retry({
            times: 1,
            while: (failure) => failure.code !== "refused",
          }),
          Effect.flatMap((reply) => {
            if (reply.kind !== "read") return Effect.fail(unexpected(reply))
            const decoded = Base64.decode(reply.data)
            if (decoded._tag === "Failure")
              return Effect.fail(
                new AppPlaceFailure({
                  code: "failed",
                  message: `${place.computer} sent a file Outer could not read`,
                }),
              )
            const nextOffset = offset + decoded.success.length
            if (nextOffset > MAX_APP_PLACE_FILE_BYTES)
              return Effect.fail(
                new AppPlaceFailure({
                  code: "refused",
                  message: `it exceeds the ${Math.floor(MAX_APP_PLACE_FILE_BYTES / (1024 * 1024))} MiB file limit`,
                }),
              )
            parts.push(decoded.success)
            return decoded.success.length < PLACE_PEER_CONTENT_BYTES
              ? Effect.succeed(joined(parts))
              : readFrom(path, parts, nextOffset)
          }),
        )
      const settled = (
        reply: PlacePeerReply,
      ): Effect.Effect<Schema.Json, AppPlaceFailure> =>
        reply.kind === "app_place"
          ? Effect.succeed(reply.result)
          : reply.kind === "pending"
            ? send({ kind: "app_place.await", callId: reply.callId }).pipe(
                Effect.flatMap(settled),
              )
            : Effect.fail(unexpected(reply))
      return {
        key: `${place.source.pluginId}:${place.serverId}@${place.computerId}`,
        request: (method, params) =>
          send({
            kind: "app_place",
            pluginId: place.source.pluginId,
            serverId: place.serverId,
            method,
            params,
          }).pipe(Effect.flatMap(settled)),
        read: (path) => readFrom(path, [], 0),
        alive: () => true,
      }
    }

    const handleFor = (
      place: AttachedAppPlace,
      personId: string,
      taskId: string,
    ): Effect.Effect<AppPlaceHandle, AppPlaceFailure> =>
      place.computerId === localComputer
        ? serverFor(place).pipe(
            Effect.map(localHandle),
            Effect.mapError(
              (cause) =>
                new AppPlaceFailure({
                  code: "unreachable",
                  message: cause.message,
                }),
            ),
          )
        : Effect.succeed(remoteHandle(place, personId, taskId))

    const placesOf = (handle: AppPlaceHandle, pluginId: string) =>
      handle.request(APP_PLACE_LIST_METHOD, {}).pipe(
        Effect.flatMap((result) =>
          decodeList(result).pipe(Effect.mapError(failureOf)),
        ),
        Effect.map((listed) => listed.places),
        Effect.timeoutOrElse({
          duration: APP_PLACE_LIST_WITHIN,
          orElse: () =>
            Effect.fail(
              new AppPlaceFailure({
                code: "unreachable",
                message: `${pluginId}'s place server did not answer`,
              }),
            ),
        }),
      )

    const computersNow = Option.isNone(authority)
      ? Effect.succeed<ReadonlyArray<Computer>>([])
      : authority.value.computers.pipe(
          Effect.orElseSucceed((): ReadonlyArray<Computer> => []),
        )

    const computerOf = (
      computerId: string,
      computers: ReadonlyArray<Computer>,
    ) =>
      computers.find((candidate) => candidate.computerId === computerId)
        ?.name ?? (computerId === localComputer ? computer : computerId)

    const computerNamed = (
      asked: string,
      computers: ReadonlyArray<Computer>,
    ) => {
      if (asked === localComputer) return localComputer
      const found = resolveComputer({ name: asked, computers })
      return found.kind === "found" ? found.computer.computerId : undefined
    }

    const entryAt = (entry: string, computers: ReadonlyArray<Computer>) => {
      const text = entry.trim()
      if (text.length === 0) return undefined
      const at = text.lastIndexOf("@")
      if (at <= 0) return { placeId: text, computerId: localComputer }
      const computerId = computerNamed(text.slice(at + 1).trim(), computers)
      return computerId === undefined
        ? undefined
        : { placeId: text.slice(0, at).trim(), computerId }
    }

    const entryHere = (entry: string, placeId: string) => {
      const text = entry.trim()
      const at = text.lastIndexOf("@")
      if (at <= 0) return text === placeId
      const asked = text.slice(at + 1).trim()
      return (
        text.slice(0, at).trim() === placeId &&
        (asked === localComputer || asked === computer)
      )
    }

    const attachedIn = (personId: string, spaceId: string) =>
      Effect.gen(function* () {
        const offers = yield* offersFor(personId).pipe(
          Effect.map((all) => offeredInSpace(all, spaceId)),
          Effect.orElseSucceed(() => []),
        )
        const pins = yield* SpaceRulesStore.use((rules) =>
          rules.current(spaceId),
        ).pipe(
          Effect.map((view) => view.file.plugins),
          Effect.provide(ambient),
          Effect.orElseSucceed(() => []),
        )
        const named = offers.flatMap((offer) => {
          const pin = pins.find((held) => held.id === offer.source.pluginId)
          if (pin === undefined) return []
          const settings = Option.getOrElse(
            decodeSettings(pin.options ?? {}),
            (): AppPlaceSettings => ({}),
          )
          return (settings.places ?? []).map((entry) => ({
            offer,
            settings,
            entry,
          }))
        })
        const computers = named.length === 0 ? [] : yield* computersNow
        const ownsHost = yield* isHostOwner(personId)
        const placed = named.flatMap(({ offer, settings, entry }) => {
          const at = entryAt(entry, computers)
          if (at === undefined || at.placeId.length === 0) return []
          if (at.computerId === localComputer && !ownsHost) return []
          return [{ ...offer, ...at, settings }]
        })
        const unique = placed.filter(
          (place, index) =>
            placed.findIndex(
              (other) =>
                other.source.pluginId === place.source.pluginId &&
                other.placeId === place.placeId &&
                other.computerId === place.computerId,
            ) === index,
        )
        return {
          computers,
          places: unique.map(
            (place): AttachedAppPlace => ({
              ...place,
              computer: computerOf(place.computerId, computers),
              name: placeNameOf({ place, places: unique, computers }),
            }),
          ),
        }
      })

    const readAttached = (taskId: string) =>
      Effect.gen(function* () {
        const found = yield* queries
          .getTask(taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(found)) return nothingAttached
        const task = found.value
        return {
          personId: task.identity.personId,
          label: taskNamed(task),
          turn: latestOwnAttempt(task)?.attemptId,
          ...(yield* attachedIn(task.identity.personId, task.spaceRef.spaceId)),
        } satisfies AttachedRead
      })

    const inSpace: AppPlacesApi["inSpace"] = (input) =>
      attachedIn(input.personId, input.spaceId).pipe(
        Effect.flatMap((attached) =>
          Effect.forEach(
            attached.places,
            (place) =>
              Effect.gen(function* () {
                const remote = place.computerId !== localComputer
                const readiness = remote
                  ? yield* computerReadiness({
                      computerId: place.computerId,
                      name: place.computer,
                    })
                  : Option.none()
                const away = Option.isSome(readiness)
                  ? readiness.value.state === "unreachable"
                  : false
                const listed = remote
                  ? undefined
                  : yield* serverFor(place).pipe(
                      Effect.flatMap((server) =>
                        placesOf(localHandle(server), place.source.pluginId),
                      ),
                      Effect.map((places) =>
                        places.find(
                          (candidate) => candidate.placeId === place.placeId,
                        ),
                      ),
                      Effect.orElseSucceed(() => undefined),
                    )
                const state = remote
                  ? away
                    ? ("unreachable" as const)
                    : undefined
                  : listed?.state === "running"
                    ? ("running" as const)
                    : ("asleep" as const)
                const detail =
                  listed?.detail ??
                  (Option.isSome(readiness)
                    ? readiness.value.message
                    : !remote && listed === undefined
                      ? `${place.placeId} is not connected to Outer on ${place.computer}.`
                      : undefined)
                const found: Types.Mutable<AppPlaceInSpace> = {
                  placeId: place.name,
                  kind: place.declaration.kind,
                  pluginId: place.source.pluginId,
                  computer: place.computer,
                  computerId: place.computerId,
                }
                if (listed !== undefined) found.name = listed.name
                if (state !== undefined) found.state = state
                if (detail !== undefined) found.detail = detail
                return found
              }),
            { concurrency: "unbounded" },
          ),
        ),
      )

    const attachedTo = (taskId: string) =>
      readAttached(taskId).pipe(Effect.map((read) => read.places))

    const pickPlace = (taskId: string, placeId: string) =>
      Effect.gen(function* () {
        const read = yield* readAttached(taskId)
        const resolved = resolvePlaceName({
          named: placeId,
          places: read.places,
          computers: read.computers,
        })
        const found =
          resolved.kind === "found" && resolved.vm === undefined
            ? resolved.place
            : undefined
        return {
          ...read,
          place: read.places.find(
            (place) =>
              place.placeId === found?.placeId &&
              place.computerId === found.computerId,
          ),
          shared: resolved.kind === "shared" ? resolved.names : [],
        }
      })

    const refuse = (message: string) =>
      new AppPlaceFailure({ code: "refused", message })

    const ask = (input: {
      readonly taskId: string
      readonly title: string
      readonly message: string
      readonly approve: string
      readonly deny: string
      readonly call?: {
        readonly place: AttachedAppPlace
        readonly shown: string
        readonly toolName: string
        readonly arguments: Readonly<Record<string, Schema.Json>>
      }
    }) =>
      Effect.gen(function* () {
        const found = yield* queries
          .getTask(input.taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (Option.isNone(found))
          return yield* refuse("This Task could not be read to ask its person.")
        const task = found.value
        const attempt = latestOwnAttempt(task)
        if (attempt === undefined)
          return yield* refuse("This Task has no Attempt to ask for.")
        const personId = task.identity.personId
        const now = yield* Clock.currentTimeMillis
        const createdAt = new Date(now).toISOString()
        const requestId = `app-place:${yield* (yield* Crypto.Crypto).randomUUIDv4}`
        const author = personRef(personId)
        const attemptId = attempt.attemptId
        const called = input.call
        const patterns =
          called === undefined
            ? [input.message]
            : [
                mcpCallPattern({
                  serverId: called.place.serverId,
                  toolName: called.toolName,
                  arguments: called.arguments,
                }),
              ]
        const payload: GatewayRecord = {
          addressee: { kind: "person", principals: [author] },
          permission: "app_place",
          patterns,
          metadata: {
            spaceId: task.identity.spaceId,
            taskId: input.taskId,
            attemptId,
          },
          delivery: { kind: "app", taskId: input.taskId, attemptId },
          presentation: {
            title: input.title,
            message: input.message,
            options: [
              { id: "approve", label: input.approve, style: "primary" },
              { id: "deny", label: input.deny, style: "danger" },
            ],
          },
          optionResolution: {
            approve: { outcome: "grant" },
            deny: { outcome: "reject" },
          },
        }
        if (called !== undefined)
          payload.place = reviewedAppPlaceOf({
            place: called.place,
            shown: called.shown,
            computers: yield* computersNow,
          })
        const reused =
          called !== undefined &&
          (yield* mcpReviewIsReused({
            personId,
            serverId: called.place.serverId,
          })) &&
          Option.isSome(yield* reviewablePayload(payload).pipe(Effect.option))
            ? Option.some({
                scope: {
                  taskId: input.taskId,
                  serverId: called.place.serverId,
                  placeId: called.place.placeId,
                  computerId: called.place.computerId,
                },
                attemptId,
              })
            : Option.none()
        const counted = Option.isNone(reused)
          ? Option.none()
          : Option.some({
              ...reused.value,
              ...(yield* reviewedCall({
                ...reused.value,
                rootId: task.rootRef.taskId,
              })),
            })
        if (Option.isSome(counted) && counted.value.approved) {
          if (counted.value.startScore)
            yield* scoreReusedCall({ ...counted.value, payload })
          return true
        }
        const asked = yield* (yield* TaskInteractionService)
          .request({
            requester: "app_place",
            interaction: {
              id: requestId,
              personId,
              kind: "permission",
              status: "pending",
              response: null,
              createdAt,
              updatedAt: createdAt,
              payload,
            },
            authorityContext: { permission: "app_place", patterns },
            syncEvent: createRuntimeEvent({
              personId,
              type: "runtime.interaction.asked",
              source: "app_place",
              requestId,
              spaceId: task.identity.spaceId,
              properties: {
                requestId,
                kind: "permission",
                taskId: input.taskId,
                attemptId,
                permission: "app_place",
                patterns,
              },
            }),
          })
          .pipe(Effect.mapError((cause) => refuse(reasonOf(cause))))
        const answer = yield* (yield* RequestTaskService)
          .awaitAnswer({ requestTaskId: asked.requestTaskId })
          .pipe(Effect.mapError((cause) => refuse(reasonOf(cause))))
        if (Option.isSome(counted))
          yield* recordAnsweredCall({
            ...counted.value,
            reviewTaskId: answer.reviewTaskId,
          })
        return Option.match(
          Schema.decodeUnknownOption(SelectionSchema)(answer.response),
          {
            onNone: () => false,
            onSome: (selection) => selection.optionId === "approve",
          },
        )
      }).pipe(Effect.provide(ambient))

    const keptFiles = (input: {
      readonly taskId: string
      readonly placeName: string
      readonly toolName: string
      readonly read: AppPlaceHandle["read"]
      readonly result: Schema.Json
    }) =>
      Effect.gen(function* () {
        const decoded = Schema.decodeUnknownOption(ToolResultSchema)(
          input.result,
        )
        if (Option.isNone(decoded)) return input.result
        const found = yield* queries
          .getTask(input.taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        const attemptId = Option.isSome(found)
          ? latestOwnAttempt(found.value)?.attemptId
          : undefined
        const summary = `${input.toolName} in ${input.placeName}.`
        const notes: Array<Readonly<Record<string, Schema.Json>>> = []
        for (const item of decoded.value.content) {
          const image = Schema.decodeUnknownOption(ImageContentSchema)(item)
          if (Option.isNone(image)) continue
          const bytes = Base64.decode(image.value.data)
          if (bytes._tag === "Failure") continue
          const listing = yield* recordTaskArtifact({
            taskId: input.taskId,
            attemptId,
            bytes: bytes.success,
            mediaType: image.value.mimeType,
            role: "tool_output",
            summary,
          }).pipe(Effect.option, Effect.provide(ambient))
          if (Option.isSome(listing))
            notes.push({
              type: "text",
              text: keptFileNote({
                taskId: input.taskId,
                contentAddress: listing.value.contentAddress,
                described: image.value.mimeType,
              }),
            })
        }
        const named = Option.match(
          Schema.decodeUnknownOption(KeptFilesSchema)(input.result),
          {
            onNone: () => [],
            onSome: (kept) => kept._meta[APP_PLACE_FILES_META],
          },
        )
        for (const file of named) {
          const kept = yield* Effect.gen(function* () {
            const read = yield* input.read(file.path).pipe(Effect.result)
            if (read._tag === "Failure" && read.failure.code === "refused")
              return Option.some(
                `${file.name} was not kept: it is outside ${input.placeName}'s own folder.`,
              )
            if (read._tag === "Failure") {
              yield* Effect.logWarning(
                "A file an app place's tool made could not be read back to keep it as the Task's file.",
                {
                  taskId: input.taskId,
                  place: input.placeName,
                  file: file.name,
                  reason: read.failure.message,
                },
              )
              return Option.some(
                `${file.name} was not kept: it could not be read from ${input.placeName} (${read.failure.message}).`,
              )
            }
            const listing = yield* recordTaskArtifact({
              taskId: input.taskId,
              attemptId,
              bytes: read.success,
              mediaType: file.mediaType,
              role: "tool_output",
              summary,
              fileName: file.name,
            }).pipe(Effect.provide(ambient))
            return Option.some(
              keptFileNote({
                taskId: input.taskId,
                contentAddress: listing.contentAddress,
                described: `${file.name}, ${file.mediaType}`,
              }),
            )
          }).pipe(Effect.orElseSucceed(() => Option.none<string>()))
          if (Option.isSome(kept))
            notes.push({ type: "text", text: kept.value })
        }
        return notes.length === 0
          ? input.result
          : Schema.decodeUnknownSync(Schema.Json)({
              ...decoded.value,
              content: [...decoded.value.content, ...notes],
            })
      })

    const unreached = (named: string) => (failure: AppPlaceFailure) =>
      failure.code === "unreachable"
        ? new AppPlaceFailure({
            code: "unreachable",
            message: placeNotReached(named, failure.message),
          })
        : failure.code === "interrupted"
          ? new AppPlaceFailure({
              code: "interrupted",
              message:
                failure.slow === true
                  ? `interrupted: ${named} is slow, not away: ${failure.message.replace(/\.$/u, "")}. The call may have run there.`
                  : `interrupted: ${named} stopped answering (${failure.message.replace(/\.$/u, "")}), so the call may have run there.`,
            })
          : failure

    const placeCall = (input: AppPlaceCall, reach: { handed: boolean }) =>
      Effect.gen(function* () {
        const picked = yield* pickPlace(input.taskId, input.placeId)
        const attached = picked.place
        if (picked.shared.length > 0)
          return yield* refuse(
            `${sharedPlaceRefusal(input.placeId, picked.shared)} Nothing was done.`,
          )
        if (attached === undefined || picked.personId === null)
          return yield* refuse(
            `${input.placeId} is not a place attached to this Task's Space, so nothing ran.`,
          )
        const operation = input.operation
        if (operation.kind !== "mcp.call")
          return yield* refuse(
            `${input.placeId} is an app, so it runs only its own tools, not ${operation.kind}.`,
          )
        if (
          "serverId" in operation.server &&
          attached.serverId !== operation.server.serverId
        )
          return yield* refuse(
            `${input.placeId} does not belong to ${operation.server.serverId}, so nothing ran.`,
          )
        const remote = attached.computerId !== localComputer
        if (remote && input.localOnly)
          return yield* refuse(
            "This tool can only run on the calling computer.",
          )
        const calledAs = attached.name
        const server = yield* handleFor(
          attached,
          picked.personId,
          input.taskId,
        ).pipe(Effect.mapError(unreached(calledAs)))
        const listed: AppPlaceListed | undefined = (yield* placesOf(
          server,
          attached.source.pluginId,
        ).pipe(
          Effect.mapError((failure) =>
            unreached(calledAs)(
              failure.code === "interrupted"
                ? new AppPlaceFailure({
                    code: "unreachable",
                    message: failure.message,
                  })
                : failure,
            ),
          ),
        )).find((place) => place.placeId === attached.placeId)
        const shown = listed?.name ?? attached.placeId
        const place = {
          placeId: attached.placeId,
          computerId: attached.computerId,
          name: attached.name,
          spoken: remote ? onComputer(shown, attached.computer) : shown,
          shown,
          key: attached.name,
          computer: attached.computer,
        }
        const { name, spoken } = place
        if (
          listed === undefined ||
          (listed.state !== "running" && attached.declaration.wakes !== true)
        )
          return yield* new AppPlaceFailure({
            code: "unreachable",
            message:
              listed?.detail ??
              `${name} is asleep: it is not connected to Outer on ${attached.computer}, so nothing ran there.`,
          })
        const tool = operation.name
        const { place: _named, ...args } = operation.arguments ?? {}
        if (
          attached.declaration.fillsLogins === false &&
          (input.secret !== undefined || holdsLoginStandIn(args))
        )
          return yield* refuse(
            `${name} never takes a saved login: a secret there is typed by the person after ${attached.declaration.handoff ?? "a hand-over"} hands it to them, so nothing was typed and nothing ran.`,
          )
        const intended = yield* input.judge.intend(place)
        if (intended.disposition !== "recorded")
          return yield* new AppPlaceFailure({
            code: "interrupted",
            message:
              intended.message ??
              "interrupted: this call was cut off before and may have run, so it is not run again.",
          })
        const settings = attached.settings
        const declaration = attached.declaration
        const reads = new Set(declaration.reads)
        const session = sessionOf(input.taskId)
        const sessionKey = `${server.key}|${attached.placeId}|${input.taskId}`
        const held: AppPlaceSession = sessions.get(sessionKey) ?? {
          key: sessionKey,
          taskId: input.taskId,
          placeId: attached.placeId,
          handle: server,
          session,
          lastCallAt: yield* Clock.currentTimeMillis,
          inFlight: 0,
        }
        sessions.set(sessionKey, held)
        held.inFlight += 1
        yield* usedInTurn(server.key, input.taskId, picked.turn)
        return yield* Effect.gen(function* () {
          const described = yield* server
            .request(APP_PLACE_DESCRIBE_METHOD, {
              name: tool,
              arguments: args,
              session,
            })
            .pipe(
              Effect.flatMap((result) =>
                decodeDescribe(result).pipe(Effect.mapError(failureOf)),
              ),
              Effect.mapError((failure) =>
                failure.code === "unreachable"
                  ? unreached(name)(failure)
                  : refuse(
                      `${name} could not say what ${tool} touches: ${failure.message}`,
                    ),
              ),
            )
          if (described.refused !== undefined)
            return yield* refuse(seen(described.refused))
          const handsOver = tool === declaration.handoff
          if (
            declaration.describes === true &&
            !reads.has(tool) &&
            (handsOver
              ? described.handoff === undefined
              : described.action === undefined || described.runs === undefined)
          )
            return yield* refuse(
              `${name} did not say what ${tool} would do, so it was not asked about and did not run.`,
            )
          const site = described.site
          const siteRefusal =
            input.secret?.site === undefined
              ? null
              : yield* input.secret.site(site)
          if (siteRefusal !== null) return yield* refuse(siteRefusal)
          const allowedSites = settings.allowedSites ?? []
          if (
            allowedSites.length > 0 &&
            site !== null &&
            !siteAllowed(site, allowedSites)
          )
            return yield* refuse(
              `${name} may open only ${allowedSites.join(", ")} in this Space, so ${site} was not opened and nothing ran.`,
            )
          const handoff = tool === declaration.handoff
          if (settings.readOnly === true && !reads.has(tool) && !handoff)
            return yield* refuse(
              `${name} only looks in this Space, so ${tool} did not run.`,
            )
          const where = site === null ? "" : ` on ${site}`
          if (handoff) {
            const continued = yield* ask({
              taskId: input.taskId,
              title: `Your turn in ${spoken}`,
              message: `${seen(described.handoff ?? "Finish this step yourself")}${where} in ${spoken}, then continue.`,
              approve: "Continue",
              deny: "Stop",
            })
            return continued
              ? {
                  content: [
                    {
                      type: "text",
                      text: JSON.stringify({ outcome: "continued" }),
                    },
                  ],
                }
              : {
                  content: [
                    {
                      type: "text",
                      text: JSON.stringify({ outcome: "cancelled" }),
                    },
                  ],
                  isError: true,
                }
          }
          if (
            declaration.asks !== false &&
            (settings.permission ?? "ask") === "ask" &&
            !reads.has(tool)
          ) {
            const approved = yield* ask({
              taskId: input.taskId,
              title: `${tool} in ${spoken}`,
              message:
                described.action === undefined
                  ? `${tool}${where} in ${spoken}`
                  : actionAsked(described.action, spoken, described.runs),
              approve: "Approve",
              deny: "Deny",
              call: {
                place: attached,
                shown,
                toolName: tool,
                arguments: args,
              },
            })
            if (!approved)
              return yield* refuse(
                `The person denied ${tool}${where} in ${name}, so it did not run.`,
              )
          }
          reach.handed = true
          const result = yield* server
            .request("tools/call", {
              name: tool,
              arguments: sentArguments(input, args),
              _meta: {
                [APP_PLACE_CALL_META]: {
                  place: attached.placeId,
                  rules: {
                    session,
                    allowedSites: [...allowedSites],
                    readOnly: settings.readOnly === true,
                    ...(picked.label === undefined
                      ? {}
                      : { label: picked.label }),
                  },
                },
              },
            })
            .pipe(
              Effect.mapError((failure) =>
                failure.code === "unreachable" || failure.code === "interrupted"
                  ? unreached(name)(failure)
                  : new AppPlaceFailure({
                      code: "failed",
                      message: `${tool} in ${name} did not finish: ${failure.message}`,
                    }),
              ),
            )
          return (declaration.files ?? []).includes(tool)
            ? yield* keptFiles({
                taskId: input.taskId,
                placeName: name,
                toolName: tool,
                read: server.read,
                result,
              })
            : result
        }).pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              held.inFlight -= 1
              held.lastCallAt = yield* Clock.currentTimeMillis
            }),
          ),
          Effect.ensuring(input.judge.finish(place)),
        )
      })

    const call = (input: AppPlaceCall): Effect.Effect<PlaceCallResult> =>
      Effect.suspend(() => callReaching(input, { handed: false }))

    const callReaching = (
      input: AppPlaceCall,
      reach: { handed: boolean },
    ): Effect.Effect<PlaceCallResult> =>
      placeCall(input, reach).pipe(
        Effect.map((result) => ({
          ok: true as const,
          answer: {
            kind: "mcp.call" as const,
            result: Schema.decodeUnknownSync(Schema.Json)(result),
          },
        })),
        Effect.catch((failure: AppPlaceFailure | Error) =>
          Effect.succeed({
            ok: false as const,
            code: failure instanceof AppPlaceFailure ? failure.code : "failed",
            message: failure.message,
          }),
        ),
        Effect.catchCause((cause) =>
          reach.handed || Cause.hasInterrupts(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                "A Task's call failed before it reached its app place.",
                {
                  taskId: input.taskId,
                  placeId: input.placeId,
                  cause: Cause.pretty(cause),
                },
              ).pipe(
                Effect.as({
                  ok: false as const,
                  code: "unreachable" as const,
                  message: placeNotReached(
                    input.placeId,
                    reasonOf(Cause.squash(cause)),
                  ),
                }),
              ),
        ),
      )

    const describe = (taskId: string, only?: string, inventoryOnly = false) =>
      Effect.gen(function* () {
        const picked =
          only === undefined ? undefined : yield* pickPlace(taskId, only)
        const read = picked ?? (yield* readAttached(taskId))
        const asked =
          picked === undefined
            ? read.places
            : picked.place === undefined
              ? []
              : [picked.place]
        const personId = read.personId
        if (personId === null) return []
        return yield* Effect.forEach(
          asked,
          (place) =>
            Effect.gen(function* () {
              const remote = place.computerId !== localComputer
              const away =
                !inventoryOnly && remote && Option.isSome(link)
                  ? yield* link.value.away(place.computerId)
                  : false
              const listed =
                inventoryOnly || away
                  ? undefined
                  : yield* handleFor(place, personId, taskId).pipe(
                      Effect.flatMap((handle) =>
                        placesOf(handle, place.source.pluginId),
                      ),
                      Effect.map((places) =>
                        places.find(
                          (candidate) => candidate.placeId === place.placeId,
                        ),
                      ),
                      Effect.timeoutOrElse({
                        duration: remote
                          ? APP_PLACE_REMOTE_DESCRIBE_WITHIN
                          : APP_PLACE_LIST_WITHIN,
                        orElse: () => Effect.succeed(undefined),
                      }),
                      Effect.orElseSucceed(() => undefined),
                    )
              const shown = listed?.name ?? place.placeId
              const running = listed?.state === "running"
              const usable =
                running ||
                (listed !== undefined && place.declaration.wakes === true)
              return {
                placeId: place.name,
                bareId: place.placeId,
                computerId: place.computerId,
                name: shown,
                spoken: remote ? onComputer(shown, place.computer) : shown,
                computer: place.computer,
                os: null,
                architecture: null,
                shell: "none",
                folder: null,
                state: running
                  ? "running"
                  : remote && listed === undefined
                    ? "unreachable"
                    : "asleep",
                default: false,
                inUse: false,
                permission:
                  place.declaration.asks === false
                    ? "allow"
                    : (place.settings.permission ?? "ask"),
                webAccess: true,
                refusal: usable
                  ? null
                  : (listed?.detail ??
                    (remote && listed === undefined
                      ? `${place.computer} could not be reached, so ${shown} cannot be used now.`
                      : `${place.placeId} is not connected to Outer on ${place.computer}.`)),
                app: place.declaration.kind,
                tools: [place.ownTools],
              } satisfies PlaceDescription
            }),
          { concurrency: "unbounded" },
        )
      })

    const endSession = (held: AppPlaceSession, why: string) =>
      Effect.gen(function* () {
        sessions.delete(held.key)
        if (!held.handle.alive()) return
        yield* held.handle
          .request(APP_PLACE_END_SESSION_METHOD, { session: held.session })
          .pipe(Effect.ignore)
        yield* Effect.logInfo("An app place's session ended.", {
          taskId: held.taskId,
          placeId: held.placeId,
          why,
        })
      })

    const sweep = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      for (const [key, call] of hostedCalls)
        if (
          call.doneAt !== null &&
          now - call.doneAt >= Duration.toMillis(APP_PLACE_SESSION_IDLE)
        )
          hostedCalls.delete(key)
      for (const held of sessions.values()) {
        if (held.inFlight > 0) continue
        const task = yield* queries
          .getTask(held.taskId)
          .pipe(Effect.orElseSucceed(() => Option.none()))
        if (
          Option.isNone(task) ||
          task.value.settlement?.lifecycle === "terminal"
        )
          yield* endSession(held, "its Task settled")
        else if (
          now - held.lastCallAt >=
          Duration.toMillis(APP_PLACE_SESSION_IDLE)
        )
          yield* endSession(held, "idle")
      }
    })
    yield* sweep.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("App place sessions could not be swept.", {
              cause,
            }),
      ),
      Effect.repeat(Schedule.spaced(APP_PLACE_SWEEP_EVERY)),
      Effect.forkIn(ownerScope),
    )
    yield* Effect.addFinalizer(() =>
      Effect.forEach([...servers.values()], (server) =>
        server.client.close.pipe(
          Effect.andThen(Scope.close(server.scope, Exit.void)),
        ),
      ),
    )

    const oneBuildOfEach = (offers: ReadonlyArray<AppPlaceOffer>) =>
      [...new Set(offers.map(keyOf))].flatMap((key) => {
        const builds = offers.filter((offer) => keyOf(offer) === key)
        const running = builds.filter(
          (offer) => identityOf(offer) === servers.get(key)?.identity,
        )
        return [...running, ...builds].slice(0, 1)
      })

    const list = (personId: string) =>
      Effect.gen(function* () {
        if (!(yield* isHostOwner(personId))) return { offers: [], places: [] }
        const everyBuild = yield* offersFor(personId)
        const offers = oneBuildOfEach(everyBuild)
        const listed = yield* Effect.forEach(offers, (offer) =>
          serverFor(offer).pipe(
            Effect.flatMap((server) =>
              placesOf(localHandle(server), offer.source.pluginId).pipe(
                Effect.mapError((failure) => new Error(failure.message)),
              ),
            ),
            Effect.map((places) =>
              places.map((place) => ({
                placeId: place.placeId,
                name: place.name,
                kind: offer.declaration.kind,
                pluginId: offer.source.pluginId,
                state: place.state,
                ...(place.detail === undefined ? {} : { detail: place.detail }),
                computer,
                computerId: localComputer,
                spaces: everyBuild
                  .flatMap((build) =>
                    keyOf(build) === keyOf(offer)
                      ? (build.source.pinnedIn ?? [])
                      : [],
                  )
                  .flatMap((pin) =>
                    !pin.account &&
                    (
                      Option.getOrElse(
                        decodeSettings(pin.options ?? {}),
                        (): AppPlaceSettings => ({}),
                      ).places ?? []
                    ).some((entry) => entryHere(entry, place.placeId))
                      ? [pin.spaceId]
                      : [],
                  ),
              })),
            ),
          ),
        )
        return {
          offers: offers.map((offer) => ({
            pluginId: offer.source.pluginId,
            kind: offer.declaration.kind,
            pairs: offer.declaration.pairs !== false,
          })),
          places: listed.flat(),
        }
      })

    const pair = (input: {
      readonly personId: string
      readonly pluginId: string
    }) =>
      Effect.gen(function* () {
        if (!(yield* isHostOwner(input.personId)))
          return yield* Effect.fail(
            new Error(
              "Only this computer's owner can pair an app place on this computer.",
            ),
          )
        const offer = oneBuildOfEach(yield* offersFor(input.personId)).find(
          (candidate) => candidate.source.pluginId === input.pluginId,
        )
        if (offer === undefined)
          return yield* Effect.fail(
            new Error(
              `${input.pluginId} offers no app place on this computer, or it is not installed.`,
            ),
          )
        const server = yield* serverFor(offer)
        const paired = yield* server.client
          .request(APP_PLACE_PAIR_METHOD, {})
          .pipe(
            Effect.flatMap(decodePair),
            Effect.mapError((cause) => new Error(reasonOf(cause))),
          )
        return { ...paired, computer }
      })

    const readSlice = (server: AppPlaceServer, path: string, offset: number) =>
      Effect.scoped(
        Effect.gen(function* () {
          const files = yield* FileSystem.FileSystem
          const paths = yield* Path
          const root = yield* files
            .realPath(server.folder)
            .pipe(Effect.orElseSucceed(() => server.folder))
          if (
            !Number.isSafeInteger(offset) ||
            offset < 0 ||
            offset > MAX_APP_PLACE_FILE_BYTES
          )
            return yield* new AppPlaceFailure({
              code: "refused",
              message: "file read offset is out of range",
            })
          const real = yield* files.realPath(path)
          if (!real.startsWith(`${root}${paths.sep}`))
            return yield* new AppPlaceFailure({
              code: "refused",
              message: `it is outside ${server.pluginId}'s own folder`,
            })
          const info = yield* files.stat(real)
          if (info.type !== "File")
            return yield* new AppPlaceFailure({
              code: "refused",
              message: `it is not a regular file in ${server.pluginId}'s own folder`,
            })
          if (Number(info.size) > MAX_APP_PLACE_FILE_BYTES)
            return yield* new AppPlaceFailure({
              code: "refused",
              message: `it exceeds the ${Math.floor(MAX_APP_PLACE_FILE_BYTES / (1024 * 1024))} MiB file limit`,
            })
          const file = yield* files.open(real, { flag: "r" })
          yield* file.seek(BigInt(offset), "start")
          const parts: Array<Uint8Array> = []
          let filled = 0
          while (filled < PLACE_PEER_CONTENT_BYTES) {
            const read = yield* file.readAlloc(
              PLACE_PEER_CONTENT_BYTES - filled,
            )
            if (Option.isNone(read) || read.value.byteLength === 0) break
            parts.push(read.value)
            filled += read.value.byteLength
          }
          return joined(parts)
        }),
      ).pipe(Effect.provide(ambient), Effect.mapError(failureOf))

    const callMetaOf = (
      params: Readonly<Record<string, Schema.Json>>,
      place: AttachedAppPlace,
      taskId: string,
    ) => {
      const given = Option.getOrUndefined(
        Schema.decodeUnknownOption(GivenCallMetaSchema)(params._meta),
      )
      const meta = Option.getOrElse(
        Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json))(
          params._meta,
        ),
        (): Readonly<Record<string, Schema.Json>> => ({}),
      )
      return {
        ...params,
        _meta: {
          ...meta,
          [APP_PLACE_CALL_META]: {
            place: place.placeId,
            rules: {
              session: sessionOf(taskId),
              allowedSites: [...(place.settings.allowedSites ?? [])],
              readOnly: place.settings.readOnly === true,
              ...(given?.[APP_PLACE_CALL_META]?.rules?.label === undefined
                ? {}
                : { label: given[APP_PLACE_CALL_META].rules.label }),
            },
          },
        },
      }
    }

    const heldOrPending = (key: string, callId: string) =>
      Effect.gen(function* () {
        const call = hostedCalls.get(key)
        if (call === undefined)
          return {
            kind: "refused",
            message:
              "This computer holds no such app call; it may have restarted since, so the call may have run.",
          } satisfies PlacePeerReply
        const done = yield* Deferred.await(call.done).pipe(
          Effect.timeoutOption(Duration.millis(PLACE_PEER_HOLD_MS)),
        )
        if (Option.isNone(done))
          return { kind: "pending", callId } satisfies PlacePeerReply
        hostedCalls.delete(key)
        return done.value
      })

    const hostCall = (
      taskId: string,
      run: Effect.Effect<Schema.Json, AppPlaceFailure>,
    ) =>
      Effect.gen(function* () {
        const callId = `app-place:${yield* (yield* Crypto.Crypto).randomUUIDv4}`
        const key = `${taskId}\u0000${callId}`
        const call: HostedAppPlaceCall = {
          done: yield* Deferred.make<PlacePeerReply>(),
          doneAt: null,
        }
        hostedCalls.set(key, call)
        yield* run.pipe(
          Effect.map(
            (result): PlacePeerReply => ({ kind: "app_place", result }),
          ),
          Effect.catch((failure: AppPlaceFailure) =>
            Effect.succeed<PlacePeerReply>({
              kind: "refused",
              message: failure.message,
            }),
          ),
          Effect.flatMap((reply) => Deferred.succeed(call.done, reply)),
          Effect.ensuring(
            Clock.currentTimeMillis.pipe(
              Effect.map((now) => {
                call.doneAt = now
              }),
            ),
          ),
          Effect.forkIn(ownerScope),
        )
        return yield* heldOrPending(key, callId)
      }).pipe(Effect.provide(ambient))

    const host: AppPlacesApi["host"] = (input) =>
      Effect.gen(function* () {
        const read = yield* readAttached(input.taskId)
        if (read.personId !== input.personId)
          return {
            kind: "refused",
            message: `This computer holds no Task ${input.taskId} of this person to run a call for.`,
          } satisfies PlacePeerReply
        const action = input.action
        if (action.kind === "app_place.await")
          return yield* heldOrPending(
            `${input.taskId}\u0000${action.callId}`,
            action.callId,
          )
        const place = read.places.find(
          (candidate) =>
            candidate.computerId === localComputer &&
            candidate.placeId === input.placeId &&
            candidate.source.pluginId === action.pluginId &&
            candidate.serverId === action.serverId,
        )
        if (place === undefined)
          return {
            kind: "refused",
            message: `${input.placeId} is not an app on ${computer} attached to this Task's Space, so nothing ran.`,
          } satisfies PlacePeerReply
        const server = yield* serverFor(place).pipe(Effect.mapError(failureOf))
        if (action.kind === "app_place.read")
          return {
            kind: "read",
            data: Base64.encode(
              yield* readSlice(server, action.path, action.offset),
            ),
          } satisfies PlacePeerReply
        if (action.method === "tools/call") {
          const toolName =
            typeof action.params.name === "string" ? action.params.name : ""
          if (toolName.length === 0)
            return {
              kind: "refused",
              message: "App place tool call is missing a tool name.",
            } satisfies PlacePeerReply
          if (
            place.settings.readOnly === true &&
            !new Set(place.declaration.reads).has(toolName)
          )
            return {
              kind: "refused",
              message: `${input.placeId} is read-only for this Space, so ${toolName} did not run.`,
            } satisfies PlacePeerReply
          yield* usedInTurn(server.key, input.taskId, read.turn)
          return yield* hostCall(
            input.taskId,
            localHandle(server).request(
              action.method,
              callMetaOf(action.params, place, input.taskId),
            ),
          )
        }
        const hostParams =
          action.method === APP_PLACE_END_SESSION_METHOD
            ? { ...action.params, session: sessionOf(input.taskId) }
            : action.params
        return {
          kind: "app_place",
          result: yield* localHandle(server).request(action.method, hostParams),
        } satisfies PlacePeerReply
      }).pipe(
        Effect.catch((failure) =>
          Effect.succeed<PlacePeerReply>({
            kind: "refused",
            message: failureOf(failure).message,
          }),
        ),
      )

    return AppPlaces.of({
      attached: (taskId) =>
        attachedTo(taskId).pipe(
          Effect.map((places) =>
            places.map((place) => ({
              name: place.name,
              serverId: place.serverId,
            })),
          ),
        ),
      holds: (taskId, placeId) =>
        pickPlace(taskId, placeId).pipe(
          Effect.map(
            (picked) => picked.place !== undefined || picked.shared.length > 0,
          ),
        ),
      host,
      offers: (taskId) =>
        Effect.gen(function* () {
          const found = yield* queries
            .getTask(taskId)
            .pipe(Effect.orElseSucceed(() => Option.none()))
          if (Option.isNone(found)) return []
          const spaceId = found.value.spaceRef.spaceId
          return (yield* offersFor(found.value.identity.personId).pipe(
            Effect.orElseSucceed(() => []),
          )).flatMap((offer) =>
            offer.source.pinnedIn?.some(
              (pin) => pin.spaceId === spaceId && !pin.account,
            ) === true
              ? [
                  {
                    serverId: offer.serverId,
                    kind: offer.declaration.kind,
                    name: offer.ownTools.name,
                    pairs: offer.declaration.pairs !== false,
                  },
                ]
              : [],
          )
        }),
      holdIntent: (taskId, toolCallId, held) =>
        Effect.sync(() => {
          heldIntents.set(`${taskId}\u0000${toolCallId}`, held)
        }),
      takeIntent: (taskId, toolCallId) =>
        Effect.sync(() => {
          const key = `${taskId}\u0000${toolCallId}`
          const held = heldIntents.get(key)
          heldIntents.delete(key)
          return held
        }),
      call,
      describe,
      closeTask: (taskId) =>
        Effect.forEach(
          [...sessions.values()].filter((held) => held.taskId === taskId),
          (held) => endSession(held, "its Task asked"),
          { discard: true },
        ).pipe(
          Effect.andThen(
            Effect.sync(() => {
              for (const key of heldIntents.keys())
                if (key.startsWith(`${taskId}\u0000`)) heldIntents.delete(key)
            }),
          ),
        ),
      inSpace,
      list,
      pair,
    })
  }),
)

const McpContentSchema = Schema.Struct({
  content: Schema.Array(Schema.Record(Schema.String, Schema.Json)),
  isError: Schema.optional(Schema.Boolean),
})

export function callAppPlaceTool(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly localOnly: boolean | undefined
  readonly serverId: string
  readonly toolName: string
  readonly args: Readonly<Record<string, Schema.Json>>
  readonly toolCallId: string | undefined
}) {
  return Effect.gen(function* () {
    const appPlaces = yield* Effect.serviceOption(AppPlaces)
    if (Option.isNone(appPlaces)) return Option.none()
    const attached = (yield* appPlaces.value.attached(input.taskId)).filter(
      (place) => place.serverId === input.serverId,
    )
    const offered = (yield* appPlaces.value.offers(input.taskId)).find(
      (offer) => offer.serverId === input.serverId,
    )
    if (offered === undefined) return Option.none()
    const held =
      input.toolCallId === undefined
        ? undefined
        : yield* appPlaces.value.takeIntent(
            input.taskId,
            toolCallRerunKey(input.toolCallId),
          )
    const named =
      typeof input.args.place === "string"
        ? input.args.place
        : attached[0]?.name
    const failed = (text: string) =>
      Option.some({ content: [{ type: "text", text }], isError: true })
    if (named === undefined)
      return failed(
        offered.pairs
          ? `No ${offered.kind} is attached to this Space, so nothing ran. Pair one under Settings, ${offered.name}, then add it to the Space there.`
          : `No ${offered.kind} is attached to this Space, so nothing ran. Attach one under Settings, ${offered.name}: its Spaces button adds it to this Space.`,
      )
    if (
      typeof input.args.place === "string" &&
      !attached.some((place) => place.name === named)
    )
      return failed(
        `${named} is not a ${offered.kind} attached to this Space for ${offered.name}, so nothing ran.`,
      )
    const conversation = yield* ConversationJournal
    const toolCallId =
      input.toolCallId === undefined
        ? `app-place-${yield* (yield* Crypto.Crypto).randomUUIDv4}`
        : held === undefined
          ? input.toolCallId
          : toolCallRerunKey(input.toolCallId)
    const run = (place: {
      readonly placeId: string
      readonly computerId: string
    }) => ({
      taskId: input.taskId,
      attemptId: input.attemptId,
      toolCallId,
      toolName: `${input.serverId}.${input.toolName}`,
      ...(held?.inputDigest === undefined
        ? {}
        : { inputDigest: held.inputDigest }),
      place: { placeId: place.placeId, computerId: place.computerId },
    })
    const result = yield* appPlaces.value.call({
      taskId: input.taskId,
      placeId: named,
      localOnly: input.localOnly,
      operation: {
        kind: "mcp.call",
        server: { serverId: input.serverId },
        name: input.toolName,
        arguments: input.args,
        callId: toolCallId,
      },
      judge: {
        local: undefined,
        intend: (place) =>
          Effect.gen(function* () {
            if (held !== undefined)
              return yield* beginRecordedToolCall(run(place)).pipe(
                Effect.provideService(ConversationJournal, conversation),
              )
            yield* conversation.beginToolCall(run(place))
            return { disposition: "recorded" as const }
          }).pipe(
            Effect.orElseSucceed(() => ({
              disposition: "interrupted" as const,
              message:
                "Outer could not record this call before it runs, so it does not run.",
            })),
          ),
        authorize: () => Effect.succeed({ allowed: true }),
        finish: (place) =>
          conversation.endToolCall(run(place)).pipe(Effect.ignore),
      },
    })
    if (!result.ok) return failed(result.message)
    if (result.answer.kind !== "mcp.call")
      return failed(`${named} answered with ${result.answer.kind}.`)
    return Option.match(
      Schema.decodeUnknownOption(McpContentSchema)(result.answer.result),
      {
        onNone: () =>
          failed(`${named} answered with something Outer does not read.`),
        onSome: (content) => Option.some(content),
      },
    )
  })
}

export function holdAppPlaceIntent<E, R>(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly request: RunnerToolIntentPayload
  readonly crashedRun: Effect.Effect<CrashedRunCalls | null, E, R>
}) {
  return Effect.gen(function* () {
    const appPlaces = yield* Effect.serviceOption(AppPlaces)
    if (Option.isNone(appPlaces)) return Option.none<RunnerToolIntentResult>()
    const offered = (yield* appPlaces.value.offers(input.taskId)).flatMap(
      ({ serverId }) => {
        const start = buildMcpToolName(serverId, "x").slice(0, -1)
        const tool = input.request.toolName.slice(start.length)
        return input.request.toolName.startsWith(start) &&
          tool.length > 0 &&
          buildMcpToolName(serverId, tool) === input.request.toolName
          ? [{ serverId, tool }]
          : []
      },
    )
    const named = offered[0]
    if (named === undefined || offered.length > 1)
      return Option.none<RunnerToolIntentResult>()
    if (input.request.phase === "result")
      return Option.some<RunnerToolIntentResult>({ disposition: "recorded" })
    const refused = yield* startedBeforeCrash({
      taskId: input.taskId,
      attemptId: input.attemptId,
      request: {
        ...input.request,
        toolName: `${named.serverId}.${named.tool}`,
      },
      crashedRun: yield* input.crashedRun,
    })
    if (refused !== undefined)
      return Option.some<RunnerToolIntentResult>({
        disposition: "interrupted",
        message: refused,
      })
    yield* appPlaces.value.holdIntent(input.taskId, input.request.toolCallId, {
      inputDigest: input.request.inputDigest,
    })
    return Option.some<RunnerToolIntentResult>({ disposition: "recorded" })
  })
}
