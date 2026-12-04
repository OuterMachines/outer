import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Layer } from "effect"
import { FileSystem } from "effect/FileSystem"
import { CellEgressBroker } from "#outer/egress/cell-egress-broker"
import { PlaceHostBroker } from "#outer/execution-host/host-broker-service"
import {
  bindVmSetupEgress,
  cellEgressEnforcement,
} from "#outer/execution-host/runner-host"
import { SPACE_NETWORK_POSTURE_DEFAULT } from "@outer/gate/contracts/execution-egress"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import { VmSetupPrebuilder } from "#outer/vm-setup/service"
import * as Crypto from "@outer/utils/crypto"

export const vmSetupPrebuilderLayer = Layer.effect(
  VmSetupPrebuilder,
  Effect.gen(function* () {
    const hostBroker = yield* PlaceHostBroker
    const broker = yield* CellEgressBroker
    const fileSystem = yield* FileSystem
    const crypto = yield* Crypto.Crypto
    const attachments = yield* SpacePlaceAttachments
    return VmSetupPrebuilder.of({
      snapshot: (input) =>
        Effect.gen(function* () {
          const fit =
            input.fit === undefined
              ? undefined
              : {
                  plan: input.fit.plan,
                  ownerPrincipalRef: canonicalJson(
                    input.context.ownerPrincipal,
                  ),
                  networkPosture:
                    (yield* attachments.attachment({
                      spaceId: input.fit.spaceId,
                      placeId: input.context.placeId,
                    }))?.network ?? SPACE_NETWORK_POSTURE_DEFAULT,
                }
          return yield* hostBroker.vmSetupSnapshot({
            binding: input.context.binding,
            snapshotRef: input.snapshotRef,
            ...(fit === undefined ? {} : { fit }),
          })
        }),
      prebuild: (input) =>
        Effect.gen(function* () {
          const networkPosture =
            (yield* attachments.attachment({
              spaceId: input.spaceId,
              placeId: input.placeId,
            }))?.network ?? SPACE_NETWORK_POSTURE_DEFAULT
          const setup = {
            plan: input.plan,
            ownerPrincipalRef: canonicalJson(input.context.ownerPrincipal),
            joinBuild: input.joinBuild,
          }
          if (
            (yield* hostBroker.vmSetupEgress(input.context.binding)) ===
            "direct"
          ) {
            yield* hostBroker.prebuildVmSetup({
              binding: input.context.binding,
              networkPosture,
              setup: {
                ...setup,
                report: (outcome, reported) =>
                  input.report({ outcome, receipts: reported ?? [] }),
              },
            })
            return
          }
          const nonce = (yield* crypto.randomUUIDv4).replaceAll("-", "")
          const bound = yield* bindVmSetupEgress({
            broker,
            fileSystem,
            binding: {
              cellId: `vm-setup:${input.spaceId}:${input.placeId}`,
              egressAttemptId: `vm-setup:${nonce}`,
              attemptId: `vm-setup:${nonce}`,
            },
            taskId: `vm-setup:${input.spaceId}:${input.placeId}`,
            spaceId: input.spaceId,
            personId: input.context.personId,
            enforcement: cellEgressEnforcement({
              ownPlace: false,
              networkPosture,
              directNetwork: input.context.directNetwork === true,
            }),
          })
          yield* Effect.addFinalizer(() => bound.release)
          const receipts = bound.receipts
          yield* hostBroker.prebuildVmSetup({
            binding: input.context.binding,
            networkPosture,
            setup: {
              ...setup,
              setupEgress: bound.egress,
              setupEgressReceipts: receipts,
              report: (outcome, reported) =>
                receipts.pipe(
                  Effect.flatMap((observed) =>
                    input.report({
                      outcome,
                      receipts: [...observed, ...(reported ?? [])],
                    }),
                  ),
                ),
            },
          })
        }),
    })
  }),
)
