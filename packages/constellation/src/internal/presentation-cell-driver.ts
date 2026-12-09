import type { PlatformError } from "effect/PlatformError"
import {
  PreparedPresentationCellContributionSchema,
  validatePreparedPresentationContribution,
} from "@outer/authoring/presentation-contribution"
import type { GatewayRecord } from "@outer/gate/contracts/common"
import {
  admitPresentationActionEnvelope,
  admitPresentationActionManifest,
  PresentationActionManifestSchema,
  type PresentationActionEnvelope,
  type PresentationActionRefusal,
} from "@outer/gate/contracts/presentation-action"
import {
  PresentationPlanEntrySchema,
  type PresentationPlanEntry,
} from "@outer/gate/contracts/plugin-presentation"
import { canonicalPresentationJson } from "@outer/services/presentation"
import {
  admitPresentationCellChannelFrame,
  admitPresentationCellEffectivePolicy,
  admitPresentationCellLeaseUse,
  admitPresentationCellPrincipal,
  PresentationCellEffectivePolicySchema,
  PresentationCellLeaseSchema,
  PresentationCellPrincipalSchema,
  PresentationCellRefusalSchema,
  type PresentationCellEffectivePolicy,
  type PresentationCellLease,
  type PresentationCellRefusal,
} from "@outer/services/presentation-cell"
import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Queue,
  Ref,
  Schema,
  Scope,
  Semaphore,
} from "effect"

import {
  claimPresentationCellDriverHostBinding,
  type PresentationCellDriverHostBinding,
  releasePresentationCellDriverHostBinding,
} from "#contracts/presentation-cell-driver"
import * as Crypto from "@outer/utils/crypto"

type PreparedCellEncoded = Schema.Codec.Encoded<
  typeof PreparedPresentationCellContributionSchema
>
type PlanEntryEncoded = Schema.Codec.Encoded<typeof PresentationPlanEntrySchema>
type EffectivePolicyEncoded = Schema.Codec.Encoded<
  typeof PresentationCellEffectivePolicySchema
>
type PrincipalEncoded = Schema.Codec.Encoded<
  typeof PresentationCellPrincipalSchema
>
type LeaseEncoded = Schema.Codec.Encoded<typeof PresentationCellLeaseSchema>
type ActionManifestEncoded = Schema.Codec.Encoded<
  typeof PresentationActionManifestSchema
>
type DriverFailure =
  | PresentationCellRefusal
  | PresentationActionRefusal
  | PlatformError
type DriverCause = Cause.Cause<DriverFailure>
type TerminalSource =
  | { readonly kind: "physical" }
  | { readonly kind: "worker"; readonly index: number }

interface TerminalState {
  readonly winner: TerminalSource | undefined
  readonly causes: ReadonlyArray<DriverCause>
}

const strictDecodeOptions = { onExcessProperty: "error" } as const

const refusal = (
  stage: PresentationCellRefusal["stage"],
  code: PresentationCellRefusal["code"],
  leaseId: string | null,
  message: string,
): PresentationCellRefusal =>
  Schema.decodeUnknownSync(PresentationCellRefusalSchema)(
    {
      kind: "presentation_cell_refusal",
      code,
      stage,
      leaseId,
      message,
    },
    strictDecodeOptions,
  )

const decodeOrRefuse = <S extends Schema.Codec<unknown, unknown>>(
  schema: S,
  input: Schema.Codec.Encoded<S>,
  failure: PresentationCellRefusal,
): Effect.Effect<S["Type"], PresentationCellRefusal> =>
  Effect.try({
    try: () => Schema.decodeUnknownSync(schema)(input, strictDecodeOptions),
    catch: () => failure,
  })

const failAdmission = <A>(
  admission:
    | { readonly kind: "admitted"; readonly value: A }
    | { readonly kind: "refused"; readonly refusal: PresentationCellRefusal },
): Effect.Effect<A, PresentationCellRefusal> =>
  admission.kind === "admitted"
    ? Effect.succeed(admission.value)
    : Effect.fail(admission.refusal)

const same = <Value>(left: Value, right: Value): boolean =>
  canonicalPresentationJson(left) === canonicalPresentationJson(right)

const validateAgreement = (input: {
  readonly prepared: Schema.Schema.Type<
    typeof PreparedPresentationCellContributionSchema
  >
  readonly plan: PresentationPlanEntry
  readonly policy: PresentationCellEffectivePolicy
  readonly principal: Schema.Schema.Type<typeof PresentationCellPrincipalSchema>
  readonly lease: PresentationCellLease
  readonly manifest: Schema.Schema.Type<typeof PresentationActionManifestSchema>
}): Effect.Effect<void, PresentationCellRefusal> => {
  const { prepared, plan, policy, principal, lease, manifest } = input
  const exact =
    plan.contributionId === prepared.contributionId &&
    same(plan.surface, prepared.surface.ref) &&
    plan.artifactFingerprint === principal.pluginArtifactFingerprint &&
    plan.principalFingerprint === principal.principalFingerprint &&
    plan.leaseId === lease.leaseId &&
    plan.clientId === lease.clientId &&
    plan.pageId === lease.pageId &&
    plan.instanceId === lease.surfaceInstanceId &&
    same(plan.surface, lease.surface) &&
    same(plan.scope, lease.scope) &&
    same(plan.projectionFrontier, lease.projectionFrontier) &&
    policy.policyFingerprint === principal.effectivePolicyFingerprint &&
    policy.policyFingerprint === lease.effectivePolicyFingerprint &&
    prepared.contributionFingerprint === principal.contributionFingerprint &&
    prepared.webBundle.memberFingerprint === principal.webBundleFingerprint &&
    prepared.projection.memberFingerprint ===
      principal.projectionSchemaFingerprint &&
    prepared.actions.memberFingerprint ===
      principal.actionManifestFingerprint &&
    prepared.resources.memberFingerprint ===
      principal.declaredResourceProfileFingerprint &&
    prepared.protocol.memberFingerprint ===
      principal.presentationProtocolFingerprint &&
    manifest.artifactFingerprint === plan.artifactFingerprint &&
    manifest.contributionFingerprint === prepared.contributionFingerprint &&
    same(manifest.declarations, prepared.actions.declarations)
  return exact
    ? Effect.void
    : Effect.fail(
        refusal(
          "bootstrap",
          "activation_mismatch",
          lease.leaseId,
          "Presentation Cell inputs do not describe one exact current occurrence.",
        ),
      )
}

const nowIso = Effect.map(Clock.currentTimeMillis, (millis) =>
  new Date(millis).toISOString(),
)

const combineCauses = (
  causes: ReadonlyArray<DriverCause>,
): DriverCause | undefined => {
  const [first, ...rest] = causes
  return first === undefined
    ? undefined
    : rest.reduce((combined, cause) => Cause.combine(combined, cause), first)
}

export const drivePresentationCell = (input: {
  readonly binding: PresentationCellDriverHostBinding
  readonly preparedContribution: PreparedCellEncoded
  readonly planEntry: PlanEntryEncoded
  readonly effectivePolicy: EffectivePolicyEncoded
  readonly principal: PrincipalEncoded
  readonly lease: LeaseEncoded
  readonly actionManifest: ActionManifestEncoded
}): Effect.Effect<void, DriverFailure, Scope.Scope | Crypto.Crypto> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const crypto = yield* Crypto.Crypto
      const operations = yield* Effect.try({
        try: () => claimPresentationCellDriverHostBinding(input.binding),
        catch: (cause) =>
          refusal(
            "bootstrap",
            "activation_mismatch",
            null,
            cause instanceof Error
              ? cause.message
              : "Presentation Cell Host binding is not genuine or current.",
          ),
      })
      const driverExit = yield* Effect.exit(
        Effect.gen(function* () {
          const preparedDecoded = yield* decodeOrRefuse(
            PreparedPresentationCellContributionSchema,
            input.preparedContribution,
            refusal(
              "bootstrap",
              "activation_mismatch",
              null,
              "Prepared presentation contribution failed strict decoding.",
            ),
          )
          const prepared = yield* validatePreparedPresentationContribution(
            preparedDecoded,
          ).pipe(
            Effect.mapError(() =>
              refusal(
                "bootstrap",
                "activation_mismatch",
                null,
                "Prepared presentation contribution failed fingerprint validation.",
              ),
            ),
            Effect.flatMap((validated) =>
              validated.variant === "presentation_cell"
                ? Effect.succeed(validated)
                : Effect.fail(
                    refusal(
                      "bootstrap",
                      "unsupported_profile",
                      null,
                      "Presentation Cell driver requires the isolated-cell contribution variant.",
                    ),
                  ),
            ),
          )
          const plan = yield* decodeOrRefuse(
            PresentationPlanEntrySchema,
            input.planEntry,
            refusal(
              "bootstrap",
              "activation_mismatch",
              null,
              "Presentation plan entry failed strict decoding.",
            ),
          )
          const policy = yield* failAdmission(
            yield* admitPresentationCellEffectivePolicy(input.effectivePolicy),
          )
          const principal = yield* failAdmission(
            yield* admitPresentationCellPrincipal(input.principal),
          )
          const lease = yield* decodeOrRefuse(
            PresentationCellLeaseSchema,
            input.lease,
            refusal(
              "lease",
              "invalid_lease",
              null,
              "Presentation Cell lease failed strict decoding.",
            ),
          )
          const manifestAdmission = yield* admitPresentationActionManifest(
            input.actionManifest,
          ).pipe(Effect.provideService(Crypto.Crypto, crypto))
          if (manifestAdmission.kind === "refused") {
            return yield* Effect.fail(manifestAdmission.refusal)
          }
          const manifest = manifestAdmission.manifest
          yield* validateAgreement({
            prepared,
            plan,
            policy,
            principal,
            lease,
            manifest,
          })
          const leaseExpected = {
            leaseEpoch: lease.leaseEpoch,
            principalFingerprint: principal.principalFingerprint,
            activationFingerprint: lease.activationFingerprint,
            viewerIdentityFingerprint: lease.viewerIdentityFingerprint,
            clientId: plan.clientId,
            pageId: plan.pageId,
            surfaceInstanceId: plan.instanceId,
            surface: plan.surface,
            scope: plan.scope,
            effectivePolicyFingerprint: policy.policyFingerprint,
          }
          const bootstrapLease = admitPresentationCellLeaseUse({
            lease,
            purpose: "bootstrap",
            expected: leaseExpected,
            now: yield* nowIso,
            revoked: false,
          })
          yield* failAdmission(bootstrapLease)
          yield* restore(operations.frameIngress.install)
          yield* restore(operations.actionEnvelopeIngress.install)
          const bootstrap = yield* restore(operations.frameEgress.take)
          const bootstrapAdmission = admitPresentationCellChannelFrame({
            frame: bootstrap,
            lease,
            expectedSequence: 0,
            observedMessagesInCurrentSecond: 0,
            observedResizeEventsInCurrentSecond: 0,
            bufferedMessages: 0,
            lastHeartbeatAt: yield* nowIso,
            cellCreatedAt: yield* nowIso,
            now: yield* nowIso,
          })
          const admittedBootstrap = yield* failAdmission(bootstrapAdmission)
          if (
            admittedBootstrap.direction !== "host_to_cell" ||
            admittedBootstrap.payload.kind !== "bundle"
          ) {
            return yield* Effect.fail(
              refusal(
                "bootstrap",
                "invalid_frame",
                lease.leaseId,
                "The first frame must be the exact host-to-cell bundle bootstrap.",
              ),
            )
          }
          yield* restore(operations.frameEgress.publish(admittedBootstrap))

          const frameQueue = yield* Queue.bounded<
            | { readonly kind: "ingress"; readonly frame: typeof bootstrap }
            | { readonly kind: "egress"; readonly frame: typeof bootstrap }
          >(policy.hostEnforced.maximumBufferedMessages)
          const actionQueue = yield* Queue.bounded<PresentationActionEnvelope>(
            policy.hostEnforced.maximumBufferedMessages,
          )
          const terminal = yield* Deferred.make<TerminalSource>()
          const terminalState = yield* Ref.make<TerminalState>({
            winner: undefined,
            causes: [],
          })
          const framePermit = yield* Semaphore.make(1)
          const actionPermit = yield* Semaphore.make(1)
          const createdAt = yield* nowIso
          let lastHeartbeatAt = createdAt
          let expectedFrameSequence = 1
          let nextActionSequence = lease.nextActionSequence
          let frameWindow = -1
          let frameCount = 0
          let resizeCount = 0
          let actionWindow = -1
          let actionCount = 0
          let accepting = true

          const signalTerminal = (
            source: TerminalSource,
            exit: Exit.Exit<void, DriverFailure>,
          ): Effect.Effect<void> =>
            Ref.modify(terminalState, (state) => {
              const winner = state.winner ?? source
              const causes =
                Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
                  ? [...state.causes, exit.cause]
                  : state.causes
              return [state.winner === undefined, { winner, causes }]
            }).pipe(
              Effect.flatMap((won) =>
                won
                  ? Deferred.succeed(terminal, source).pipe(Effect.asVoid)
                  : Effect.void,
              ),
            )

          const frameCollector = (kind: "ingress" | "egress") =>
            Effect.forever(
              Effect.suspend(() =>
                accepting
                  ? restore(
                      kind === "ingress"
                        ? operations.frameIngress.take
                        : operations.frameEgress.take,
                    ).pipe(
                      Effect.flatMap((frame) =>
                        Queue.offer(frameQueue, { kind, frame }),
                      ),
                    )
                  : Effect.interrupt,
              ),
            )

          const actionCollector = Effect.forever(
            Effect.suspend(() =>
              accepting
                ? restore(operations.actionEnvelopeIngress.take).pipe(
                    Effect.flatMap((envelope) =>
                      Queue.offer(actionQueue, envelope),
                    ),
                  )
                : Effect.interrupt,
            ),
          )

          const frameWorker = Effect.forever(
            Queue.take(frameQueue).pipe(
              Effect.flatMap(({ kind, frame }) =>
                framePermit.withPermit(
                  Effect.gen(function* () {
                    const currentNow = yield* nowIso
                    const second = Math.floor(Date.parse(currentNow) / 1_000)
                    if (second !== frameWindow) {
                      frameWindow = second
                      frameCount = 0
                      resizeCount = 0
                    }
                    const leaseAdmission = admitPresentationCellLeaseUse({
                      lease,
                      purpose: "channel",
                      expected: leaseExpected,
                      now: currentNow,
                      revoked: !accepting,
                    })
                    yield* failAdmission(leaseAdmission)
                    const admission = admitPresentationCellChannelFrame({
                      frame,
                      lease,
                      expectedSequence: expectedFrameSequence,
                      observedMessagesInCurrentSecond: frameCount,
                      observedResizeEventsInCurrentSecond: resizeCount,
                      bufferedMessages: yield* Queue.size(frameQueue),
                      lastHeartbeatAt,
                      cellCreatedAt: createdAt,
                      now: currentNow,
                    })
                    const admitted = yield* failAdmission(admission)
                    if (
                      (kind === "ingress" &&
                        admitted.direction !== "cell_to_host") ||
                      (kind === "egress" &&
                        admitted.direction !== "host_to_cell")
                    ) {
                      return yield* Effect.fail(
                        refusal(
                          "channel",
                          "invalid_frame",
                          lease.leaseId,
                          "Presentation Cell frame arrived through the wrong bounded direction.",
                        ),
                      )
                    }
                    expectedFrameSequence += 1
                    frameCount += 1
                    if (
                      admitted.direction === "cell_to_host" &&
                      admitted.payload.kind === "resize"
                    ) {
                      resizeCount += 1
                    }
                    if (
                      admitted.direction === "cell_to_host" &&
                      admitted.payload.kind === "heartbeat"
                    ) {
                      lastHeartbeatAt = currentNow
                    }
                    return yield* restore(
                      kind === "ingress"
                        ? operations.frameIngress.publish(admitted)
                        : operations.frameEgress.publish(admitted),
                    )
                  }),
                ),
              ),
            ),
          )

          const actionWorker = Effect.forever(
            Queue.take(actionQueue).pipe(
              Effect.flatMap((envelope) =>
                actionPermit.withPermit(
                  Effect.gen(function* () {
                    const currentNow = yield* nowIso
                    const second = Math.floor(Date.parse(currentNow) / 1_000)
                    if (second !== actionWindow) {
                      actionWindow = second
                      actionCount = 0
                    }
                    yield* failAdmission(
                      admitPresentationCellLeaseUse({
                        lease,
                        purpose: "action",
                        expected: leaseExpected,
                        now: currentNow,
                        revoked: !accepting,
                      }),
                    )
                    const expected = {
                      principalFingerprint: principal.principalFingerprint,
                      leaseId: lease.leaseId,
                      leaseEpoch: lease.leaseEpoch,
                      surfaceInstanceId: lease.surfaceInstanceId,
                      surface: lease.surface,
                      scope: lease.scope,
                      viewerIdentityFingerprint:
                        lease.viewerIdentityFingerprint,
                      actionManifestFingerprint: manifest.manifestFingerprint,
                      projectionFrontier: lease.projectionFrontier,
                      nextSequence: nextActionSequence,
                      revoked: !accepting,
                    }
                    const preliminary = yield* admitPresentationActionEnvelope({
                      envelope,
                      manifest,
                      expected,
                      observedActionsInCurrentSecond: actionCount,
                      maximumActionsPerSecond:
                        policy.hostEnforced.maximumMessagesPerSecond,
                      decodeInput: (_declaration, value) => value,
                    }).pipe(Effect.provideService(Crypto.Crypto, crypto))
                    if (preliminary.kind === "refused") {
                      return yield* Effect.fail(preliminary.refusal)
                    }
                    const decodedInput: GatewayRecord = yield* restore(
                      operations.actionEnvelopeIngress.decodeInput(
                        preliminary.declaration,
                        preliminary.envelope.input,
                      ),
                    )
                    const admission = yield* admitPresentationActionEnvelope({
                      envelope: preliminary.envelope,
                      manifest,
                      expected,
                      observedActionsInCurrentSecond: actionCount,
                      maximumActionsPerSecond:
                        policy.hostEnforced.maximumMessagesPerSecond,
                      decodeInput: () => decodedInput,
                    }).pipe(Effect.provideService(Crypto.Crypto, crypto))
                    if (admission.kind === "refused") {
                      return yield* Effect.fail(admission.refusal)
                    }
                    nextActionSequence += 1
                    actionCount += 1
                    return yield* restore(
                      operations.actionEnvelopeIngress.publish(
                        admission.envelope,
                      ),
                    )
                  }),
                ),
              ),
            ),
          )

          const supervised = (
            index: number,
            effect: Effect.Effect<void, DriverFailure>,
          ) =>
            effect.pipe(
              Effect.onExit((exit) =>
                Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
                  ? signalTerminal({ kind: "worker", index }, exit)
                  : Effect.void,
              ),
            )

          const workers = [
            yield* Effect.forkScoped(supervised(0, frameCollector("ingress"))),
            yield* Effect.forkScoped(supervised(1, frameCollector("egress"))),
            yield* Effect.forkScoped(supervised(2, actionCollector)),
            yield* Effect.forkScoped(supervised(3, frameWorker)),
            yield* Effect.forkScoped(supervised(4, actionWorker)),
          ]
          const physicalTerminal = yield* Effect.forkScoped(
            restore(operations.terminal.await).pipe(
              Effect.exit,
              Effect.flatMap((exit) =>
                signalTerminal({ kind: "physical" }, exit),
              ),
            ),
          )

          const bodyExit = yield* restore(Deferred.await(terminal)).pipe(
            Effect.exit,
          )
          accepting = false
          yield* Effect.forEach(workers, (worker) =>
            Fiber.interrupt(worker).pipe(Effect.andThen(Fiber.await(worker))),
          )
          const terminalExit = yield* Fiber.interrupt(physicalTerminal).pipe(
            Effect.andThen(Fiber.await(physicalTerminal)),
          )
          const frameQueueExit = yield* Effect.exit(Queue.shutdown(frameQueue))
          const actionQueueExit = yield* Effect.exit(
            Queue.shutdown(actionQueue),
          )
          const settledTerminal = yield* Ref.get(terminalState)
          const cleanupCauses = [
            ...(Exit.isFailure(terminalExit) &&
            !Cause.hasInterruptsOnly(terminalExit.cause)
              ? [terminalExit.cause]
              : []),
            ...(Exit.isFailure(frameQueueExit) ? [frameQueueExit.cause] : []),
            ...(Exit.isFailure(actionQueueExit) ? [actionQueueExit.cause] : []),
          ]
          const causes = [
            ...(Exit.isFailure(bodyExit) &&
            !Cause.hasInterruptsOnly(bodyExit.cause)
              ? [bodyExit.cause]
              : []),
            ...settledTerminal.causes,
            ...cleanupCauses,
          ]
          const combined = combineCauses(causes)
          if (combined !== undefined) return yield* Effect.failCause(combined)
          return yield* Effect.void
        }),
      )
      const releaseExit = yield* Effect.exit(
        releasePresentationCellDriverHostBinding(input.binding),
      )
      const causes = [
        ...(Exit.isFailure(driverExit) ? [driverExit.cause] : []),
        ...(Exit.isFailure(releaseExit) ? [releaseExit.cause] : []),
      ]
      const combined = combineCauses(causes)
      if (combined !== undefined) return yield* Effect.failCause(combined)
      return yield* Effect.void
    }),
  )
