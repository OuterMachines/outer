import { ComposerProtocol } from "../composer/protocol.js"
import { EvidenceSearchProtocol } from "../evidence-search/protocol.js"
import { PlaceProtocol } from "#services/place/protocol"
import { ExecutionSurfaceProtocol } from "../execution-surface/protocol.js"
import { ModelProviderProtocol } from "../model/protocol.js"
import { ModelGraphProviderProtocol } from "../model-graph/protocol.js"
import { ProcessorProtocol } from "../processor/protocol.js"
import {
  type AnyProtocolModule,
  decodeProtocolId,
  decodeProtocolRegistryKey,
  type ProtocolId,
  type ProtocolRegistryKey,
  protocolRegistryKeyForRange,
  protocolVersionCompare,
  protocolVersionSatisfiesRange,
} from "../protocol/index.js"
import { CredentialProviderRegistryProtocol } from "../provider-auth/protocol.js"
import { ProviderStorageProtocol } from "../provider-storage/protocol.js"

import { FolderKindProviderProtocol } from "../folder-kind/protocol.js"
import { WorkspaceProviderProtocol } from "../sandbox/workspace-protocol.js"
import { SchedulerProviderProtocol } from "../scheduler/protocol.js"
import { SecretStoreProtocol } from "../secret-store/protocol.js"
import { TelemetrySinkProtocol } from "../telemetry-sink/protocol.js"
import { ToolProtocol } from "../tool/protocol.js"
import { ToolUiRendererProtocol } from "../tool-ui/protocol.js"
import { TranscriptionProtocol } from "../transcription/protocol.js"
import { ImageProtocol } from "#services/image/protocol"
import { ClassifierProtocol } from "#services/classifier/protocol"
import { PasswordSourceProtocol } from "../password-source/protocol.js"
import { TriggerProtocol } from "../trigger/protocol.js"
import { WorkspaceStrategyProviderProtocol } from "../workspace/protocol.js"

export {
  ProcessorProtocol,
  ComposerProtocol,
  CredentialProviderRegistryProtocol,
  PlaceProtocol,
  ExecutionSurfaceProtocol,
  EvidenceSearchProtocol,
  ModelGraphProviderProtocol,
  ModelProviderProtocol,
  ProviderStorageProtocol,
  FolderKindProviderProtocol,
  SchedulerProviderProtocol,
  SecretStoreProtocol,
  TelemetrySinkProtocol,
  ToolProtocol,
  ToolUiRendererProtocol,
  TranscriptionProtocol,
  ImageProtocol,
  ClassifierProtocol,
  PasswordSourceProtocol,
  TriggerProtocol,
  WorkspaceStrategyProviderProtocol,
  WorkspaceProviderProtocol,
}

/**
 * The protocol registry (S101): every capability protocol the platform
 * defines, keyed by `canonical-id@major` (S105). Placement decided in-ticket
 * per the default posture — protocol modules grow beside their service interfaces in
 * `@outer/services`,
 * aggregated here.
 *
 */
export const allProtocols: ReadonlyArray<AnyProtocolModule> = Object.freeze([
  ProcessorProtocol,
  ComposerProtocol,
  CredentialProviderRegistryProtocol,
  PlaceProtocol,
  ExecutionSurfaceProtocol,
  EvidenceSearchProtocol,
  ModelGraphProviderProtocol,
  ModelProviderProtocol,
  ProviderStorageProtocol,
  FolderKindProviderProtocol,
  SchedulerProviderProtocol,
  SecretStoreProtocol,

  TelemetrySinkProtocol,
  ToolProtocol,
  ToolUiRendererProtocol,
  TranscriptionProtocol,
  ImageProtocol,
  ClassifierProtocol,
  PasswordSourceProtocol,
  TriggerProtocol,
  WorkspaceStrategyProviderProtocol,
  WorkspaceProviderProtocol,
])

function latestFirst(
  protocols: readonly AnyProtocolModule[],
): readonly AnyProtocolModule[] {
  return [...protocols].sort((left, right) =>
    protocolVersionCompare(right.version, left.version),
  )
}

function registryByKey(protocols: readonly AnyProtocolModule[]) {
  const entries = new Map<ProtocolRegistryKey, AnyProtocolModule>()
  for (const protocol of protocols) {
    const existing = entries.get(protocol.registryKey)
    if (existing) {
      throw new Error(
        `Protocol registry key "${protocol.registryKey}" is already occupied by ${existing.id}@${existing.version}.`,
      )
    }
    entries.set(protocol.registryKey, protocol)
  }
  return entries
}

function registryById(protocols: readonly AnyProtocolModule[]) {
  const entries = new Map<ProtocolId, readonly AnyProtocolModule[]>()
  for (const protocol of protocols) {
    entries.set(
      protocol.id,
      latestFirst([...(entries.get(protocol.id) ?? []), protocol]),
    )
  }
  return entries
}

export type ProtocolRegistryIndex = {
  readonly registry: ReadonlyMap<ProtocolRegistryKey, AnyProtocolModule>
  readonly byId: ReadonlyMap<ProtocolId, readonly AnyProtocolModule[]>
  readonly findProtocol: (id: string) => AnyProtocolModule | undefined
  readonly findProtocolByKey: (key: string) => AnyProtocolModule | undefined
  readonly resolveProtocol: (input: {
    readonly id: string
    readonly range?: string
  }) => AnyProtocolModule | undefined
}

export function createProtocolRegistry(
  protocols: readonly AnyProtocolModule[],
): ProtocolRegistryIndex {
  const registry: ReadonlyMap<ProtocolRegistryKey, AnyProtocolModule> =
    registryByKey(protocols)
  const byId: ReadonlyMap<ProtocolId, readonly AnyProtocolModule[]> =
    registryById(protocols)

  const findProtocol = (id: string): AnyProtocolModule | undefined => {
    try {
      const protocolId = decodeProtocolId(id)
      return byId.get(protocolId)?.[0]
    } catch {
      return undefined
    }
  }

  const findProtocolByKey = (key: string): AnyProtocolModule | undefined => {
    try {
      return registry.get(decodeProtocolRegistryKey(key))
    } catch {
      return undefined
    }
  }

  const resolveProtocol = (input: {
    readonly id: string
    readonly range?: string
  }): AnyProtocolModule | undefined => {
    try {
      const id = decodeProtocolId(input.id)
      if (!input.range) return findProtocol(id)
      const registryKey = protocolRegistryKeyForRange({
        id,
        range: input.range,
      })
      const protocol = registry.get(registryKey)
      if (
        protocol &&
        protocolVersionSatisfiesRange({
          version: protocol.version,
          range: input.range,
        })
      ) {
        return protocol
      }
      return undefined
    } catch {
      return undefined
    }
  }

  return Object.freeze({
    registry,
    byId,
    findProtocol,
    findProtocolByKey,
    resolveProtocol,
  })
}

const defaultProtocolRegistry = createProtocolRegistry(allProtocols)

export const protocolRegistry = defaultProtocolRegistry.registry

export const protocolRegistryById = defaultProtocolRegistry.byId

export const findProtocol = defaultProtocolRegistry.findProtocol

export const findProtocolByKey = defaultProtocolRegistry.findProtocolByKey

export const resolveProtocol = defaultProtocolRegistry.resolveProtocol
