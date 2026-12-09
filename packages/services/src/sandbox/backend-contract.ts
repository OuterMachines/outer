import type { RunnerSessionInput } from "@outer/invocation-runtime-protocol"
import { Data, Effect, Schema } from "effect"
import type { SandboxRunInput } from "./protocol.js"

export const SandboxBackendKindSchema = Schema.Literals([
  "local-docker",
  "rented",
  "peer-computer",
])
export type SandboxBackendKind = Schema.Schema.Type<
  typeof SandboxBackendKindSchema
>

export const SandboxBackendTransportSchema = Schema.Union([
  Schema.Struct({
    mode: Schema.Literal("local-stdio"),
  }),
  Schema.Struct({
    mode: Schema.Literal("provider-exec-stream"),
    reconnect: Schema.Struct({
      supported: Schema.Literal(true),
      leaseIdDedupAnchor: Schema.Literal(true),
    }),
  }),
])
export type SandboxBackendTransport = Schema.Schema.Type<
  typeof SandboxBackendTransportSchema
>

export const SandboxBackendWorkspaceMaterializationSchema = Schema.Union([
  Schema.Struct({
    mode: Schema.Literal("bind-mount"),
  }),
  Schema.Struct({
    mode: Schema.Literal("site-ref-sync"),
    syncBack: Schema.Literal("selective"),
    requiresSiteRefGrants: Schema.Literal(true),
  }),
])
export type SandboxBackendWorkspaceMaterialization = Schema.Schema.Type<
  typeof SandboxBackendWorkspaceMaterializationSchema
>

export const SandboxBackendSecretModeSchema = Schema.Union([
  Schema.Struct({
    mode: Schema.Literal("local-files"),
  }),
  Schema.Struct({
    mode: Schema.Literal("secret-wire"),
    forbidsBulkAuthFiles: Schema.Literal(true),
  }),
])
export type SandboxBackendSecretMode = Schema.Schema.Type<
  typeof SandboxBackendSecretModeSchema
>

export const SandboxBackendReceiptPolicySchema = Schema.Struct({
  sessionStart: Schema.Literal(true),
  sessionStop: Schema.Literal(true),
  meter: Schema.Literal("session-duration"),
  siteAttribution: Schema.Literal("required"),
})
export type SandboxBackendReceiptPolicy = Schema.Schema.Type<
  typeof SandboxBackendReceiptPolicySchema
>

export const SandboxBackendDescriptorSchema = Schema.Struct({
  providerId: Schema.NonEmptyString,
  kind: SandboxBackendKindSchema,
  transport: SandboxBackendTransportSchema,
  workspace: SandboxBackendWorkspaceMaterializationSchema,
  secrets: SandboxBackendSecretModeSchema,
  receipts: SandboxBackendReceiptPolicySchema,
})
export type SandboxBackendDescriptor = Schema.Schema.Type<
  typeof SandboxBackendDescriptorSchema
>

export const SandboxBackendSiteRefSchema = Schema.Struct({
  computerId: Schema.NonEmptyString,
})
export type SandboxBackendSiteRef = Schema.Schema.Type<
  typeof SandboxBackendSiteRefSchema
>

export const SandboxBackendSessionReceiptSchema = Schema.Struct({
  kind: Schema.Literals(["sandbox-session-start", "sandbox-session-stop"]),
  receiptId: Schema.NonEmptyString,
  providerId: Schema.NonEmptyString,
  backendKind: SandboxBackendKindSchema,
  runId: Schema.optional(Schema.NonEmptyString),
  taskId: Schema.optional(Schema.NonEmptyString),
  attemptId: Schema.optional(Schema.NonEmptyString),
  spaceId: Schema.NonEmptyString,
  siteLabel: Schema.NonEmptyString,
  siteRef: Schema.NullOr(SandboxBackendSiteRefSchema),
  occurredAt: Schema.NonEmptyString,
  durationMs: Schema.optional(Schema.Number),
  meter: Schema.Literal("session-duration"),
})
export type SandboxBackendSessionReceipt = Schema.Schema.Type<
  typeof SandboxBackendSessionReceiptSchema
>

export class SandboxBackendContractError extends Data.TaggedError(
  "SandboxBackendContractError",
)<{
  readonly providerId: string
  readonly violations: ReadonlyArray<string>
}> {}

export const decodeSandboxBackendDescriptor = Schema.decodeUnknownSync(
  SandboxBackendDescriptorSchema,
)
export const decodeSandboxBackendSessionReceipt = Schema.decodeUnknownSync(
  SandboxBackendSessionReceiptSchema,
)

export function localDockerSandboxBackendDescriptor(input: {
  readonly providerId: string
}): SandboxBackendDescriptor {
  return decodeSandboxBackendDescriptor({
    providerId: input.providerId,
    kind: "local-docker",
    transport: {
      mode: "local-stdio",
    },
    workspace: {
      mode: "bind-mount",
    },
    secrets: {
      mode: "local-files",
    },
    receipts: {
      sessionStart: true,
      sessionStop: true,
      meter: "session-duration",
      siteAttribution: "required",
    },
  })
}

export function remoteSandboxBackendDescriptor(input: {
  readonly providerId: string
  readonly kind: Exclude<SandboxBackendKind, "local-docker">
}): SandboxBackendDescriptor {
  return decodeSandboxBackendDescriptor({
    providerId: input.providerId,
    kind: input.kind,
    transport: {
      mode: "provider-exec-stream",
      reconnect: {
        supported: true,
        leaseIdDedupAnchor: true,
      },
    },
    workspace: {
      mode: "site-ref-sync",
      syncBack: "selective",
      requiresSiteRefGrants: true,
    },
    secrets: {
      mode: "secret-wire",
      forbidsBulkAuthFiles: true,
    },
    receipts: {
      sessionStart: true,
      sessionStop: true,
      meter: "session-duration",
      siteAttribution: "required",
    },
  })
}

export function sandboxBackendIsRemote(descriptor: SandboxBackendDescriptor) {
  return descriptor.kind !== "local-docker"
}

function remoteBindMountFields(runInput: SandboxRunInput) {
  return [
    runInput.externalMounts?.length ? "externalMounts" : null,
    runInput.mountedPaths?.length ? "mountedPaths" : null,
    runInput.temporaryAdditionalMounts?.length
      ? "temporaryAdditionalMounts"
      : null,
    runInput.providerMounts?.length ? "providerMounts" : null,
    runInput.pluginMounts?.length ? "pluginMounts" : null,
  ].filter((field): field is string => field !== null)
}

function bulkAuthMaterializationIds(init: RunnerSessionInput | undefined) {
  return (
    init?.authMaterialization
      .filter((reference) => Boolean(reference.filePath?.trim()))
      .map((reference) => reference.id) ?? []
  )
}

export function sandboxBackendContractViolations(input: {
  readonly descriptor: SandboxBackendDescriptor
  readonly runInput: SandboxRunInput
  readonly init?: RunnerSessionInput
}) {
  const violations: string[] = []
  const { descriptor, runInput } = input
  if (!sandboxBackendIsRemote(descriptor)) return violations

  if (descriptor.transport.mode !== "provider-exec-stream") {
    violations.push(
      `${descriptor.providerId}: remote sandbox backends must use provider exec-stream transport.`,
    )
  }
  if (descriptor.workspace.mode !== "site-ref-sync") {
    violations.push(
      `${descriptor.providerId}: remote sandbox backends must clone/sync workspaces through siteRef grants instead of bind mounts.`,
    )
  }
  if (descriptor.secrets.mode !== "secret-wire") {
    violations.push(
      `${descriptor.providerId}: remote sandbox backends must use secret-wire materialization.`,
    )
  }

  const bindMountFields = remoteBindMountFields(runInput)
  if (bindMountFields.length > 0) {
    violations.push(
      `${descriptor.providerId}: remote sandbox run input must not include bind-mount fields (${bindMountFields.join(", ")}).`,
    )
  }

  if (runInput.remoteSecretMaterialization?.mode !== "secret-wire") {
    violations.push(
      `${descriptor.providerId}: remote sandbox run input must request remoteSecretMaterialization.mode=secret-wire.`,
    )
  }
  if (!runInput.remoteSecretMaterialization?.siteRef?.computerId) {
    violations.push(
      `${descriptor.providerId}: remote sandbox run input must carry a siteRef for workspace grants and receipt attribution.`,
    )
  }

  const authFileIds = bulkAuthMaterializationIds(input.init)
  if (authFileIds.length > 0) {
    violations.push(
      `${descriptor.providerId}: remote secret-wire runs must not include bulk auth file materialization (${authFileIds.join(", ")}).`,
    )
  }

  return violations
}

export function validateSandboxBackendContract(input: {
  readonly descriptor: SandboxBackendDescriptor
  readonly runInput: SandboxRunInput
  readonly init?: RunnerSessionInput
}) {
  const violations = sandboxBackendContractViolations(input)
  return violations.length === 0
    ? Effect.void
    : Effect.fail(
        new SandboxBackendContractError({
          providerId: input.descriptor.providerId,
          violations,
        }),
      )
}

export type SandboxBackendSessionReceiptSink = (
  receipt: SandboxBackendSessionReceipt,
) => Effect.Effect<void>

export function sandboxBackendSessionReceipt(input: {
  readonly descriptor: SandboxBackendDescriptor
  readonly runInput: SandboxRunInput
  readonly event: "start" | "stop"
  readonly siteRef?: SandboxBackendSiteRef | null
  readonly now?: Date
  readonly startedAtMs?: number
}) {
  const now = input.now ?? new Date()
  const siteRef =
    input.siteRef ?? input.runInput.remoteSecretMaterialization?.siteRef ?? null
  const durationMs =
    input.event === "stop"
      ? Math.max(0, now.getTime() - (input.startedAtMs ?? now.getTime()))
      : undefined
  const receipt = {
    kind:
      input.event === "start"
        ? "sandbox-session-start"
        : "sandbox-session-stop",
    receiptId: `sandbox-session:${input.event}:${input.runInput.runId ?? input.runInput.attemptId ?? crypto.randomUUID()}`,
    providerId: input.descriptor.providerId,
    backendKind: input.descriptor.kind,
    spaceId: input.runInput.spaceId,
    siteLabel: siteRef?.computerId ?? "local",
    siteRef,
    occurredAt: now.toISOString(),
    meter: input.descriptor.receipts.meter,
  }
  if (input.runInput.runId) {
    Object.assign(receipt, { runId: input.runInput.runId })
  }
  if (input.runInput.taskId) {
    Object.assign(receipt, { taskId: input.runInput.taskId })
  }
  if (input.runInput.attemptId) {
    Object.assign(receipt, { attemptId: input.runInput.attemptId })
  }
  if (durationMs !== undefined) Object.assign(receipt, { durationMs })
  return decodeSandboxBackendSessionReceipt(receipt)
}

export function recordSandboxBackendSessionReceipt(input: {
  readonly descriptor: SandboxBackendDescriptor
  readonly runInput: SandboxRunInput
  readonly event: "start" | "stop"
  readonly sink: SandboxBackendSessionReceiptSink
  readonly siteRef?: SandboxBackendSiteRef | null
  readonly now?: Date
  readonly startedAtMs?: number
}) {
  const receipt = sandboxBackendSessionReceipt(input)
  return input.sink(receipt).pipe(Effect.as(receipt))
}
