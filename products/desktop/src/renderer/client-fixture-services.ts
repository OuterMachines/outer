import { makeWebCrypto } from "@outer/utils/web-crypto"
import {
  OuterClientLocalStateHost,
  type OuterClientLocalStateHostService,
} from "@outer/client/local-state-host"
import {
  DEFAULT_PRESENTATION_PREFERENCES,
  DEFAULT_THEME_SELECTION,
  EMPTY_THEME_LIBRARY,
} from "@outer/design-contract"
import { Effect, Layer, Stream } from "effect"
import { makeOuterClientDesktopAppearanceEnvironmentLayer } from "@outer/client/desktop-shell"
import * as Crypto from "@outer/utils/crypto"

const fixtureAppearance = {
  version: 1 as const,
  _tag: "present" as const,
  document: {
    version: 1 as const,
    revision: 1,
    themeLibrary: EMPTY_THEME_LIBRARY,
    themeSelection: DEFAULT_THEME_SELECTION,
    presentationPreferences: DEFAULT_PRESENTATION_PREFERENCES,
  },
}

const localStateHost: OuterClientLocalStateHostService = {
  readAppearance: Effect.succeed(fixtureAppearance),
  compareAndSetAppearance: () => Effect.die("unused fixture mutation"),
  appearanceChanges: Stream.concat(
    Stream.succeed(fixtureAppearance),
    Stream.never,
  ),
  resetCorruptAppearance: Effect.die("unused fixture reset"),
  allocateThemeProfileId: Effect.die("unused fixture allocation"),
}

export const desktopClientFixtureServicesLayer = Layer.mergeAll(
  Layer.succeed(Crypto.Crypto, makeWebCrypto(globalThis.crypto)),
  Layer.succeed(OuterClientLocalStateHost, localStateHost),
  makeOuterClientDesktopAppearanceEnvironmentLayer,
)
