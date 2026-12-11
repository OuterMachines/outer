import { storedTaskOfRow } from "#outer/execution-core/task-rows"
import {
  TASK_INSPECTION_CREDENTIAL_PREFIX,
  taskInspectionOperation,
} from "@outer/gate/contracts/task-inspection"
import { PolicyHttpClient } from "#outer/egress/policy-http-client"
import { ContentObjects } from "#outer/content-objects/content-objects"
import { apiPermissionUngrantableClass } from "@outer/gate/contracts/api-permission"
import {
  ExecutionDestinationPolicySchema,
  ExecutionInternalDestinationGrantSchema,
  EXECUTION_EGRESS_SCHEMA_VERSION,
} from "@outer/gate/contracts/execution-egress"
import {
  SqliteReadSnapshot,
  SqliteGatewayDatabase,
} from "@outer/gate-adapters/sqlite"
import {
  ATTEMPT_API_GRANT_MAXIMUM_LIFETIME_MS,
  attemptApiDigest,
  type AttemptApiGrant,
} from "@outer/gate/contracts/attempt-api-grant"
import type { TaskPlaceBinding } from "@outer/gate/contracts/place"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { outerTaskPlaces } from "#outer/database/execution-host-schema"
import { TaskPlaceRecordSchema } from "#outer/place/repository"
import {
  apiAttemptOfTask,
  taskKeepsCommands,
} from "#outer/execution-core/live-attempt"
import {
  type LiveApiAttempt,
  liveAttemptApiGrants,
} from "#outer/egress/live-attempt-api-grant"
import { and, desc, eq, inArray } from "drizzle-orm"
import { GATEWAY_API_OPERATION_INVENTORY } from "@outer/gate/contracts/gateway-api-operation-inventory"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Schema,
  Semaphore,
} from "effect"
import { GatewayConnectivityService } from "#outer/database/gateway-connectivity-service"
import { GatewayOwnApiRoute } from "#outer/egress/gateway-own-api-route"
import { responseContainsCredential } from "@outermachines/visor/swap/response-scan"
import { responseForModel } from "#outer/egress/attempt-api-record-reads"
import {
  HostHttpFetch,
  type HostHttpFetchRequest,
} from "#outer/egress/host-http-fetch"
import { currentOrReconciledLocalFleetRoster } from "#outer/fleet/local-fleet-roster"
import { FleetSessionVerificationService } from "#outer/fleet/session-verification-service"
import { AttemptProvisionAuthority } from "#outer/task/invocation/attempt-provision-authority"
import { currentAttemptApiGrant } from "#outer/task/invocation/attempt-api-current"
import { AttemptApiApprover } from "#outer/egress/attempt-api-approval"
import {
  admitAttemptApiGrant,
  AttemptApiAuthorityError,
  attemptApiPersonOnly,
  attemptApiDeclined,
  attemptApiRefused,
  selectAttemptApiRoute,
} from "#outer/task/invocation/attempt-api-grant"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  decodeWellFormedJson,
  mayHoldLoneSurrogate,
} from "#outer/shared/well-formed-json"
import { noteAttemptTextRepaired } from "#outer/task/invocation/attempt-text-repairs"
import * as Crypto from "@outer/utils/crypto"
import * as Base64Url from "effect/encoding/Base64Url"

export type AttemptApiHandle = Pick<
  AttemptApiGrant,
  | "grantId"
  | "taskId"
  | "attemptId"
  | "digest"
  | "expiresAt"
  | "place"
  | "principal"
> & {
  readonly audience: Pick<
    AttemptApiGrant["audience"],
    "gatewayContext" | "computer" | "locationGeneration"
  >
}

export type AttemptApiEgressRoute = {
  readonly grant: AttemptApiHandle
  readonly endpoint: string
  readonly fetch: (input: {
    readonly url: URL
    readonly method: string
    readonly headers: Readonly<Record<string, string>>
    readonly authorization: string | undefined
    readonly body: Uint8Array
    readonly enforcement: "cooperative" | "enforced"
    readonly signal?: AbortSignal
  }) => Effect.Effect<
    Effect.Success<
      ReturnType<Context.Service.Shape<typeof HostHttpFetch>["fetch"]>
    >,
    AttemptApiAuthorityError
  >
  readonly close: Effect.Effect<void>
}

type AttemptApiSessionBinding = {
  readonly sessionKey: string
  readonly taskId: string
  readonly spaceId: string
  readonly computerId: string
  readonly place: TaskPlaceBinding
  readonly handle?: { readonly digest: string; readonly expiresAt: string }
}

export class AttemptApiEgressAuthority extends Context.Service<
  AttemptApiEgressAuthority,
  {
    readonly openForTask: (
      binding: AttemptApiSessionBinding,
    ) => Effect.Effect<
      AttemptApiEgressRoute | undefined,
      AttemptApiAuthorityError
    >
  }
>()("@outer/distro/AttemptApiEgressAuthority") {}

const SESSION_HANDLE_LIFETIME_MS = 30 * 24 * 60 * 60 * 1_000
const MANAGED_SESSION_REUSE_MARGIN_MS = 60_000

type IssuedApiGrant = {
  readonly grant: AttemptApiGrant
  readonly credential: Effect.Success<
    ReturnType<
      Context.Service.Shape<
        typeof FleetSessionVerificationService
      >["issueManagedWorkloadCredential"]
    >
  >["credential"]
  readonly sessionToken: (
    at: string,
  ) => Effect.Effect<string, AttemptApiAuthorityError>
}

const decodeJsonText = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)

type AttemptApiRequest = Parameters<AttemptApiEgressRoute["fetch"]>[0]

function wellFormedApiRequest(input: {
  readonly request: AttemptApiRequest
  readonly operationId: string
  readonly taskId: string
  readonly attemptId: string
}) {
  return Effect.gen(function* () {
    const text = new TextDecoder().decode(input.request.body)
    if (!mayHoldLoneSurrogate(text)) return input.request
    const decoded = decodeWellFormedJson(text)
    if (Option.isNone(decoded) || decoded.value.repairedCharacters === 0)
      return input.request
    const characters = decoded.value.repairedCharacters
    yield* Effect.logWarning(
      "An Outer API call from an Attempt held lone UTF-16 surrogates, which are not valid Unicode, and each was replaced with U+FFFD.",
      {
        operationId: input.operationId,
        taskId: input.taskId,
        attemptId: input.attemptId,
        characters,
      },
    )
    yield* noteAttemptTextRepaired(input.attemptId, "api", characters)
    return {
      ...input.request,
      body: new TextEncoder().encode(JSON.stringify(decoded.value.value)),
    }
  })
}

function apiCallOf(request: {
  readonly url: URL
  readonly method: string
  readonly body: Uint8Array
}): Schema.Json {
  const text = new TextDecoder().decode(request.body)
  return {
    method: request.method,
    path: request.url.pathname,
    query: Object.fromEntries(request.url.searchParams),
    body:
      text.length === 0
        ? null
        : Option.getOrElse(decodeJsonText(text), () => text),
  }
}

export const attemptApiEgressAuthorityLayer = Layer.effect(
  AttemptApiEgressAuthority,
  Effect.gen(function* () {
    const context = yield* Effect.context<
      | SqliteGatewayDatabase
      | ContentObjects
      | Crypto.Crypto
      | AttemptProvisionAuthority
      | Effect.Services<ReturnType<typeof currentOrReconciledLocalFleetRoster>>
    >()
    const sessions = yield* FleetSessionVerificationService
    const connectivity = yield* GatewayConnectivityService
    const ownRoute = yield* GatewayOwnApiRoute
    const http = yield* HostHttpFetch
    const readHttp = yield* PolicyHttpClient
    const approver = yield* Effect.serviceOption(AttemptApiApprover)
    let routeMissingLogged = false
    const selectedRoute = (
      principal: AttemptApiHandle["principal"],
      minimumLocationGeneration: number,
      at: string,
    ) =>
      selectAttemptApiRoute({
        principal,
        minimumLocationGeneration,
        now: at,
      }).pipe(
        Effect.provideService(GatewayConnectivityService, connectivity),
        Effect.provideService(GatewayOwnApiRoute, ownRoute),
      )
    const routeOf = (handle: AttemptApiHandle, at: string) =>
      Effect.gen(function* () {
        const { selection, endpoint } = yield* selectedRoute(
          handle.audience.gatewayContext,
          handle.audience.locationGeneration,
          at,
        )
        if (
          selection.authenticatedGatewayContext.contextIdentityId !==
            handle.audience.gatewayContext.contextIdentityId ||
          selection.authenticatedLocationGeneration !==
            handle.audience.locationGeneration
        )
          return yield* attemptApiRefused(
            "route_unavailable",
            "selected_binding_changed",
          )
        return { selection, endpoint }
      })
    const endpointOf = (handle: AttemptApiHandle, at: string) =>
      routeOf(handle, at).pipe(Effect.map(({ endpoint }) => endpoint))
    const issue = (grant: AttemptApiGrant, now: string) =>
      Effect.gen(function* () {
        const roster = yield* currentOrReconciledLocalFleetRoster({
          context: grant.principal,
          now,
        })
        if (!roster) return yield* attemptApiRefused("credential_unavailable")
        const issued = yield* sessions.issueManagedWorkloadCredential({
          apiGrant: grant,
          lawFrontierDigest:
            roster.roster.payload.membershipFrontier.lawFrontierDigest,
          appConnectionId: `attempt-api:${grant.attemptId}`,
          connectionGeneration: grant.place.generation,
          runtimeInstanceId: grant.place.placeId,
          runtimeGeneration: grant.place.generation,
          approvedSpaces: [{ kind: "space", spaceId: grant.spaceId }],
          revocationRevision: roster.roster.payload.revocationRevision,
          now,
        })
        const exchange = yield* Semaphore.make(1)
        let exchanged:
          | { readonly token: string; readonly expiresAt: string }
          | undefined
        const sessionToken = (at: string) =>
          Semaphore.withPermit(
            exchange,
            Effect.gen(function* () {
              if (
                exchanged !== undefined &&
                Date.parse(exchanged.expiresAt) - Date.parse(at) >
                  MANAGED_SESSION_REUSE_MARGIN_MS
              )
                return exchanged.token
              const session = yield* sessions
                .exchangeManagedWorkload({
                  credential: issued.credential,
                  requiredScope: "task.observe",
                  targetSpace: { kind: "space", spaceId: grant.spaceId },
                  transportClass: "http",
                  now: at,
                })
                .pipe(
                  Effect.mapError(() =>
                    attemptApiRefused("credential_unavailable"),
                  ),
                )
              if (session.kind === "refused")
                return yield* attemptApiRefused("credential_unavailable")
              exchanged = {
                token: session.token,
                expiresAt: session.signedSession.payload.expiresAt,
              }
              return session.token
            }),
          )
        const value: IssuedApiGrant = {
          grant,
          credential: issued.credential,
          sessionToken,
        }
        return value
      })
    const dispose = (issued: IssuedApiGrant) =>
      Effect.gen(function* () {
        yield* sessions.disposeManagedWorkloadCredential({
          credential: issued.credential,
          now: new Date(yield* Clock.currentTimeMillis).toISOString(),
        })
      }).pipe(Effect.asVoid, Effect.ignore)
    const forward = (input: {
      readonly grant: Pick<
        AttemptApiGrant,
        "grantId" | "attemptId" | "digest" | "expiresAt" | "place"
      > & { readonly taskId: string }
      readonly issued: IssuedApiGrant | undefined
      readonly endpoint: string
      readonly request: Parameters<AttemptApiEgressRoute["fetch"]>[0]
      readonly at: string
    }) =>
      Effect.gen(function* () {
        const { grant, issued, request } = input
        const inspection = taskInspectionOperation(request.url.pathname)
        if (
          inspection !== undefined &&
          (yield* attemptApiDigest(input.endpoint)) !==
            issued?.grant.audience.endpointDigest
        )
          return yield* attemptApiRefused(
            "route_unavailable",
            "selected_binding_changed",
          )
        const authorization =
          issued === undefined
            ? undefined
            : inspection !== undefined
              ? `Bearer ${TASK_INSPECTION_CREDENTIAL_PREFIX}${Base64Url.encode(canonicalJson(issued.credential))}`
              : `Bearer ${yield* issued.sessionToken(input.at)}`
        const headers = {
          ...Object.fromEntries(
            Object.entries(request.headers).filter(([name]) =>
              [
                "accept",
                "content-type",
                "x-request-id",
                "x-outer-api-operation",
                "idempotency-key",
              ].includes(name),
            ),
          ),
          "x-outer-api-grant": grant.digest,
          "x-outer-api-attempt": grant.attemptId,
        }
        const scheme = request.url.protocol === "http:" ? "http" : "https"
        const port = Number(request.url.port || (scheme === "http" ? 80 : 443))
        let fetchRequest: HostHttpFetchRequest = {
          taskId: grant.taskId,
          attemptId: grant.attemptId,
          cellId: grant.place.placeId,
          egressAttemptId: `api-egress:${grant.attemptId}:${yield* (yield* Crypto.Crypto).randomUUIDv4}`,
          url: request.url.toString(),
          method: request.method,
          headers,
          body: request.body,
          policy: yield* Schema.decodeUnknownEffect(
            ExecutionDestinationPolicySchema,
          )({
            schemaVersion: EXECUTION_EGRESS_SCHEMA_VERSION,
            policyId: `attempt-api:${grant.digest}`,
            version: 1,
            publicDestinations: "allow",
            allowedSchemes: [scheme],
            allowedPorts: [port],
            controlPlaneHostnames: [request.url.hostname],
            mixedAddressSets: "deny",
            redirectLimit: 0,
          }),
          internalGrant: yield* Schema.decodeUnknownEffect(
            ExecutionInternalDestinationGrantSchema,
          )({
            schemaVersion: EXECUTION_EGRESS_SCHEMA_VERSION,
            grantId: grant.grantId,
            attemptId: grant.attemptId,
            cellId: grant.place.placeId,
            hostname: request.url.hostname,
            port,
            scheme,
            method: request.method,
            normalizedPath: request.url.pathname,
            expiresAt: grant.expiresAt,
          }),
          enforcement: request.enforcement,
          limits: {
            requestBytes: 1_048_576,
            responseBytes: 16_777_216,
            durationMilliseconds: 30_000,
          },
        }
        if (authorization && issued)
          fetchRequest = {
            ...fetchRequest,
            credentialHeaders: { authorization },
            credentialed: true,
            credentialSlotIds: [issued.credential.payload.credentialId],
            credentialGrantIds: [grant.grantId],
          }
        if (request.signal)
          fetchRequest = { ...fetchRequest, signal: request.signal }
        const result = yield* inspection === undefined
          ? http.fetch(fetchRequest)
          : readHttp
              .request({
                ...fetchRequest,
                limits: { ...fetchRequest.limits, responseBytes: 1_048_576 },
              })
              .pipe(
                Effect.map((response) => ({ ...response, receiptIds: [] })),
                Effect.provideService(SqliteReadSnapshot, true),
                Effect.withTracerEnabled(false),
              )
        if (
          responseContainsCredential({
            body: result.body,
            headers: result.headers,
            credentials: [
              ...(issued ? [canonicalJson(issued.credential)] : []),
              ...(authorization ? [authorization, authorization.slice(7)] : []),
            ],
          })
        )
          return yield* attemptApiRefused("credential_unavailable")
        return responseForModel(result)
      })
    const matchesOperationRoute = (template: string, pathname: string) => {
      const expected = template.split("/")
      const actual = pathname.split("/")
      if (expected.length !== actual.length) return false
      return expected.every((part, index) => {
        const value = actual[index] ?? ""
        return part.startsWith("{") && part.endsWith("}")
          ? value.length > 0 && !/%2f|%5c|%2e|\\/iu.test(value)
          : part === value
      })
    }
    const admittedOperation = (input: {
      readonly handle: AttemptApiHandle
      readonly endpoint: string
      readonly request: Parameters<AttemptApiEgressRoute["fetch"]>[0]
    }) =>
      Effect.gen(function* () {
        const request = input.request
        if (
          request.url.origin !== input.endpoint ||
          request.body.byteLength > 1_048_576
        )
          return yield* attemptApiRefused("route_unavailable")
        if (
          request.url.pathname === "/gateway/v1/connectivity/handshake" &&
          request.method === "POST"
        )
          return undefined
        const operation = GATEWAY_API_OPERATION_INVENTORY.find(
          (candidate) =>
            candidate.operationId === request.headers["x-outer-api-operation"],
        )
        if (
          request.authorization !==
            `Bearer outer-attempt-api:${input.handle.digest}` ||
          request.headers["x-outer-api-grant"] !== input.handle.digest ||
          request.headers["x-outer-api-attempt"] !== input.handle.attemptId ||
          !operation ||
          operation.method !== request.method ||
          !matchesOperationRoute(operation.path, request.url.pathname)
        )
          return yield* attemptApiRefused("operation_refused")
        const ungrantable = apiPermissionUngrantableClass(operation.operationId)
        if (ungrantable === "person_only_setting")
          return yield* attemptApiPersonOnly(operation.operationId)
        if (ungrantable !== undefined)
          return yield* attemptApiRefused("operation_refused")
        const inspection = taskInspectionOperation(request.url.pathname)
        if (
          inspection !== undefined &&
          (request.method !== "GET" ||
            request.body.byteLength !== 0 ||
            inspection !== operation.operationId ||
            inspection === "task.inspection.watch")
        )
          return yield* attemptApiRefused("operation_refused")
        return operation.operationId
      })
    const liveApiAttempt = (taskId: string) =>
      apiAttemptOfTask(taskId).pipe(
        Effect.map(
          Option.map(
            (live): LiveApiAttempt => ({
              attemptId: live.attempt.attemptId,
            }),
          ),
        ),
      )
    const admitLive = (
      binding: AttemptApiSessionBinding,
      live: LiveApiAttempt,
      at: string,
    ) =>
      Effect.gen(function* () {
        return yield* admitAttemptApiGrant({
          task: yield* taskRecordOf(binding.taskId),
          attemptId: live.attemptId,
          place: yield* grantPlaceOf(binding),
          computerId: binding.computerId,
          spaceId: binding.spaceId,
          issuedAt: at,
          deadlineAt: new Date(
            Date.parse(at) + ATTEMPT_API_GRANT_MAXIMUM_LIFETIME_MS,
          ).toISOString(),
        })
      }).pipe(
        Effect.provideService(GatewayConnectivityService, connectivity),
        Effect.provideService(GatewayOwnApiRoute, ownRoute),
      )
    const openForTask: Context.Service.Shape<
      typeof AttemptApiEgressAuthority
    >["openForTask"] = (binding) =>
      Effect.gen(function* () {
        const grants = yield* liveAttemptApiGrants({
          live: liveApiAttempt(binding.taskId),
          mint: (live, at) =>
            admitLive(binding, live, at).pipe(
              Effect.flatMap((grant) => issue(grant, at)),
            ),
          dispose,
        })
        const liveGrant = grants.current
        const now = new Date(yield* Clock.currentTimeMillis).toISOString()
        const principal = personRef(
          (yield* taskRecordOf(binding.taskId)).identity.personId,
        )
        const selected = yield* selectedRoute(principal, 1, now).pipe(
          Effect.catchIf(
            (refusal): refusal is AttemptApiAuthorityError =>
              refusal instanceof AttemptApiAuthorityError &&
              refusal.code === "route_unavailable",
            (refusal) => {
              const log = routeMissingLogged
                ? Effect.logDebug
                : Effect.logWarning
              routeMissingLogged = true
              return log(
                "No secure gateway route is selectable, so this session has no API route.",
                {
                  code: "api_permission_route_unavailable",
                  taskId: binding.taskId,
                  reason: refusal.reason,
                },
              ).pipe(Effect.as(undefined))
            },
          ),
        )
        if (selected === undefined) return undefined
        const handleDigest =
          binding.handle?.digest ??
          (yield* attemptApiDigest({
            sessionKey: binding.sessionKey,
            nonce: yield* (yield* Crypto.Crypto).randomUUIDv4,
          }))
        const handle: AttemptApiHandle = {
          grantId: `attempt-api-session:${handleDigest}`,
          taskId: binding.taskId,
          attemptId: `api-session:${binding.sessionKey}`,
          digest: handleDigest,
          expiresAt:
            binding.handle?.expiresAt ??
            new Date(
              Date.parse(now) + SESSION_HANDLE_LIFETIME_MS,
            ).toISOString(),
          place: binding.place,
          principal,
          audience: {
            gatewayContext: selected.selection.authenticatedGatewayContext,
            computer: { computerId: binding.computerId },
            locationGeneration:
              selected.selection.authenticatedLocationGeneration,
          },
        }
        const endpoint = selected.endpoint
        let closed = false
        const fetch: AttemptApiEgressRoute["fetch"] = (request) =>
          Effect.gen(function* () {
            const at = new Date(yield* Clock.currentTimeMillis).toISOString()
            if (closed) return yield* attemptApiRefused("route_unavailable")
            const operationId = yield* admittedOperation({
              handle,
              endpoint,
              request,
            })
            if (taskInspectionOperation(request.url.pathname) === undefined)
              yield* endpointOf(handle, at)
            if (operationId === undefined)
              return yield* forward({
                grant: { ...handle, taskId: binding.taskId },
                issued: undefined,
                endpoint,
                request,
                at,
              })
            const live = yield* taskInspectionOperation(
              request.url.pathname,
            ) === undefined
              ? liveGrant(at)
              : grants.existing(at)
            if (live === undefined)
              return yield* attemptApiRefused("attempt_unavailable")
            yield* currentAttemptApiGrant({ grant: live.grant, now: at })
            const operation = GATEWAY_API_OPERATION_INVENTORY.find(
              (entry) => entry.operationId === operationId,
            )
            if (operation === undefined)
              return yield* attemptApiRefused("operation_refused")
            const call = yield* wellFormedApiRequest({
              request,
              operationId,
              taskId: binding.taskId,
              attemptId: live.grant.attemptId,
            })
            if (operation.consequenceClass !== "read") {
              const outcome = Option.isNone(approver)
                ? { allowed: false, message: undefined }
                : yield* approver.value.approve({
                    personId: live.grant.principal.contextIdentityId,
                    taskId: binding.taskId,
                    attemptId: live.grant.attemptId,
                    operationId,
                    consequenceClass: operation.consequenceClass,
                    call: apiCallOf(call),
                  })
              if (request.signal?.aborted === true)
                return yield* attemptApiRefused("attempt_unavailable")
              if (!outcome.allowed)
                return yield* attemptApiDeclined(outcome.message)
            }
            return yield* forward({
              grant: live.grant,
              issued: live,
              endpoint,
              request: call,
              at,
            })
          }).pipe(
            Effect.provide(context),
            (effect) =>
              taskInspectionOperation(request.url.pathname) === undefined
                ? effect
                : effect.pipe(
                    Effect.provideService(SqliteReadSnapshot, true),
                    Effect.withTracerEnabled(false),
                  ),
            Effect.mapError((error) =>
              error instanceof AttemptApiAuthorityError
                ? error
                : attemptApiRefused("operation_refused"),
            ),
          )
        const close = Effect.suspend(() => {
          if (closed) return Effect.void
          closed = true
          return grants.close
        })
        const route: AttemptApiEgressRoute = {
          grant: handle,
          endpoint,
          fetch,
          close,
        }
        return route
      }).pipe(
        Effect.provide(context),
        Effect.mapError((error) =>
          error instanceof AttemptApiAuthorityError
            ? error
            : attemptApiRefused("credential_unavailable"),
        ),
      )
    return AttemptApiEgressAuthority.of({
      openForTask,
    })
  }),
)

function grantPlaceOf(binding: AttemptApiSessionBinding) {
  return Effect.gen(function* () {
    if (binding.place.taskId === binding.taskId) return binding.place
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({ record: outerTaskPlaces.recordJson })
      .from(outerTaskPlaces)
      .where(
        and(
          eq(outerTaskPlaces.taskId, binding.taskId),
          inArray(
            outerTaskPlaces.state,
            (yield* taskKeepsCommands(binding.taskId))
              ? ["ready", "active", "released"]
              : ["ready", "active"],
          ),
        ),
      )
      .orderBy(desc(outerTaskPlaces.generation))
      .limit(1)
      .get()
    if (!row) return yield* attemptApiRefused("attempt_unavailable")
    const record = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(TaskPlaceRecordSchema),
    )(row.record)
    return record.binding
  })
}

function taskRecordOf(taskId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select()
      .from(taskRows)
      .where(eq(taskRows.taskId, taskId))
      .get()
    if (!row) return yield* attemptApiRefused("attempt_unavailable")
    return yield* storedTaskOfRow(database, row)
  })
}
