import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Layer } from "effect"
import {
  OuterWorkspaceRepository,
  outerWorkspaceRepositoryLayer,
} from "./repository.js"
import { outerWorkspaceAuthorityServiceLayer } from "./workspace-authority-service.js"
import { outerWorkspaceReflectionServiceLayer } from "./workspace-reflection-service.js"
import * as NodeCrypto from "@outer/utils/node-crypto"

export {
  OuterWorkspaceRepository,
  outerWorkspaceAuthorityServiceLayer,
  outerWorkspaceReflectionServiceLayer,
  outerWorkspaceRepositoryLayer,
}

const platformLayer = Layer.mergeAll(
  NodeCrypto.layer,
  BunFileSystem.layer,
  BunPath.layer,
)

const workspaceAuthorityServiceLayer = outerWorkspaceAuthorityServiceLayer.pipe(
  Layer.provide(platformLayer),
)

const workspaceReflectionDependencyLayer = Layer.mergeAll(
  workspaceAuthorityServiceLayer,
  platformLayer,
)

const workspaceReflectionServiceLayer =
  outerWorkspaceReflectionServiceLayer.pipe(
    Layer.provide(workspaceReflectionDependencyLayer),
  )

export const outerWorkspaceServiceImplementationsLayer = Layer.mergeAll(
  workspaceAuthorityServiceLayer,
  workspaceReflectionServiceLayer,
)

export const outerWorkspaceServicesLayer =
  outerWorkspaceServiceImplementationsLayer.pipe(
    Layer.provideMerge(outerWorkspaceRepositoryLayer),
  )
