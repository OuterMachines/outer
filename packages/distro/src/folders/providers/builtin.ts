import { gitAdapter } from "@outermachines/holo/adapters/git"
import { jujutsuAdapter } from "@outermachines/holo/adapters/jujutsu"
import type { GatewayJsonValue } from "@outer/gate/contracts/common"
import type { FolderKindMetadata } from "@outer/gate/contracts/folder-kind-provider"
import {
  type FolderKindProviderFailure,
  FolderKindProviderProtocol,
  type RuntimeFolderKindProviderServiceApi,
} from "@outer/services/folder-kind"
import type {
  ProtocolBoundaryValue,
  ProtocolProviderRuntimePackEntrypoint,
  ProtocolProviderRuntimePackHostControl,
} from "@outer/services/protocol"
import { RunnerHostRuntimePackResultSchemaByOperation } from "@outer/services/sandbox"
import type { RuntimePackPluginCellBrokerApi } from "#outer/runtime-packs/plugin-cell-broker"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Predicate, Schema } from "effect"
import {
  checkGitMergeOptions,
  createGitFolderProvider,
  GitFolderKindMetadata,
  validateGitFolderDescriptor,
} from "#outer/folders/providers/git-folder-provider"
import {
  checkJujutsuMergeOptions,
  createJujutsuFolderProvider,
  JujutsuFolderKindMetadata,
  validateJujutsuFolderDescriptor,
} from "#outer/folders/providers/jujutsu-folder-provider"

export type FolderKindOperationName =
  keyof typeof FolderKindProviderProtocol.operations

export type FolderKindOperationRequest<Op extends FolderKindOperationName> =
  Schema.Schema.Type<
    (typeof FolderKindProviderProtocol.operations)[Op]["request"]
  >

export type FolderKindOperationResponse<Op extends FolderKindOperationName> =
  Schema.Schema.Type<
    (typeof FolderKindProviderProtocol.operations)[Op]["response"]
  >

type FolderKindProviderOperations = {
  readonly [K in FolderKindOperationName]?: (
    input: FolderKindOperationRequest<K>,
  ) => Effect.Effect<FolderKindOperationResponse<K>, FolderKindProviderFailure>
}

type BuiltinFolderKindSpec = {
  readonly metadata: FolderKindMetadata
  readonly optionWords: ReadonlyMap<string, string>
  readonly checkMergeOptions: (options: GatewayJsonValue | undefined) => {
    readonly takes: boolean
    readonly message: string
  }
  readonly validateDescriptor: (descriptor: GatewayJsonValue) => Effect.Effect<
    {
      readonly normalizedDescriptor: GatewayJsonValue
      readonly providerRefFormatVersion: string
      readonly boundaryRequirementFloor: null
    },
    FolderKindProviderFailure
  >
  readonly create: (context: {
    readonly runtimePacks: Readonly<
      Record<string, ProtocolProviderRuntimePackEntrypoint>
    >
    readonly hostControl: {
      readonly runtimePack: ProtocolProviderRuntimePackHostControl
    }
    readonly config?: ProtocolBoundaryValue
    readonly userSettings?: ProtocolBoundaryValue
  }) => Effect.Effect<RuntimeFolderKindProviderServiceApi>
}

function optionWordsForAdapter(words: {
  readonly line: string
  readonly message: string
}): ReadonlyMap<string, string> {
  const map = new Map<string, string>()
  if (words.line !== "branch") map.set("branch", words.line)
  if (words.message !== "message") map.set("message", words.message)
  return map
}

const GIT_BUILTIN_SPEC: BuiltinFolderKindSpec = {
  metadata: GitFolderKindMetadata,
  optionWords: optionWordsForAdapter(gitAdapter.words),
  checkMergeOptions: checkGitMergeOptions,
  validateDescriptor: validateGitFolderDescriptor,
  create: createGitFolderProvider,
}

const JUJUTSU_BUILTIN_SPEC: BuiltinFolderKindSpec = {
  metadata: JujutsuFolderKindMetadata,
  optionWords: optionWordsForAdapter({
    line: jujutsuAdapter.words.line,
    message: "description",
  }),
  checkMergeOptions: checkJujutsuMergeOptions,
  validateDescriptor: validateJujutsuFolderDescriptor,
  create: createJujutsuFolderProvider,
}

export function builtinFolderKindForPlugin(
  pluginId: string,
): BuiltinFolderKindSpec | null {
  switch (pluginId) {
    case "git":
      return GIT_BUILTIN_SPEC
    case "jujutsu":
      return JUJUTSU_BUILTIN_SPEC
    default:
      return null
  }
}

export function builtinFolderKindById(
  kindId: string,
): BuiltinFolderKindSpec | null {
  switch (kindId) {
    case GitFolderKindMetadata.kindId:
      return GIT_BUILTIN_SPEC
    case JujutsuFolderKindMetadata.kindId:
      return JUJUTSU_BUILTIN_SPEC
    default:
      return null
  }
}

export function builtinOptionWords(
  kindId: string,
): ReadonlyMap<string, string> | null {
  return builtinFolderKindById(kindId)?.optionWords ?? null
}

function unsupportedOperationFailure(
  kindId: string,
  operation: string,
): FolderKindProviderFailure {
  return {
    _tag: "FolderKindProviderFailure",
    code: "action_unsupported",
    message: `Folder kind ${kindId} does not support ${operation}.`,
    retryable: false,
  }
}

type PureOperationHandlers = {
  readonly [K in FolderKindOperationName]?: (
    spec: BuiltinFolderKindSpec,
    payload: FolderKindOperationRequest<K>,
  ) => Effect.Effect<FolderKindOperationResponse<K>, FolderKindProviderFailure>
}

const PURE_OPERATION_HANDLERS: PureOperationHandlers = {
  checkMergeOptions: (spec, payload) =>
    Effect.succeed(spec.checkMergeOptions(payload.options)),
  validateDescriptor: (spec, payload) =>
    spec.validateDescriptor(payload.descriptor),
}

export function callBuiltinPureOperation<
  Op extends FolderKindOperationName,
>(input: {
  readonly kindId: string
  readonly operation: Op
  readonly payload: FolderKindOperationRequest<Op>
}): Effect.Effect<
  FolderKindOperationResponse<Op>,
  FolderKindProviderFailure
> | null {
  const spec = builtinFolderKindById(input.kindId)
  if (spec === null) return null
  const handler = PURE_OPERATION_HANDLERS[input.operation]
  return handler === undefined ? null : handler(spec, input.payload)
}

type ResponseDecoders = {
  readonly [K in FolderKindOperationName]: (
    raw: ProtocolBoundaryValue,
  ) => Effect.Effect<FolderKindOperationResponse<K>, Schema.SchemaError>
}

const protocolOps = FolderKindProviderProtocol.operations

const RESPONSE_DECODERS: ResponseDecoders = {
  prepareIntegration: Schema.decodeUnknownEffect(
    protocolOps.prepareIntegration.response,
  ),
  validateDescriptor: Schema.decodeUnknownEffect(
    protocolOps.validateDescriptor.response,
  ),
  prepareRegistration: Schema.decodeUnknownEffect(
    protocolOps.prepareRegistration.response,
  ),
  finalizeRegistration: Schema.decodeUnknownEffect(
    protocolOps.finalizeRegistration.response,
  ),
  populateBase: Schema.decodeUnknownEffect(protocolOps.populateBase.response),
  refreshBase: Schema.decodeUnknownEffect(protocolOps.refreshBase.response),
  finalizeSettlement: Schema.decodeUnknownEffect(
    protocolOps.finalizeSettlement.response,
  ),
  recoverSettlement: Schema.decodeUnknownEffect(
    protocolOps.recoverSettlement.response,
  ),
  computeLiveDiff: Schema.decodeUnknownEffect(
    protocolOps.computeLiveDiff.response,
  ),
  serveFetch: Schema.decodeUnknownEffect(protocolOps.serveFetch.response),
  releaseStaging: Schema.decodeUnknownEffect(
    protocolOps.releaseStaging.response,
  ),
  readView: Schema.decodeUnknownEffect(protocolOps.readView.response),
  editCopy: Schema.decodeUnknownEffect(protocolOps.editCopy.response),
  resumeEditCopy: Schema.decodeUnknownEffect(
    protocolOps.resumeEditCopy.response,
  ),
  widenEditCopy: Schema.decodeUnknownEffect(protocolOps.widenEditCopy.response),
  releaseEditCopy: Schema.decodeUnknownEffect(
    protocolOps.releaseEditCopy.response,
  ),
  rebaseEditCopy: Schema.decodeUnknownEffect(
    protocolOps.rebaseEditCopy.response,
  ),
  pullLineChanges: Schema.decodeUnknownEffect(
    protocolOps.pullLineChanges.response,
  ),
  fetchIntoCopy: Schema.decodeUnknownEffect(protocolOps.fetchIntoCopy.response),
  releaseReadViews: Schema.decodeUnknownEffect(
    protocolOps.releaseReadViews.response,
  ),
  readEditCopyNotes: Schema.decodeUnknownEffect(
    protocolOps.readEditCopyNotes.response,
  ),
  seal: Schema.decodeUnknownEffect(protocolOps.seal.response),
  checkMergeOptions: Schema.decodeUnknownEffect(
    protocolOps.checkMergeOptions.response,
  ),
  layOutCopyChanges: Schema.decodeUnknownEffect(
    protocolOps.layOutCopyChanges.response,
  ),
  resetEditCopy: Schema.decodeUnknownEffect(protocolOps.resetEditCopy.response),
  commitFiles: Schema.decodeUnknownEffect(protocolOps.commitFiles.response),
  readLineVersion: Schema.decodeUnknownEffect(
    protocolOps.readLineVersion.response,
  ),
  deleteLine: Schema.decodeUnknownEffect(protocolOps.deleteLine.response),
  inspectFolder: Schema.decodeUnknownEffect(protocolOps.inspectFolder.response),
  captureFolder: Schema.decodeUnknownEffect(protocolOps.captureFolder.response),
  publishFolder: Schema.decodeUnknownEffect(protocolOps.publishFolder.response),
  readChangeSet: Schema.decodeUnknownEffect(protocolOps.readChangeSet.response),
  listChangedPaths: Schema.decodeUnknownEffect(
    protocolOps.listChangedPaths.response,
  ),
  readFolderEdits: Schema.decodeUnknownEffect(
    protocolOps.readFolderEdits.response,
  ),
  mergeOnto: Schema.decodeUnknownEffect(protocolOps.mergeOnto.response),
  exportVersion: Schema.decodeUnknownEffect(protocolOps.exportVersion.response),
  importVersion: Schema.decodeUnknownEffect(protocolOps.importVersion.response),
}

export function decodeFolderKindResponse<Op extends FolderKindOperationName>(
  operation: Op,
  raw: ProtocolBoundaryValue,
): Effect.Effect<FolderKindOperationResponse<Op>, Schema.SchemaError> {
  return RESPONSE_DECODERS[operation](raw)
}

function brokerFailureError(cause: ProtocolBoundaryValue): Error {
  const message =
    Predicate.isError(cause) && cause.message.trim() !== ""
      ? cause.message
      : Predicate.hasProperty(cause, "message") &&
          Predicate.isString(cause.message)
        ? cause.message
        : String(cause)
  const error = new Error(message)
  if (Predicate.hasProperty(cause, "code") && Predicate.isString(cause.code)) {
    Object.assign(error, { data: { code: cause.code } })
  }
  return error
}

function runtimePackControlFromBroker(broker: RuntimePackPluginCellBrokerApi) {
  let nextId = 0
  const invokeBroker = (operation: string, request: ProtocolBoundaryValue) =>
    broker
      .handle({
        requestId: `in-process-folder:${operation}:${String(++nextId)}`,
        operation,
        request,
      })
      .pipe(Effect.mapError(brokerFailureError))
  const runtimePacks: Record<string, ProtocolProviderRuntimePackEntrypoint> = {}
  for (const grant of broker.grants) {
    runtimePacks[grant.packId] = {
      packId: grant.packId,
      version: grant.version,
      contentAddress: grant.contentAddress,
      entrypoint: grant.entrypoint,
      grantRef: grant.grantRef,
      resolutionSetFingerprint: grant.resolutionSetFingerprint,
    }
  }
  const runtimePack: ProtocolProviderRuntimePackHostControl = {
    execute: (request) =>
      Effect.runPromise(
        invokeBroker("execute", request).pipe(
          Effect.flatMap((result) =>
            Schema.decodeUnknownEffect(
              RunnerHostRuntimePackResultSchemaByOperation.execute,
            )(result).pipe(Effect.mapError(brokerFailureError)),
          ),
        ),
      ),
    openSession: (request) =>
      Effect.runPromise(
        invokeBroker("openSession", request).pipe(
          Effect.flatMap((result) =>
            Schema.decodeUnknownEffect(
              RunnerHostRuntimePackResultSchemaByOperation.openSession,
            )(result).pipe(Effect.mapError(brokerFailureError)),
          ),
        ),
      ),
    writeSession: (request) =>
      Effect.runPromise(
        invokeBroker("writeSession", request).pipe(Effect.asVoid),
      ),
    pollSession: (request) =>
      Effect.runPromise(
        invokeBroker("pollSession", request).pipe(
          Effect.flatMap((result) =>
            Schema.decodeUnknownEffect(
              RunnerHostRuntimePackResultSchemaByOperation.pollSession,
            )(result).pipe(Effect.mapError(brokerFailureError)),
          ),
        ),
      ),
    closeSession: (request) =>
      Effect.runPromise(
        invokeBroker("closeSession", request).pipe(Effect.asVoid),
      ),
  }
  return {
    runtimePacks,
    hostControl: {
      runtimePack,
    },
  }
}

const providerCache = new WeakMap<
  RuntimePackPluginCellBrokerApi,
  Map<string, RuntimeFolderKindProviderServiceApi>
>()

function resolveBuiltinProvider(input: {
  readonly spec: BuiltinFolderKindSpec
  readonly broker: RuntimePackPluginCellBrokerApi
  readonly config?: ProtocolBoundaryValue
  readonly userSettings?: ProtocolBoundaryValue
}) {
  return Effect.gen(function* () {
    let byKey = providerCache.get(input.broker)
    if (byKey === undefined) {
      byKey = new Map()
      providerCache.set(input.broker, byKey)
    }
    const key = canonicalJson({
      kindId: input.spec.metadata.kindId,
      config: input.config ?? null,
      userSettings: input.userSettings ?? null,
    })
    const existing = byKey.get(key)
    if (existing !== undefined) return existing
    const { runtimePacks, hostControl } = runtimePackControlFromBroker(
      input.broker,
    )
    const created = yield* input.spec.create({
      runtimePacks,
      hostControl,
      config: input.config,
      userSettings: input.userSettings,
    })
    byKey.set(key, created)
    return created
  })
}

export function callBuiltinFolderKindProvider<
  Op extends FolderKindOperationName,
>(input: {
  readonly kindId: string
  readonly operation: Op
  readonly payload: FolderKindOperationRequest<Op>
  readonly broker: RuntimePackPluginCellBrokerApi
  readonly config?: ProtocolBoundaryValue
  readonly userSettings?: ProtocolBoundaryValue
}): Effect.Effect<
  FolderKindOperationResponse<Op>,
  FolderKindProviderFailure | Error
> {
  return Effect.gen(function* () {
    const spec = builtinFolderKindById(input.kindId)
    if (spec === null) {
      return yield* Effect.fail(
        new Error(`No built-in Folder kind provider for ${input.kindId}.`),
      )
    }
    const provider: FolderKindProviderOperations =
      yield* resolveBuiltinProvider({
        spec,
        broker: input.broker,
        config: input.config,
        userSettings: input.userSettings,
      })
    const method = provider[input.operation]
    if (method === undefined) {
      return yield* Effect.fail(
        unsupportedOperationFailure(input.kindId, input.operation),
      )
    }
    return yield* method(input.payload)
  })
}
