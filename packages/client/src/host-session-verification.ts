import { GatewayClientIdentitySource } from "@outer/gate/contracts/client-identity"
import { Context, Deferred, Effect, Layer } from "effect"

import {
  OuterHostAuthentication,
  type OuterHostAuthentication as OuterHostAuthenticationService,
  OuterHostReadiness,
  type OuterHostReadiness as OuterHostReadinessService,
} from "#host"

import {
  type GateIdentityDiagnosticVerificationSnapshot,
  makeGateIdentityHostServicesWithVerification,
} from "#internal/gate-identity-host-layer"

export type OuterClientIdentityDiagnosticOperation =
  | "authentication"
  | "runtime-readiness"
  | "server-readiness"

export interface OuterClientHostSessionDiagnosticVerificationEntry {
  readonly operation: OuterClientIdentityDiagnosticOperation
  readonly latestBeforeClose: {
    readonly sequence: number
    readonly redacted: true
  } | null
  readonly replacementCount: number
  readonly clearedAfterClose: boolean
}

export type OuterClientHostSessionDiagnosticVerificationSnapshot = readonly [
  OuterClientHostSessionDiagnosticVerificationEntry,
  OuterClientHostSessionDiagnosticVerificationEntry,
  OuterClientHostSessionDiagnosticVerificationEntry,
]

interface ReceiptEffects {
  readonly current: Effect.Effect<OuterClientHostSessionDiagnosticVerificationSnapshot>
  readonly final: Effect.Effect<OuterClientHostSessionDiagnosticVerificationSnapshot>
  readonly awaitCleared: Effect.Effect<OuterClientHostSessionDiagnosticVerificationSnapshot>
}

class HostSessionDiagnosticVerificationReceipt {
  readonly #effects: Effect.Effect<ReceiptEffects>
  readonly current: Effect.Effect<OuterClientHostSessionDiagnosticVerificationSnapshot>
  readonly final: Effect.Effect<OuterClientHostSessionDiagnosticVerificationSnapshot>
  readonly awaitCleared: Effect.Effect<OuterClientHostSessionDiagnosticVerificationSnapshot>

  constructor(effects: Effect.Effect<ReceiptEffects>) {
    this.#effects = effects
    this.current = this.#effects.pipe(
      Effect.flatMap((receiptEffects) => receiptEffects.current),
    )
    this.final = this.#effects.pipe(
      Effect.flatMap((receiptEffects) => receiptEffects.final),
    )
    this.awaitCleared = this.#effects.pipe(
      Effect.flatMap((receiptEffects) => receiptEffects.awaitCleared),
    )
    Object.freeze(this)
  }
}

export type OuterClientHostSessionDiagnosticVerificationReceipt =
  HostSessionDiagnosticVerificationReceipt

export interface OuterClientGateIdentityHostVerification {
  readonly layer: Layer.Layer<
    OuterHostReadinessService | OuterHostAuthenticationService,
    never,
    GatewayClientIdentitySource
  >
  readonly receipt: OuterClientHostSessionDiagnosticVerificationReceipt
}

class OuterClientHostSessionVerificationDefect extends Error {
  readonly _tag = "OuterClientHostSessionVerificationDefect"
}

function publicSnapshot(
  snapshot: GateIdentityDiagnosticVerificationSnapshot,
): OuterClientHostSessionDiagnosticVerificationSnapshot {
  const [serverReadiness, runtimeReadiness, authentication] = snapshot
  return Object.freeze([serverReadiness, runtimeReadiness, authentication])
}

export const makeOuterClientGateIdentityHostVerification: Effect.Effect<OuterClientGateIdentityHostVerification> =
  Effect.gen(function* () {
    const acquired = yield* Deferred.make<ReceiptEffects>()
    let acceptingAcquisition = true
    const layer: OuterClientGateIdentityHostVerification["layer"] =
      Layer.effectContext(
        Effect.suspend(() => {
          if (!acceptingAcquisition) {
            return Effect.die(
              new OuterClientHostSessionVerificationDefect(
                "The diagnostic verification Host Layer was acquired more than once.",
              ),
            )
          }
          acceptingAcquisition = false
          return makeGateIdentityHostServicesWithVerification.pipe(
            Effect.tap(({ verification }) =>
              Deferred.succeed(
                acquired,
                Object.freeze({
                  current: verification.current.pipe(
                    Effect.map(publicSnapshot),
                  ),
                  final: verification.final.pipe(Effect.map(publicSnapshot)),
                  awaitCleared: verification.awaitCleared.pipe(
                    Effect.map(publicSnapshot),
                  ),
                }),
              ),
            ),
            Effect.map(({ services }) =>
              Context.make(OuterHostReadiness, services.readiness).pipe(
                Context.add(OuterHostAuthentication, services.authentication),
              ),
            ),
          )
        }),
      )
    return Object.freeze({
      layer,
      receipt: new HostSessionDiagnosticVerificationReceipt(
        Deferred.await(acquired),
      ),
    })
  })
