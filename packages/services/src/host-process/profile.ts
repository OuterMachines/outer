import { hostProcessFingerprint } from "#services/host-process/process-identity"
import type { PlaceProfile } from "#services/place/service"
import type { PlaceDeclaration, PlaceTarget } from "@outer/gate/contracts/place"
import {
  EXECUTION_DIRECT_NETWORK_DEVICE,
  type ExecutionConfinementClaims,
  type ExecutionConfinementClass,
  type ExecutionEnforcementMechanism,
  type ExecutionEnvironmentProjectionClass,
} from "@outer/gate/contracts/execution-host"
import { Effect } from "effect"

export type HostProcessProfileInput = {
  readonly providerId: string
  readonly profileKey: string
  readonly place: PlaceDeclaration | null
  readonly variant: string
  readonly confinementClass: ExecutionConfinementClass
  readonly claims: ExecutionConfinementClaims
  readonly enforcementMechanism: ExecutionEnforcementMechanism
  readonly egress: "enforced" | "cooperative"
  readonly projection: ExecutionEnvironmentProjectionClass
  readonly devices?: ReadonlyArray<string>
}

const guestOperatingSystems = new Map([["darwin", "macos"]])
const guestArchitectures = new Map([
  ["arm64", "aarch64"],
  ["x64", "x86_64"],
])

export function hostPlaceTarget(): PlaceTarget {
  const arm = process.arch === "arm64"
  if (process.platform === "darwin") return arm ? "darwin-arm64" : "darwin-x64"
  return arm ? "linux-arm64-glibc" : "linux-x64-glibc"
}

export function hostProcessProfile(input: HostProcessProfileInput) {
  const assurance = {
    enforcementMechanisms: [input.enforcementMechanism],
    brokerSupport: {
      credential: "host_substitution" as const,
      egress: input.egress,
      hostControl: "declarative" as const,
    },
    environmentProjectionClasses: [input.projection],
    recoverySupport: "cleanup_only" as const,
    validatorRequirement: {
      kind: "kernel_local" as const,
      independentFromProvider: true as const,
    },
  }
  const placeCapabilities = {
    guestOperatingSystem:
      guestOperatingSystems.get(process.platform) ?? process.platform,
    guestArchitecture: guestArchitectures.get(process.arch) ?? process.arch,
    brokers: [
      "credential:host_substitution",
      `egress:${input.egress}`,
      "host_control:declarative",
    ],
    tools: [],
    devices: [...(input.devices ?? [])],
  }
  const supportedWorkspaceIsolationOwners = [
    "folder_owned",
    "place_owned",
  ] as const
  return hostProcessFingerprint({
    variant: input.variant,
    place: input.place,
    claims: input.claims,
    assurance,
    supportedWorkspaceIsolationOwners,
    placeCapabilities,
  }).pipe(
    Effect.map((profileFingerprint): PlaceProfile => {
      const profile: PlaceProfile = {
        profileId: `${input.providerId}:${input.profileKey}:${input.variant}`,
        profileFingerprint,
        confinementClass: input.confinementClass,
        claims: input.claims,
        ...assurance,
        placeCapabilities,
        supportedWorkspaceKinds: [
          "packet_only",
          "real_files",
          "virtual_snapshot",
        ],
        supportedWorkspaceIsolationOwners,
      }
      return input.place === null ? profile : { ...profile, place: input.place }
    }),
  )
}

export function hostProcessSandboxProfile(input: {
  readonly providerId: string
  readonly profileKey: string
  readonly place: PlaceDeclaration | null
  readonly networkDenied: boolean
}) {
  return hostProcessProfile({
    ...input,
    variant: input.networkDenied
      ? "sandbox-network-denied"
      : "sandbox-network-allowed",
    confinementClass: "kernel_confined",
    claims: {
      filesystem: "profile_enforced",
      network: {
        direct: input.networkDenied ? "denied" : "ambient",
        hostCalls: "brokered",
      },
      process: "profile_enforced",
      resources: "observed",
      transport: "local_authenticated",
    },
    enforcementMechanism:
      process.platform === "linux" ? "linux_namespace" : "darwin_seatbelt",
    egress: input.networkDenied ? "enforced" : "cooperative",
    projection: "isolated_cell",
    devices: input.networkDenied ? [] : [EXECUTION_DIRECT_NETWORK_DEVICE],
  })
}
