import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import type {
  WorkspaceAccessGrant,
  WorkspaceAccessGrantCreateInput,
  WorkspaceDeniedAccessExplanation,
  WorkspaceEffectiveState,
  WorkspaceGrantListInput,
  WorkspaceGrantRevokeInput,
  WorkspaceReflection,
  WorkspaceReflectionInput,
  WorkspaceResolveInput,
  WorkspaceServiceError,
} from "@outer/gate/contracts/workspace"
import type { Effect } from "effect"
import * as EffectContext from "effect/Context"

export interface WorkspaceAuthorityServiceApi {
  readonly grantAccessRoot: (
    input: WorkspaceAccessGrantCreateInput,
  ) => Effect.Effect<WorkspaceAccessGrant, WorkspaceServiceError>
  readonly revokeGrant: (
    input: WorkspaceGrantRevokeInput,
  ) => Effect.Effect<WorkspaceAccessGrant | null, WorkspaceServiceError>
  readonly listGrants: (
    input: WorkspaceGrantListInput,
  ) => Effect.Effect<readonly WorkspaceAccessGrant[], WorkspaceServiceError>
  readonly resolveEffectiveWorkspace: (
    input: WorkspaceResolveInput,
  ) => Effect.Effect<WorkspaceEffectiveState, WorkspaceServiceError>
  readonly assertAccess: (input: {
    readonly personId: string
    readonly spaceId: string
    readonly siteRef?: ComputerIdentityRef | null
    readonly threadId?: string | null
    readonly runId?: string | null
    readonly requestedPath: string
    readonly requiredAccessMode?: "read" | "readwrite"
  }) => Effect.Effect<WorkspaceEffectiveState, WorkspaceServiceError>
}

export interface WorkspaceReflectionServiceApi {
  readonly describeSpace: (
    input: WorkspaceReflectionInput,
  ) => Effect.Effect<WorkspaceReflection, WorkspaceServiceError>
  readonly describeSession: (
    input: WorkspaceReflectionInput,
  ) => Effect.Effect<WorkspaceReflection, WorkspaceServiceError>
  readonly describeRun: (
    input: WorkspaceReflectionInput,
  ) => Effect.Effect<WorkspaceReflection, WorkspaceServiceError>
  readonly explainDeniedAccess: (input: {
    readonly personId: string
    readonly spaceId: string
    readonly siteRef?: ComputerIdentityRef | null
    readonly threadId?: string | null
    readonly runId?: string | null
    readonly requestedPath: string
  }) => Effect.Effect<WorkspaceDeniedAccessExplanation, WorkspaceServiceError>
}

export class WorkspaceAuthorityService extends EffectContext.Service<
  WorkspaceAuthorityService,
  WorkspaceAuthorityServiceApi
>()("@outer/WorkspaceAuthorityService") {}

export class WorkspaceReflectionService extends EffectContext.Service<
  WorkspaceReflectionService,
  WorkspaceReflectionServiceApi
>()("@outer/WorkspaceReflectionService") {}
