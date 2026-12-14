import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import type {
  ModelEgressCaller,
  ModelEgressSettlement,
} from "@outer/services/model"
import { AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION } from "@outer/services/model"
import type { InspectionModelCall } from "@outer/gate/contracts/task-inspection"
import {
  Effect,
  Context as EffectContext,
  Exit,
  Layer,
  Option,
  PubSub,
} from "effect"
import { HostCredentialAuthority } from "#outer/credentials/host-credential-authority"
import {
  ProviderCredentialCatalog,
  ProviderCredentialCatalogError,
} from "#outer/credentials/provider-credential-catalog"
import { ProviderCredentialFreshness } from "#outer/credentials/provider-credential-freshness"
import { makeBearerExchangeHold } from "#outer/model-egress/bearer-exchange"
import { AuthorizedModelEgressConnectionPool } from "#outer/model-egress/connection-pool"
import { credentialPricingLookup } from "#outer/model-egress/credential-pricing"
import { modelSpendingBudget } from "#outer/model-egress/spending-budget"
import {
  type AuthorizedModelEgressCallRegistry,
  type AuthorizedModelEgressSession,
  type AuthorizedModelEgressSessionInput,
  createAuthorizedModelEgressSession,
  type ModelCallAnswered,
} from "#outer/model-egress/session"
import * as Crypto from "@outer/utils/crypto"

export type AuthorizedModelEgressOpenInput = Omit<
  AuthorizedModelEgressSessionInput,
  | "connectionPool"
  | "credentialAuthority"
  | "credentialCatalog"
  | "credentialFreshness"
  | "credentialPricing"
  | "spendingBudget"
  | "effectCrypto"
  | "bearerExchangeHold"
  | "modelCallAnswered"
> & { readonly fixedConnection?: boolean }

export type AuthorizedModelEgressServiceApi = {
  readonly inspect: (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly limit: number
  }) => Effect.Effect<{
    readonly calls: ReadonlyArray<InspectionModelCall>
    readonly truncated: boolean
  }>
  readonly open: (
    input: AuthorizedModelEgressOpenInput,
  ) => AuthorizedModelEgressSession
  readonly lastModelCallAt: (
    taskId: string,
  ) => Effect.Effect<Option.Option<number>>
  readonly modelCallsAnswered: PubSub.PubSub<ModelCallAnswered>
}

const MODEL_CALLS_HELD_MS = 60_000
const ANSWERED_CALLS_HELD = 256
const MODEL_TRANSPORT_OPEN = "host.model_transport.open"

function callerKey(caller: ModelEgressCaller): string {
  return caller.kind === "runtime_model_operation"
    ? `runtime:${caller.personId}:${caller.operationId}`
    : caller.kind === "worker"
      ? `worker:${caller.personId}:${caller.spaceId}:${caller.taskId}:${caller.workerId}`
      : `${caller.kind}:${caller.personId}:${caller.spaceId}:${caller.taskId}:${caller.attemptId}:${caller.resourceGrantId}:${caller.subleaseId}`
}

function settlementKey(input: {
  readonly caller: ModelEgressCaller
  readonly semanticRequestId: string
}) {
  return `${callerKey(input.caller)}:${input.semanticRequestId}`
}

export function mergeModelEgressSettlements(
  settlements: ReadonlyArray<ModelEgressSettlement>,
): ModelEgressSettlement {
  const evidenceRefs = new Map(
    settlements.flatMap((settlement) =>
      settlement.evidenceRefs.map((ref) => [ref.evidenceId, ref] as const),
    ),
  )
  const calls = new Map(
    settlements.flatMap((settlement) =>
      settlement.calls.map((call) => [call.callGrantId, call] as const),
    ),
  )
  const connectionPersonId = settlements.find(
    (settlement) => settlement.connectionPersonId !== undefined,
  )?.connectionPersonId
  return {
    schemaVersion: AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION,
    receiptIds: [
      ...new Set(settlements.flatMap((settlement) => settlement.receiptIds)),
    ],
    evidenceRefs: [...evidenceRefs.values()],
    debitRefs: [
      ...new Set(settlements.flatMap((settlement) => settlement.debitRefs)),
    ],
    calls: [...calls.values()],
    ...(connectionPersonId === undefined ? {} : { connectionPersonId }),
  }
}

/**
 * The sole production authority for model-route transport. Callers declare
 * intent and route authority; this service injects the shared physical pool
 * before any connection can open.
 */
export class AuthorizedModelEgressService extends EffectContext.Service<
  AuthorizedModelEgressService,
  AuthorizedModelEgressServiceApi
>()("@outer/distro/AuthorizedModelEgressService") {}

export const authorizedModelEgressServiceLayer = Layer.effect(
  AuthorizedModelEgressService,
  Effect.gen(function* () {
    const connectionPool = yield* AuthorizedModelEgressConnectionPool
    const credentialCatalog = yield* ProviderCredentialCatalog
    const credentialFreshness = yield* ProviderCredentialFreshness
    const credentialAuthority = yield* HostCredentialAuthority
    const effectCrypto = yield* Crypto.Crypto
    const credentialPricing = yield* credentialPricingLookup
    const spendingBudget = yield* modelSpendingBudget
    const managedPolicies = yield* Effect.serviceOption(ManagedPolicy)
    const bearerExchangeHold = makeBearerExchangeHold()
    const modelCallsAnswered =
      yield* PubSub.sliding<ModelCallAnswered>(ANSWERED_CALLS_HELD)
    const callRegistries = new Map<string, AuthorizedModelEgressCallRegistry>()
    const sessionsBySemanticCall = new Map<
      string,
      Set<AuthorizedModelEgressSession>
    >()
    const chargedConnections = new Map<string, { personId?: string }>()
    const cleanup = (key: string) =>
      Effect.sync(() => {
        sessionsBySemanticCall.delete(key)
        chargedConnections.delete(key)
        for (const registryKey of callRegistries.keys()) {
          if (registryKey.startsWith(`${key}:`)) {
            callRegistries.delete(registryKey)
          }
        }
      })

    const settleSessions = (
      key: string,
      input?: Parameters<AuthorizedModelEgressSession["settle"]>[0],
    ) => {
      const sessions = [...(sessionsBySemanticCall.get(key) ?? [])]
      if (sessions.length === 0) {
        return Effect.succeed({
          schemaVersion: AUTHORIZED_MODEL_EGRESS_SCHEMA_VERSION,
          receiptIds: [],
          evidenceRefs: [],
          debitRefs: [],
          calls: [],
        } satisfies ModelEgressSettlement)
      }
      return Effect.forEach(sessions, (session) => session.settle(input), {
        concurrency: 1,
      }).pipe(
        Effect.map(mergeModelEgressSettlements),
        Effect.tap(() => cleanup(key)),
      )
    }

    const modelCallsAt = new Map<string, number>()
    const noteModelCall = (
      caller: AuthorizedModelEgressOpenInput["caller"],
      method: string,
    ) =>
      caller.kind === "runtime_model_operation" ||
      method !== MODEL_TRANSPORT_OPEN
        ? Effect.void
        : Effect.sync(() => {
            const at = performance.now()
            for (const [taskId, calledAt] of modelCallsAt)
              if (calledAt < at - MODEL_CALLS_HELD_MS)
                modelCallsAt.delete(taskId)
            modelCallsAt.set(caller.taskId, at)
          })

    const open = (
      input: AuthorizedModelEgressOpenInput,
    ): AuthorizedModelEgressSession => {
      const caller = input.caller
      const semanticRequestId =
        input.initialSemanticRequestId ?? "pi-model-turn:1"
      const semanticKey = settlementKey({ caller, semanticRequestId })
      const registryKey = `${semanticKey}:${input.selectedRoute.accessProviderId}:${input.selectedRoute.routeId}:${input.operation ?? "completion"}`
      const callRegistry: AuthorizedModelEgressCallRegistry =
        callRegistries.get(registryKey) ?? new Map()
      callRegistries.set(registryKey, callRegistry)
      let chosen = input.credentialConnection
      const connectionFor = (providerId: string) =>
        chosen?.providerId === providerId
          ? { connectionId: chosen.connectionId }
          : {}
      const pinned = () =>
        chosen === undefined
          ? undefined
          : { providerId: chosen.providerId, connectionId: chosen.connectionId }
      const chooseAgain = (
        request: { readonly personId: string; readonly providerId: string },
        missed: ProviderCredentialCatalogError,
      ) => {
        const held = chosen
        if (
          input.fixedConnection === true ||
          held === undefined ||
          held.providerId !== request.providerId ||
          missed.reason !== "unavailable"
        )
          return Effect.fail(missed)
        return credentialCatalog
          .resolve({
            personId: request.personId,
            providerId: request.providerId,
            processorId: held.chosenFor.processorId,
            agentId: held.chosenFor.agentId,
          })
          .pipe(
            Effect.map((now) => {
              if (chosen === held)
                chosen = { ...held, connectionId: now.connectionId }
              return now.profile
            }),
          )
      }
      const chargedConnection = chargedConnections.get(semanticKey) ?? {}
      chargedConnections.set(semanticKey, chargedConnection)
      const rawSession = createAuthorizedModelEgressSession({
        ...input,
        connectionPool,
        chargedConnection,
        credentialPricing,
        spendingBudget,
        managedPolicies: Option.getOrUndefined(managedPolicies),
        credentialCatalog:
          chosen === undefined
            ? credentialCatalog
            : {
                ...credentialCatalog,
                get: (request) =>
                  input.fixedConnection === true &&
                  chosen?.providerId !== request.providerId
                    ? Effect.fail(
                        new ProviderCredentialCatalogError({
                          reason: "chosen_unavailable",
                          message:
                            "The selected account is unavailable on this model route.",
                        }),
                      )
                    : credentialCatalog
                        .get({
                          ...request,
                          ...connectionFor(request.providerId),
                        })
                        .pipe(
                          Effect.catch((missed) =>
                            chooseAgain(request, missed),
                          ),
                        ),
              },
        credentialFreshness:
          chosen === undefined
            ? credentialFreshness
            : {
                ensureFresh: (request) =>
                  credentialFreshness.ensureFresh({
                    ...request,
                    ...connectionFor(request.providerId),
                  }),
                refreshAfterUnauthorized: (request) =>
                  credentialFreshness.refreshAfterUnauthorized({
                    ...request,
                    ...connectionFor(request.providerId),
                  }),
              },
        credentialAuthority:
          chosen === undefined
            ? credentialAuthority
            : {
                withSpentGrants: (request) =>
                  credentialAuthority.withSpentGrants({
                    ...request,
                    pinned: pinned(),
                  }),
                withHeldGrants: (request) =>
                  credentialAuthority.withHeldGrants({
                    ...request,
                    pinned: pinned(),
                  }),
              },
        effectCrypto,
        bearerExchangeHold,
        callRegistry,
        requireDurableSettlement: input.requireDurableSettlement ?? true,
        modelCallAnswered: (answered) =>
          PubSub.publish(modelCallsAnswered, answered).pipe(Effect.asVoid),
      })
      const sessions = sessionsBySemanticCall.get(semanticKey) ?? new Set()
      sessions.add(rawSession)
      sessionsBySemanticCall.set(semanticKey, sessions)
      const forgetUnprepared = Effect.suspend(() => {
        const held = sessionsBySemanticCall.get(semanticKey)
        held?.delete(rawSession)
        return held === undefined || held.size === 0
          ? cleanup(semanticKey)
          : Effect.void
      })
      return {
        ...rawSession,
        handle: (request, stream) =>
          rawSession
            .handle(request, stream)
            .pipe(Effect.tap(() => noteModelCall(caller, request.method))),
        handleOperation: (method, payload, stream) =>
          rawSession
            .handleOperation(method, payload, stream)
            .pipe(Effect.tap(() => noteModelCall(caller, method))),
        prepare: () =>
          rawSession
            .prepare()
            .pipe(
              Effect.onExit((exit) =>
                Exit.isFailure(exit) ? forgetUnprepared : Effect.void,
              ),
            ),
        settle: (
          settleInput?: Parameters<AuthorizedModelEgressSession["settle"]>[0],
        ) => settleSessions(semanticKey, settleInput),
      }
    }

    return AuthorizedModelEgressService.of({
      inspect: (input) =>
        Effect.sync(() => {
          const calls: InspectionModelCall[] = []
          const seen = new Set<string>()
          let scanned = 0
          for (const registry of callRegistries.values()) {
            if (++scanned > 4_096) return { calls, truncated: true }
            for (const call of registry.values()) {
              if (++scanned > 4_096) return { calls, truncated: true }
              const { caller } = call.grant
              if (
                caller.kind !== "task" ||
                caller.taskId !== input.taskId ||
                caller.attemptId !== input.attemptId ||
                seen.has(call.grant.callGrantId)
              )
                continue
              if (calls.length >= input.limit) return { calls, truncated: true }
              seen.add(call.grant.callGrantId)
              calls.push({
                callId: call.grant.callGrantId,
                semanticRequestId: call.grant.semanticRequestId,
                providerId: call.grant.routeRef.accessProviderId,
                routeId: call.grant.routeRef.routeId,
                settled: call.settled,
                reservationActive: call.semanticTurnReservationActive,
                issuedProviderAttempts: call.attemptTickets.size,
                usedProviderAttempts: call.usedTicketIds.size,
                completedProviderAttempts: call.attempts.length,
                deadlineAt: call.grant.deadlineAt,
                usageLimitResetsAt: call.usageLimitResetsAt ?? null,
              })
            }
          }
          return { calls, truncated: false }
        }),
      open,
      lastModelCallAt: (taskId) =>
        Effect.sync(() => Option.fromNullishOr(modelCallsAt.get(taskId))),
      modelCallsAnswered,
    })
  }),
)
