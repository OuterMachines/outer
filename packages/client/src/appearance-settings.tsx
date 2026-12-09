import {
  useAction,
  useResource,
  useViewState,
} from "@outer/constellation/react-dom"
import { DEFAULT_PRESENTATION_PREFERENCES } from "@outer/design-contract"
import {
  AppearanceCards,
  Button,
  ColorSwatchPicker,
  Disclosure,
  SettingsControlSkeleton,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
} from "@outer/ui-react"
import { useState } from "react"
import {
  AppearanceEditApplyAction,
  OuterAppearanceSettingsDraftViewState,
} from "#internal/appearance-settings-actions"
import {
  type OuterAppearanceSettingsDraftEdit,
  type OuterAppearanceSettingsSurfaceInputSchema,
} from "#internal/appearance-settings-contract"
import { OUTER_IDENTITY_PALETTE } from "#internal/identity-palette"
import { OuterSetupMainResource, SetupMainAction } from "#internal/setup"
import type { SetupMainSpace } from "#internal/setup-contract"
import { OuterSpaceThreadResource } from "#internal/space-thread"
import { spaceThreadOutgoingColor } from "#internal/space-thread-contract"

function MessageAccentColorPicker({
  main,
  pending,
  onChange,
}: {
  readonly main: SetupMainSpace
  readonly pending: boolean
  readonly onChange: (color: string) => void
}) {
  const spaceThread = useResource(OuterSpaceThreadResource, {
    version: 1,
    space: main.slug,
  })
  const color =
    spaceThread.status === "ready" || spaceThread.status === "refreshing"
      ? spaceThreadOutgoingColor(spaceThread.value)
      : main.color
  return (
    <ColorSwatchPicker
      label="Accent color"
      options={OUTER_IDENTITY_PALETTE}
      value={color ?? undefined}
      disabled={pending}
      onChange={onChange}
    />
  )
}

type AppearanceSettingsInput =
  typeof OuterAppearanceSettingsSurfaceInputSchema.Type

const POLICIES = ["system", "on", "off"] as const
const POLICY_LABEL = { system: "System", on: "On", off: "Off" } as const
const DIFF_MARKERS = ["marker-and-fill", "marker-only"] as const
const DIFF_LABEL = {
  "marker-and-fill": "Marker + fill",
  "marker-only": "Markers only",
} as const
const SMOOTHINGS = ["system", "grayscale"] as const
const SMOOTHING_LABEL = { system: "System", grayscale: "Grayscale" } as const

const nextOf = <T,>(options: ReadonlyArray<T>, current: T): T =>
  options[(options.indexOf(current) + 1) % options.length] ?? current

const selectDraft = (snapshot: {
  readonly value: typeof OuterAppearanceSettingsDraftViewState.state.Type
}) => snapshot.value
export function OuterAppearanceSettings({
  input,
}: {
  readonly input: AppearanceSettingsInput
}) {
  const draft = useViewState(OuterAppearanceSettingsDraftViewState, selectDraft)
  const editApply = useAction(AppearanceEditApplyAction)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const saveMessageColor = useAction(SetupMainAction)
  const mainResource = useResource(OuterSetupMainResource, { version: 1 })
  const main =
    saveMessageColor.state.latest._tag === "succeeded"
      ? saveMessageColor.state.latest.value
      : mainResource.status === "ready" || mainResource.status === "refreshing"
        ? mainResource.value
        : undefined
  const document = draft.state.candidateDocument
  const applyEdit = (
    candidateDocument: typeof document,
    edit: OuterAppearanceSettingsDraftEdit,
  ) =>
    editApply.execute({
      version: 1,
      draftGeneration: draft.state.draftGeneration,
      candidateDocument,
      selectedProfileId: draft.state.selectedProfileId,
      edit,
    })
  const applyPresentation = (
    patch: Partial<typeof document.presentationPreferences>,
  ) => {
    const presentationPreferences = {
      ...document.presentationPreferences,
      ...patch,
    }
    applyEdit(
      { ...document, presentationPreferences },
      { _tag: "presentation-replacement", presentationPreferences },
    )
  }
  const presentation = document.presentationPreferences

  return (
    <div
      data-testid="outer-appearance-settings"
      data-surface-version={input.version}
      data-base-generation={draft.state.baseGeneration}
      data-draft-generation={draft.state.draftGeneration}
      data-document-revision={draft.state.baseDocument.revision}
      data-readiness="ready"
      data-dirty={draft.state.edits.length > 0 ? "true" : "false"}
      data-conflicted={draft.state.conflicted ? "true" : "false"}
      data-selected-appearance={document.themeSelection.appearance}
    >
      <SettingsPage
        title="Appearance"
        description="Choose your colors, display mode, and interface preferences."
      >
        <SettingsGroup label="Visual appearance" variant="page">
          <AppearanceCards
            value={document.themeSelection.appearance}
            onChange={(appearance) =>
              applyEdit(
                {
                  ...document,
                  themeSelection: { ...document.themeSelection, appearance },
                },
                { _tag: "appearance-selection", appearance },
              )
            }
          />
          <SettingsRow
            variant="page"
            title="Accent color"
            description="Choose your message bubble and app accent color."
            control={{
              kind: "custom",
              node:
                main === undefined ? (
                  <SettingsControlSkeleton control="swatches" />
                ) : (
                  <MessageAccentColorPicker
                    main={main}
                    pending={saveMessageColor.state.active.length > 0}
                    onChange={(color) => {
                      if (main) {
                        saveMessageColor.execute({
                          kind: "save_main",
                          slug: main.slug,
                          patch: { spaceColor: color },
                        })
                      }
                    }}
                  />
                ),
            }}
          />
          <SettingsRow
            variant="page"
            title="Hide sidebar"
            description="Reveal navigation when you hover at the left edge."
            control={{
              kind: "switch",
              checked: presentation.hideSidebar ?? false,
              onChange: (hideSidebar) => applyPresentation({ hideSidebar }),
            }}
          />
        </SettingsGroup>
        {saveMessageColor.state.latest._tag === "expected-failure" ? (
          <p role="alert">
            Could not save the message color. Please try again.
          </p>
        ) : null}
        <Disclosure
          label="Advanced"
          variant="plain"
          open={advancedOpen}
          onOpenChange={setAdvancedOpen}
          action={
            <Button
              variant="ghost"
              disabled={editApply.state.active.length > 0}
              onPress={() =>
                applyPresentation({
                  uiFontSizePx: DEFAULT_PRESENTATION_PREFERENCES.uiFontSizePx,
                  codeFontSizePx:
                    DEFAULT_PRESENTATION_PREFERENCES.codeFontSizePx,
                  pointerCursor: DEFAULT_PRESENTATION_PREFERENCES.pointerCursor,
                  reduceMotion: DEFAULT_PRESENTATION_PREFERENCES.reduceMotion,
                  reduceTransparency:
                    DEFAULT_PRESENTATION_PREFERENCES.reduceTransparency,
                  diffMarkers: DEFAULT_PRESENTATION_PREFERENCES.diffMarkers,
                  fontSmoothing: DEFAULT_PRESENTATION_PREFERENCES.fontSmoothing,
                })
              }
            >
              Reset to default
            </Button>
          }
        >
          <SettingsGroup label="Presentation" variant="page">
            <SettingsRow
              variant="page"
              title="UI font size"
              description="Set interface text from 12–18 px."
              control={{
                kind: "number",
                value: presentation.uiFontSizePx,
                min: 12,
                max: 18,
                step: 0.5,
                unit: "px",
                onChange: (uiFontSizePx) => applyPresentation({ uiFontSizePx }),
              }}
            />
            <SettingsRow
              variant="page"
              title="Code font size"
              description="Set code text from 10–24 px."
              control={{
                kind: "number",
                value: presentation.codeFontSizePx,
                min: 10,
                max: 24,
                step: 1,
                unit: "px",
                onChange: (codeFontSizePx) =>
                  applyPresentation({ codeFontSizePx }),
              }}
            />
            <SettingsRow
              variant="page"
              title="Pointer cursor"
              description="Show a pointer over interactive elements."
              control={{
                kind: "select",
                value: presentation.pointerCursor === "on" ? "On" : "Off",
                onPress: () =>
                  applyPresentation({
                    pointerCursor:
                      presentation.pointerCursor === "on" ? "off" : "on",
                  }),
              }}
            />
            <SettingsRow
              variant="page"
              title="Reduced motion"
              description="Follow the system, or reduce interface animation."
              control={{
                kind: "select",
                value: POLICY_LABEL[presentation.reduceMotion],
                onPress: () =>
                  applyPresentation({
                    reduceMotion: nextOf(POLICIES, presentation.reduceMotion),
                  }),
              }}
            />
            <SettingsRow
              variant="page"
              title="Reduced transparency"
              description="Follow the system, or simplify translucent materials."
              control={{
                kind: "select",
                value: POLICY_LABEL[presentation.reduceTransparency],
                onPress: () =>
                  applyPresentation({
                    reduceTransparency: nextOf(
                      POLICIES,
                      presentation.reduceTransparency,
                    ),
                  }),
              }}
            />
            <SettingsRow
              variant="page"
              title="Diff markers"
              description="Show changed lines with markers and fill, or markers only."
              control={{
                kind: "select",
                value: DIFF_LABEL[presentation.diffMarkers],
                onPress: () =>
                  applyPresentation({
                    diffMarkers: nextOf(DIFF_MARKERS, presentation.diffMarkers),
                  }),
              }}
            />
            <SettingsRow
              variant="page"
              title="Font smoothing"
              description="Use system rendering or grayscale smoothing."
              control={{
                kind: "select",
                value: SMOOTHING_LABEL[presentation.fontSmoothing],
                onPress: () =>
                  applyPresentation({
                    fontSmoothing: nextOf(
                      SMOOTHINGS,
                      presentation.fontSmoothing,
                    ),
                  }),
              }}
            />
          </SettingsGroup>
        </Disclosure>
        {editApply.state.latest._tag === "expected-failure" ? (
          <p role="alert">
            Could not save appearance preferences. Please try again.
          </p>
        ) : null}
      </SettingsPage>
    </div>
  )
}
