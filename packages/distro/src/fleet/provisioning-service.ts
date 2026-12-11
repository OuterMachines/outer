import { RECORDS_CHANGED_HOSTED_SETUP_SUBJECT } from "@outer/gate/contracts/runtime-rpc"
import { shownChangeAnnouncer } from "#outer/journal/records-admitted"
import { OuterUsersRepository } from "#outer/users/repository"
import {
  FleetProvisioningOperationState,
  FleetAddComputerInputSchema,
  FleetDestroyComputerInputSchema,
  FleetNetworkCredentialInputSchema,
  type FleetAddComputerInput,
  type FleetDestroyComputerInput,
  type FleetNetworkCredentialInput,
  type FleetNetworkCredentialStatus,
} from "@outer/gate/contracts/fleet-provisioning"
export {
  FleetAddComputerInputSchema,
  FleetDestroyComputerInputSchema,
  FleetNetworkCredentialInputSchema,
} from "@outer/gate/contracts/fleet-provisioning"
import {
  type ComputerNetworkAnswer,
  decodeInfrastructureHostId,
  INFRASTRUCTURE_HOST_GATEWAY_TARGET_LABEL,
  INFRASTRUCTURE_HOST_COMPUTER_LABEL,
  INFRASTRUCTURE_HOST_STOCK_IMAGE,
  type InfrastructureHostExecKey,
  InfrastructureHostProvider,
  type InfrastructureHostOpReceipt,
  type InfrastructureHostProviderCapabilities,
  InfrastructureHostProviderKind,
  type InfrastructureHostRecord,
  type InfrastructureHostSpec,
} from "@outer/fleet-computer-provider"
import type {
  FleetHostedNetworkSchema,
  FleetComputerNetworkSchema,
  FleetComputerViewSchema,
} from "@outer/gate/contracts/fleet-provisioning"
import { ProvisionedComputerPlace } from "@outer/gate/substrate"
import {
  COMPUTER_PAIR_REQUEST_LIFETIME_MS,
  type ComputerProvisionInput,
  ComputerPairingService,
} from "@outer/gate/contracts/computer-pairing"
import { RuntimeSecretStoreService } from "@outer/services/secret-store"
import type {
  GatewayRecord,
  GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import {
  Cause,
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  type Redacted,
  Ref,
  Schedule,
  Schema,
  type Types,
} from "effect"
import type { PlatformError } from "effect/PlatformError"
import type { FileSystem } from "effect/FileSystem"
import type { Path } from "effect/Path"
import {
  type ProductDistributionPlugin,
  ProductDistributionService,
} from "#outer/distribution/product-distribution"
import {
  fetchHostedGatewayTarget,
  hostedMarketplaceSetting,
  releaseAssetsAddress,
  type ThisComputerGatewayRelease,
  thisComputerGatewayRelease,
} from "#outer/fleet/hosted-gateway-target"
import { durableIdentityBase64Url } from "#outer/crypto/hash"
import { ensureFleetSshClientKey } from "#outer/fleet/provider-credentials"
import { HOSTED_UPDATE_PROBATION_SECONDS } from "#outer/gateway/update-probation"
import { awaitHostedNetwork } from "#outer/fleet/hosted-network-wait"
import { personHasPluginAccount } from "#outer/plugins/plugin-accounts"
import { FleetRosterCrypto } from "#outer/fleet/roster-crypto"
import { isComputerPairingError } from "#outer/computers/computer-pairing-service"
import {
  PluginContributionIndex,
  type PluginContributionIndexApi,
} from "#outer/plugins/contribution-index"
import {
  activeInfrastructureHostProviders,
  type InfrastructureHostProviderDeclaration,
} from "#outer/fleet/installed-infrastructure-host-provider"
import {
  chosenHostedNetwork,
  type HostedNetworkOption,
  hostedNetworkOptions,
  hostedNetworkOptionsSetting,
  networkCredentialFor,
  networkCredentialStatus,
  storeNetworkCredential,
} from "#outer/fleet/computer-network"
import * as Crypto from "@outer/utils/crypto"

const HOSTED_COMPUTER_LABEL = INFRASTRUCTURE_HOST_COMPUTER_LABEL
const HOSTED_PERSON_LABEL = "outer-person"
const HOSTED_PROVIDER_LABEL = "outer-provider"
const HOSTED_NETWORK_LABEL = "outer-network-option"

export class FleetProviderUnavailableError extends Data.TaggedError(
  "FleetProviderUnavailable",
)<{ readonly providerId: string; readonly message: string }> {}
export class FleetProviderNotRunnableError extends Data.TaggedError(
  "FleetProviderNotRunnable",
)<{ readonly providerId: string; readonly message: string }> {}
export class FleetPairingUnavailableError extends Data.TaggedError(
  "FleetPairingUnavailable",
)<{ readonly message: string }> {}
export class FleetDestroyRefusedError extends Data.TaggedError(
  "FleetDestroyRefused",
)<{ readonly computerId: string; readonly message: string }> {}

const PROVIDER_CAPABILITIES_TIMEOUT = "10 seconds"

type FleetInstallRequirements = FileSystem | Path | Crypto.Crypto

type FleetProviderRuntimeSource = "plugin" | "runtime"
type FleetProvisioningProvider = {
  readonly providerId: string
  readonly providerKind: Schema.Schema.Type<
    typeof InfrastructureHostProviderKind
  >
  readonly displayName: string
  readonly source: FleetProviderRuntimeSource
  readonly module?: string
  readonly exportName?: string
  readonly pluginKey?: string
  readonly artifactKey?: string
  readonly capabilities?: InfrastructureHostProviderCapabilities
  readonly pluginId?: string
  readonly setup?: InfrastructureHostProviderDeclaration["setup"]
  readonly credential?: {
    readonly providerId: string
    readonly label: string
    readonly held: boolean
  }
}
type FleetProviderRecord = FleetProvisioningProvider & {
  readonly runnable: boolean
}
type FleetProvisioningProgressEvent = {
  readonly state: FleetProvisioningOperationState
  readonly at: string
  readonly message?: string
  readonly link?: string
}
type FleetProvisioningOperation = {
  readonly operationId: string
  readonly personId: string
  readonly providerId: string
  readonly computerId: string
  readonly displayName?: string
  readonly state: FleetProvisioningOperationState
  readonly progress: ReadonlyArray<FleetProvisioningProgressEvent>
  readonly createdAt: string
  readonly updatedAt: string
  readonly error?: GatewayRecord
}
type FleetComputerView = Schema.Schema.Type<typeof FleetComputerViewSchema>
type FleetComputerNetwork = Schema.Schema.Type<
  typeof FleetComputerNetworkSchema
>
type FleetHostedNetwork = Schema.Schema.Type<typeof FleetHostedNetworkSchema>

type FleetProvisioningProviderRegistryApi = {
  readonly listProviders: () => Effect.Effect<
    ReadonlyArray<FleetProvisioningProvider>,
    GatewayUnknownValue
  >
}
export class FleetProvisioningProviderRegistry extends EffectContext.Service<
  FleetProvisioningProviderRegistry,
  FleetProvisioningProviderRegistryApi
>()("@outer/distro/FleetProvisioningProviderRegistry") {}

type FleetProvisioningServiceApi = {
  readonly storeNetworkCredential: (input: {
    readonly personId: string
    readonly pluginId: string
    readonly credential: FleetNetworkCredentialInput
  }) => Effect.Effect<FleetNetworkCredentialStatus, Error, Crypto.Crypto>
  readonly networkCredentialStatus: (input: {
    readonly personId: string
    readonly pluginId: string
  }) => Effect.Effect<FleetNetworkCredentialStatus, Error, Crypto.Crypto>
  readonly listProviders: (input?: {
    readonly personId: string
  }) => Effect.Effect<
    ReadonlyArray<FleetProviderRecord>,
    GatewayUnknownValue,
    Crypto.Crypto
  >
  readonly hostedNetworks: () => Effect.Effect<
    ReadonlyArray<FleetHostedNetwork>
  >
  readonly addComputer: (input: {
    readonly personId: string
    readonly computer: FleetAddComputerInput
  }) => Effect.Effect<
    FleetProvisioningOperation,
    Error | PlatformError,
    FleetInstallRequirements
  >
  readonly getOperation: (input: {
    readonly personId: string
    readonly operationId: string
  }) => Effect.Effect<FleetProvisioningOperation | null>
  readonly listOperations: (input: {
    readonly personId: string
  }) => Effect.Effect<ReadonlyArray<FleetProvisioningOperation>>
  readonly listComputers: (input: {
    readonly personId: string
  }) => Effect.Effect<ReadonlyArray<FleetComputerView>, GatewayUnknownValue>
  readonly computerNetwork: (input: {
    readonly personId: string
    readonly computerId: string
  }) => Effect.Effect<FleetComputerNetwork, GatewayUnknownValue, Crypto.Crypto>
  readonly destroyComputer: (input: {
    readonly personId: string
    readonly destroy: FleetDestroyComputerInput
  }) => Effect.Effect<void, GatewayUnknownValue>
  readonly destroyRemovedComputer: (input: {
    readonly personId: string
    readonly computerId: string
  }) => Effect.Effect<boolean, GatewayUnknownValue>
}
export class FleetProvisioningService extends EffectContext.Service<
  FleetProvisioningService,
  FleetProvisioningServiceApi
>()("@outer/distro/FleetProvisioningService") {}

function nowIso() {
  return new Date().toISOString()
}

function dedupeProviders(
  providers: ReadonlyArray<FleetProvisioningProvider>,
): ReadonlyArray<FleetProvisioningProvider> {
  return [
    ...new Map(
      providers.map((provider) => [provider.providerId, provider]),
    ).values(),
  ].sort((left, right) => left.providerId.localeCompare(right.providerId))
}

function providersFromPluginIndex(index: PluginContributionIndexApi) {
  return activeInfrastructureHostProviders(index).pipe(
    Effect.map((active) =>
      active.map(({ declaration, contribution, artifact }) => {
        const provider: Types.Mutable<FleetProvisioningProvider> = {
          providerId: declaration.providerId,
          providerKind: declaration.providerKind,
          displayName: declaration.displayName,
          source: "plugin",
          module: declaration.module,
          exportName: declaration.exportName,
          pluginKey: contribution.pluginKey,
          artifactKey: contribution.artifactKey,
          pluginId: artifact.pluginId,
        }
        if (declaration.setup !== undefined) provider.setup = declaration.setup
        if (declaration.account !== undefined)
          provider.credential = {
            providerId: artifact.pluginId,
            label: `${declaration.displayName} account`,
            held: false,
          }
        return provider
      }),
    ),
  )
}

export const fleetProvisioningProviderRegistryFromPluginContributionsLayer =
  Layer.effect(
    FleetProvisioningProviderRegistry,
    Effect.gen(function* () {
      const index = yield* PluginContributionIndex
      return FleetProvisioningProviderRegistry.of({
        listProviders: () =>
          providersFromPluginIndex(index).pipe(Effect.map(dedupeProviders)),
      })
    }),
  )

function findProvider(
  providers: ReadonlyArray<FleetProvisioningProvider>,
  providerId: string,
) {
  const provider = providers.find(
    (candidate) => candidate.providerId === providerId,
  )
  return provider
    ? Effect.succeed(provider)
    : Effect.fail(
        new FleetProviderUnavailableError({
          providerId,
          message: `Infrastructure-host provider "${providerId}" is not installed.`,
        }),
      )
}

function errorPayload(error: GatewayUnknownValue): GatewayRecord {
  if (error instanceof Error)
    return { _tag: error.name, message: error.message }
  return { _tag: "UnknownError", message: String(error) }
}

function operation(input: {
  readonly personId: string
  readonly providerId: string
  readonly computerId: string
  readonly displayName?: string
  readonly message?: string
}): FleetProvisioningOperation {
  const at = nowIso()
  const started: FleetProvisioningOperation = {
    operationId: `fleet-provision:${crypto.randomUUID()}`,
    personId: input.personId,
    providerId: input.providerId,
    computerId: input.computerId,
    state: "provisioning",
    progress: [
      input.message === undefined
        ? { state: "provisioning", at }
        : { state: "provisioning", at, message: input.message },
    ],
    createdAt: at,
    updatedAt: at,
  }
  return input.displayName === undefined
    ? started
    : { ...started, displayName: input.displayName }
}

function transition(
  value: FleetProvisioningOperation,
  state: FleetProvisioningOperationState,
  message?: string,
  error?: GatewayUnknownValue,
  link?: string,
): FleetProvisioningOperation {
  const at = nowIso()
  const said: FleetProvisioningProgressEvent = message
    ? { state, at, message }
    : { state, at }
  const step: FleetProvisioningProgressEvent = link ? { ...said, link } : said
  const next: FleetProvisioningOperation = {
    ...value,
    state,
    updatedAt: at,
    progress: [...value.progress, step],
  }
  return error ? { ...next, error: errorPayload(error) } : next
}

function answerStep(
  answer: Exclude<ComputerNetworkAnswer, { readonly state: "joined" }>,
  input: { readonly name: string; readonly label: string },
) {
  if (answer.state === "needs_you")
    return {
      state: "needs_you" as const,
      message: answer.message,
      link: answer.url,
    }
  if (answer.state === "failed")
    return {
      state: "joining" as const,
      message: `${input.label} on ${input.name} stopped and starts again by itself: ${answer.reason}`,
      link: undefined,
    }
  return {
    state: "joining" as const,
    message: answer.message ?? `${input.name} is starting ${input.label}.`,
    link: undefined,
  }
}

function generatedComputerId(providerId: string) {
  return durableIdentityBase64Url("outer.fleet-runtime-computer.v1", [
    providerId,
    crypto.randomUUID(),
  ]).pipe(
    Effect.map(
      (identity) =>
        `computer_${identity
          .toLowerCase()
          .replace(/[^a-z0-9]+/gu, "")
          .slice(0, 40)}`,
    ),
  )
}

const HOST_CAPACITY_BY_SIZE = {
  default: undefined,
  s: {
    cpuMillis: 2_000,
    memoryBytes: 4_000_000_000,
    persistentBytes: 40_000_000_000,
  },
  m: {
    cpuMillis: 4_000,
    memoryBytes: 8_000_000_000,
    persistentBytes: 80_000_000_000,
  },
  l: {
    cpuMillis: 8_000,
    memoryBytes: 16_000_000_000,
    persistentBytes: 160_000_000_000,
  },
} satisfies Record<
  FleetAddComputerInput["size"],
  InfrastructureHostSpec["capacity"]
>

function hostedComputerView(input: {
  readonly host: InfrastructureHostRecord
  readonly receipts: ReadonlyArray<InfrastructureHostOpReceipt>
}): FleetComputerView | null {
  const computerId = input.host.labels[HOSTED_COMPUTER_LABEL]
  const providerId = input.host.labels[HOSTED_PROVIDER_LABEL]
  if (computerId === undefined || providerId === undefined) return null
  return {
    providerId,
    computerId,
    host: input.host,
    gatewayUrl: input.host.endpoints.gatewayUrl ?? null,
    receipts: [...input.receipts],
  }
}

export const fleetProvisioningServiceLayer = Layer.effect(
  FleetProvisioningService,
  Effect.gen(function* () {
    const registry = yield* FleetProvisioningProviderRegistry
    const secretStore = yield* RuntimeSecretStoreService
    const roster = yield* FleetRosterCrypto
    const hosts = yield* InfrastructureHostProvider
    const accountServices =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof personHasPluginAccount>>
      >()
    const users = yield* Effect.serviceOption(OuterUsersRepository)
    const isHostOwner = (personId: string) =>
      Option.isNone(users)
        ? Effect.succeed(true)
        : users.value.getServerSettings(null).pipe(
            Effect.map(
              (settings) =>
                settings.hostOwnerPersonId === null ||
                settings.hostOwnerPersonId === personId,
            ),
            Effect.orElseSucceed(() => false),
          )
    const requireHostOwner = (personId: string, providerId = "") =>
      isHostOwner(personId).pipe(
        Effect.flatMap((allowed) =>
          allowed
            ? Effect.void
            : Effect.fail(
                new FleetProviderUnavailableError({
                  providerId,
                  message:
                    "Only this computer's owner may manage hosted computers with its provider accounts.",
                }),
              ),
        ),
      )
    const operations = yield* Ref.make<
      ReadonlyMap<string, FleetProvisioningOperation>
    >(new Map())
    const layerScope = yield* Effect.scope

    const providers = () =>
      registry.listProviders().pipe(Effect.map(dedupeProviders))
    const distributionPlugins = Effect.serviceOption(
      ProductDistributionService,
    ).pipe(
      Effect.map((distribution) =>
        Option.match(distribution, {
          onNone: (): ReadonlyArray<ProductDistributionPlugin> => [],
          onSome: (held) => held.plugins,
        }),
      ),
    )
    const announceShown = yield* shownChangeAnnouncer
    const saveOperation = (value: FleetProvisioningOperation) =>
      Ref.update(operations, (current) =>
        new Map(current).set(value.operationId, value),
      ).pipe(
        Effect.andThen(
          announceShown({
            scope: "person",
            id: value.personId,
            subject: RECORDS_CHANGED_HOSTED_SETUP_SUBJECT,
          }),
        ),
      )
    const ownedHosts = (personId: string) =>
      hosts.listHosts({ labels: { [HOSTED_PERSON_LABEL]: personId } }).pipe(
        Effect.map((listed) =>
          listed.flatMap((host) => {
            const view = hostedComputerView({ host, receipts: [] })
            return view === null ? [] : [view]
          }),
        ),
      )
    const ownedView = (personId: string, computerId: string) =>
      ownedHosts(personId).pipe(
        Effect.map(
          (views) =>
            views.find((view) => view.computerId === computerId) ?? null,
        ),
      )

    const pairingService = Effect.gen(function* () {
      const pairing = yield* Effect.serviceOption(ComputerPairingService)
      if (Option.isNone(pairing))
        return yield* Effect.fail(
          new FleetPairingUnavailableError({
            message:
              "Pairing a provisioned computer requires the computer-pairing service.",
          }),
        )
      return pairing.value
    })

    const runHostedSetup = (input: {
      readonly spec: InfrastructureHostSpec
      readonly network: HostedNetworkOption
      readonly credential: Redacted.Redacted | undefined
      readonly execKey: InfrastructureHostExecKey
      readonly computerId: string
      readonly name: string
      readonly providerName: string
      readonly fresh: boolean
      readonly stock:
        | {
            readonly release: ThisComputerGatewayRelease
            readonly releaseAssetsUrl: string
          }
        | undefined
      readonly record: (
        state: FleetProvisioningOperationState,
        message: string,
        error?: GatewayUnknownValue,
        link?: string,
      ) => Effect.Effect<void>
    }) =>
      Effect.gen(function* () {
        const label = input.network.label
        const said = yield* Ref.make("")
        const joined = yield* Ref.make(false)
        const made = yield* Ref.make(false)
        const paired = yield* Ref.make(false)
        const removed = hosts
          .destroyHost(
            input.spec.hostId,
            `fleet-setup-failed:${input.computerId}`,
          )
          .pipe(
            Effect.as(`${input.name} was removed from ${input.providerName}.`),
            Effect.catch((cause) =>
              Ref.get(made).pipe(
                Effect.map((existed) =>
                  cause._tag === "InfrastructureHostProviderError" &&
                  cause.code === "infrastructure_host_not_found"
                    ? ""
                    : existed
                      ? `${input.name} could not be removed from ${input.providerName}; remove it there.`
                      : `If ${input.providerName} shows a computer made for ${input.name}, remove it there.`,
                ),
              ),
            ),
            Effect.flatMap((outcome) =>
              Ref.get(joined).pipe(
                Effect.map((onNetwork) =>
                  [
                    outcome,
                    onNetwork
                      ? `It had joined ${label}; remove it there too.`
                      : "",
                  ]
                    .filter((part) => part !== "")
                    .join(" "),
                ),
              ),
            ),
          )
        yield* Effect.gen(function* () {
          const report = (answer: ComputerNetworkAnswer) =>
            Effect.gen(function* () {
              if (answer.state === "joined") return
              const step = answerStep(answer, { name: input.name, label })
              const key = JSON.stringify(step)
              if ((yield* Ref.getAndSet(said, key)) === key) return
              yield* input.record(
                step.state,
                step.message,
                undefined,
                step.link,
              )
            })
          const provisioned = yield* hosts.provisionHost(input.spec, {
            optionId: input.network.optionId,
            credential: input.credential,
            execKey: input.execKey,
          })
          yield* Ref.set(made, true)
          if (input.stock !== undefined) {
            const target =
              provisioned.host.labels[
                INFRASTRUCTURE_HOST_GATEWAY_TARGET_LABEL
              ] ??
              (yield* new FleetProviderNotRunnableError({
                providerId: input.providerName,
                message:
                  "The provider made the hosted computer from its own image but did not say which Linux Gateway it runs.",
              }))
            yield* input.record(
              "installing",
              `Installing Outer ${input.stock.release.catalog.releaseVersion} on ${input.name}.`,
            )
            yield* hosts.updateHost(input.spec.hostId, {
              requestId: `fleet-install:${input.computerId}`,
              execKey: input.execKey,
              step: {
                _tag: "install",
                target: yield* fetchHostedGatewayTarget({
                  releaseAssetsUrl: input.stock.releaseAssetsUrl,
                  release: input.stock.release,
                  target,
                }),
                probationSeconds: HOSTED_UPDATE_PROBATION_SECONDS,
              },
            })
          }
          const answer = yield* awaitHostedNetwork({
            first: provisioned.network,
            read: hosts
              .networkStatus(input.spec.hostId, {
                optionId: input.network.optionId,
                execKey: input.execKey,
              })
              .pipe(Effect.map((read) => read.network)),
            report,
            name: input.name,
            label,
          })
          yield* Ref.set(joined, true)
          yield* input.record(
            "enrolling",
            `${input.name} is on ${label} at ${answer.address}; this computer is pairing with it.`,
          )
          yield* approveProvisionedComputer({
            address: answer.address,
            computerId: input.computerId,
            optionId: input.network.optionId,
          })
          yield* Ref.set(paired, true)
          yield* input.record(
            "paired",
            `${input.name} is paired with this computer and reached at ${answer.address}.`,
          )
        }).pipe(
          Effect.catchCause((cause) => {
            const error = Cause.squash(cause)
            return Effect.gen(function* () {
              if (!input.fresh || (yield* Ref.get(paired))) return ""
              return yield* removed
            }).pipe(
              Effect.flatMap((after) =>
                input.record(
                  "failed",
                  [
                    `Setting up ${input.name} on ${input.providerName} did not finish: ${error instanceof Error ? error.message : String(error)}`,
                    after,
                  ]
                    .filter((part) => part !== "")
                    .join(" "),
                  error,
                ),
              ),
            )
          }),
        )
      })

    const approveProvisionedComputer = (input: ComputerProvisionInput) =>
      Effect.gen(function* () {
        const pairing = yield* pairingService
        return yield* pairing.provision(input).pipe(
          Effect.retry({
            schedule: Schedule.spaced("2 seconds"),
            while: (error) =>
              isComputerPairingError(error) && error.code === "unreachable",
          }),
          Effect.timeout(COMPUTER_PAIR_REQUEST_LIFETIME_MS),
        )
      })

    return FleetProvisioningService.of({
      storeNetworkCredential: ({ personId, pluginId, credential }) =>
        Effect.gen(function* () {
          const decoded = yield* Schema.decodeUnknownEffect(
            FleetNetworkCredentialInputSchema,
          )(credential)
          return yield* storeNetworkCredential({
            plugins: yield* distributionPlugins,
            secretStore,
            personId,
            optionId: pluginId,
            secretValue: decoded.secretValue,
          })
        }),
      networkCredentialStatus: ({ personId, pluginId }) =>
        networkCredentialStatus({ secretStore, personId, optionId: pluginId }),
      listProviders: (input) =>
        providers().pipe(
          Effect.flatMap(
            Effect.forEach(
              (provider) =>
                Effect.gen(function* () {
                  const credential = provider.credential
                  if (credential === undefined || input === undefined)
                    return { ...provider, runnable: true }
                  const ownerAllowed = yield* isHostOwner(input.personId)
                  const held = ownerAllowed
                    ? yield* personHasPluginAccount({
                        personId: input.personId,
                        pluginId: credential.providerId,
                      }).pipe(
                        Effect.provide(accountServices),
                        Effect.orElseSucceed(() => false),
                      )
                    : false
                  const capabilities =
                    ownerAllowed && held
                      ? yield* hosts
                          .capabilities(provider.providerId)
                          .pipe(
                            Effect.timeoutOption(PROVIDER_CAPABILITIES_TIMEOUT),
                            Effect.map(Option.getOrUndefined),
                          )
                      : undefined
                  return {
                    ...provider,
                    ...(capabilities === undefined ? {} : { capabilities }),
                    credential: { ...credential, held },
                    runnable: true,
                  }
                }),
              { concurrency: "unbounded" },
            ),
          ),
        ),
      hostedNetworks: () =>
        distributionPlugins.pipe(
          Effect.map((plugins) =>
            hostedNetworkOptions(plugins).map((network) => ({
              optionId: network.optionId,
              label: network.label,
              credential:
                network.credential === undefined
                  ? null
                  : { label: network.credential.label },
            })),
          ),
        ),
      addComputer: ({ personId, computer }) =>
        Effect.gen(function* () {
          yield* requireHostOwner(personId, computer.providerId)
          const provider = yield* findProvider(
            yield* providers(),
            computer.providerId,
          )
          const computerId =
            computer.computerId ??
            (yield* generatedComputerId(computer.providerId))
          const plugins = yield* distributionPlugins
          const network = yield* chosenHostedNetwork({
            plugins,
            optionId: computer.networkOption,
          })
          const credential =
            computer.joinWith === "credential"
              ? yield* networkCredentialFor({ secretStore, personId, network })
              : undefined
          const execKey = yield* ensureFleetSshClientKey({
            secretStore,
            personId,
            providerId: provider.credential?.providerId ?? provider.providerId,
          }).pipe(Effect.provideService(FleetRosterCrypto, roster))
          if (computer.imageRef === INFRASTRUCTURE_HOST_STOCK_IMAGE)
            return yield* new FleetProviderNotRunnableError({
              providerId: provider.providerId,
              message:
                "Leave the image out to start from the provider's own image; that name is not an image.",
            })
          const stock =
            computer.imageRef !== undefined
              ? undefined
              : yield* Effect.gen(function* () {
                  const notRunnable = (message: string) =>
                    new FleetProviderNotRunnableError({
                      providerId: provider.providerId,
                      message,
                    })
                  const release = yield* thisComputerGatewayRelease.pipe(
                    Effect.mapError((cause) => notRunnable(cause.message)),
                  )
                  const releaseAssetsUrl = yield* releaseAssetsAddress(
                    Option.getOrUndefined(
                      yield* Effect.serviceOption(ProductDistributionService),
                    ),
                  )
                  if (
                    releaseAssetsUrl === undefined ||
                    (release.catalog.hostedTargets ?? []).length === 0
                  )
                    return yield* notRunnable(
                      "This computer's release carries no Linux Gateway it can install on a hosted computer, so the hosted computer needs the gateway image it runs.",
                    )
                  return { release, releaseAssetsUrl }
                })
          const approver = yield* pairingService.pipe(
            Effect.flatMap((pairing) => pairing.info()),
          )
          const name = computer.displayName ?? computerId
          const marketplace = yield* hostedMarketplaceSetting
          const spec: InfrastructureHostSpec = {
            requestId: `fleet-provision:${computerId}`,
            hostId: decodeInfrastructureHostId(`host-${computerId}`),
            region: computer.region,
            size: computer.size,
            imageRef: computer.imageRef ?? INFRASTRUCTURE_HOST_STOCK_IMAGE,
            capacity: HOST_CAPACITY_BY_SIZE[computer.size],
            bootstrap: {
              environment: {
                [ProvisionedComputerPlace.computerId]: computerId,
                [ProvisionedComputerPlace.approverKey]:
                  approver.computer.computerKey.publicKeyMultibase,
                ...(computer.displayName === undefined
                  ? {}
                  : {
                      [ProvisionedComputerPlace.displayName]:
                        computer.displayName,
                    }),
                ...hostedNetworkOptionsSetting({ plugins, chosen: network }),
                ...marketplace,
              },
            },
            network: {
              publicIpv4: computer.network?.publicIpv4 ?? false,
              firewallProfile: "outer-host-default",
            },
            labels: {
              ...computer.labels,
              [HOSTED_COMPUTER_LABEL]: computerId,
              [HOSTED_PERSON_LABEL]: personId,
              [HOSTED_PROVIDER_LABEL]: provider.providerId,
              [HOSTED_NETWORK_LABEL]: network.optionId,
            },
          }
          const started = operation({
            personId,
            providerId: provider.providerId,
            computerId,
            displayName: name,
            message: `Making ${name} on ${provider.displayName}; it is reached through ${network.label}${credential === undefined ? ", which asks you to sign in once it starts" : `, joined with your ${network.credential?.label ?? "credential"}`}.`,
          })
          const current = yield* Ref.make(started)
          const record = (
            state: FleetProvisioningOperationState,
            message: string,
            error?: GatewayUnknownValue,
            link?: string,
          ) =>
            Ref.updateAndGet(current, (value) =>
              transition(value, state, message, error, link),
            ).pipe(Effect.flatMap(saveOperation))
          yield* saveOperation(started)
          yield* runHostedSetup({
            spec,
            network,
            credential,
            execKey,
            computerId,
            name,
            providerName: provider.displayName,
            fresh: computer.computerId === undefined,
            stock,
            record,
          }).pipe(Effect.forkIn(layerScope))
          return started
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof Error
              ? cause
              : new Error("Fleet Computer provisioning failed.", { cause }),
          ),
        ),
      getOperation: ({ personId, operationId }) =>
        Ref.get(operations).pipe(
          Effect.map((current) => {
            const held = current.get(operationId)
            return held?.personId === personId ? held : null
          }),
        ),
      listOperations: ({ personId }) =>
        Ref.get(operations).pipe(
          Effect.map((current) =>
            [...current.values()]
              .filter((held) => held.personId === personId)
              .toSorted((left, right) =>
                right.createdAt.localeCompare(left.createdAt),
              ),
          ),
        ),
      listComputers: ({ personId }) =>
        isHostOwner(personId).pipe(
          Effect.flatMap((allowed) =>
            allowed
              ? ownedHosts(personId).pipe(
                  Effect.map((views) =>
                    [...views].sort((left, right) =>
                      left.computerId < right.computerId
                        ? -1
                        : left.computerId > right.computerId
                          ? 1
                          : 0,
                    ),
                  ),
                )
              : Effect.succeed([]),
          ),
        ),
      computerNetwork: ({ personId, computerId }) =>
        Effect.gen(function* () {
          yield* requireHostOwner(personId)
          const view = yield* ownedView(personId, computerId)
          const optionId = view?.host.labels[HOSTED_NETWORK_LABEL]
          if (view === null || optionId === undefined)
            return yield* new FleetProviderUnavailableError({
              providerId: "",
              message:
                "This computer did not set up that hosted computer, so it cannot read its network over the provider's setup channel.",
            })
          const provider = (yield* providers()).find(
            (candidate) => candidate.providerId === view.providerId,
          )
          const execKey = yield* ensureFleetSshClientKey({
            secretStore,
            personId,
            providerId: provider?.credential?.providerId ?? view.providerId,
          }).pipe(Effect.provideService(FleetRosterCrypto, roster))
          const read = yield* hosts.networkStatus(view.host.hostId, {
            optionId,
            execKey,
          })
          return { computerId, optionId, network: read.network }
        }),
      destroyComputer: ({ personId, destroy }) =>
        Effect.gen(function* () {
          yield* requireHostOwner(personId)
          if (
            !(destroy.retainArchive ?? true) &&
            destroy.confirmation !== "destroy_substrate"
          ) {
            return yield* Effect.fail(
              new FleetDestroyRefusedError({
                computerId: destroy.computerId,
                message:
                  'Destroying substrate requires confirmation "destroy_substrate".',
              }),
            )
          }
          const current = yield* ownedView(personId, destroy.computerId)
          if (!current) return undefined
          yield* hosts.destroyHost(
            current.host.hostId,
            `fleet-destroy:${destroy.computerId}`,
          )
          yield* pairingService.pipe(
            Effect.flatMap((pairing) =>
              pairing.remove({ computerId: destroy.computerId }),
            ),
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "The destroyed hosted computer could not be taken off the person's computers; remove it on the Computers page.",
                { computerId: destroy.computerId, cause },
              ),
            ),
          )
          return undefined
        }),
      destroyRemovedComputer: ({ personId, computerId }) =>
        Effect.gen(function* () {
          if (!(yield* isHostOwner(personId))) return false
          const current = yield* ownedView(personId, computerId)
          if (current === null || current.host.observedState === "destroyed")
            return false
          yield* hosts.destroyHost(
            current.host.hostId,
            `fleet-removed:${computerId}`,
          )
          return true
        }),
    })
  }),
)
