import {
  type HostProcessPlacePayload,
  LocalProcessRecoveryHandle,
  observeDarwinSandbox,
  observeLinuxProcessLaunch,
  observeLocalProcessBirth,
  ownSocketsLaunchOf,
  readSandboxBridge,
  sandboxBridgeJoinOf,
} from "@outer/services/host-process"
import { BunFileSystem } from "@effect/platform-bun"
import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import { createHash } from "node:crypto"
import type {
  ExecutionCellLaunchRequest,
  PhysicalExecutionReceipt,
} from "@outer/gate/contracts/execution-host"
import {
  PlaceError,
  type PlacePoolPreparationInput,
  type PlacePreparationInput,
  type PlaceProfile,
  placeError,
  executionLaunchReceiptClaims,
  executionReceiptAssuranceFacts,
} from "@outer/services/place"
import {
  admittedRuntimeExecutableArguments,
  type RuntimeExecutableApi,
} from "@outer/services/runtime-executable"
import { seatbeltReachesOnlyItsOwnUnixSockets } from "@outer/process-environment/seatbelt"
import {
  Clock,
  Duration,
  Effect,
  FileSystem,
  Predicate,
  Schedule,
  Schema,
} from "effect"
import { PHYSICAL_EXECUTION_RECEIPT_SCHEMA_VERSION } from "@outer/gate/contracts/execution-host"

const OUTBOUND_ENDPOINT_RULE =
  /\(allow network-outbound \(remote tcp4 "([^"]+)"\)\)/gu
const INBOUND_RULE = /\(allow network-inbound [^\n]*?\)\)/gu

function admittedOutboundEndpointsMatch(
  sandboxProfile: string,
  endpoints: ReadonlyArray<{ readonly address: string; readonly port: number }>,
  modelEndpointPort: number | undefined,
  localHttpPorts: ReadonlyArray<number>,
) {
  const observed = [...sandboxProfile.matchAll(OUTBOUND_ENDPOINT_RULE)]
    .map((match) => match[1]!)
    .sort()
  const expected = [
    ...endpoints.map(
      (endpoint) =>
        `${endpoint.address === "127.0.0.1" ? "localhost" : endpoint.address}:${endpoint.port}`,
    ),
    ...(modelEndpointPort === undefined
      ? []
      : [`localhost:${modelEndpointPort}`]),
    ...localHttpPorts.map((port) => `localhost:${port}`),
  ].sort()
  return (
    observed.length === expected.length &&
    observed.every((value, index) => value === expected[index])
  )
}

function admittedInboundRulesMatch(input: {
  readonly sandboxProfile: string
  readonly loopbackAtLarge: boolean
  readonly localHttpPorts: ReadonlyArray<number>
}) {
  const observed = [...input.sandboxProfile.matchAll(INBOUND_RULE)]
    .map((match) => match[0])
    .sort()
  const expected = [
    ...(input.loopbackAtLarge
      ? ['(allow network-inbound (local ip "localhost:*"))']
      : []),
    ...input.localHttpPorts.map(
      (port) => `(allow network-inbound (local tcp4 "localhost:${port}"))`,
    ),
  ].sort()
  return (
    observed.length === expected.length &&
    observed.every((value, index) => value === expected[index])
  )
}

function sameEndpoints(
  observed: ReadonlyArray<string>,
  expected: ReadonlyArray<string>,
) {
  const left = [...new Set(observed)].sort()
  const right = [...new Set(expected)].sort()
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  )
}

function execServerExecutableOf(processId: number) {
  return FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.readLink(`/proc/${processId}/exe`),
  ).pipe(
    Effect.provide(BunFileSystem.layer),
    Effect.orElseSucceed(() => null),
  )
}

function linuxSandboxClosed(input: {
  readonly plan: {
    readonly command: string
    readonly args: ReadonlyArray<string>
  }
  readonly payload: HostProcessPlacePayload
  readonly networkDenied: boolean
  readonly execServerExecutable: string | null
}) {
  return Effect.gen(function* () {
    const bridge = sandboxBridgeJoinOf(input.plan)
    const ownSockets = ownSocketsLaunchOf(
      input.plan,
      input.execServerExecutable,
    )
    const sandbox = bridge?.sandbox ??
      ownSockets?.sandbox ?? [input.plan.command, ...input.plan.args]
    const options = sandbox.slice(1, sandbox.indexOf("--"))
    if (
      sandbox[0] !== "/usr/bin/bwrap" ||
      !["--unshare-all", "--die-with-parent", "--new-session"].every((flag) =>
        options.includes(flag),
      ) ||
      !options.some(
        (option, at) => option === "--cap-drop" && options[at + 1] === "ALL",
      ) ||
      options.includes("--dev-bind")
    )
      return false
    if (!input.networkDenied) return ownSockets !== undefined
    const outbound = [
      ...(input.payload.modelEndpointPort === undefined
        ? []
        : [`127.0.0.1:${input.payload.modelEndpointPort}`]),
      ...(input.payload.allowedOutboundEndpoints ?? []).map(
        (endpoint) => `${endpoint.address}:${endpoint.port}`,
      ),
    ]
    const served = (input.payload.localHttpPorts ?? []).map(String)
    if (bridge === undefined)
      return (
        !options.includes("--share-net") &&
        outbound.length === 0 &&
        served.length === 0
      )
    const observed = yield* readSandboxBridge(bridge.relayProcessId).pipe(
      Effect.provide(BunFileSystem.layer),
      Effect.option,
    )
    return (
      options.includes("--share-net") &&
      observed._tag === "Some" &&
      observed.value.network === bridge.network &&
      sameEndpoints(observed.value.outbound, outbound) &&
      sameEndpoints(observed.value.served.map(String), served)
    )
  })
}

type FingerprintValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | ReadonlyArray<FingerprintValue>
  | { readonly [key: string]: FingerprintValue }

type LocalPhysicalExecutionEvidence = {
  readonly processId: number
  readonly profile: PlaceProfile
  readonly payload: HostProcessPlacePayload
  readonly recoveryHandle: unknown
  readonly preparation: PlacePreparationInput | PlacePoolPreparationInput
}

export function fingerprint(value: FingerprintValue): `sha256:${string}` {
  return `sha256:${createHash("sha256")
    .update(sharedCanonicalJson(value))
    .digest("hex")}`
}

const decodeImageFingerprint = Schema.decodeUnknownEffect(
  Schema.TemplateLiteral(["sha256:", Schema.String]),
)

const malformedEvidence = () =>
  placeError({
    code: "validation_failed",
    message:
      "Local execution evidence is absent, malformed, or has no safe process and launch plan.",
  })

type LocalProcessLook =
  | { readonly kind: "unreadable"; readonly reason: string }
  | {
      readonly kind: "observed"
      readonly parentProcessId: number
      readonly commandLine: string
    }

const observationFailed = (cause: unknown) =>
  placeError({
    code: "validation_failed",
    message: "Independent process observation failed.",
    cause,
  })

function observeLocalProcess(processId: number) {
  return observeLinuxProcessLaunch(processId).pipe(
    Effect.flatMap(
      (look): Effect.Effect<LocalProcessLook, Error> =>
        look.kind === "gone"
          ? Effect.fail(
              new Error(
                "The launched local process has no observable command line.",
              ),
            )
          : Effect.succeed(
              look.kind === "unreadable"
                ? look
                : { kind: "observed", ...look.launch },
            ),
    ),
    Effect.mapError(observationFailed),
  )
}

function causeChain(failure: ReturnType<typeof placeError>) {
  const messages = [failure.message]
  let current: unknown = failure.cause
  while (
    messages.length < 8 &&
    Predicate.hasProperty(current, "message") &&
    Predicate.isString(current.message)
  ) {
    messages.push(current.message)
    current = Predicate.hasProperty(current, "cause")
      ? current.cause
      : undefined
  }
  return messages.join(" <- ")
}

const LAUNCHER_FORM_BOUND = "30 seconds"
const OTHER_FORM_BOUND_MILLIS = 1_000
const SLOWEST_LOOK_SPACING_MILLIS = 250

const looksBackingOff = Schedule.exponential("10 millis").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(
      Duration.min(duration, Duration.millis(SLOWEST_LOOK_SPACING_MILLIS)),
    ),
  ),
)

function observeLinuxSandboxLaunch(input: {
  readonly plan: {
    readonly command: string
    readonly args: ReadonlyArray<string>
  }
  readonly admittedArguments: ReadonlyArray<string>
  readonly processId: number
  readonly execServerProcessId: number
  readonly execServerExecutable: string | null
  readonly birthIdentity: string
}) {
  return Effect.gen(function* () {
    const { plan, admittedArguments } = input
    const launched =
      sandboxBridgeJoinOf(plan) ??
      ownSocketsLaunchOf(plan, input.execServerExecutable)
    const expectedProcessCommand =
      launched !== undefined ? launched.sandbox[0] : plan.command
    if (typeof expectedProcessCommand !== "string") {
      return yield* Effect.fail(
        placeError({
          code: "validation_failed",
          message:
            "The compiled local launch plan has no observable process executable.",
        }),
      )
    }
    const expectedArguments =
      launched !== undefined
        ? admittedArguments.slice(
            plan.args.length - launched.sandbox.length + 1,
          )
        : admittedArguments
    const expectedCommandLine = [
      expectedProcessCommand,
      ...expectedArguments,
    ].join(" ")
    const disagreement = placeError({
      code: "validation_failed",
      message:
        "Independent process observation disagrees with the exact compiled launch command.",
    })
    const launcherForms =
      launched !== undefined
        ? [
            `${plan.command} -c `,
            `${plan.command} own-sockets -- `,
            "/usr/bin/nsenter ",
          ]
        : []
    const stillTheLauncher = (commandLine: string) =>
      launcherForms.some((form) => commandLine.startsWith(form)) &&
      commandLine.endsWith(` ${expectedCommandLine}`)
    const looks = { all: 0, launcher: 0, other: 0, unreadable: 0 }
    let otherSince: number | null = null
    const reachedExpected = (observed: LocalProcessLook) =>
      observed.kind === "observed" &&
      observed.commandLine === expectedCommandLine
    const observedLook = yield* observeLocalProcess(input.processId).pipe(
      Effect.flatMap((observed) =>
        Effect.gen(function* () {
          looks.all += 1
          if (reachedExpected(observed)) return observed
          if (
            observed.kind === "observed" &&
            stillTheLauncher(observed.commandLine)
          ) {
            looks.launcher += 1
            otherSince = null
            return observed
          }
          if (observed.kind === "unreadable") looks.unreadable += 1
          else looks.other += 1
          const now = yield* Clock.currentTimeMillis
          otherSince ??= now
          if (now - otherSince < OTHER_FORM_BOUND_MILLIS) return observed
          return yield* observed.kind === "unreadable"
            ? Effect.fail(observationFailed(new Error(observed.reason)))
            : disagreement
        }),
      ),
      Effect.repeat({
        until: reachedExpected,
        schedule: looksBackingOff,
      }),
      Effect.timeoutOrElse({
        duration: LAUNCHER_FORM_BOUND,
        orElse: () =>
          Effect.fail(
            placeError({
              code: "validation_failed",
              message:
                "The local process did not reach its admitted executable before the validation deadline.",
            }),
          ),
      }),
      Effect.tapError((failure) =>
        Effect.logWarning(
          "The launched local process could not be observed, so its place does not start.",
        ).pipe(
          Effect.annotateLogs({
            code: "process_observation_failed",
            processId: input.processId,
            looks: looks.all,
            launcherLooks: looks.launcher,
            otherLooks: looks.other,
            unreadableLooks: looks.unreadable,
            cause: causeChain(failure),
          }),
        ),
      ),
      Effect.onExit(() =>
        Effect.annotateCurrentSpan({
          looks: looks.all,
          launcherLooks: looks.launcher,
          otherLooks: looks.other,
          unreadableLooks: looks.unreadable,
        }),
      ),
      Effect.withSpan("execution-host.start.observed"),
    )
    if (observedLook.kind !== "observed")
      return yield* Effect.fail(
        observationFailed(new Error(observedLook.reason)),
      )
    const confirmedBirth = yield* observeLocalProcessBirth(input.processId)
    if (
      confirmedBirth !== input.birthIdentity ||
      observedLook.parentProcessId !== input.execServerProcessId ||
      observedLook.commandLine !== expectedCommandLine
    ) {
      return yield* Effect.fail(
        placeError({
          code: "validation_failed",
          message:
            "Independent process observation disagrees with the exact compiled launch command.",
        }),
      )
    }
    return observedLook
  })
}

const DARWIN_CLOSED_PROFILE_DENIES = ["file-read-data", "file-write-data"]

const DARWIN_NETWORK_DENIED_PROFILE_DENIES = [
  ...DARWIN_CLOSED_PROFILE_DENIES,
  "network-outbound",
]

function observeDarwinSandboxLaunch(input: {
  readonly launcher: string
  readonly processId: number
  readonly execServerProcessId: number
  readonly birthIdentity: string
  readonly networkDenied: boolean
}) {
  return Effect.gen(function* () {
    const operations = input.networkDenied
      ? DARWIN_NETWORK_DENIED_PROFILE_DENIES
      : DARWIN_CLOSED_PROFILE_DENIES
    const look = yield* observeDarwinSandbox(input.processId, operations).pipe(
      Effect.mapError(observationFailed),
      Effect.repeat({
        until: (observed) =>
          observed.sandboxed || observed.executablePath !== input.launcher,
        schedule: looksBackingOff,
      }),
      Effect.timeoutOrElse({
        duration: LAUNCHER_FORM_BOUND,
        orElse: () =>
          Effect.fail(
            placeError({
              code: "validation_failed",
              message:
                "The runner's macOS sandbox did not apply before the validation deadline, so its place does not start.",
            }),
          ),
      }),
    )
    const confirmedBirth = yield* observeLocalProcessBirth(input.processId)
    const refusal =
      confirmedBirth === null
        ? "The launched local process cannot be observed alive."
        : confirmedBirth !== input.birthIdentity ||
            look.parentProcessId !== input.execServerProcessId
          ? "Independent process observation disagrees with the launched runner."
          : !look.sandboxed
            ? "The runner is not running under its macOS sandbox, so its place does not start."
            : look.allowedOperations.length > 0
              ? `The runner's macOS sandbox allows ${look.allowedOperations.join(", ")} without a rule, so it is not the closed profile its place claims and the place does not start.`
              : undefined
    if (refusal === undefined) return yield* Effect.void
    yield* Effect.logWarning(refusal).pipe(
      Effect.annotateLogs({
        code: "runner_sandbox_unconfirmed",
        processId: input.processId,
        executablePath: look.executablePath,
        sandboxed: look.sandboxed,
        allowedOperations: look.allowedOperations.join(","),
      }),
    )
    return yield* placeError({ code: "validation_failed", message: refusal })
  })
}

export function validateLocalPhysicalExecution(input: {
  readonly runtimeExecutable: Pick<
    RuntimeExecutableApi,
    "identity" | "internalLaunchPlan"
  >
  readonly validatorFingerprint: `sha256:${string}`
  readonly request: ExecutionCellLaunchRequest
  readonly evidence: LocalPhysicalExecutionEvidence
}): Effect.Effect<PhysicalExecutionReceipt, PlaceError> {
  const { request, evidence } = input
  return Effect.gen(function* () {
    const recovery = yield* Schema.decodeUnknownEffect(
      LocalProcessRecoveryHandle,
    )(evidence.recoveryHandle).pipe(Effect.mapError(malformedEvidence))
    const preparation = evidence.preparation
    const authority = evidence.payload.options.admission.authority
    if (
      request.executionIdentity.identityClass !== "task" ||
      (authority.kind !== "processor-session" &&
        authority.kind !== "processor-pool-slot") ||
      ("slotId" in preparation
        ? authority.kind !== "processor-pool-slot" ||
          authority.slotId !== preparation.slotId ||
          preparation.spaceId !== request.spaceId
        : authority.kind !== "processor-session" ||
          request.executionIdentity.taskId !== preparation.taskId) ||
      preparation.profileId !== request.selectedProfileId ||
      preparation.profileFingerprint !== request.selectedProfileFingerprint ||
      sharedCanonicalJson(preparation.provider) !==
        sharedCanonicalJson(request.provider) ||
      sharedCanonicalJson(preparation.ownerPrincipal) !==
        sharedCanonicalJson(request.ownerPrincipal) ||
      authority.identity !== preparation.identity
    )
      return yield* placeError({
        code: "validation_failed",
        message:
          "The prepared Task place does not match this Attempt's launch.",
      })
    if (recovery.launchFingerprint !== fingerprint(preparation)) {
      return yield* Effect.fail(
        placeError({
          code: "validation_failed",
          message:
            "Local recovery identity does not bind this immutable launch.",
        }),
      )
    }
    const birthIdentity = yield* observeLocalProcessBirth(evidence.processId)
    if (birthIdentity === null) {
      return yield* Effect.fail(
        placeError({
          code: "validation_failed",
          message: "The launched local process cannot be observed alive.",
        }),
      )
    }
    const profile = evidence.profile
    if (
      profile.profileId !== request.selectedProfileId ||
      profile.profileFingerprint !== request.selectedProfileFingerprint ||
      !profile.supportedWorkspaceKinds.includes(
        request.workspaceLease?.workspaceKind ?? "packet_only",
      )
    ) {
      return yield* Effect.fail(
        placeError({
          code: "validation_failed",
          message:
            "The observed local profile does not match the immutable launch selection.",
        }),
      )
    }
    const isolated = request.ranIn.isolation.kind === "isolated"
    const confinement =
      evidence.payload.options.confinement ??
      (isolated
        ? {
            kind: "darwin_profile" as const,
            allowedReadPaths: evidence.payload.allowedReadPaths,
            allowedWritePaths: evidence.payload.allowedWritePaths,
            network:
              profile.claims.network.direct === "denied"
                ? ("deny" as const)
                : ("allow" as const),
            allowedOutboundEndpoints:
              evidence.payload.allowedOutboundEndpoints ?? [],
            loopbackNetwork: evidence.payload.allowLoopbackNetwork
              ? ("allow" as const)
              : ("deny" as const),
            modelEndpointPort: evidence.payload.modelEndpointPort,
            localHttpPorts: evidence.payload.localHttpPorts,
            childProcesses:
              request.workspaceLease === null
                ? ("deny" as const)
                : ("allow" as const),
            allowedUnixSocketPaths: [],
          }
        : undefined)
    const plan = yield* input.runtimeExecutable.internalLaunchPlan(
      evidence.payload.mode,
      yield* decodeImageFingerprint(request.imageFingerprint).pipe(
        Effect.mapError(malformedEvidence),
      ),
      confinement
        ? { ...evidence.payload.options, confinement }
        : evidence.payload.options,
    )
    const sandboxProfile =
      plan.args[0] === "-p" && typeof plan.args[1] === "string"
        ? plan.args[1]
        : null
    const admittedArguments = yield* admittedRuntimeExecutableArguments(
      evidence.payload.mode,
      evidence.payload.options,
      plan.args,
    )
    const closedProfileRefused = placeError({
      code: "validation_failed",
      message:
        "The observed isolated process was not launched through the closed compiled kernel profile.",
    })
    const execServerExecutable =
      isolated && input.runtimeExecutable.identity.platform === "linux"
        ? yield* execServerExecutableOf(recovery.processId)
        : null
    if (isolated && input.runtimeExecutable.identity.platform === "linux")
      yield* observeLinuxSandboxLaunch({
        plan,
        admittedArguments,
        processId: evidence.processId,
        execServerProcessId: recovery.processId,
        execServerExecutable,
        birthIdentity,
      })
    if (
      isolated &&
      input.runtimeExecutable.identity.platform === "linux" &&
      !(yield* linuxSandboxClosed({
        plan,
        payload: evidence.payload,
        networkDenied: profile.claims.network.direct === "denied",
        execServerExecutable,
      }))
    )
      return yield* Effect.fail(closedProfileRefused)
    if (
      isolated &&
      input.runtimeExecutable.identity.platform !== "linux" &&
      (input.runtimeExecutable.identity.platform !== "darwin" ||
        sandboxProfile === null ||
        !sandboxProfile.includes("(deny default)") ||
        sandboxProfile.includes("(allow default)") ||
        (profile.claims.network.direct === "denied" &&
          sandboxProfile.includes("(allow network*)")) ||
        (profile.claims.network.direct !== "denied" &&
          !seatbeltReachesOnlyItsOwnUnixSockets(sandboxProfile)) ||
        (evidence.payload.allowLoopbackNetwork === true &&
          (!sandboxProfile.includes(
            '(allow network-inbound (local ip "localhost:*"))',
          ) ||
            !sandboxProfile.includes(
              '(allow network-outbound (remote ip "localhost:*"))',
            ))) ||
        (evidence.payload.allowLoopbackNetwork !== true &&
          sandboxProfile.includes('ip "localhost:*"')) ||
        !admittedOutboundEndpointsMatch(
          sandboxProfile,
          profile.claims.network.direct === "denied"
            ? (evidence.payload.allowedOutboundEndpoints ?? [])
            : [],
          profile.claims.network.direct === "denied"
            ? evidence.payload.modelEndpointPort
            : undefined,
          profile.claims.network.direct === "denied"
            ? (evidence.payload.localHttpPorts ?? [])
            : [],
        ) ||
        (profile.claims.network.direct === "denied" &&
          !admittedInboundRulesMatch({
            sandboxProfile,
            loopbackAtLarge: evidence.payload.allowLoopbackNetwork === true,
            localHttpPorts: evidence.payload.localHttpPorts ?? [],
          })))
    )
      return yield* Effect.fail(closedProfileRefused)
    if (isolated && input.runtimeExecutable.identity.platform === "darwin")
      yield* observeDarwinSandboxLaunch({
        launcher: plan.command,
        processId: evidence.processId,
        execServerProcessId: recovery.processId,
        birthIdentity,
        networkDenied: profile.claims.network.direct === "denied",
      })
    if (
      !isolated &&
      (profile.confinementClass !== "unconfined" ||
        profile.claims.filesystem !== "ambient" ||
        profile.claims.network.direct !== "ambient" ||
        profile.claims.process !== "ambient")
    ) {
      return yield* Effect.fail(
        placeError({
          code: "validation_failed",
          message:
            "Evidence from a person's own place overclaims physical confinement.",
        }),
      )
    }
    if (
      plan.environmentProjection.projectionClass !==
      request.place.projectionClass
    ) {
      return yield* Effect.fail(
        placeError({
          code: "validation_failed",
          message:
            "The observed process environment does not match the immutable closed projection.",
        }),
      )
    }
    return physicalReceiptFromEvidence({
      request,
      profile,
      validatorFingerprint: input.validatorFingerprint,
      evidenceFingerprint: fingerprint({
        processId: evidence.processId,
        birthIdentity,
        command: plan.command,
        args: admittedArguments,
        environmentProjectionDigest: plan.environmentProjection.digest,
        workspaceLeaseFingerprint:
          request.workspaceLease?.leaseFingerprint ?? null,
        recoveryHandle: recovery,
        preparation: evidence.preparation,
      }),
    })
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof PlaceError
        ? cause
        : placeError({
            code: "validation_failed",
            message: "Independent local physical validation failed.",
            cause,
          }),
    ),
  )
}

export function physicalReceiptFromEvidence(input: {
  readonly request: ExecutionCellLaunchRequest
  readonly profile: PlaceProfile
  readonly validatorFingerprint: `sha256:${string}`
  readonly evidenceFingerprint: `sha256:${string}`
}) {
  const { request, profile } = input
  const assurance = executionReceiptAssuranceFacts({
    request,
    profile,
    validatorFingerprint: input.validatorFingerprint,
  })
  const receipt: PhysicalExecutionReceipt = {
    schemaVersion: PHYSICAL_EXECUTION_RECEIPT_SCHEMA_VERSION,
    receiptId: `physical-receipt:${request.launchId}`,
    launchId: request.launchId,
    cellId: request.cellId,
    provider: request.provider,
    confinementClass: profile.confinementClass,
    profileId: profile.profileId,
    profileFingerprint: profile.profileFingerprint,
    ...assurance,
    validatorEvidence: {
      ...assurance.validatorEvidence,
      evidenceFingerprint: input.evidenceFingerprint,
    },
    claims: executionLaunchReceiptClaims({ request, profile }),
    custody: "validator_constructed",
    imageFingerprint: request.imageFingerprint,
    authorityFingerprint: request.authorityFingerprint,
    workspaceLeaseFingerprint: request.workspaceLease?.leaseFingerprint ?? null,
    admissionNonceFingerprint: fingerprint(request.admission.nonce),
    validatorFingerprint: input.validatorFingerprint,
    validatedAt: new Date().toISOString(),
  }
  return receipt
}
