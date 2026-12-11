import {
  managedPolicyUnavailable,
  OuterClientManagedPolicy,
} from "#managed-policy-data"
import type { OnboardingContinuation } from "#onboarding-continuation"
import type { OnboardingAccountHistory } from "#onboarding-host"
import {
  OuterClientComputerSetup,
  computerSetupUnavailable,
} from "#computer-setup-data"
import {
  OuterClientComputerStorage,
  computerStorageUnavailable,
} from "#computer-storage-data"
import { OuterClientDictation, dictationUnavailable } from "#dictation-data"
import {
  OuterClientImageServices,
  imageServicesUnavailable,
} from "#image-services-data"
import { OuterClientAppPlaces, appPlacesUnavailable } from "#app-places-data"
import {
  OuterClientNetworkOptions,
  networkOptionsUnavailable,
} from "#network-options-data"
import {
  OuterClientHostedSetup,
  hostedSetupUnavailable,
} from "#hosted-setup-data"
import {
  OuterClientSignupPolicy,
  signupPolicyUnavailable,
} from "#signup-policy-data"
import {
  OuterClientMemberAccounts,
  memberAccountsUnavailable,
} from "#member-accounts-data"
import {
  OuterClientKeyboardShortcuts,
  keyboardShortcutsUnavailable,
} from "#keyboard-shortcuts-data"
import { OuterClientUsage, usageUnavailable } from "#usage-data"
import {
  OuterClientSpacePlugins,
  spacePluginsUnavailable,
} from "#space-plugins-data"
import { OuterClientVault, vaultUnavailable } from "#vault-data"
import {
  makeConstellationHost,
  ProductReadFamilyCatalog,
  type ConstellationHost,
  type ConstellationPartitionProducer,
  type PartitionIdentity,
} from "@outer/constellation"
import { type ReactDomCommandKeymapV1 } from "@outer/constellation/react-dom"
import { Cause, Effect, Exit, Layer, Queue, Scope } from "effect"

import type { OuterHostAppearanceEnvironment } from "#host"
import type { OuterClientLocalStateHost } from "#local-state-host"
import {
  type OuterClientApplicationAppearanceBinding,
  makeOuterClientApplicationAppearance,
} from "#internal/application-appearance"
import { OuterClientAppearanceSettingsOwner } from "#internal/appearance-settings-owner"

import { makeOuterClientApplicationSurfaceCatalog } from "#bootstrap-surfaces"
import {
  type OuterClientServerReadinessInput,
  type OuterClientShellMode,
  type ClientGateBinding,
  makeClientGate,
} from "#internal/client-gate"
import {
  type OuterClientMountHandle,
  makeClientRuntime,
} from "#internal/client-runtime"
import {
  type OuterClientRoutePresentation,
  makeOuterClientRoutePresentation,
} from "#internal/route-presentation"
import { makeOuterRootViewNavigationOwner } from "#internal/root-view-navigation"
import {
  OuterClientSpaceNavigation,
  type OuterClientSpaceNavigationService,
} from "#internal/space-navigation"
import {
  OuterClientSettingsNavigation,
  type OuterClientSettingsNavigationService,
} from "#internal/settings-command"
import {
  OuterClientAppSidebar,
  type OuterClientAppSidebarService,
} from "#internal/app-sidebar-command"
import { currentCommandShortcuts } from "#internal/command-shortcut-presentation"
import {
  installSessionCommandShortcuts,
  makeOuterClientSessionCatalogStore,
  type OuterClientSessionCatalogStore,
} from "#internal/session-catalog"
import {
  type OuterClientPresentationCellHost,
  makeOuterClientPresentationCellHost,
} from "#internal/presentation-cell-host"
import {
  type OuterClientUiDocumentHost,
  makeOuterClientUiDocumentHost,
} from "#internal/ui-document-host"
import type { OuterClientSpaceCatalog } from "#internal/client-root-contract"
import type { OuterClientRootSurfaceResidence } from "#internal/root-surface-residence"
import { OuterClientPlugins, pluginsUnavailable } from "#internal/plugins"
import { OuterClientComputers, computersUnavailable } from "#internal/computers"
import { OuterClientSetup } from "#internal/setup"
import { setupUnavailable } from "#internal/setup-contract"
import { OuterClientCreation, creationFailure } from "#creation-data"
import * as Crypto from "@outer/utils/crypto"

interface OuterClientApplicationComposition<PartitionError, Requirements> {
  readonly host: ConstellationHost<PartitionError, Requirements>
  readonly handle: OuterClientMountHandle<PartitionError, Requirements>
  readonly appearance: OuterClientApplicationAppearanceBinding
  readonly presentationCellHost: OuterClientPresentationCellHost
  readonly uiDocumentHost: OuterClientUiDocumentHost
}

interface MakeOuterClientApplicationCompositionOptions<
  Services,
  PartitionError,
  Requirements,
> {
  readonly shellMode: OuterClientShellMode
  readonly initialServer: OuterClientServerReadinessInput
  readonly partitionProducer: ConstellationPartitionProducer<
    Services,
    PartitionError,
    Requirements
  >
  readonly releasePresentation: Effect.Effect<void>
  readonly rootSurfaceResidence?: OuterClientRootSurfaceResidence
  readonly routePresentation?: OuterClientRoutePresentation
  readonly commandKeymap?: ReactDomCommandKeymapV1
  readonly spaceCatalog?: OuterClientSpaceCatalog
  readonly sessionCatalog?: OuterClientSessionCatalogStore
  readonly onboardingContinuation?: OnboardingContinuation
  readonly onboardingAccountHistory?: OnboardingAccountHistory
  readonly onboardingConversationPreview?: boolean
  readonly gatewayOrigin?: string
  readonly onReady?: () => void
}

const makeOuterClientPartitionLayer = <Services, PartitionError>(
  layer: Layer.Layer<Services, PartitionError>,
  appearanceSettingsOwner: OuterClientApplicationAppearanceBinding["settingsOwner"],
  spaceNavigation: OuterClientSpaceNavigationService,
  appSidebar: OuterClientAppSidebarService,
  settingsNavigation: OuterClientSettingsNavigationService,
): Layer.Layer<
  | Services
  | OuterClientAppearanceSettingsOwner
  | OuterClientSpaceNavigation
  | OuterClientAppSidebar
  | OuterClientSettingsNavigation
  | OuterClientDictation
  | OuterClientImageServices
  | OuterClientManagedPolicy
  | OuterClientSignupPolicy
  | OuterClientMemberAccounts
  | OuterClientComputerSetup
  | OuterClientAppPlaces
  | OuterClientComputerStorage
  | OuterClientNetworkOptions
  | OuterClientHostedSetup
  | OuterClientUsage
  | OuterClientSpacePlugins
  | OuterClientVault
  | OuterClientKeyboardShortcuts
  | OuterClientPlugins
  | OuterClientComputers
  | OuterClientCreation
  | OuterClientSetup,
  PartitionError
> =>
  Layer.mergeAll(
    Layer.succeed(OuterClientCreation, {
      chooseFolder: () => Effect.fail(creationFailure()),
      observe: () => Effect.fail(creationFailure()),
      create: () => Effect.fail(creationFailure()),
      accountFolders: () => Effect.fail(creationFailure()),
      spaces: () => Effect.fail(creationFailure()),
      attachFolder: () => Effect.fail(creationFailure()),
      removeFolder: () => Effect.fail(creationFailure()),
      renameFolder: () => Effect.fail(creationFailure()),
      listFolderMirrors: () => Effect.fail(creationFailure()),
      inspectFolderMirror: () => Effect.fail(creationFailure()),
      bindFolderMirror: () => Effect.fail(creationFailure()),
      unbindFolderMirror: () => Effect.fail(creationFailure()),
      updateFolderMirror: () => Effect.fail(creationFailure()),
      syncFolderMirror: () => Effect.fail(creationFailure()),
      setFolderAuthority: () => Effect.fail(creationFailure()),
      listFolderFiles: () => Effect.fail(creationFailure()),
      readFolderFile: () => Effect.fail(creationFailure()),
      mutateFolderFiles: () => Effect.fail(creationFailure()),
      deleteSpace: () => Effect.fail(creationFailure()),
      spaceFolder: () => Effect.fail(creationFailure()),
      uploadStep: () =>
        Effect.succeed({
          kind: "refused",
          code: "unreachable",
          message: creationFailure().message,
        }),
    }),
    Layer.succeed(OuterClientDictation, {
      observe: () => Effect.fail(dictationUnavailable("dictation-unavailable")),
      select: () => Effect.fail(dictationUnavailable("dictation-unavailable")),
      transcribe: () =>
        Effect.fail(dictationUnavailable("dictation-unavailable")),
    }),
    Layer.succeed(OuterClientImageServices, {
      observe: () => Effect.fail(imageServicesUnavailable()),
    }),
    Layer.succeed(OuterClientAppPlaces, {
      list: Effect.fail(appPlacesUnavailable()),
      inSpace: () => Effect.fail(appPlacesUnavailable()),
      pair: () =>
        Effect.fail({ message: "This Outer is not connected right now." }),
      changed: Effect.never,
      readAgain: Effect.void,
    }),
    Layer.succeed(OuterClientComputerSetup, {
      observe: () => Effect.fail(computerSetupUnavailable()),
      send: () =>
        Effect.fail({ message: "This Outer is not connected right now." }),
    }),
    Layer.succeed(OuterClientComputerStorage, {
      observe: () => Effect.fail(computerStorageUnavailable()),
      refresh: () => Effect.fail(computerStorageUnavailable()),
    }),
    Layer.succeed(OuterClientNetworkOptions, {
      observe: () => Effect.fail(networkOptionsUnavailable()),
      change: () => Effect.fail(networkOptionsUnavailable()),
      read: () => Effect.fail(networkOptionsUnavailable()),
      follow: () => Effect.fail(networkOptionsUnavailable()),
    }),
    Layer.succeed(OuterClientHostedSetup, {
      choices: Effect.fail(hostedSetupUnavailable()),
      computers: Effect.fail(hostedSetupUnavailable()),
      operations: Effect.fail(hostedSetupUnavailable()),
      observe: () => Effect.fail(hostedSetupUnavailable()),
      start: () => Effect.fail(hostedSetupUnavailable()),
      destroy: () => Effect.fail(hostedSetupUnavailable()),
    }),
    Layer.succeed(OuterClientManagedPolicy, {
      observe: () => Effect.fail(managedPolicyUnavailable()),
      observeOrganizations: () => Effect.fail(managedPolicyUnavailable()),
      changeOrganization: () =>
        Effect.fail({ message: "This Outer is not connected right now." }),
    }),
    Layer.succeed(OuterClientSignupPolicy, {
      observe: () => Effect.fail(signupPolicyUnavailable()),
      setEnabled: () => Effect.fail(signupPolicyUnavailable()),
      createInvite: () => Effect.fail(signupPolicyUnavailable()),
    }),
    Layer.succeed(OuterClientMemberAccounts, {
      observe: () => Effect.fail(memberAccountsUnavailable()),
      change: () => Effect.fail(memberAccountsUnavailable()),
      refresh: Effect.fail(memberAccountsUnavailable()),
    }),
    Layer.succeed(OuterClientUsage, {
      read: () => Effect.fail(usageUnavailable()),
    }),
    Layer.succeed(OuterClientSpacePlugins, {
      command: () => Effect.fail(spacePluginsUnavailable()),
      changes: Effect.succeed(undefined),
    }),
    Layer.succeed(OuterClientVault, {
      command: () => Effect.fail(vaultUnavailable("unavailable")),
    }),
    Layer.succeed(OuterClientKeyboardShortcuts, {
      observe: () => Effect.fail(keyboardShortcutsUnavailable()),
      set: () => Effect.fail(keyboardShortcutsUnavailable()),
      reset: () => Effect.fail(keyboardShortcutsUnavailable()),
    }),
    Layer.succeed(OuterClientPlugins, {
      observe: () => Effect.fail(pluginsUnavailable("plugins-unavailable")),
      install: () => Effect.fail(pluginsUnavailable("plugins-unavailable")),
      uninstall: () => Effect.fail(pluginsUnavailable("plugins-unavailable")),
      rollback: () => Effect.fail(pluginsUnavailable("plugins-unavailable")),
      editCopy: () => Effect.fail(pluginsUnavailable("plugins-unavailable")),
      setEnabledInSpace: () =>
        Effect.fail(pluginsUnavailable("plugins-unavailable")),
      setup: () => Effect.fail(pluginsUnavailable("plugins-unavailable")),
      settings: () => Effect.fail(pluginsUnavailable("plugins-unavailable")),
      link: () => Effect.fail(pluginsUnavailable("plugins-unavailable")),
      grantPermissions: () =>
        Effect.fail(pluginsUnavailable("plugins-unavailable")),
      accounts: () => Effect.fail(pluginsUnavailable("plugins-unavailable")),
      folder: () => Effect.fail(pluginsUnavailable("plugins-unavailable")),
      update: () => Effect.fail(pluginsUnavailable("plugins-unavailable")),
      refreshMarketplaces: () =>
        Effect.fail(pluginsUnavailable("plugins-unavailable")),
      marketplace: () => Effect.fail(pluginsUnavailable("plugins-unavailable")),
    }),
    Layer.succeed(OuterClientSetup, {
      observeState: () => Effect.fail(setupUnavailable("setup-unavailable")),
      updateState: () => Effect.fail(setupUnavailable("setup-unavailable")),
      processors: () => Effect.fail(setupUnavailable("setup-unavailable")),
      processorChanges: Queue.dropping<void>(1),
      main: () => Effect.fail(setupUnavailable("setup-unavailable")),
      signIn: () => Effect.fail(setupUnavailable("setup-unavailable")),
    }),
    Layer.succeed(OuterClientComputers, {
      observe: () => Effect.fail(computersUnavailable("computers-unavailable")),
      updateComputer: () =>
        Effect.fail(computersUnavailable("computers-unavailable")),
      updateScheduling: () =>
        Effect.fail(computersUnavailable("computers-unavailable")),
      pair: () => Effect.fail(computersUnavailable("computers-unavailable")),
      makePairing: () =>
        Effect.fail(computersUnavailable("computers-unavailable")),
      pairingProgress: () =>
        Effect.fail(computersUnavailable("computers-unavailable")),
    }),
    layer,
    Layer.succeed(OuterClientAppearanceSettingsOwner, appearanceSettingsOwner),
    Layer.succeed(OuterClientSpaceNavigation, spaceNavigation),
    Layer.succeed(OuterClientAppSidebar, appSidebar),
    Layer.succeed(OuterClientSettingsNavigation, settingsNavigation),
  )

const preserveFinalizerCause = <A, E>(
  effect: Effect.Effect<A, E>,
): Effect.Effect<A> =>
  effect.pipe(
    Effect.catchCause((cause) =>
      // SAFETY: The enclosing Scope removes this typed channel while the private finalizer owner must preserve the original Cause object and ordering unchanged.
      // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- The enclosing Scope erases the typed channel while this private owner preserves the exact Cause object and ordering.
      Effect.failCause(cause as Cause.Cause<never>),
    ),
  )

const replayConstructionFailure = <CleanupError>(
  constructionCause: Cause.Cause<never>,
  cleanupExits: ReadonlyArray<Exit.Exit<void, CleanupError>>,
): Effect.Effect<never> => {
  const cause = cleanupExits.reduce<Cause.Cause<CleanupError>>(
    (combined, cleanup) =>
      Exit.isFailure(cleanup)
        ? Cause.combine(combined, cleanup.cause)
        : combined,
    constructionCause,
  )
  // SAFETY: Construction exposes no typed error channel; this terminal owner combines cleanup errors into the exact Cause tree that crosses as a defect without altering it.
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- Construction exposes no typed error channel; defects and cleanup Causes cross unchanged.
  return Effect.failCause(cause as Cause.Cause<never>)
}

const rollbackOuterClientApplicationComposition = (options: {
  readonly constructionCause: Cause.Cause<never>
  readonly releasePresentation: Effect.Effect<void>
  readonly provisionalGate: ClientGateBinding | undefined
  readonly applicationScope: Scope.Closeable
}): Effect.Effect<never> =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      const presentation = yield* Effect.exit(options.releasePresentation)
      const gate =
        options.provisionalGate === undefined
          ? Exit.void
          : yield* Effect.exit(options.provisionalGate.retire)
      const application = yield* Effect.exit(
        Scope.close(
          options.applicationScope,
          Exit.failCause(options.constructionCause),
        ),
      )
      return yield* replayConstructionFailure(options.constructionCause, [
        presentation,
        gate,
        application,
      ])
    }),
  )

export function makeOuterClientApplicationComposition<
  Services,
  PartitionError,
  Requirements,
>(
  options: MakeOuterClientApplicationCompositionOptions<
    Services,
    PartitionError,
    Requirements
  >,
): Effect.Effect<
  OuterClientApplicationComposition<PartitionError, Requirements>,
  never,
  | Scope.Scope
  | OuterClientLocalStateHost
  | OuterHostAppearanceEnvironment
  | Crypto.Crypto
> {
  return Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const applicationScope = yield* Scope.make("sequential")
      let handle:
        | OuterClientMountHandle<PartitionError, Requirements>
        | undefined
      let provisionalGate: ClientGateBinding | undefined
      const construction = yield* Effect.exit(
        Effect.gen(function* () {
          const rootViewNavigation = makeOuterRootViewNavigationOwner()
          const spaceNavigation: OuterClientSpaceNavigationService = {
            openSpace: (space, options) =>
              Effect.sync(() =>
                rootViewNavigation.catalog.openSpace(space, options),
              ),
          }
          const settingsNavigation: OuterClientSettingsNavigationService = {
            open: Effect.sync(() =>
              rootViewNavigation.catalog.open("/settings", ""),
            ),
          }
          yield* Scope.addFinalizer(
            applicationScope,
            Effect.sync(rootViewNavigation.invalidate),
          )
          const appearance = yield* restore(
            Scope.provide(applicationScope)(
              makeOuterClientApplicationAppearance(),
            ),
          )
          const appSidebar: OuterClientAppSidebarService = {
            toggle: Effect.sync(() => appearance.toggleAppSidebar()),
            toggleHidden: Effect.sync(() => appearance.toggleHideSidebar()),
          }
          const sessionCatalog =
            options.sessionCatalog ??
            makeOuterClientSessionCatalogStore({
              commandKeymap: options.commandKeymap ?? {
                version: 1,
                entries: [],
              },
              spaceCatalog: options.spaceCatalog ?? [],
            })
          const presentationCellHost = yield* restore(
            Scope.provide(applicationScope)(
              makeOuterClientPresentationCellHost.pipe(Effect.orDie),
            ),
          )
          const uiDocumentHost = yield* restore(
            Scope.provide(applicationScope)(makeOuterClientUiDocumentHost),
          )
          const routePresentation =
            options.routePresentation ??
            (yield* restore(makeOuterClientRoutePresentation()))
          const partitionProducer: ConstellationPartitionProducer<
            | Services
            | OuterClientAppearanceSettingsOwner
            | OuterClientSpaceNavigation
            | OuterClientAppSidebar,
            PartitionError,
            Requirements
          > = (identity) =>
            options.partitionProducer(identity).pipe(
              Effect.map((binding) =>
                Object.freeze({
                  layer: makeOuterClientPartitionLayer(
                    binding.layer,
                    appearance.settingsOwner,
                    spaceNavigation,
                    appSidebar,
                    settingsNavigation,
                  ),
                  retire: binding.retire,
                }),
              ),
            )
          const host = yield* restore(
            Scope.provide(applicationScope)(
              makeConstellationHost({
                readFamilies: ProductReadFamilyCatalog.make({
                  definitions: [],
                }),
                catalog: makeOuterClientApplicationSurfaceCatalog(
                  rootViewNavigation.catalog,
                  appearance,
                  presentationCellHost,
                  uiDocumentHost,
                  routePresentation,
                  routePresentation.route.projection,
                  sessionCatalog,
                  options.onReady,
                  options.onboardingConversationPreview,
                  options.onboardingAccountHistory,
                  options.onboardingContinuation,
                  options.gatewayOrigin,
                ),
                partitionProducer,
              }),
            ),
          )
          yield* restore(
            Scope.provide(applicationScope)(
              installSessionCommandShortcuts({
                application: host.application,
                catalog: sessionCatalog,
              }),
            ),
          )
          const rootSurfaceResidence = options.rootSurfaceResidence
          const mountRootSurface =
            rootSurfaceResidence === undefined
              ? undefined
              : (partitionIdentity: PartitionIdentity) =>
                  Scope.provide(applicationScope)(
                    rootSurfaceResidence.admit({
                      host,
                      partitionIdentity,
                      spaceCatalog: sessionCatalog
                        .get()
                        .spaceCatalog.map((space, index) => ({
                          ...space,
                          shortcut: currentCommandShortcuts(sessionCatalog).get(
                            `space.switch.${index + 1}`,
                          )?.label,
                        })),
                    }),
                  )
          const gate = yield* restore(
            makeClientGate({
              shellMode: options.shellMode,
              initialServer: options.initialServer,
            }),
          )
          provisionalGate = gate
          yield* Scope.addFinalizer(
            applicationScope,
            preserveFinalizerCause(gate.retire),
          )
          const completedHandle = yield* restore(
            makeClientRuntime({
              shellMode: options.shellMode,
              initialServer: options.initialServer,
              host,
              gate,
              applicationScope,
              unmount: options.releasePresentation,
              mountRootSurface,
              routePresentation,
              rootViewNavigation,
            }),
          )
          handle = completedHandle
          provisionalGate = undefined
          yield* Effect.addFinalizer(() =>
            preserveFinalizerCause(completedHandle.release),
          )
          return Object.freeze({
            host,
            handle: completedHandle,
            appearance,
            presentationCellHost,
            uiDocumentHost,
          })
        }),
      )
      if (Exit.isSuccess(construction)) return construction.value

      if (handle !== undefined) {
        const cleanup = yield* Effect.exit(handle.release)
        return yield* replayConstructionFailure(construction.cause, [cleanup])
      }

      return yield* rollbackOuterClientApplicationComposition({
        constructionCause: construction.cause,
        releasePresentation: options.releasePresentation,
        provisionalGate,
        applicationScope,
      })
    }),
  )
}
