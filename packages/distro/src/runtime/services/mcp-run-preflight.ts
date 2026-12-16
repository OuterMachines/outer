import {
  GatewayRequestAuth,
  McpCapabilitiesInputSchema,
  type McpCapabilitiesResult,
  McpCapabilitiesResultSchema,
  type McpServiceApi,
} from "@outer/gate"
import {
  Cause,
  Clock,
  Duration,
  Effect,
  Context as EffectContext,
  Fiber,
  Layer,
  Option,
  Ref,
  Schema,
} from "effect"
import { McpListingProgressContext } from "#outer/apps/services/mcp-listing-progress"
import { makeRevisionStamps } from "#outer/shared/revision-stamps"
import { anySpaceProjectionRevision } from "#outer/spaces/services/space-projection-cache"
import {
  hasMcpCapabilities,
  mcpCapabilitiesDeadline,
  mcpRunFieldsFromCapabilities,
  type SandboxMcpRunFields,
  withinMcpListingDeadline,
} from "#outer/task/invocation/runtime/sandbox-mcp-run-fields"

type OuterMcpRunPreflightServiceApi = {
  readonly invalidate: (personId: string) => Effect.Effect<void>
  readonly revision: (personId: string) => Effect.Effect<number>
}

export class OuterMcpRunPreflightService extends EffectContext.Service<
  OuterMcpRunPreflightService,
  OuterMcpRunPreflightServiceApi
>()("@outer/distro/OuterMcpRunPreflightService") {}

function decodeCapabilities(value: McpCapabilitiesResult) {
  return Schema.decodeUnknownEffect(McpCapabilitiesResultSchema)(value)
}

function fieldsFromCapabilities(input: {
  readonly capabilities: McpCapabilitiesResult | undefined
  readonly personId: string
}) {
  if (!input.capabilities) return undefined
  return mcpRunFieldsFromCapabilities({
    capabilities: input.capabilities,
    personId: input.personId,
  })
}

function fetchCapabilities(input: {
  readonly mcp: McpServiceApi
  readonly personId: string
  readonly spaceSlug: string
  readonly runId: string
  readonly taskId: string | undefined
}) {
  return Effect.gen(function* () {
    const capabilitiesInput = yield* Schema.decodeUnknownEffect(
      McpCapabilitiesInputSchema,
    )({
      spaceSlug: input.spaceSlug,
      runId: input.runId,
      ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
      waitForAppProviders: false,
    })
    const capabilities = yield* decodeCapabilities(
      yield* input.mcp.capabilities(capabilitiesInput).pipe(
        Effect.provideService(
          GatewayRequestAuth,
          GatewayRequestAuth.of({
            auth: {
              personId: input.personId,
              tokenId: null,
              authPrincipal: "runtime",
              tokenPrefix: "rt",
            },
          }),
        ),
      ),
    )
    return hasMcpCapabilities(capabilities) ? capabilities : undefined
  })
}

export type TaskMcpRunFields =
  | {
      readonly ready: true
      readonly fields: SandboxMcpRunFields | undefined
    }
  | {
      readonly ready: false
      readonly reason: string
      readonly listedLate: () => SandboxMcpRunFields | undefined
    }

const MCP_LATE_LISTING_BOUND = Duration.minutes(2)

type LastKnownReadyMcpFields = {
  readonly stamp: string
  readonly fields: SandboxMcpRunFields
}

const lastKnownReadyMcpFieldsByService = new WeakMap<
  McpServiceApi,
  Map<string, LastKnownReadyMcpFields>
>()

function lastKnownReadyMcpFieldsMap(mcp: McpServiceApi) {
  let map = lastKnownReadyMcpFieldsByService.get(mcp)
  if (map === undefined) {
    map = new Map()
    lastKnownReadyMcpFieldsByService.set(mcp, map)
  }
  return map
}

function preflightFreshnessStamp(personId: string) {
  return `${mcpToolsRevision(personId)}:${anySpaceProjectionRevision()}`
}

type McpListingStep = { readonly step: string; readonly atMs: number }

const listingStepsText = (steps: ReadonlyArray<McpListingStep>) =>
  steps.map(({ step, atMs }) => `${step} at ${atMs} ms`).join(", ")

export function taskMcpRunFields(input: {
  readonly mcp: McpServiceApi
  readonly personId: string
  readonly spaceSlug: string
  readonly runId: string
  readonly taskId: string | undefined
}) {
  return Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    const steps: Array<McpListingStep> = []
    const elapsed = Clock.currentTimeMillis.pipe(
      Effect.map((now) => now - startedAt),
    )
    const lastKnownMap = lastKnownReadyMcpFieldsMap(input.mcp)
    const lastKnownKey = `${input.personId}\u0000${input.spaceSlug}`
    const stampAtStart = preflightFreshnessStamp(input.personId)
    const rememberLastKnown = (fields: SandboxMcpRunFields | undefined) => {
      if (preflightFreshnessStamp(input.personId) !== stampAtStart) return
      if (fields === undefined) lastKnownMap.delete(lastKnownKey)
      else lastKnownMap.set(lastKnownKey, { stamp: stampAtStart, fields })
    }
    const listing = yield* fetchCapabilities(input).pipe(
      Effect.map((capabilities) =>
        fieldsFromCapabilities({ capabilities, personId: input.personId }),
      ),
      Effect.provideService(McpListingProgressContext, {
        reached: (step) =>
          elapsed.pipe(
            Effect.map((atMs) => {
              steps.push({ step, atMs })
            }),
          ),
      }),
      Effect.timeout(MCP_LATE_LISTING_BOUND),
      Effect.forkDetach,
    )
    let late: SandboxMcpRunFields | undefined
    const keepListing = (reusedLastKnown: boolean) =>
      Fiber.join(listing).pipe(
        Effect.flatMap((fields) =>
          Effect.gen(function* () {
            late = fields
            rememberLastKnown(fields)
            yield* Effect.logInfo(
              reusedLastKnown
                ? "The Space's MCP servers finished refreshing their tools in the background after this Attempt reused their last listed tools."
                : fields === undefined
                  ? "The Space's MCP servers finished listing after this Attempt started without them, and listed no tools."
                  : "The Space's MCP servers listed their tools after this Attempt started without them, so the Task's next turn opens its session again with them.",
              {
                taskId: input.taskId,
                afterMs: yield* elapsed,
                tools: fields?.mcpToolDefinitions?.length ?? 0,
                steps: listingStepsText(steps),
              },
            )
          }),
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.gen(function* () {
                yield* Effect.logWarning(
                  reusedLastKnown
                    ? "The Space's MCP servers could not refresh their tools in the background after this Attempt reused their last listed tools."
                    : "The Space's MCP servers never listed their tools for this Task, so its session stays without them.",
                  {
                    taskId: input.taskId,
                    afterMs: yield* elapsed,
                    steps: listingStepsText(steps),
                    cause: Cause.pretty(cause),
                  },
                )
              }),
        ),
      )
    return yield* withinMcpListingDeadline(
      Fiber.join(listing).pipe(
        Effect.tap((fields) => Effect.sync(() => rememberLastKnown(fields))),
        Effect.map((fields): TaskMcpRunFields => ({ ready: true, fields })),
      ),
      () =>
        Effect.gen(function* () {
          const cached = lastKnownMap.get(lastKnownKey)
          if (
            cached !== undefined &&
            cached.stamp === preflightFreshnessStamp(input.personId)
          ) {
            yield* Effect.logWarning(
              "The Space's MCP servers did not finish listing in time, so this Attempt reuses their last listed tools.",
              {
                taskId: input.taskId,
                step: steps.at(-1)?.step ?? "start",
                steps: listingStepsText(steps),
                tools: cached.fields.mcpToolDefinitions?.length ?? 0,
              },
            )
            yield* keepListing(true).pipe(Effect.forkDetach)
            return {
              ready: true,
              fields: cached.fields,
            } satisfies TaskMcpRunFields
          }
          yield* Effect.logWarning(
            "The Space's MCP servers did not list their tools in time, so this Attempt starts without them.",
            {
              taskId: input.taskId,
              step: steps.at(-1)?.step ?? "start",
              steps: listingStepsText(steps),
            },
          )
          yield* keepListing(false).pipe(Effect.forkDetach)
          return {
            ready: false,
            reason: `they did not list their tools within ${Duration.toSeconds(mcpCapabilitiesDeadline())} seconds.`,
            listedLate: () => late,
          } satisfies TaskMcpRunFields
        }),
    ).pipe(
      Effect.catch((error) =>
        Effect.logWarning(
          "The Space's MCP servers could not list their tools, so this Attempt starts without them.",
          error,
        ).pipe(
          Effect.as<TaskMcpRunFields>({
            ready: false,
            reason: "they could not list their tools.",
            listedLate: () => undefined,
          }),
        ),
      ),
      Effect.onInterrupt(() => Fiber.interrupt(listing)),
    )
  })
}

export const outerMcpRunPreflightLayer = Layer.effect(
  OuterMcpRunPreflightService,
  Effect.gen(function* () {
    const revisions = yield* Ref.make(new Map<string, number>())
    return OuterMcpRunPreflightService.of({
      revision: (personId) =>
        Ref.get(revisions).pipe(
          Effect.map((current) => current.get(personId) ?? 0),
        ),
      invalidate: (personId) =>
        Ref.update(revisions, (current) =>
          new Map(current).set(personId, (current.get(personId) ?? 0) + 1),
        ),
    })
  }),
)

const MCP_TOOLS_REVISIONS_KEPT = 1024
const mcpToolsRevisions = makeRevisionStamps(MCP_TOOLS_REVISIONS_KEPT)

export function mcpToolsRevision(personId: string) {
  return mcpToolsRevisions.of(personId)
}

export function invalidateMcpRunPreflightCache(input: {
  readonly personId: string
}) {
  return Effect.gen(function* () {
    mcpToolsRevisions.bump(input.personId)
    const service = yield* Effect.serviceOption(OuterMcpRunPreflightService)
    if (Option.isNone(service)) return
    yield* service.value.invalidate(input.personId)
  })
}
