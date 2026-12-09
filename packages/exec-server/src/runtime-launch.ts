import type { RuntimeExecutableAdmissionEnvelope } from "@outer/services/runtime-executable"
import { encodeTextFrame } from "@outer/process-environment/frame"
import { VM_MACOS_GUEST_ATTACHED_ROOT } from "@outer/gate/contracts/vm-setup"
import { EXEC_GUEST_ENVIRONMENT } from "@outermachines/visor/agent/process"
import { Clock, Effect } from "effect"
import * as Base64 from "effect/encoding/Base64"

export const EXEC_RUNTIME_GUEST_LAUNCH = {
  arguments: ["internal", "invocation-runtime", "--control-fd", "3"],
  environment: EXEC_GUEST_ENVIRONMENT,
  cwd: "/",
  mcpServers: { boundary: [] },
} as const
export const EXEC_RUNTIME_MACOS_GUEST_LAUNCH = {
  ...EXEC_RUNTIME_GUEST_LAUNCH,
  environment: [
    `PATH=${VM_MACOS_GUEST_ATTACHED_ROOT}/shims:/usr/local/sbin:/usr/local/bin:/opt/homebrew/bin:/usr/sbin:/usr/bin:/sbin:/bin:${VM_MACOS_GUEST_ATTACHED_ROOT}/bin`,
    "HOME=/var/root",
    "LANG=en_US.UTF-8",
  ],
} as const
export const execRuntimeGuestLaunch = (platform: "linux" | "macos") =>
  platform === "macos"
    ? EXEC_RUNTIME_MACOS_GUEST_LAUNCH
    : EXEC_RUNTIME_GUEST_LAUNCH

const EXEC_RUNTIME_DEFAULT_LEASE_MS = 1_800_000

export const execRuntimeSpawnAdmission = (input: {
  readonly admission: RuntimeExecutableAdmissionEnvelope
  readonly launchExpiresAt: string
}) =>
  Effect.gen(function* () {
    const framed = encodeTextFrame(JSON.stringify(input.admission))
    const now = yield* Clock.currentTimeMillis
    const remainingMs =
      Math.min(
        Date.parse(input.launchExpiresAt),
        input.admission.cancellation.deadlineEpochMs ??
          now + EXEC_RUNTIME_DEFAULT_LEASE_MS,
      ) - now
    return remainingMs <= 0
      ? null
      : {
          admission: Base64.encode(framed),
          timeoutMs:
            (input.admission.authority.kind === "processor-session" ||
              input.admission.authority.kind === "processor-pool-slot") &&
            input.admission.cancellation.deadlineEpochMs === null
              ? Number.MAX_SAFE_INTEGER
              : remainingMs,
          remainingMs,
        }
  })
