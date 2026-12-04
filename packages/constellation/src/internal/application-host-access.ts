import { Effect, Option, Predicate, Scope } from "effect"

import type {
  ConstellationApplication,
  ConstellationDiagnosticCorrelation,
  ConstellationHost,
  SurfaceAdmissionRejected,
  SurfaceRouteAdmission,
} from "#contracts/application"
import { ConstellationHostTypeId } from "#contracts/application"
import type { SurfaceResidence } from "#contracts/surface"
import type { AdmittedSurfaceInstance } from "#contracts/surface-admission"
import type { ApplicationActionAccess } from "#internal/application-action-access"
import type { ApplicationProductReadFamilyAccess } from "#internal/application-product-read-family-access"
import type { ApplicationResourceAccess } from "#internal/application-resource-access"
import type { RuntimeIdentity } from "#internal/runtime-identity"
import type { AdmittedSurfaceInstanceInspection } from "#internal/surface-admission"

export interface ApplicationProvisionalSurfaceBinding {
  readonly instance: AdmittedSurfaceInstance
  readonly inspection: AdmittedSurfaceInstanceInspection
  readonly actionAccess: ApplicationActionAccess
  readonly productReadFamilyAccess: ApplicationProductReadFamilyAccess
  readonly resourceAccess: ApplicationResourceAccess
}

export interface ApplicationSurfaceBindingAdmission<Binding> {
  readonly instance: AdmittedSurfaceInstance
  readonly acquisition: Option.Option<Binding>
}

export interface ApplicationHostBindingPort {
  readonly admit: <Binding, BindingError, BindingRequirements>(
    route: SurfaceRouteAdmission,
    previous: AdmittedSurfaceInstance | undefined,
    acquire: (
      provisional: ApplicationProvisionalSurfaceBinding,
    ) => Effect.Effect<
      Binding,
      BindingError,
      Scope.Scope | BindingRequirements
    >,
  ) => Effect.Effect<
    ApplicationSurfaceBindingAdmission<Binding>,
    SurfaceAdmissionRejected | BindingError,
    BindingRequirements
  >
  readonly release: (
    instance: AdmittedSurfaceInstance,
  ) => Effect.Effect<SurfaceResidence>
  readonly awaitReleased: (
    instance: AdmittedSurfaceInstance,
  ) => Effect.Effect<SurfaceResidence>
}

interface ConstellationHostImplementationOptions<PartitionError, Requirements> {
  readonly application: ConstellationApplication
  readonly diagnosticCorrelation: ConstellationDiagnosticCorrelation
  readonly replacePartition: ConstellationHost<
    PartitionError,
    Requirements
  >["replacePartition"]
  readonly releasePartition: ConstellationHost<
    PartitionError,
    Requirements
  >["releasePartition"]
  readonly admitSurface: ConstellationHost<
    PartitionError,
    Requirements
  >["admitSurface"]
  readonly releaseSurface: ConstellationHost<
    PartitionError,
    Requirements
  >["releaseSurface"]
  readonly bindingPort: ApplicationHostBindingPort
}

const ConstellationHostMint = Object.freeze({})
const bindingPorts = new WeakMap<object, ApplicationHostBindingPort>()

class ConstellationHostImplementation<
  PartitionError,
  Requirements,
> implements ConstellationHost<PartitionError, Requirements> {
  readonly [ConstellationHostTypeId]: typeof ConstellationHostTypeId =
    ConstellationHostTypeId
  readonly application: ConstellationApplication
  readonly diagnosticCorrelation: ConstellationDiagnosticCorrelation
  readonly replacePartition: ConstellationHost<
    PartitionError,
    Requirements
  >["replacePartition"]
  readonly releasePartition: ConstellationHost<
    PartitionError,
    Requirements
  >["releasePartition"]
  readonly admitSurface: ConstellationHost<
    PartitionError,
    Requirements
  >["admitSurface"]
  readonly releaseSurface: ConstellationHost<
    PartitionError,
    Requirements
  >["releaseSurface"]

  constructor(
    mint: typeof ConstellationHostMint,
    options: ConstellationHostImplementationOptions<
      PartitionError,
      Requirements
    >,
  ) {
    if (mint !== ConstellationHostMint) {
      throw new TypeError(
        "Constellation Hosts can only be minted by the Host factory.",
      )
    }
    this.application = options.application
    this.diagnosticCorrelation = options.diagnosticCorrelation
    this.replacePartition = options.replacePartition
    this.releasePartition = options.releasePartition
    this.admitSurface = options.admitSurface
    this.releaseSurface = options.releaseSurface
    bindingPorts.set(this, options.bindingPort)
  }
}

export const makeConstellationHostImplementation = <
  PartitionError,
  Requirements,
>(
  options: ConstellationHostImplementationOptions<PartitionError, Requirements>,
): ConstellationHost<PartitionError, Requirements> =>
  new ConstellationHostImplementation(ConstellationHostMint, options)

export const inspectApplicationHostBindingPort = (
  candidate: RuntimeIdentity,
): Option.Option<ApplicationHostBindingPort> =>
  Predicate.isObject(candidate)
    ? Option.fromNullishOr(bindingPorts.get(candidate))
    : Option.none()
