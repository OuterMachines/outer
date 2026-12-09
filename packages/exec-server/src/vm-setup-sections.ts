import {
  VM_SETUP_HARNESS_INSTALLS_PATH,
  VM_SETUP_HARNESS_INSTALLS_SCHEMA_VERSION,
  VM_SETUP_LOG_MAX_BYTES,
  vmSetupSectionLabel,
  type VmSetupFailedSection,
  type VmSetupHarnessInstall,
} from "@outer/gate/contracts/vm-setup"
import {
  placeError,
  makeVmSetupHarnessRecorder,
  makeVmSetupLog,
  renderVmSetupSection,
  vmSetupFailedSection,
  vmSetupSecretValues,
  type PlaceExecEgress,
  type VmSetupPlanSection,
} from "@outer/services/place"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Clock, Effect, Exit, Ref, Scope } from "effect"
import {
  openExecEgress,
  runExecEgressBridge,
  type ExecEgressRequest,
  type ExecEgressWireValue,
} from "@outermachines/visor/agent/egress"
import {
  EXEC_SCRIPT_MAX_TIMEOUT_MS,
  runExecScript,
  type ExecScriptAttach,
  type ExecScriptRequest,
  type ExecScriptWireValue,
} from "@outermachines/visor/agent/script"
import { EXEC_PROCESS_PROTOCOL_VERSION } from "@outermachines/visor/agent/protocol"
import { EXEC_EGRESS_ENVIRONMENT } from "#exec-server/egress-environment"

export const VM_SETUP_HARNESS_INSTALLS_TIMEOUT_MS = 60_000

export type VmSetupExecServer = {
  readonly fence: { readonly leaseId: string; readonly epoch: number }
  readonly exchangeScript: (
    request: ExecScriptRequest,
  ) => Effect.Effect<ExecScriptWireValue, Error>
  readonly exchangeEgress: (
    request: ExecEgressRequest,
  ) => Effect.Effect<ExecEgressWireValue, Error>
  readonly attachScript: ExecScriptAttach<Error>
}

export type VmSetupSectionLog = ReturnType<typeof makeVmSetupLog>

export type VmSetupSectionsOutcome =
  | {
      readonly _tag: "completed"
      readonly harnessInstalls: ReadonlyArray<VmSetupHarnessInstall>
    }
  | { readonly _tag: "failed"; readonly section: VmSetupFailedSection }
  | { readonly _tag: "deadline"; readonly section: VmSetupFailedSection }

export const makeVmSetupSectionLog = (
  environment: ReadonlyArray<{ readonly name: string; readonly value: string }>,
) =>
  makeVmSetupLog({
    maximumBytes: VM_SETUP_LOG_MAX_BYTES,
    redact: vmSetupSecretValues(environment),
  })

export const runVmSetupSections = (input: {
  readonly packageCacheProxy?: string
  readonly sections: ReadonlyArray<VmSetupPlanSection>
  readonly execServer: VmSetupExecServer
  readonly log: VmSetupSectionLog
  readonly processIdPrefix: string
  readonly sectionTimeoutMs: number
  readonly deadlineEpochMs: number
}) =>
  Effect.gen(function* () {
    const decoder = new TextDecoder("utf-8", { fatal: false })
    const harnessInstalls: Array<VmSetupHarnessInstall> = []
    for (const [index, section] of input.sections.entries()) {
      const recorder =
        section.phase === "setup"
          ? makeVmSetupHarnessRecorder(section)
          : undefined
      const label = vmSetupSectionLabel(section)
      const now = yield* Clock.currentTimeMillis
      const sectionTimeoutMs = Math.min(
        input.sectionTimeoutMs,
        EXEC_SCRIPT_MAX_TIMEOUT_MS,
      )
      const remainingMs = input.deadlineEpochMs - now
      const deadlineBound = remainingMs < sectionTimeoutMs
      const timeoutMs = Math.min(sectionTimeoutMs, remainingMs)
      input.log.append(
        `==> ${section.phase} ${label} ${section.digest} begin\n`,
      )
      if (timeoutMs < 1) {
        input.log.append(
          `==> ${section.phase} ${label} end: no time left before the launch deadline\n`,
        )
        return {
          _tag: "deadline",
          section: vmSetupFailedSection(section, {
            exitCode: null,
            timedOut: true,
          }),
        } satisfies VmSetupSectionsOutcome
      }
      let outputBytes = 0
      const outcome = yield* runExecScript({
        fence: input.execServer.fence,
        processId: `${input.processIdPrefix}:${section.phase}:${String(index)}`,
        script: renderVmSetupSection(section, {
          packageCacheProxy: input.packageCacheProxy,
        }),
        timeoutMs,
        exchange: input.execServer.exchangeScript,
        attach: input.execServer.attachScript,
        onOutput: (stream, bytes) =>
          Effect.sync(() => {
            outputBytes += bytes.byteLength
            const text = decoder.decode(bytes, { stream: true })
            input.log.append(text)
            if (stream === "stdout") recorder?.append(text)
          }),
      })
      yield* Effect.logInfo("A VM setup section ran.", {
        code: "vm_setup_section_ran",
        processIdPrefix: input.processIdPrefix,
        phase: section.phase,
        section: label,
        durationMs: (yield* Clock.currentTimeMillis) - now,
        outputBytes,
        exitCode: outcome.timedOut ? null : outcome.exitCode,
        timedOut: outcome.timedOut,
      })
      input.log.append(
        `\n==> ${section.phase} ${label} end: ${outcome.timedOut ? (deadlineBound ? "stopped at the launch deadline" : "timed out") : `exit ${String(outcome.exitCode)}`}\n`,
      )
      if (outcome.timedOut && deadlineBound)
        return {
          _tag: "deadline",
          section: vmSetupFailedSection(section, {
            exitCode: null,
            timedOut: true,
          }),
        } satisfies VmSetupSectionsOutcome
      if (outcome.timedOut || outcome.exitCode !== 0)
        return {
          _tag: "failed",
          section: vmSetupFailedSection(section, {
            exitCode: outcome.timedOut ? null : outcome.exitCode,
            timedOut: outcome.timedOut,
          }),
        } satisfies VmSetupSectionsOutcome
      const recorded = recorder?.finish()
      if (recorded !== undefined && recorded.issues.length > 0) {
        for (const issue of recorded.issues)
          input.log.append(
            `==> ${section.phase} ${label} refused its harness record: ${issue}\n`,
          )
        return {
          _tag: "failed",
          section: vmSetupFailedSection(section, {
            exitCode: null,
            timedOut: false,
          }),
        } satisfies VmSetupSectionsOutcome
      }
      for (const install of recorded?.installs ?? []) {
        input.log.append(
          `==> ${section.phase} ${label} installed ${install.packId} ${install.version} at ${install.path} (${install.digest})\n`,
        )
        harnessInstalls.push(install)
      }
    }
    return {
      _tag: "completed",
      harnessInstalls,
    } satisfies VmSetupSectionsOutcome
  })

export const withVmSetupEgress = <A, E, R>(input: {
  readonly egress: PlaceExecEgress | undefined
  readonly execServer: VmSetupExecServer
  readonly commandPrefix: string
  readonly run: Effect.Effect<A, E, R>
}) =>
  Effect.gen(function* () {
    const egress = input.egress
    if (egress === undefined) return yield* input.run
    const sequence = yield* Ref.make(0)
    const commandId = () =>
      Ref.updateAndGet(sequence, (value) => value + 1).pipe(
        Effect.map((value) => `${input.commandPrefix}:egress:${String(value)}`),
      )
    yield* openExecEgress({
      fence: input.execServer.fence,
      commandId: yield* commandId(),
      port: egress.port,
      certificateAuthorityPem: egress.certificateAuthorityPem,
      environment: egress.environment,
      environmentNames: EXEC_EGRESS_ENVIRONMENT,
      exchange: input.execServer.exchangeEgress,
    })
    const carried = {
      exchanges: 0,
      toPlaceBytes: 0,
      fromPlaceBytes: 0,
      exchangeMs: 0,
      longestExchangeMs: 0,
    }
    const openedAt = yield* Clock.currentTimeMillis
    const scope = yield* Scope.make()
    yield* Effect.forkIn(
      runExecEgressBridge({
        fence: input.execServer.fence,
        commandId,
        exchange: input.execServer.exchangeEgress,
        connect: egress.connect,
        observe: (exchanged) =>
          Effect.sync(() => {
            carried.exchanges += 1
            carried.toPlaceBytes += exchanged.toGuestBytes
            carried.fromPlaceBytes += exchanged.fromGuestBytes
            carried.exchangeMs += exchanged.durationMs
            carried.longestExchangeMs = Math.max(
              carried.longestExchangeMs,
              exchanged.durationMs,
            )
          }),
      }).pipe(
        Effect.scoped,
        Effect.catch((cause) =>
          Effect.logWarning(
            "VM setup egress bridge stopped; setup sections lose the network.",
            cause instanceof Error ? cause.message : String(cause),
          ),
        ),
      ),
      scope,
    )
    return yield* input.run.pipe(
      Effect.ensuring(
        Scope.close(scope, Exit.void).pipe(
          Effect.andThen(
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((closedAt) =>
                Effect.logInfo(
                  "VM setup's egress bridge closed after carrying its sections' traffic.",
                  {
                    code: "vm_setup_egress_carried",
                    commandPrefix: input.commandPrefix,
                    proxyVariables: egress.environment.length,
                    openMs: closedAt - openedAt,
                    ...carried,
                  },
                ),
              ),
            ),
          ),
          Effect.andThen(
            commandId().pipe(
              Effect.flatMap((closeId) =>
                input.execServer.exchangeEgress({
                  protocol: EXEC_PROCESS_PROTOCOL_VERSION,
                  commandId: closeId,
                  leaseId: input.execServer.fence.leaseId,
                  epoch: input.execServer.fence.epoch,
                  action: "egress_close",
                }),
              ),
              Effect.ignore,
            ),
          ),
        ),
      ),
    )
  })

const harnessInstallsDocumentDelimiter = "OUTER_VM_SETUP_HARNESS_INSTALLS"

export const renderVmSetupHarnessInstallsScript = (input: {
  readonly planDigest: string
  readonly installs: ReadonlyArray<VmSetupHarnessInstall>
}) => {
  const document = canonicalJson({
    schemaVersion: VM_SETUP_HARNESS_INSTALLS_SCHEMA_VERSION,
    planDigest: input.planDigest,
    installs: input.installs.map((install) => ({ ...install })),
  })
  const directory = VM_SETUP_HARNESS_INSTALLS_PATH.slice(
    0,
    VM_SETUP_HARNESS_INSTALLS_PATH.lastIndexOf("/"),
  )
  return [
    "set -euo pipefail",
    "umask 022",
    `install -d -m 0755 '${directory}'`,
    `staged="$(mktemp '${directory}/.harness-installs.XXXXXX')"`,
    `cat > "$staged" <<'${harnessInstallsDocumentDelimiter}'`,
    document,
    harnessInstallsDocumentDelimiter,
    'chmod 0444 "$staged"',
    `mv -f "$staged" '${VM_SETUP_HARNESS_INSTALLS_PATH}'`,
    "",
  ].join("\n")
}

export const writeVmSetupHarnessInstalls = (input: {
  readonly execServer: VmSetupExecServer
  readonly processId: string
  readonly planDigest: string
  readonly installs: ReadonlyArray<VmSetupHarnessInstall>
  readonly deadlineEpochMs: number
}) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const timeoutMs = Math.min(
      VM_SETUP_HARNESS_INSTALLS_TIMEOUT_MS,
      input.deadlineEpochMs - now,
    )
    const failure = (reason: string) =>
      placeError({
        code: "launch_failed",
        message: `VM setup could not hand its installed harnesses to the Task: ${reason}`,
      })
    if (timeoutMs < 1)
      yield* Effect.fail(failure("no time left before the deadline."))
    const outcome = yield* runExecScript({
      fence: input.execServer.fence,
      processId: input.processId,
      script: renderVmSetupHarnessInstallsScript(input),
      timeoutMs,
      exchange: input.execServer.exchangeScript,
      attach: input.execServer.attachScript,
      onOutput: () => Effect.void,
    }).pipe(Effect.mapError((cause) => failure(cause.message.slice(0, 1024))))
    if (outcome.timedOut || outcome.exitCode !== 0)
      yield* Effect.fail(
        failure(
          outcome.timedOut
            ? "the script did not finish in time."
            : `the script exited with ${String(outcome.exitCode)}.`,
        ),
      )
  })
