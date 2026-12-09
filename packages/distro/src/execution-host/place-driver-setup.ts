import { vmSetupSectionLabel } from "@outer/gate/contracts/vm-setup"
import type { VmSetupFailedSection } from "@outer/gate/contracts/vm-setup"
import { attachExecServerProcess } from "@outermachines/visor/agent/socket-client"
import { quiesceExecScripts } from "@outermachines/visor/agent/script"
import { localPlacesStopSilently } from "@outer/services/host-process"
import {
  makeLocalExecEndpoint,
  makeVmSetupSectionLog,
  runVmSetupSections,
  withVmSetupEgress,
  writeVmSetupHarnessInstalls,
  type VmSetupExecServer,
} from "@outer/exec-server"
import {
  vmSetupPackageCacheProxy,
  type PlaceDriverExecTarget,
  type PlaceError,
  type PlaceVmSetup,
} from "@outer/services/place"
import { Effect } from "effect"

const VM_SETUP_SECTION_TIMEOUT_MS = 1_800_000
const VM_SETUP_QUIESCE_GRACE_MS = 10_000

export const placeDriverSetupFailed = (section: VmSetupFailedSection) =>
  `vm_setup_failed: ${section.phase} section ${vmSetupSectionLabel(section)} ${section.timedOut ? "timed out" : `exited with ${section.exitCode === null ? "no exit code" : String(section.exitCode)}`}.`

export const placeDriverSetupDeadline = (section: VmSetupFailedSection) =>
  `VM ${section.phase} section ${vmSetupSectionLabel(section)} was still running at the launch deadline; nothing was saved and the next Task or the background prebuild runs setup again.`

export const runPlaceDriverSetupSections = (input: {
  readonly target: PlaceDriverExecTarget
  readonly reask: Effect.Effect<
    | {
        readonly kind: "endpoint"
        readonly endpoint: PlaceDriverExecTarget["endpoint"]
      }
    | { readonly kind: "gone" },
    PlaceError
  >
  readonly setup: PlaceVmSetup
  readonly packageCacheOnly: boolean
  readonly processIdPrefix: string
  readonly deadlineEpochMs: number
}) =>
  Effect.gen(function* () {
    const endpoint = yield* makeLocalExecEndpoint({
      endpoint: input.target.endpoint,
      reask: input.reask,
      gone: "The VM building this Space's setup is gone.",
    })
    const execServer: VmSetupExecServer = {
      fence: input.target.fence,
      exchangeScript: endpoint.exchange,
      exchangeEgress: endpoint.exchange,
      attachScript: (request) =>
        attachExecServerProcess<PlaceError>(endpoint.dial, request, {
          stopsSilently: localPlacesStopSilently,
        }),
    }
    const plan = input.setup.plan
    const egress = input.setup.setupEgress
    const log = makeVmSetupSectionLog(egress?.environment ?? [])
    const outcome = yield* withVmSetupEgress({
      egress:
        egress !== undefined && input.packageCacheOnly
          ? { ...egress, environment: [] }
          : egress,
      execServer,
      commandPrefix: input.processIdPrefix,
      run: runVmSetupSections({
        packageCacheProxy: vmSetupPackageCacheProxy(egress),
        sections: plan.setupSections,
        execServer,
        log,
        processIdPrefix: input.processIdPrefix,
        sectionTimeoutMs: VM_SETUP_SECTION_TIMEOUT_MS,
        deadlineEpochMs: input.deadlineEpochMs,
      }),
    })
    if (outcome._tag === "completed") {
      yield* writeVmSetupHarnessInstalls({
        execServer,
        processId: `${input.processIdPrefix}:harness-installs`,
        planDigest: plan.planDigest,
        installs: outcome.harnessInstalls,
        deadlineEpochMs: input.deadlineEpochMs,
      })
      const stopped = yield* quiesceExecScripts({
        fence: input.target.fence,
        commandId: `${input.processIdPrefix}:quiesce`,
        graceMs: VM_SETUP_QUIESCE_GRACE_MS,
        exchange: execServer.exchangeScript,
      })
      log.append(
        `==> setup stopped ${String(stopped.terminated)} processes (${String(stopped.killed)} killed) and synced the disk\n`,
      )
    }
    return { outcome, log }
  })
