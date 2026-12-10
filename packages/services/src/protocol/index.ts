import {
  type Context,
  Effect,
  Layer,
  Predicate,
  Schema,
  type Scope,
} from "effect"
import {
  decodeProviderStorageNeeds,
  type ProviderStorageContext,
  type ProviderStorageNeed,
  type ProviderStorageNeedInput,
} from "../provider-storage/types.js"
import {
  type AuthorityDeclaration,
  type AuthorityDeclarationInput,
  decodeAuthorityDeclarations,
} from "./authority.js"
import {
  decodeProtocolId,
  decodeProtocolVersion,
  decodeProtocolVersionRange,
  type ProtocolId,
  type ProtocolRef,
  type ProtocolRegistryKey,
  type ProtocolVersion,
  type ProtocolVersionRange,
  protocolRegistryKeyFor,
  protocolVersionMajor,
  protocolVersionRangeFor,
  protocolVersionSatisfiesRange,
} from "./ids.js"

/**
 * The protocol-as-module format (S101, AD2).
 *
 * A protocol is a module, not a string: canonical ID, semver version, Effect
 * Schemas for every operation's request/response, a settings schema, a
 * one-line doc summary, and a declared-authority statement. Protocol modules
 * live beside the service interfaces they describe and are aggregated by the
 * registry index (`@outer/services/protocols`).
 *
 * Three-tier naming holds: *contracts* are gate ABI schemas, *protocols* are
 * the versioned capability standards defined here, *wire protocols* are the
 * transport family (runner protocol, plugin runtime protocol).
 */

export * from "./authority.js"
export * from "./conformance.js"
export * from "./ids.js"

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const OperationNameSchema = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z][a-zA-Z0-9]*$/),
)
export const ProtocolBoundaryValueSchema = Schema.Unknown
export type ProtocolBoundaryValue = Schema.Schema.Type<
  typeof ProtocolBoundaryValueSchema
>
export const ProtocolBoundaryRecordSchema = Schema.Record(
  Schema.String,
  Schema.Unknown,
)
export type ProtocolBoundaryRecord = Schema.Schema.Type<
  typeof ProtocolBoundaryRecordSchema
>
export type ProtocolProviderFailure = ProtocolBoundaryValue

const decodeOperationName = Schema.decodeUnknownSync(OperationNameSchema)
const decodeSummary = Schema.decodeUnknownSync(NonEmptyTrimmedString)

/**
 * One protocol operation: the request/response payload schemas that hold at
 * the process boundary (decoded both directions by S103) plus a one-line
 * summary.
 */
export interface ProtocolOperation<
  Request extends Schema.Decoder<unknown> = Schema.Decoder<unknown>,
  Response extends Schema.Decoder<unknown> = Schema.Decoder<unknown>,
> {
  readonly summary: string
  readonly request: Request
  readonly response: Response
}

export type ProtocolOperations = Record<string, ProtocolOperation>

/**
 * Default settings posture until S104 tightens each protocol's settings
 * schema: the audited reality is `Record<string, unknown> | null` end to end,
 * so the baseline schema states exactly that — no silent narrowing here.
 */
export const DefaultProtocolSettingsSchema = Schema.NullOr(
  Schema.Record(Schema.String, Schema.Unknown),
)

export interface ProtocolModule<
  Operations extends ProtocolOperations = ProtocolOperations,
  Settings extends Schema.Top = Schema.Top,
  RuntimeApi = never,
  RuntimeIdentifier = never,
> {
  readonly id: ProtocolId
  readonly version: ProtocolVersion
  readonly versionRange: ProtocolVersionRange
  readonly major: number
  readonly registryKey: ProtocolRegistryKey
  readonly status: ProtocolEntryStatus
  /** One-line doc summary. */
  readonly summary: string
  readonly operations: Operations
  /** Settings schema validated before a provider receives settings (S104). */
  readonly settings: Settings | typeof DefaultProtocolSettingsSchema
  /**
   * Declared-authority statement: what this protocol's operations imply
   * (fs scopes, network, model spend, spawn rights, provider rights). The
   * T601 vocabulary (`./authority.js`); explicit
   * on every protocol — an empty list is a declaration, not an omission.
   */
  readonly authority: ReadonlyArray<AuthorityDeclaration>
  /** The branded ID + version constant typed references carry (S102). */
  readonly ref: ProtocolRef
  readonly require: (
    settings?: Schema.Schema.Type<Settings>,
  ) => ProtocolCapabilityRequirement<Settings>
  readonly provide: <
    Options extends ProtocolProviderOptions | undefined = undefined,
  >(
    implementation: ProtocolProviderImplementation<
      RuntimeApi,
      ProtocolProviderRuntimeInputForOptions<Options>
    >,
    options?: Options,
  ) => ProtocolProviderDefinition<RuntimeIdentifier>
}

export type AnyProtocolModule = ProtocolModule

export const ProtocolEntryStatusSchema = Schema.Union([
  Schema.Literal("active"),
  Schema.Literal("deprecated"),
])
export type ProtocolEntryStatus = Schema.Schema.Type<
  typeof ProtocolEntryStatusSchema
>
const decodeProtocolEntryStatus = Schema.decodeUnknownSync(
  ProtocolEntryStatusSchema,
)

export type ProtocolRuntimeService<Identifier, Api> = Context.Service<
  Identifier,
  Api
>
type AnyProtocolRuntimeService = ProtocolRuntimeService<any, any>

type ProtocolRuntimeApi<RuntimeService> =
  RuntimeService extends Context.Key<any, infer Api> ? Api : never

type ProtocolRuntimeIdentifier<RuntimeService> =
  RuntimeService extends Context.Key<infer Identifier, any> ? Identifier : never

export type ProtocolProviderResult<Api> =
  | Api
  | Promise<Api>
  | Effect.Effect<Api, ProtocolProviderFailure, Scope.Scope>

export type ProtocolProviderImplementation<
  Api,
  RuntimeInput = ProtocolProviderRuntimeInputWithoutStorage,
> = Api | ((input: RuntimeInput) => ProtocolProviderResult<Api>)

export type ProtocolProviderRuntimeInput =
  | ProtocolProviderRuntimeInputWithoutStorage
  | ProtocolProviderRuntimeInputWithStorage

export type ProtocolProviderRuntimePackEntrypoint = {
  readonly packId: string
  readonly version: string
  readonly contentAddress: string
  readonly entrypoint: string
  readonly grantRef: string
  readonly resolutionSetFingerprint: string
}

export type ProtocolProviderRuntimePackCredentialBinding = {
  readonly reference: string
  readonly versionFingerprint: string
}

export type ProtocolProviderRuntimePackSandbox = {
  readonly localHttpPorts: ReadonlyArray<number>
  readonly readPaths?: ReadonlyArray<string>
  readonly writePaths?: ReadonlyArray<string>
}

export type ProtocolProviderRuntimePackHostControl = {
  readonly openSession?: (input: {
    readonly grantRef: string
    readonly args: ReadonlyArray<string>
    readonly workingDirectory?: string
    readonly environment: Readonly<Record<string, string>>
    readonly credentialBindings?: ReadonlyArray<ProtocolProviderRuntimePackCredentialBinding>
    readonly sandbox?: ProtocolProviderRuntimePackSandbox
    readonly timeoutMs?: number
  }) => Promise<{ readonly sessionId: string; readonly processId: number }>
  readonly writeSession?: (input: {
    readonly sessionId: string
    readonly payloadBase64: string
    readonly end?: boolean
  }) => Promise<void>
  readonly pollSession?: (input: {
    readonly sessionId: string
    readonly afterSequence: number
  }) => Promise<{
    readonly frames: ReadonlyArray<{
      readonly sequence: number
      readonly stream: "stdout" | "stderr"
      readonly payloadBase64: string
    }>
    readonly status: "running" | "exited" | "failed"
    readonly exitCode: number | null
  }>
  readonly closeSession?: (input: {
    readonly sessionId: string
  }) => Promise<void>

  readonly execute: (input: {
    readonly grantRef: string
    readonly args: ReadonlyArray<string>
    readonly workingDirectory?: string
    readonly environment: Readonly<Record<string, string>>
    readonly credentialBindings?: ReadonlyArray<ProtocolProviderRuntimePackCredentialBinding>
    readonly sandbox?: ProtocolProviderRuntimePackSandbox
    readonly stdinBase64?: string
    readonly timeoutMs?: number
  }) => Promise<{
    readonly status: number | null
    readonly stdoutBase64: string
    readonly stderr: string
    readonly timedOut: boolean
  }>
}

export type ProtocolProviderHostHttpRequest = {
  readonly url: string
  readonly method?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly bodyBase64?: string
  readonly multipart?: ReadonlyArray<{
    readonly name: string
    readonly valueBase64: string
    readonly filename?: string
    readonly contentType?: string
  }>
  readonly timeoutMs?: number
  readonly maximumResponseBytes?: number
}

export type ProtocolProviderHostHttpResult = {
  readonly status: number
  readonly statusText: string
  readonly headers: Readonly<Record<string, string>>
  readonly bodyBase64: string
  readonly receiptIds: ReadonlyArray<string>
}

export type ProtocolProviderHostHttp = {
  readonly fetch: (
    input: ProtocolProviderHostHttpRequest,
  ) => Promise<ProtocolProviderHostHttpResult>
}

export type ProtocolProviderRuntimeInputWithoutStorage = {
  readonly pluginId?: string
  readonly personId?: string
  readonly spaceSlug?: string
  readonly serviceSettings?: ProtocolBoundaryRecord | null
  readonly userSettings?: ProtocolBoundaryRecord | null
  readonly config?: ProtocolBoundaryRecord | null
  readonly runtimePacks?: Readonly<
    Record<string, ProtocolProviderRuntimePackEntrypoint>
  >
  readonly hostControl?: {
    readonly runtimePack: ProtocolProviderRuntimePackHostControl
  }
  /**
   * Present for admitted plugin runtimes. Direct component fixtures may omit
   * it, and providers that require network authority must then fail closed.
   */
  readonly hostHttp?: ProtocolProviderHostHttp

  readonly storage?: never
}

export type ProtocolProviderRuntimeInputWithStorage = Omit<
  ProtocolProviderRuntimeInputWithoutStorage,
  "storage"
> & {
  readonly storage: ProviderStorageContext
}

export type ProtocolProviderOptions = {
  readonly storage?: ReadonlyArray<ProviderStorageNeedInput>
}

export type ProtocolProviderRuntimeInputForOptions<Options> = Options extends {
  readonly storage: ReadonlyArray<ProviderStorageNeedInput>
}
  ? ProtocolProviderRuntimeInputWithStorage
  : ProtocolProviderRuntimeInputWithoutStorage

function isProtocolProviderFactory<Api, RuntimeInput>(
  implementation: ProtocolProviderImplementation<Api, RuntimeInput>,
): implementation is (input: RuntimeInput) => ProtocolProviderResult<Api> {
  return Predicate.isFunction(implementation)
}

function isPromiseLike<Api>(
  value: ProtocolBoundaryValue,
): value is Promise<Api> {
  return (
    Predicate.isObject(value) &&
    "then" in value &&
    Predicate.isFunction(value.then)
  )
}

function resolveProtocolProviderResult<Api>(
  result: ProtocolProviderResult<Api>,
): Effect.Effect<Api, ProtocolProviderFailure, Scope.Scope> {
  if (Effect.isEffect(result)) {
    return result
  }
  if (isPromiseLike<Api>(result)) {
    return Effect.tryPromise({
      try: () => result,
      catch: (error) => error,
    })
  }
  return Effect.succeed(result)
}

export type ProtocolProviderDefinition<RuntimeIdentifier = never> = {
  readonly protocol: ProtocolRef
  readonly storage?: ReadonlyArray<ProviderStorageNeed>
  readonly createRuntimeLayer: (
    input: ProtocolProviderRuntimeInput,
  ) => Layer.Layer<RuntimeIdentifier>
}

export type ProtocolCapabilityRequirement<Settings extends Schema.Top> = {
  readonly kind: "capability"
  readonly protocolId: ProtocolId
  readonly range: ProtocolVersionRange
  readonly settings?: Schema.Schema.Type<Settings>
}

export interface ProtocolMakeInput<
  Operations extends ProtocolOperations,
  Settings extends Schema.Top,
  RuntimeService extends AnyProtocolRuntimeService | undefined = undefined,
> {
  readonly id: string
  readonly version: string
  readonly versionRange?: string
  readonly status?: ProtocolEntryStatus
  readonly summary: string
  readonly operations: Operations
  readonly settings?: Settings
  readonly runtimeService?: RuntimeService
  /**
   * Required and explicit (T601): every protocol states the authority its
   * operations imply, even when that statement is "none" (`[]`). Plain
   * objects (§2.2); `Protocol.make` decodes them against the vocabulary.
   */
  readonly authority: ReadonlyArray<AuthorityDeclarationInput>
}

function makeProtocol<
  const Operations extends ProtocolOperations,
  Settings extends Schema.Top = typeof DefaultProtocolSettingsSchema,
  RuntimeService extends AnyProtocolRuntimeService | undefined = undefined,
>(
  input: ProtocolMakeInput<Operations, Settings, RuntimeService>,
): ProtocolModule<
  Operations,
  Settings,
  ProtocolRuntimeApi<RuntimeService>,
  ProtocolRuntimeIdentifier<RuntimeService>
> {
  const id = decodeProtocolId(input.id)
  const version = decodeProtocolVersion(input.version)
  const major = protocolVersionMajor(version)
  const registryKey = protocolRegistryKeyFor({ id, version })
  const versionRange = input.versionRange
    ? decodeProtocolVersionRange(input.versionRange)
    : protocolVersionRangeFor(version)
  if (!protocolVersionSatisfiesRange({ version, range: versionRange })) {
    throw new Error(
      `Protocol "${input.id}" version "${version}" is outside declared compatibility range "${versionRange}".`,
    )
  }
  const summary = decodeSummary(input.summary)
  const operationNames = Object.keys(input.operations)
  if (operationNames.length === 0) {
    throw new Error(
      `Protocol "${input.id}" declares no operations; a protocol is an operation set, not a marker string.`,
    )
  }
  for (const name of operationNames) {
    decodeOperationName(name)
    decodeSummary(input.operations[name]?.summary)
  }
  const authority = decodeAuthorityDeclarations(input.authority)
  const status = decodeProtocolEntryStatus(input.status ?? "active")
  const settings = input.settings ?? DefaultProtocolSettingsSchema
  const ref = Object.freeze({ id, version, range: versionRange })
  const requireCapability = (
    capabilitySettings?: Schema.Schema.Type<Settings>,
  ) => {
    const requirement: ProtocolCapabilityRequirement<Settings> = {
      kind: "capability" as const,
      protocolId: id,
      range: versionRange,
    }
    if (capabilitySettings !== undefined)
      Object.assign(requirement, { settings: capabilitySettings })
    return Object.freeze(requirement)
  }
  const provide = <
    Options extends ProtocolProviderOptions | undefined = undefined,
  >(
    implementation: ProtocolProviderImplementation<
      ProtocolRuntimeApi<RuntimeService>,
      ProtocolProviderRuntimeInputForOptions<Options>
    >,
    options?: Options,
  ) => {
    if (!input.runtimeService) {
      throw new Error(
        `Protocol "${input.id}" cannot wrap a provider without a runtime service tag.`,
      )
    }
    const runtimeService = input.runtimeService
    const storage = options?.storage
      ? Object.freeze([...decodeProviderStorageNeeds(options.storage)])
      : undefined
    const suppliesDeclaredStorage = (
      candidate: ProtocolProviderRuntimeInput,
    ): candidate is ProtocolProviderRuntimeInputForOptions<Options> =>
      storage === undefined || candidate.storage !== undefined
    const providerDefinition = {
      protocol: ref,
      createRuntimeLayer(runtimeInput: ProtocolProviderRuntimeInput) {
        return Layer.effect(
          runtimeService,
          Effect.try({
            try: () => {
              if (!isProtocolProviderFactory(implementation))
                return implementation
              if (!suppliesDeclaredStorage(runtimeInput)) {
                throw new Error(
                  `Protocol "${input.id}" provider declared storage the host did not supply.`,
                )
              }
              return implementation(runtimeInput)
            },
            catch: (error) => error,
          }).pipe(
            Effect.flatMap(resolveProtocolProviderResult),
            Effect.map((api) => runtimeService.of(api)),
            Effect.orDie,
          ),
        )
      },
    }
    if (storage) Object.assign(providerDefinition, { storage })
    return Object.freeze(providerDefinition)
  }
  return Object.freeze({
    id,
    version,
    versionRange,
    major,
    registryKey,
    status,
    summary,
    // SAFETY: freezing preserves every operation entry and only strengthens mutability for the generic Operations contract.
    operations: Object.freeze({ ...input.operations }) as Operations,
    settings,
    authority: Object.freeze([...authority]),
    ref,
    require: requireCapability,
    provide,
  })
}

/**
 * Noun-method protocol factory (`Protocol.make`); `.provide` / `.require`
 * faces hang off protocol modules in S301/S201.
 */
export const Protocol = {
  make: makeProtocol,
} as const
