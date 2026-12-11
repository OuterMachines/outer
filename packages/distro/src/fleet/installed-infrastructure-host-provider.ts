import {
  InfrastructureHostNetworkResultSchema,
  InfrastructureHostOpReceipt,
  InfrastructureHostProvider,
  type InfrastructureHostProviderApi,
  InfrastructureHostProviderCapabilities,
  InfrastructureHostProviderError,
  InfrastructureHostProviderKind,
  type InfrastructureHostListFilter,
  InfrastructureHostProvisionedSchema,
  InfrastructureHostRecord,
  InfrastructureHostSize,
} from "@outer/fleet-computer-provider"
import { StreamingHash } from "@outer/services/streaming-hash"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Context,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  Ref,
  Schema,
  Scope,
  Semaphore,
} from "effect"
import {
  type PluginArtifactContributionRecord,
  type PluginArtifactRecord,
} from "#outer/plugins/contribution-index"
import { readPluginArtifact } from "#outer/plugins/artifact-reader"
import {
  isBuiltInPluginArtifact,
  validatePluginArtifact,
} from "#outer/plugins/artifact-validator"
import {
  PluginContributionIndex,
  type PluginContributionIndexApi,
} from "#outer/plugins/contribution-index"
import {
  type ProductDistribution,
  ProductDistributionService,
} from "#outer/distribution/product-distribution"
import {
  openPluginHostAdapter,
  type PluginHostAdapterHandle,
  pluginHostKey,
  pluginHostPlacement,
} from "#outer/runtime/services/plugin-runtime/plugin-hosts"
import {
  connectionWire,
  gatewayUpdateWire,
  type InfrastructureHostCallWire,
  networkReadWire,
  networkSetupWire,
} from "#outer/runtime/services/plugin-runtime/infrastructure-host-wire"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { hostOwnerAccountSecret } from "#outer/plugins/host-owner-account"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"
import * as Crypto from "@outer/utils/crypto"

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))

export const InfrastructureHostProviderDeclarationSchema = Schema.Struct({
  providerId: NonEmptyTrimmedString,
  providerKind: InfrastructureHostProviderKind,
  displayName: NonEmptyTrimmedString,
  module: NonEmptyTrimmedString,
  exportName: NonEmptyTrimmedString,
  account: Schema.optional(NonEmptyTrimmedString).annotate({
    description:
      "The kind of the plugin's accounts this provider makes hosted computers with, by id: the provider is given the default account of that kind of the computer's owner.",
  }),
  setup: Schema.optional(
    Schema.Struct({
      regions: Schema.optional(
        Schema.Array(
          Schema.Struct({
            value: NonEmptyTrimmedString,
            label: NonEmptyTrimmedString,
          }),
        ),
      ),
      sizes: Schema.optional(
        Schema.Array(
          Schema.Struct({
            value: InfrastructureHostSize,
            label: NonEmptyTrimmedString,
          }),
        ),
      ),
      image: Schema.optional(
        Schema.Struct({
          description: NonEmptyTrimmedString,
          placeholder: Schema.optional(NonEmptyTrimmedString),
        }),
      ),
    }).annotate({
      description:
        "What the plugin page's setup form offers for this provider: its regions (a free field when none), its sizes, and whether a computer can be made from an image of the person's.",
    }),
  ),
  protocol: Schema.optional(
    Schema.Struct({
      id: Schema.Literal("outer.infrastructure-host-provider"),
      version: NonEmptyTrimmedString,
      range: NonEmptyTrimmedString,
    }),
  ),
  seam: Schema.optional(
    Schema.Struct({
      package: Schema.Literal("@outer/fleet-computer-provider"),
      schemaVersion: Schema.Literal(1),
    }),
  ),
})
export type InfrastructureHostProviderDeclaration = Schema.Schema.Type<
  typeof InfrastructureHostProviderDeclarationSchema
>
const decodeDeclarationOption = Schema.decodeUnknownOption(
  InfrastructureHostProviderDeclarationSchema,
)

type ActiveInfrastructureHostProvider = {
  readonly declaration: InfrastructureHostProviderDeclaration
  readonly contribution: PluginArtifactContributionRecord
  readonly artifact: PluginArtifactRecord
}

export function activeInfrastructureHostProviders(
  index: PluginContributionIndexApi,
) {
  return Effect.gen(function* () {
    const artifacts = yield* index.listActiveArtifacts()
    const contributions = yield* index.listContributions({
      contributionKind: "infrastructure_host_provider",
    })
    return contributions.flatMap((contribution) => {
      const artifact = artifacts.find(
        (candidate) =>
          candidate.artifactKey === contribution.artifactKey &&
          candidate.pluginKey === contribution.pluginKey,
      )
      const declaration = decodeDeclarationOption(contribution.metadata)
      return artifact === undefined || Option.isNone(declaration)
        ? []
        : [{ declaration: declaration.value, contribution, artifact }]
    })
  })
}

function refusal(
  code: InfrastructureHostProviderError["code"],
  message: string,
  cause?: unknown,
) {
  return new InfrastructureHostProviderError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

const notInstalled = () =>
  Effect.fail(
    refusal(
      "infrastructure_host_operation_unsupported",
      "No infrastructure-host provider is installed on this computer, so it cannot provision a hosted computer.",
    ),
  )

const noCapabilities = () =>
  Effect.succeed({
    scaleToZero: false,
    archiveRestore: false,
    nestedVirtualization: false,
    attachedVolumes: false,
    publicIngress: false,
    regions: [],
  })

const notInstalledProvider: InfrastructureHostProviderApi = {
  capabilities: noCapabilities,
  listHosts: () => Effect.succeed([]),
  provisionHost: notInstalled,
  networkStatus: notInstalled,
  getHost: notInstalled,
  startHost: notInstalled,
  stopHost: notInstalled,
  reimageHost: notInstalled,
  updateHost: notInstalled,
  destroyHost: notInstalled,
}

function providerName(active: ActiveInfrastructureHostProvider) {
  return `${active.artifact.pluginId} (${active.declaration.providerId})`
}

function loadProvider(
  active: ActiveInfrastructureHostProvider,
  scope: Scope.Scope,
  distribution: Option.Option<ProductDistribution>,
) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const name = providerName(active)
    const mismatch = (cause?: unknown) =>
      refusal(
        "infrastructure_host_provider_artifact_mismatch",
        `The prepared artifact of ${name} does not match its installed integrity, so its provider is not loaded.`,
        cause,
      )
    const artifact = yield* readPluginArtifact({
      artifactRoot: active.artifact.artifactRoot,
    }).pipe(
      Effect.flatMap((read) =>
        validatePluginArtifact(read, {
          builtIn: Option.exists(distribution, (configured) =>
            isBuiltInPluginArtifact({
              plugins: configured.plugins,
              artifactFingerprint: read.integrity.artifactFingerprint,
            }),
          ),
        }),
      ),
      Effect.mapError(mismatch),
    )
    const declaration = canonicalJson(active.contribution.metadata)
    if (
      artifact.integrity.artifactFingerprint.replace(/^sha256:/u, "") !==
        active.artifact.artifactFingerprint.replace(/^sha256:/u, "") ||
      artifact.manifest.id !== active.artifact.pluginId ||
      !(
        artifact.contributions.contributes.infrastructureHostProviders ?? []
      ).some((candidate) => canonicalJson(candidate) === declaration)
    )
      return yield* Effect.fail(mismatch())
    const failed = (message: string, cause?: unknown) =>
      refusal(
        "infrastructure_host_provider_failed",
        `${name} could not start: ${message}`,
        cause,
      )
    const adapter = yield* openPluginHostAdapter({
      key: pluginHostKey({
        target: {
          kind: "built",
          modulePath: path.resolve(
            artifact.rootPath,
            artifact.manifest.entrypoint,
          ),
        },
        artifactFingerprint: artifact.integrity.artifactFingerprint,
      }),
      pluginId: active.artifact.pluginId,
      placement: pluginHostPlacement({
        distribution,
        pluginId: active.artifact.pluginId,
        artifactFingerprint: artifact.integrity.artifactFingerprint,
        target: {
          kind: "built",
          modulePath: path.resolve(
            artifact.rootPath,
            artifact.manifest.entrypoint,
          ),
        },
      }),
      adapter: {
        kind: "infrastructure-host-provider",
        modulePath: path.resolve(artifact.rootPath, active.declaration.module),
        exportName: active.declaration.exportName,
      },
    }).pipe(Effect.mapError((cause) => failed(cause.message, cause)))
    yield* Scope.addFinalizer(scope, adapter.close)
    return hostedInfrastructureHostProvider(adapter)
  })
}

const InfrastructureHostMutationResultSchema = Schema.Struct({
  host: InfrastructureHostRecord,
  receipt: InfrastructureHostOpReceipt,
})
const isProviderErrorCode = Schema.is(
  Schema.Literals([
    "infrastructure_host_not_found",
    "infrastructure_host_idempotency_conflict",
    "infrastructure_host_provider_failed",
    "infrastructure_host_provider_not_connected",
    "infrastructure_host_operation_unsupported",
    "infrastructure_host_providers_conflict",
    "infrastructure_host_provider_artifact_mismatch",
    "infrastructure_host_network_pending",
    "infrastructure_host_update_refused",
  ]),
)

function hostedInfrastructureHostProvider(
  adapter: PluginHostAdapterHandle,
): InfrastructureHostProviderApi {
  const invoke = <A>(
    call: InfrastructureHostCallWire,
    schema: Schema.Codec<A, GatewayUnknownValue>,
  ) =>
    adapter.call({ method: call.method, args: call }).pipe(
      Effect.mapError((failure) => {
        const code = failure.data.code
        return refusal(
          isProviderErrorCode(code)
            ? code
            : "infrastructure_host_provider_failed",
          failure.message,
          failure,
        )
      }),
      Effect.flatMap((answer) =>
        Schema.decodeUnknownEffect(schema)(answer).pipe(
          Effect.mapError((cause) =>
            refusal(
              "infrastructure_host_provider_failed",
              "The infrastructure-host provider answered with a value Outer cannot read.",
              cause,
            ),
          ),
        ),
      ),
    )
  return {
    configureWebhooks: (input) =>
      invoke(
        { method: "configureWebhooks", ...input },
        InfrastructureHostRecord,
      ),
    connect: (connection) =>
      invoke(
        { method: "connect", ...connectionWire(connection) },
        Schema.Unknown,
      ).pipe(Effect.asVoid),
    capabilities: () =>
      invoke(
        { method: "capabilities" },
        InfrastructureHostProviderCapabilities,
      ).pipe(
        Effect.catchTag("InfrastructureHostProviderError", noCapabilities),
      ),
    provisionHost: (spec, network) =>
      invoke(
        { method: "provisionHost", spec, network: networkSetupWire(network) },
        InfrastructureHostProvisionedSchema,
      ),
    networkStatus: (hostId, network) =>
      invoke(
        { method: "networkStatus", hostId, network: networkReadWire(network) },
        InfrastructureHostNetworkResultSchema,
      ),
    getHost: (hostId) =>
      invoke({ method: "getHost", hostId }, InfrastructureHostRecord),
    listHosts: (filter) =>
      invoke(
        filter?.labels === undefined
          ? { method: "listHosts" }
          : { method: "listHosts", labels: { ...filter.labels } },
        Schema.Array(InfrastructureHostRecord),
      ),
    startHost: (hostId, requestId) =>
      invoke(
        { method: "startHost", hostId, requestId },
        InfrastructureHostMutationResultSchema,
      ),
    stopHost: (hostId, requestId) =>
      invoke(
        { method: "stopHost", hostId, requestId },
        InfrastructureHostMutationResultSchema,
      ),
    reimageHost: (hostId, patch, requestId) =>
      invoke(
        { method: "reimageHost", hostId, requestId, patch: { ...patch } },
        InfrastructureHostMutationResultSchema,
      ),
    updateHost: (hostId, update) =>
      invoke(
        { method: "updateHost", hostId, update: gatewayUpdateWire(update) },
        InfrastructureHostMutationResultSchema,
      ),
    destroyHost: (hostId, requestId) =>
      invoke(
        { method: "destroyHost", hostId, requestId },
        InfrastructureHostOpReceipt,
      ),
  }
}

type HeldProvider = {
  readonly scope: Scope.Closeable
  readonly pluginId: string
  readonly provider: InfrastructureHostProviderApi
  readonly use: Ref.Ref<{
    readonly running: number
    readonly retired: boolean
  }>
}

type LoadedProvider = {
  readonly key: string
  readonly outcome:
    | { readonly _tag: "held"; readonly held: HeldProvider }
    | {
        readonly _tag: "refused"
        readonly failure: InfrastructureHostProviderError
      }
}

type ProviderLease = {
  readonly provider: InfrastructureHostProviderApi
  readonly pluginId: string | null
  readonly done: Effect.Effect<void>
}

const closeWhen = (held: HeldProvider, close: boolean) =>
  close ? Scope.close(held.scope, Exit.void) : Effect.void

const retire = (held: HeldProvider) =>
  Ref.modify(held.use, (state) => [
    !state.retired && state.running === 0,
    { ...state, retired: true },
  ]).pipe(Effect.flatMap((close) => closeWhen(held, close)))

const lease = (held: HeldProvider) =>
  Ref.modify(held.use, (state) =>
    state.retired
      ? ([Option.none<ProviderLease>(), state] as const)
      : ([
          Option.some<ProviderLease>({
            provider: held.provider,
            pluginId: held.pluginId,
            done: Ref.modify(held.use, (current) => [
              current.retired && current.running === 1,
              { ...current, running: current.running - 1 },
            ]).pipe(Effect.flatMap((close) => closeWhen(held, close))),
          }),
          { ...state, running: state.running + 1 },
        ] as const),
  )

const PROVIDER_STATE_FOLDER = "infrastructure-host-providers"

const unheld = (provider: InfrastructureHostProviderApi): ProviderLease => ({
  provider,
  pluginId: null,
  done: Effect.void,
})

const HOSTED_PROVIDER_LABEL = "outer-provider"

type ActiveProviderLease = ProviderLease & {
  readonly providerId: string
}

export const installedInfrastructureHostProviderLayer = Layer.effect(
  InfrastructureHostProvider,
  Effect.gen(function* () {
    const index = yield* PluginContributionIndex
    const distribution = yield* Effect.serviceOption(ProductDistributionService)
    const services = Context.pick(
      FileSystem.FileSystem,
      Path.Path,
      Crypto.Crypto,
      StreamingHash,
    )(
      yield* Effect.context<
        FileSystem.FileSystem | Path.Path | Crypto.Crypto | StreamingHash
      >(),
    )
    const layerScope = yield* Effect.scope
    const lock = yield* Semaphore.make(1)
    const loaded = yield* Ref.make<ReadonlyMap<string, LoadedProvider>>(
      new Map(),
    )
    const owners = yield* Ref.make<ReadonlyMap<string, string>>(new Map())
    const loadAll = Semaphore.withPermits(
      lock,
      1,
    )(
      Effect.gen(function* () {
        const active = yield* activeInfrastructureHostProviders(index)
        const previous = yield* Ref.get(loaded)
        const next = new Map<string, LoadedProvider>()
        const openedScopes: Array<Scope.Closeable> = []
        const toRetire: Array<HeldProvider> = []
        let committed = false
        return yield* Effect.gen(function* () {
          for (const entry of active) {
            const providerId = entry.declaration.providerId
            const key = canonicalJson([
              entry.artifact.artifactKey,
              entry.artifact.artifactFingerprint,
              entry.contribution.metadata,
            ])
            const held = previous.get(providerId)
            if (
              held?.key === key &&
              (held.outcome._tag === "held" ||
                held.outcome.failure.code ===
                  "infrastructure_host_provider_artifact_mismatch")
            ) {
              next.set(providerId, held)
              continue
            }
            if (held?.outcome._tag === "held") toRetire.push(held.outcome.held)
            const scope = yield* Scope.fork(layerScope)
            openedScopes.push(scope)
            const attempt = yield* loadProvider(
              entry,
              scope,
              distribution,
            ).pipe(
              Effect.onExit((exit) =>
                Exit.isFailure(exit)
                  ? Scope.close(scope, Exit.void)
                  : Effect.void,
              ),
              Effect.result,
            )
            next.set(providerId, {
              key,
              outcome:
                attempt._tag === "Failure"
                  ? { _tag: "refused", failure: attempt.failure }
                  : {
                      _tag: "held",
                      held: {
                        scope,
                        pluginId: entry.artifact.pluginId,
                        provider: attempt.success,
                        use: yield* Ref.make({ running: 0, retired: false }),
                      },
                    },
            })
          }
          for (const [providerId, held] of previous)
            if (!next.has(providerId) && held.outcome._tag === "held")
              toRetire.push(held.outcome.held)
          yield* Ref.set(loaded, next)
          committed = true
          for (const retiring of toRetire) yield* retire(retiring)
          return next
        }).pipe(
          Effect.onExit((exit) =>
            !committed && Exit.isFailure(exit)
              ? Effect.forEach(
                  openedScopes,
                  (scope) => Scope.close(scope, Exit.void).pipe(Effect.ignore),
                  { discard: true },
                )
              : Effect.void,
          ),
        )
      }),
    ).pipe(Effect.provide(services))
    const leased = (
      providerId: string,
      held: LoadedProvider,
    ): Effect.Effect<
      Option.Option<ActiveProviderLease>,
      InfrastructureHostProviderError
    > =>
      held.outcome._tag === "held"
        ? lease(held.outcome.held).pipe(
            Effect.map(
              Option.map(
                (acquired): ActiveProviderLease => ({
                  ...acquired,
                  providerId,
                }),
              ),
            ),
          )
        : Effect.fail(held.outcome.failure)
    const acquireFor = (
      providerId: string | undefined,
    ): Effect.Effect<ActiveProviderLease, InfrastructureHostProviderError> =>
      Effect.gen(function* () {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const all = yield* loadAll
          if (all.size === 0)
            return { ...unheld(notInstalledProvider), providerId: "" }
          if (providerId === undefined) {
            if (all.size > 1)
              return yield* Effect.fail(
                refusal(
                  "infrastructure_host_operation_unsupported",
                  `More than one hosted-computer provider is on (${[...all.keys()].join(", ")}), so this request must name its provider.`,
                ),
              )
            const [only] = [...all.entries()]
            const acquired = yield* leased(only![0], only![1])
            if (Option.isSome(acquired)) return acquired.value
            continue
          }
          const held = all.get(providerId)
          if (held === undefined)
            return yield* Effect.fail(
              refusal(
                "infrastructure_host_operation_unsupported",
                `The hosted-computer provider ${providerId} is not installed on this computer.`,
              ),
            )
          const acquired = yield* leased(providerId, held)
          if (Option.isSome(acquired)) return acquired.value
        }
        return yield* Effect.fail(
          refusal(
            "infrastructure_host_provider_failed",
            "The hosted-computer provider retired while being acquired.",
          ),
        )
      })
    const accountServices =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof hostOwnerAccountSecret>>
      >()
    const hostOwnerCredential = (pluginId: string) =>
      hostOwnerAccountSecret(pluginId).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.provide(accountServices),
        Effect.mapError((cause) =>
          refusal(
            "infrastructure_host_provider_failed",
            `The ${pluginId} account of this computer's owner could not be read: ${cause.message}`,
            cause,
          ),
        ),
      )
    const connected = (lease: ActiveProviderLease) =>
      Effect.gen(function* () {
        const connect = lease.provider.connect
        if (lease.pluginId === null || connect === undefined) return
        const path = Context.get(services, Path.Path)
        yield* connect({
          credential: yield* hostOwnerCredential(lease.pluginId),
          stateRoot: path.join(
            outerRuntimeRoots(path).storeRoot,
            PROVIDER_STATE_FOLDER,
            lease.pluginId,
          ),
        })
      })
    const withProvider = <A>(
      providerId: string | undefined,
      operation: (
        provider: InfrastructureHostProviderApi,
      ) => Effect.Effect<A, InfrastructureHostProviderError>,
    ) =>
      Effect.acquireUseRelease(
        acquireFor(providerId),
        (lease) =>
          connected(lease).pipe(Effect.andThen(operation(lease.provider))),
        (lease) => lease.done,
      )
    const learn = (providerId: string, hostIds: ReadonlyArray<string>) =>
      Ref.update(owners, (current) => {
        const next = new Map(current)
        for (const hostId of hostIds) next.set(hostId, providerId)
        return next
      })
    const everyProvider = <A>(
      operation: (
        provider: InfrastructureHostProviderApi,
        providerId: string,
      ) => Effect.Effect<ReadonlyArray<A>, InfrastructureHostProviderError>,
    ) =>
      Effect.gen(function* () {
        const all = yield* loadAll
        const providerIds = [...all.keys()]
        if (providerIds.length === 0) return []
        const results = yield* Effect.forEach(
          providerIds,
          (providerId) =>
            withProvider(providerId, (provider) =>
              operation(provider, providerId),
            ).pipe(Effect.result),
          { concurrency: "unbounded" },
        )
        const succeeded = results.flatMap((res) =>
          res._tag === "Success" ? [res.success] : [],
        )
        if (succeeded.length > 0) return succeeded.flat()
        const firstFailure = results.find((res) => res._tag === "Failure")
        return firstFailure !== undefined && firstFailure._tag === "Failure"
          ? yield* Effect.fail(firstFailure.failure)
          : []
      })
    const listEvery = (filter: InfrastructureHostListFilter | undefined) =>
      everyProvider((provider, providerId) =>
        provider.listHosts(filter).pipe(
          Effect.tap((hosts) =>
            learn(
              providerId,
              hosts.map((host) => host.hostId),
            ),
          ),
        ),
      )
    const ownerOf = (hostId: string) =>
      Effect.gen(function* () {
        const known = (yield* Ref.get(owners)).get(hostId)
        if (known !== undefined) return known
        const all = yield* loadAll
        if (all.size <= 1) return undefined
        yield* listEvery(undefined)
        const found = (yield* Ref.get(owners)).get(hostId)
        if (found === undefined)
          return yield* Effect.fail(
            refusal(
              "infrastructure_host_not_found",
              `Hosted computer ${hostId} was not found in any installed provider.`,
            ),
          )
        return found
      })
    const onHost = <A>(
      hostId: string,
      operation: (
        provider: InfrastructureHostProviderApi,
      ) => Effect.Effect<A, InfrastructureHostProviderError>,
    ) =>
      ownerOf(hostId).pipe(
        Effect.flatMap((providerId) => withProvider(providerId, operation)),
      )
    return InfrastructureHostProvider.of({
      configureWebhooks: (input) =>
        onHost(input.hostId, (provider) =>
          provider.configureWebhooks === undefined
            ? Effect.fail(
                refusal(
                  "infrastructure_host_operation_unsupported",
                  "This computer's provider cannot configure webhook exposure.",
                ),
              )
            : provider.configureWebhooks(input),
        ),
      capabilities: (providerId) =>
        (providerId === undefined
          ? everyProvider((provider) =>
              provider.capabilities().pipe(Effect.map((answer) => [answer])),
            ).pipe(
              Effect.map((answers) => ({
                scaleToZero: answers.some((answer) => answer.scaleToZero),
                archiveRestore: answers.some((answer) => answer.archiveRestore),
                nestedVirtualization: answers.some(
                  (answer) => answer.nestedVirtualization,
                ),
                attachedVolumes: answers.some(
                  (answer) => answer.attachedVolumes,
                ),
                publicIngress: answers.some((answer) => answer.publicIngress),
                regions: [
                  ...new Set(answers.flatMap((answer) => answer.regions)),
                ],
              })),
            )
          : withProvider(providerId, (provider) => provider.capabilities())
        ).pipe(
          Effect.catchTag("InfrastructureHostProviderError", noCapabilities),
        ),
      provisionHost: (spec, network) =>
        Option.match(Option.fromNullishOr(spec.labels[HOSTED_PROVIDER_LABEL]), {
          onNone: () => Effect.void,
          onSome: (providerId) => learn(providerId, [spec.hostId]),
        }).pipe(
          Effect.andThen(
            withProvider(spec.labels[HOSTED_PROVIDER_LABEL], (provider) =>
              provider.provisionHost(spec, network),
            ),
          ),
        ),
      networkStatus: (hostId, network) =>
        onHost(hostId, (provider) => provider.networkStatus(hostId, network)),
      getHost: (hostId) =>
        onHost(hostId, (provider) => provider.getHost(hostId)),
      listHosts: (filter) => listEvery(filter),
      startHost: (hostId, requestId) =>
        onHost(hostId, (provider) => provider.startHost(hostId, requestId)),
      stopHost: (hostId, requestId) =>
        onHost(hostId, (provider) => provider.stopHost(hostId, requestId)),
      reimageHost: (hostId, patch, requestId) =>
        onHost(hostId, (provider) =>
          provider.reimageHost(hostId, patch, requestId),
        ),
      updateHost: (hostId, update) =>
        onHost(hostId, (provider) => provider.updateHost(hostId, update)),
      destroyHost: (hostId, requestId) =>
        onHost(hostId, (provider) => provider.destroyHost(hostId, requestId)),
    })
  }),
)
