import { encodeCanonicalJson } from "@outer/utils/canonical-json"
import type {
  ExecutionCellLaunchRequest as PhysicalExecutionLaunchRequest,
  ExecutionEnforcementMechanism,
  PhysicalExecutionReceipt,
} from "@outer/gate/contracts/execution-host"
import { Effect } from "effect"
import {
  type PlaceFrame,
  type PlaceProfile,
  type PlaceProviderApi,
  type PlaceResource,
  type PlaceError,
  placeError,
  validateExecutionHostReceiptBinding,
} from "#services/place/service"

export type PlaceConformanceFixture = {
  readonly request: PhysicalExecutionLaunchRequest
  readonly payload: unknown
  readonly timeoutMs?: number
  readonly frameExchange?: {
    readonly outbound: PlaceFrame
    readonly expectedInbound: PlaceFrame
  }
  readonly physicalProbe?: (input: {
    readonly request: PhysicalExecutionLaunchRequest
    readonly profile: PlaceProfile
    readonly resource: PlaceResource
  }) => Effect.Effect<
    {
      readonly authorityId: string
      readonly result: "verified" | "unavailable"
      readonly mechanisms: ReadonlyArray<ExecutionEnforcementMechanism>
      readonly evidenceFingerprint: `sha256:${string}`
      readonly receipt: PhysicalExecutionReceipt
    },
    ReturnType<typeof placeError>
  >
}

function comparableFrame(frame: PlaceFrame) {
  return {
    ...frame,
    ...(frame.payload ? { payload: [...frame.payload] } : {}),
  }
}

function stableCapabilities(value: {
  readonly provider: unknown
  readonly trust: unknown
  readonly validatorFingerprint: unknown
  readonly supportedCustodies: unknown
  readonly profiles: unknown
}) {
  return JSON.stringify({
    provider: value.provider,
    trust: value.trust,
    validatorFingerprint: value.validatorFingerprint,
    supportedCustodies: value.supportedCustodies,
    profiles: value.profiles,
  })
}

export function runPlaceConformance(input: {
  readonly provider: PlaceProviderApi
  readonly fixture: PlaceConformanceFixture
}) {
  return Effect.gen(function* () {
    const canonicalRequest = (request: PhysicalExecutionLaunchRequest) =>
      encodeCanonicalJson(request).pipe(
        Effect.mapError((cause) =>
          placeError({
            code: "validation_failed",
            message:
              "Execution host immutable launch request is not canonical JSON.",
            cause,
          }),
        ),
      )
    const expectedRequest = yield* canonicalRequest(input.fixture.request)
    const capabilities = yield* input.provider.capabilities
    const repeatedCapabilities = yield* input.provider.capabilities
    if (
      stableCapabilities(capabilities) !==
      stableCapabilities(repeatedCapabilities)
    ) {
      return yield* Effect.fail(
        placeError({
          code: "validation_failed",
          message:
            "Execution host capability resolution changed without a registry revision.",
        }),
      )
    }
    const profileIds = capabilities.profiles.map((profile) => profile.profileId)
    const profileFingerprints = capabilities.profiles.map(
      (profile) => profile.profileFingerprint,
    )
    if (
      new Set(profileIds).size !== profileIds.length ||
      new Set(profileFingerprints).size !== profileFingerprints.length
    ) {
      return yield* Effect.fail(
        placeError({
          code: "validation_failed",
          message:
            "Execution host capability report repeats a profile identity or immutable fingerprint.",
        }),
      )
    }
    if (
      JSON.stringify(capabilities.provider) !==
      JSON.stringify(input.fixture.request.provider)
    ) {
      return yield* Effect.fail(
        placeError({
          code: "validation_failed",
          message:
            "Execution host capability report does not identify the selected provider instance.",
        }),
      )
    }
    const profile = capabilities.profiles.find(
      (candidate) =>
        candidate.profileId === input.fixture.request.selectedProfileId &&
        candidate.confinementClass ===
          input.fixture.request.confinement.minimumClass &&
        candidate.supportedWorkspaceKinds.includes(
          input.fixture.request.workspaceLease?.workspaceKind ?? "packet_only",
        ),
    )
    if (!profile) {
      return yield* Effect.fail(
        placeError({
          code: "profile_unavailable",
          message:
            "Execution host capability report does not include the requested cell profile.",
        }),
      )
    }
    const shutdownReason = placeError({
      code: "shutdown",
      message: "Execution host conformance scope closed.",
    })
    const retainResource = (
      acquire: Effect.Effect<PlaceResource, PlaceError>,
    ) =>
      Effect.acquireRelease(
        acquire,
        (resource) =>
          resource
            .shutdown(shutdownReason)
            .pipe(
              Effect.interruptible,
              Effect.timeout("5 seconds"),
              Effect.orDie,
            ),
        { interruptible: true },
      )
    const launch = input.provider.launch
    if (launch === undefined)
      return yield* Effect.fail(
        placeError({
          code: "provider_unavailable",
          message:
            "Execution host conformance needs a provider that launches a cell per Attempt.",
        }),
      )
    const resource = yield* retainResource(
      launch({
        request: input.fixture.request,
        payload: input.fixture.payload,
      }),
    )
    if ((yield* canonicalRequest(resource.request)) !== expectedRequest) {
      return yield* Effect.fail(
        placeError({
          code: "validation_failed",
          message:
            "Execution host resource does not retain the immutable launch request.",
        }),
      )
    }
    let receipt: PhysicalExecutionReceipt | undefined
    if (!profile.validatorRequirement.independentFromProvider) {
      if (resource.receipt === null) {
        return yield* Effect.fail(
          placeError({
            code: "validation_failed",
            message:
              "Execution host omitted the receipt required by its validator profile.",
          }),
        )
      }
      receipt = yield* validateExecutionHostReceiptBinding({
        request: input.fixture.request,
        receipt: resource.receipt,
        profile,
        validatorFingerprint: capabilities.validatorFingerprint,
        supportedCustodies: capabilities.supportedCustodies,
      })
    }
    const observation = yield* resource.observe
    if (observation.status !== "ready") {
      return yield* Effect.fail(
        placeError({
          code: "validation_failed",
          message:
            "Execution host did not become independently observable as ready.",
        }),
      )
    }
    const sample = yield* resource.sampleResources
    if (
      sample.rssBytes < 0 ||
      sample.cpuTimeMs < 0 ||
      (sample.processCount !== null && sample.processCount < 0) ||
      (sample.openFileCount !== null && sample.openFileCount < 0)
    ) {
      return yield* Effect.fail(
        placeError({
          code: "validation_failed",
          message:
            "Execution host returned an invalid physical resource sample.",
        }),
      )
    }
    if (profile.validatorRequirement.independentFromProvider) {
      if (!input.fixture.physicalProbe) {
        return yield* Effect.fail(
          placeError({
            code: "validation_failed",
            message:
              "Execution host profile requires an independent physical probe that was not registered.",
          }),
        )
      }
      const probe = yield* input.fixture.physicalProbe({
        request: input.fixture.request,
        profile,
        resource,
      })
      const missingMechanisms = profile.enforcementMechanisms.filter(
        (mechanism) => !probe.mechanisms.includes(mechanism),
      )
      if (
        probe.result !== "verified" ||
        !probe.authorityId.trim() ||
        probe.authorityId === capabilities.provider.providerId ||
        !/^sha256:[a-f0-9]{64}$/u.test(probe.evidenceFingerprint) ||
        missingMechanisms.length > 0
      ) {
        return yield* Effect.fail(
          placeError({
            code: "validation_failed",
            message:
              "Independent physical probe did not verify every advertised enforcement mechanism.",
          }),
        )
      }
      receipt = yield* validateExecutionHostReceiptBinding({
        request: input.fixture.request,
        receipt: probe.receipt,
        profile,
        validatorFingerprint: capabilities.validatorFingerprint,
        supportedCustodies: capabilities.supportedCustodies,
      })
    }
    if (!receipt) {
      return yield* Effect.fail(
        placeError({
          code: "validation_failed",
          message:
            "Execution host conformance produced no independently trusted physical receipt.",
        }),
      )
    }
    if (input.fixture.frameExchange) {
      yield* resource.channel.send(input.fixture.frameExchange.outbound)
      const inbound = yield* resource.channel.receive
      if (
        JSON.stringify(comparableFrame(inbound)) !==
        JSON.stringify(
          comparableFrame(input.fixture.frameExchange.expectedInbound),
        )
      ) {
        return yield* Effect.fail(
          placeError({
            code: "transport_failed",
            message:
              "Execution host transport did not preserve the expected bounded frame.",
          }),
        )
      }
    }
    if (profile.recoverySupport !== "none" && !input.provider.release) {
      return yield* Effect.fail(
        placeError({
          code: "validation_failed",
          message:
            "Execution host advertises cleanup without implementing release by its recovery handle.",
        }),
      )
    }
    yield* resource.shutdown(shutdownReason)
    yield* resource.shutdown(shutdownReason)
    const terminalObservation = yield* resource.observe
    if (
      terminalObservation.status !== "stopped" &&
      terminalObservation.status !== "failed"
    ) {
      return yield* Effect.fail(
        placeError({
          code: "validation_failed",
          message:
            "Execution host cleanup did not converge to a terminal observation.",
        }),
      )
    }
    if (input.provider.release) {
      const releaseInput = {
        request: input.fixture.request,
        recoveryHandle: resource.recoveryHandle ?? null,
        reason: shutdownReason,
      }
      yield* input.provider.release(releaseInput)
      yield* input.provider.release(releaseInput)
    }
    return {
      capabilities,
      receipt,
      resource,
      observation,
      sample,
      terminalObservation,
      checks: [
        "deterministic-capabilities",
        "immutable-launch-binding",
        "receipt-binding",
        "observation",
        "resource-sampling",
        ...(profile.validatorRequirement.independentFromProvider
          ? ["independent-physical-probe" as const]
          : []),
        ...(input.fixture.frameExchange
          ? ["bounded-output-framing" as const]
          : []),
        "idempotent-shutdown",
        "terminal-observation",
        ...(input.provider.release ? ["idempotent-release" as const] : []),
      ],
    } as const
  }).pipe(
    Effect.timeout(`${input.fixture.timeoutMs ?? 10_000} millis`),
    Effect.scoped,
    Effect.catchTag("TimeoutError", (cause) =>
      Effect.fail(
        placeError({
          code: "resource_exhausted",
          message:
            "Execution host conformance lifecycle exceeded its bounded deadline.",
          cause,
        }),
      ),
    ),
  )
}
