import { makeWebCrypto } from "@outer/utils/web-crypto"
import type {
  OuterHostApplicationActivity,
  OuterHostFocus,
} from "@outer/client/host"
import { OuterClientLocalStateHost } from "@outer/client/local-state-host"
import {
  DEFAULT_PRESENTATION_PREFERENCES,
  DEFAULT_THEME_SELECTION,
  EMPTY_THEME_LIBRARY,
} from "@outer/design-contract"
import { Context, Effect, Layer } from "effect"

import {
  makeShellAppearanceEnvironmentLayer,
  makeShellLocalStateHostLayer,
} from "@/client-desktop-shell"
import * as Crypto from "@outer/utils/crypto"

const defaultAppearanceDocument = Object.freeze({
  version: 1 as const,
  revision: 1,
  themeLibrary: EMPTY_THEME_LIBRARY,
  themeSelection: DEFAULT_THEME_SELECTION,
  presentationPreferences: DEFAULT_PRESENTATION_PREFERENCES,
})

const ensureDefaultAppearance = (
  context: Context.Context<OuterClientLocalStateHost>,
) =>
  Effect.gen(function* () {
    const localState = Context.get(context, OuterClientLocalStateHost)
    const current = yield* localState.readAppearance
    if (current._tag !== "absent") return
    yield* localState.compareAndSetAppearance({
      version: 1,
      expected: current,
      next: defaultAppearanceDocument,
    })
  })

const persistentLocalStateLayer = () =>
  makeShellLocalStateHostLayer().pipe(
    Layer.tap((context) => ensureDefaultAppearance(context).pipe(Effect.orDie)),
  )

export const makeOuterClientWebRendererHostLayer = (
  windowEnvironmentLayer: Layer.Layer<
    OuterHostApplicationActivity | OuterHostFocus
  >,
) =>
  Layer.mergeAll(
    Layer.succeed(Crypto.Crypto, makeWebCrypto(globalThis.crypto)),
    persistentLocalStateLayer(),
    makeShellAppearanceEnvironmentLayer(),
    windowEnvironmentLayer,
  )
