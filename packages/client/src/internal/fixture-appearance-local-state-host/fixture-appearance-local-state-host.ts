import {
  DEFAULT_PRESENTATION_PREFERENCES,
  DEFAULT_THEME_SELECTION,
  EMPTY_THEME_LIBRARY,
} from "@outer/design-contract"
import { Layer, Schema } from "effect"

import { makeInMemoryOuterClientLocalStateHost } from "#internal/in-memory-local-state-host"
import {
  OuterClientAppearanceDocumentV1Schema,
  OuterClientLocalStateHost,
} from "#local-state-host"

const fixtureProfileUuids: ReadonlyArray<string> = Object.freeze([
  "00000000-0000-4000-8000-000000000101",
  "00000000-0000-4000-8000-000000000102",
])

const fixtureAppearanceDocument = Schema.decodeUnknownSync(
  OuterClientAppearanceDocumentV1Schema,
  { onExcessProperty: "error" },
)({
  version: 1,
  revision: 1,
  themeLibrary: EMPTY_THEME_LIBRARY,
  themeSelection: DEFAULT_THEME_SELECTION,
  presentationPreferences: DEFAULT_PRESENTATION_PREFERENCES,
})

const fixtureAppearanceJson = JSON.stringify({
  version: fixtureAppearanceDocument.version,
  revision: fixtureAppearanceDocument.revision,
  themeLibrary: fixtureAppearanceDocument.themeLibrary,
  themeSelection: fixtureAppearanceDocument.themeSelection,
  presentationPreferences: fixtureAppearanceDocument.presentationPreferences,
})

export const makeOuterClientFixtureAppearanceLocalStateHostLayer =
  (): Layer.Layer<OuterClientLocalStateHost> =>
    Layer.effect(
      OuterClientLocalStateHost,
      makeInMemoryOuterClientLocalStateHost({
        uuids: fixtureProfileUuids,
        initialAppearanceJson: fixtureAppearanceJson,
      }),
    )
