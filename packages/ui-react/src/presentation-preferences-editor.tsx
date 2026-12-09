import type { PresentationPreferences } from "@outer/design-contract"
import { NumberInput } from "@astryxdesign/core/NumberInput"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl"
import type { Schema } from "effect"
import { useId } from "react"

import {
  decodePresentationPreferencesEditorChange,
  type PresentationPreferencesEditorChange,
} from "#contracts/presentation-preferences-editor"

export type { PresentationPreferencesEditorChange } from "#contracts/presentation-preferences-editor"

export interface PresentationPreferencesEditorProps {
  readonly value: PresentationPreferences
  readonly isDisabled?: boolean
  readonly disabledMessage?: string
  readonly onChange: (change: PresentationPreferencesEditorChange) => void
}
type PresentationPreferencesEditorChangeInput =
  | PresentationPreferencesEditorChange
  | Schema.JsonObject

export function PresentationPreferencesEditor({
  value,
  isDisabled = false,
  disabledMessage,
  onChange,
}: PresentationPreferencesEditorProps) {
  const disabledMessageId = useId()
  const emit = (change: PresentationPreferencesEditorChangeInput) =>
    onChange(decodePresentationPreferencesEditorChange(change))

  return (
    <fieldset
      aria-describedby={
        isDisabled && disabledMessage !== undefined
          ? disabledMessageId
          : undefined
      }
      aria-disabled={isDisabled}
      data-presentation-preferences-editor=""
    >
      <legend>Presentation preferences</legend>

      <div data-presentation-preference="pointerCursor">
        <SegmentedControl
          label="Pointer cursor"
          value={value.pointerCursor}
          isDisabled={isDisabled}
          disabledMessage={disabledMessage}
          onChange={(nextValue: string) =>
            emit({ _tag: "pointer-cursor-changed", value: nextValue })
          }
        >
          <SegmentedControlItem value="on" label="On" />
          <SegmentedControlItem value="off" label="Off" />
        </SegmentedControl>
      </div>

      <div data-presentation-preference="uiFontSizePx">
        <NumberInput
          label="UI font size"
          description="12–18px in 0.5px increments."
          value={value.uiFontSizePx}
          min={12}
          max={18}
          step={0.5}
          units="px"
          isDisabled={isDisabled}
          disabledMessage={disabledMessage}
          onChange={(nextValue: number) =>
            emit({ _tag: "ui-font-size-changed", value: nextValue })
          }
        />
      </div>

      <div data-presentation-preference="codeFontSizePx">
        <NumberInput
          label="Code font size"
          description="10–24px in whole-pixel increments."
          value={value.codeFontSizePx}
          min={10}
          max={24}
          step={1}
          units="px"
          isIntegerOnly
          isDisabled={isDisabled}
          disabledMessage={disabledMessage}
          onChange={(nextValue: number) =>
            emit({ _tag: "code-font-size-changed", value: nextValue })
          }
        />
      </div>

      <div data-presentation-preference="reduceMotion">
        <SegmentedControl
          label="Reduced motion"
          value={value.reduceMotion}
          isDisabled={isDisabled}
          disabledMessage={disabledMessage}
          onChange={(nextValue: string) =>
            emit({ _tag: "reduce-motion-changed", value: nextValue })
          }
        >
          <SegmentedControlItem value="system" label="System" />
          <SegmentedControlItem value="on" label="On" />
          <SegmentedControlItem value="off" label="Off" />
        </SegmentedControl>
      </div>

      <div data-presentation-preference="diffMarkers">
        <SegmentedControl
          label="Diff markers"
          value={value.diffMarkers}
          isDisabled={isDisabled}
          disabledMessage={disabledMessage}
          onChange={(nextValue: string) =>
            emit({ _tag: "diff-markers-changed", value: nextValue })
          }
        >
          <SegmentedControlItem
            value="marker-and-fill"
            label="Marker and fill"
          />
          <SegmentedControlItem value="marker-only" label="Marker only" />
        </SegmentedControl>
      </div>

      <div data-presentation-preference="fontSmoothing">
        <SegmentedControl
          label="Font smoothing"
          value={value.fontSmoothing}
          isDisabled={isDisabled}
          disabledMessage={disabledMessage}
          onChange={(nextValue: string) =>
            emit({ _tag: "font-smoothing-changed", value: nextValue })
          }
        >
          <SegmentedControlItem value="system" label="System" />
          <SegmentedControlItem value="grayscale" label="Grayscale" />
        </SegmentedControl>
      </div>

      <div data-presentation-preference="reduceTransparency">
        <SegmentedControl
          label="Reduced transparency"
          value={value.reduceTransparency}
          isDisabled={isDisabled}
          disabledMessage={disabledMessage}
          onChange={(nextValue: string) =>
            emit({ _tag: "reduce-transparency-changed", value: nextValue })
          }
        >
          <SegmentedControlItem value="system" label="System" />
          <SegmentedControlItem value="on" label="On" />
          <SegmentedControlItem value="off" label="Off" />
        </SegmentedControl>
      </div>

      {isDisabled && disabledMessage !== undefined ? (
        <p id={disabledMessageId}>{disabledMessage}</p>
      ) : null}
    </fieldset>
  )
}
