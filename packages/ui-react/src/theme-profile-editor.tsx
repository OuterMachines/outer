import type { ThemeAppearance, ThemeFontWeight } from "@outer/design-contract"
import { Grid } from "@astryxdesign/core/Grid"
import { NumberInput } from "@astryxdesign/core/NumberInput"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl"
import { Selector, type SelectorOptionData } from "@astryxdesign/core/Selector"
import { Text } from "@astryxdesign/core/Text"
import { VStack } from "@astryxdesign/core/VStack"
import * as stylex from "@stylexjs/stylex"
import type { Schema } from "effect"
import { useId, type ReactNode } from "react"

import {
  decodeThemeProfileEditorChange,
  themeProfileEditorColorIds,
  type ThemeProfileEditorChange,
  type ThemeProfileEditorColorId,
  type ThemeProfileEditorDiagnostic,
  type ThemeProfileEditorDiagnosticTarget,
  type ThemeProfileEditorValues,
} from "#contracts/theme-profile-editor"
import { themeProfileEditorStyles as styles } from "#theme-profile-editor.stylex"

export type {
  ThemeProfileEditorChange,
  ThemeProfileEditorColorId,
  ThemeProfileEditorDiagnostic,
  ThemeProfileEditorDiagnosticTarget,
  ThemeProfileEditorValues,
} from "#contracts/theme-profile-editor"

export interface ThemeProfileEditorProps {
  readonly appearance: ThemeAppearance
  readonly value: ThemeProfileEditorValues
  readonly diagnostics?: readonly ThemeProfileEditorDiagnostic[]
  readonly isDisabled?: boolean
  readonly disabledMessage?: string
  readonly onChange: (change: ThemeProfileEditorChange) => void
}

export interface ThemeProfileSemanticDiffProps {
  readonly appearance: ThemeAppearance
  readonly before: ThemeProfileEditorValues
  readonly after: ThemeProfileEditorValues
}
type ThemeProfileEditorChangeInput =
  | ThemeProfileEditorChange
  | Schema.JsonObject

const colorLabels = {
  accent: "Accent",
  "background.canvas": "Canvas background",
  "background.chrome": "Chrome background",
  "background.raised": "Raised background",
  "background.hover": "Hover background",
  "background.sunken": "Sunken background",
  "foreground.base": "Base foreground",
  "foreground.muted": "Muted foreground",
  "foreground.subtle": "Subtle foreground",
} satisfies Readonly<Record<ThemeProfileEditorColorId, string>>

const colorDiagnosticTargets = {
  accent: {
    group: "accent",
    lightness: "accent.lightnessPermyriad",
    chroma: "accent.chromaPermyriad",
    hue: "accent.hueTenths",
  },
  "background.canvas": {
    group: "background.canvas",
    lightness: "background.canvas.lightnessPermyriad",
    chroma: "background.canvas.chromaPermyriad",
    hue: "background.canvas.hueTenths",
  },
  "background.chrome": {
    group: "background.chrome",
    lightness: "background.chrome.lightnessPermyriad",
    chroma: "background.chrome.chromaPermyriad",
    hue: "background.chrome.hueTenths",
  },
  "background.raised": {
    group: "background.raised",
    lightness: "background.raised.lightnessPermyriad",
    chroma: "background.raised.chromaPermyriad",
    hue: "background.raised.hueTenths",
  },
  "background.hover": {
    group: "background.hover",
    lightness: "background.hover.lightnessPermyriad",
    chroma: "background.hover.chromaPermyriad",
    hue: "background.hover.hueTenths",
  },
  "background.sunken": {
    group: "background.sunken",
    lightness: "background.sunken.lightnessPermyriad",
    chroma: "background.sunken.chromaPermyriad",
    hue: "background.sunken.hueTenths",
  },
  "foreground.base": {
    group: "foreground.base",
    lightness: "foreground.base.lightnessPermyriad",
    chroma: "foreground.base.chromaPermyriad",
    hue: "foreground.base.hueTenths",
  },
  "foreground.muted": {
    group: "foreground.muted",
    lightness: "foreground.muted.lightnessPermyriad",
    chroma: "foreground.muted.chromaPermyriad",
    hue: "foreground.muted.hueTenths",
  },
  "foreground.subtle": {
    group: "foreground.subtle",
    lightness: "foreground.subtle.lightnessPermyriad",
    chroma: "foreground.subtle.chromaPermyriad",
    hue: "foreground.subtle.hueTenths",
  },
} satisfies Readonly<
  Record<
    ThemeProfileEditorColorId,
    {
      readonly group: ThemeProfileEditorDiagnosticTarget
      readonly lightness: ThemeProfileEditorDiagnosticTarget
      readonly chroma: ThemeProfileEditorDiagnosticTarget
      readonly hue: ThemeProfileEditorDiagnosticTarget
    }
  >
>

const uiFamilyOptions: SelectorOptionData[] = [
  { value: "outer.geist", label: "Geist" },
  { value: "system.ui", label: "System UI" },
]
const codeFamilyOptions: SelectorOptionData[] = [
  { value: "outer.geist-mono", label: "Geist Mono" },
  { value: "system.monospace", label: "System monospace" },
]
const weightOptions: SelectorOptionData[] = [
  { value: "400", label: "400" },
  { value: "500", label: "500" },
  { value: "600", label: "600" },
  { value: "700", label: "700" },
]

function colorValue(
  values: ThemeProfileEditorValues,
  color: ThemeProfileEditorColorId,
) {
  switch (color) {
    case "accent":
      return values.accent
    case "background.canvas":
      return values.background.canvas
    case "background.chrome":
      return values.background.chrome
    case "background.raised":
      return values.background.raised
    case "background.hover":
      return values.background.hover
    case "background.sunken":
      return values.background.sunken
    case "foreground.base":
      return values.foreground.base
    case "foreground.muted":
      return values.foreground.muted
    case "foreground.subtle":
      return values.foreground.subtle
  }
  return color
}

function diagnosticsFor(
  diagnostics: readonly ThemeProfileEditorDiagnostic[],
  target: ThemeProfileEditorDiagnosticTarget,
) {
  return diagnostics.filter((diagnostic) => diagnostic.target === target)
}

function diagnosticStatus(
  diagnostics: readonly ThemeProfileEditorDiagnostic[],
) {
  const first = diagnostics[0]
  return first === undefined ? undefined : { type: first.type }
}

function diagnosticId(
  rootId: string,
  target: ThemeProfileEditorDiagnosticTarget,
) {
  return `${rootId}-${target.replaceAll(".", "-")}-diagnostics`
}

function DiagnosticList({
  diagnostics,
  id,
}: {
  readonly diagnostics: readonly ThemeProfileEditorDiagnostic[]
  readonly id: string
}) {
  if (diagnostics.length === 0) return null
  return (
    <ul {...stylex.props(styles.diagnosticList)} id={id}>
      {diagnostics.map((diagnostic, index) => (
        <li
          {...stylex.props(
            diagnostic.type === "error"
              ? styles.diagnosticError
              : styles.diagnosticWarning,
          )}
          key={`${diagnostic.target}-${diagnostic.type}-${index}`}
          data-diagnostic-type={diagnostic.type}
        >
          <Text type="supporting">{diagnostic.message}</Text>
        </li>
      ))}
    </ul>
  )
}

function formatFixed(value: number, scale: number, digits: number) {
  const whole = Math.floor(value / scale)
  const remainder = String(value % scale).padStart(digits, "0")
  return `${whole}.${remainder}`
}

function formatLightness(value: number) {
  return `${formatFixed(value, 100, 2)}%`
}

function formatChroma(value: number) {
  return formatFixed(value, 10_000, 4)
}

function formatHue(value: number) {
  return `${formatFixed(value, 10, 1)}°`
}

interface SemanticDiffRow {
  readonly id: string
  readonly label: string
  readonly before: string
  readonly after: string
}

function semanticDiffRow<Value extends number | string>(
  id: string,
  label: string,
  before: Value,
  after: Value,
  format: (value: Value) => string,
): SemanticDiffRow | undefined {
  return before === after
    ? undefined
    : { id, label, before: format(before), after: format(after) }
}

function isSemanticDiffRow(
  row: SemanticDiffRow | undefined,
): row is SemanticDiffRow {
  return row !== undefined
}

function colorSemanticDiffRows(
  before: ThemeProfileEditorValues,
  after: ThemeProfileEditorValues,
  color: ThemeProfileEditorColorId,
) {
  const beforeColor = colorValue(before, color)
  const afterColor = colorValue(after, color)
  const label = colorLabels[color]
  return [
    semanticDiffRow(
      `${color}.lightnessPermyriad`,
      `${label} lightness`,
      beforeColor.lightnessPermyriad,
      afterColor.lightnessPermyriad,
      formatLightness,
    ),
    semanticDiffRow(
      `${color}.chromaPermyriad`,
      `${label} chroma`,
      beforeColor.chromaPermyriad,
      afterColor.chromaPermyriad,
      formatChroma,
    ),
    semanticDiffRow(
      `${color}.hueTenths`,
      `${label} hue`,
      beforeColor.hueTenths,
      afterColor.hueTenths,
      formatHue,
    ),
  ].filter(isSemanticDiffRow)
}

function surfaceTreatmentLabel(
  value: ThemeProfileEditorValues["surfaceTreatment"],
) {
  return value === "opaque" ? "Opaque" : "Translucent"
}

function contrastLabel(value: ThemeProfileEditorValues["contrast"]) {
  return value === "normal" ? "Normal" : "Increased"
}

function uiFontFamilyLabel(
  value: ThemeProfileEditorValues["font"]["ui"]["family"],
) {
  return value === "outer.geist" ? "Geist" : "System UI"
}

function codeFontFamilyLabel(
  value: ThemeProfileEditorValues["font"]["code"]["family"],
) {
  return value === "outer.geist-mono" ? "Geist Mono" : "System monospace"
}

function integerLabel(value: number) {
  return String(value)
}

function semanticDiffRows(
  before: ThemeProfileEditorValues,
  after: ThemeProfileEditorValues,
) {
  return [
    ...themeProfileEditorColorIds.flatMap((color) =>
      colorSemanticDiffRows(before, after, color),
    ),
    semanticDiffRow(
      "surfaceTreatment",
      "Surface treatment",
      before.surfaceTreatment,
      after.surfaceTreatment,
      surfaceTreatmentLabel,
    ),
    semanticDiffRow(
      "contrast",
      "Contrast",
      before.contrast,
      after.contrast,
      contrastLabel,
    ),
    semanticDiffRow(
      "font.ui.family",
      "UI font family",
      before.font.ui.family,
      after.font.ui.family,
      uiFontFamilyLabel,
    ),
    semanticDiffRow(
      "font.ui.weights.regular",
      "UI regular weight",
      before.font.ui.weights.regular,
      after.font.ui.weights.regular,
      integerLabel,
    ),
    semanticDiffRow(
      "font.ui.weights.strong",
      "UI strong weight",
      before.font.ui.weights.strong,
      after.font.ui.weights.strong,
      integerLabel,
    ),
    semanticDiffRow(
      "font.code.family",
      "Code font family",
      before.font.code.family,
      after.font.code.family,
      codeFontFamilyLabel,
    ),
    semanticDiffRow(
      "font.code.weights.regular",
      "Code regular weight",
      before.font.code.weights.regular,
      after.font.code.weights.regular,
      integerLabel,
    ),
    semanticDiffRow(
      "font.code.weights.strong",
      "Code strong weight",
      before.font.code.weights.strong,
      after.font.code.weights.strong,
      integerLabel,
    ),
  ].filter(isSemanticDiffRow)
}

export function ThemeProfileSemanticDiff({
  appearance,
  before,
  after,
}: ThemeProfileSemanticDiffProps): ReactNode {
  const rows = semanticDiffRows(before, after)
  const caption = `${appearance === "light" ? "Light" : "Dark"} theme semantic changes`

  if (rows.length === 0) {
    return (
      <div
        {...stylex.props(styles.diffEmpty)}
        role="status"
        aria-label={caption}
      >
        <Text type="supporting">No semantic changes.</Text>
      </div>
    )
  }

  return (
    <div {...stylex.props(styles.diffRoot)}>
      <table {...stylex.props(styles.diffTable)}>
        <caption {...stylex.props(styles.diffCaption)}>{caption}</caption>
        <thead>
          <tr>
            <th {...stylex.props(styles.diffColumnHeader)} scope="col">
              Field
            </th>
            <th {...stylex.props(styles.diffColumnHeader)} scope="col">
              Before
            </th>
            <th {...stylex.props(styles.diffColumnHeader)} scope="col">
              After
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} data-theme-profile-diff-field={row.id}>
              <th {...stylex.props(styles.diffRowHeader)} scope="row">
                {row.label}
              </th>
              <td {...stylex.props(styles.diffCell)}>{row.before}</td>
              <td {...stylex.props(styles.diffCell)}>{row.after}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function decodedChange(change: ThemeProfileEditorChangeInput) {
  return decodeThemeProfileEditorChange(change)
}

function ColorEditor({
  color,
  value,
  diagnostics,
  diagnosticRootId,
  isDisabled,
  disabledMessage,
  onChange,
}: {
  readonly color: ThemeProfileEditorColorId
  readonly value: ReturnType<typeof colorValue>
  readonly diagnostics: readonly ThemeProfileEditorDiagnostic[]
  readonly diagnosticRootId: string
  readonly isDisabled: boolean
  readonly disabledMessage?: string
  readonly onChange: (change: ThemeProfileEditorChange) => void
}) {
  const targets = colorDiagnosticTargets[color]
  const groupDiagnostics = diagnosticsFor(diagnostics, targets.group)
  const lightnessDiagnostics = diagnosticsFor(diagnostics, targets.lightness)
  const chromaDiagnostics = diagnosticsFor(diagnostics, targets.chroma)
  const hueDiagnostics = diagnosticsFor(diagnostics, targets.hue)
  const groupDiagnosticId = diagnosticId(diagnosticRootId, targets.group)
  const lightnessDiagnosticId = diagnosticId(
    diagnosticRootId,
    targets.lightness,
  )
  const chromaDiagnosticId = diagnosticId(diagnosticRootId, targets.chroma)
  const hueDiagnosticId = diagnosticId(diagnosticRootId, targets.hue)

  return (
    <fieldset
      {...stylex.props(styles.colorFieldset)}
      aria-describedby={
        groupDiagnostics.length === 0 ? undefined : groupDiagnosticId
      }
      data-theme-profile-editor-color={color}
    >
      <legend {...stylex.props(styles.legend)}>
        <Text type="label">{colorLabels[color]}</Text>
      </legend>
      <DiagnosticList diagnostics={groupDiagnostics} id={groupDiagnosticId} />
      <Grid columns={{ minWidth: 152, max: 3, repeat: "fit" }} gap={3}>
        <div
          role="group"
          aria-label="Lightness diagnostics"
          aria-describedby={
            lightnessDiagnostics.length === 0
              ? undefined
              : lightnessDiagnosticId
          }
        >
          <VStack gap={1}>
            <NumberInput
              label="Lightness"
              description="Integer permyriad; displayed as percent."
              value={value.lightnessPermyriad}
              min={0}
              max={10_000}
              step={1}
              isIntegerOnly
              formatValue={formatLightness}
              isDisabled={isDisabled}
              disabledMessage={disabledMessage}
              status={diagnosticStatus(lightnessDiagnostics)}
              onChange={(nextValue: number) =>
                onChange(
                  decodedChange({
                    _tag: "color-lightness-changed",
                    color,
                    value: nextValue,
                  }),
                )
              }
            />
            <DiagnosticList
              diagnostics={lightnessDiagnostics}
              id={lightnessDiagnosticId}
            />
          </VStack>
        </div>
        <div
          role="group"
          aria-label="Chroma diagnostics"
          aria-describedby={
            chromaDiagnostics.length === 0 ? undefined : chromaDiagnosticId
          }
        >
          <VStack gap={1}>
            <NumberInput
              label="Chroma"
              description="Integer permyriad; displayed as a decimal."
              value={value.chromaPermyriad}
              min={0}
              max={4_000}
              step={1}
              isIntegerOnly
              formatValue={formatChroma}
              isDisabled={isDisabled}
              disabledMessage={disabledMessage}
              status={diagnosticStatus(chromaDiagnostics)}
              onChange={(nextValue: number) =>
                onChange(
                  decodedChange({
                    _tag: "color-chroma-changed",
                    color,
                    value: nextValue,
                  }),
                )
              }
            />
            <DiagnosticList
              diagnostics={chromaDiagnostics}
              id={chromaDiagnosticId}
            />
          </VStack>
        </div>
        <div
          role="group"
          aria-label="Hue diagnostics"
          aria-describedby={
            hueDiagnostics.length === 0 ? undefined : hueDiagnosticId
          }
        >
          <VStack gap={1}>
            <NumberInput
              label="Hue"
              description="Integer tenths of a degree; displayed in degrees."
              value={value.hueTenths}
              min={0}
              max={3_599}
              step={1}
              isIntegerOnly
              formatValue={formatHue}
              isDisabled={isDisabled}
              disabledMessage={disabledMessage}
              status={diagnosticStatus(hueDiagnostics)}
              onChange={(nextValue: number) =>
                onChange(
                  decodedChange({
                    _tag: "color-hue-changed",
                    color,
                    value: nextValue,
                  }),
                )
              }
            />
            <DiagnosticList diagnostics={hueDiagnostics} id={hueDiagnosticId} />
          </VStack>
        </div>
      </Grid>
    </fieldset>
  )
}

function weightFromSelector(value: string): ThemeFontWeight | undefined {
  switch (value) {
    case "400":
      return 400
    case "500":
      return 500
    case "600":
      return 600
    case "700":
      return 700
    default:
      return undefined
  }
}

function DiagnosticSelector({
  label,
  value,
  options,
  diagnostics,
  diagnosticRootId,
  target,
  isDisabled,
  disabledMessage,
  onChange,
}: {
  readonly label: string
  readonly value: string
  readonly options: SelectorOptionData[]
  readonly diagnostics: readonly ThemeProfileEditorDiagnostic[]
  readonly diagnosticRootId: string
  readonly target: ThemeProfileEditorDiagnosticTarget
  readonly isDisabled: boolean
  readonly disabledMessage?: string
  readonly onChange: (value: string) => void
}) {
  const id = diagnosticId(diagnosticRootId, target)
  return (
    <div
      role="group"
      aria-label={`${label} diagnostics`}
      aria-describedby={diagnostics.length === 0 ? undefined : id}
    >
      <VStack gap={1}>
        <Selector
          label={label}
          value={value}
          options={options}
          status={diagnosticStatus(diagnostics)}
          isDisabled={isDisabled}
          disabledMessage={disabledMessage}
          onChange={onChange}
        />
        <DiagnosticList diagnostics={diagnostics} id={id} />
      </VStack>
    </div>
  )
}

function Fieldset({
  label,
  children,
}: {
  readonly label: string
  readonly children: ReactNode
}) {
  return (
    <fieldset {...stylex.props(styles.fieldset)}>
      <legend {...stylex.props(styles.legend)}>
        <Text type="label">{label}</Text>
      </legend>
      {children}
    </fieldset>
  )
}

export function ThemeProfileEditor({
  appearance,
  value,
  diagnostics = [],
  isDisabled = false,
  disabledMessage,
  onChange,
}: ThemeProfileEditorProps) {
  const diagnosticRootId = useId()
  const disabledMessageId = useId()

  const surfaceTreatmentDiagnostics = diagnosticsFor(
    diagnostics,
    "surfaceTreatment",
  )
  const contrastDiagnostics = diagnosticsFor(diagnostics, "contrast")
  const uiFamilyDiagnostics = diagnosticsFor(diagnostics, "font.ui.family")
  const uiRegularDiagnostics = diagnosticsFor(
    diagnostics,
    "font.ui.weights.regular",
  )
  const uiStrongDiagnostics = diagnosticsFor(
    diagnostics,
    "font.ui.weights.strong",
  )
  const codeFamilyDiagnostics = diagnosticsFor(diagnostics, "font.code.family")
  const codeRegularDiagnostics = diagnosticsFor(
    diagnostics,
    "font.code.weights.regular",
  )
  const codeStrongDiagnostics = diagnosticsFor(
    diagnostics,
    "font.code.weights.strong",
  )

  const emit = (change: ThemeProfileEditorChangeInput) =>
    onChange(decodedChange(change))
  const emitWeight = (
    font: "ui" | "code",
    strength: "regular" | "strong",
    nextValue: string,
  ) => {
    const weight = weightFromSelector(nextValue)
    if (weight === undefined) return
    emit({ _tag: "font-weight-changed", font, strength, value: weight })
  }

  return (
    <fieldset
      {...stylex.props(styles.root)}
      aria-describedby={
        isDisabled && disabledMessage !== undefined
          ? disabledMessageId
          : undefined
      }
      data-theme-profile-editor-appearance={appearance}
      disabled={isDisabled}
    >
      <legend>
        <Text type="large">
          {appearance === "light" ? "Light" : "Dark"} theme profile
        </Text>
      </legend>
      <VStack gap={4}>
        {themeProfileEditorColorIds.map((color) => (
          <ColorEditor
            key={color}
            color={color}
            value={colorValue(value, color)}
            diagnostics={diagnostics}
            diagnosticRootId={diagnosticRootId}
            isDisabled={isDisabled}
            disabledMessage={disabledMessage}
            onChange={onChange}
          />
        ))}

        <Fieldset label="Surface presentation">
          <VStack gap={3}>
            <div
              role="group"
              aria-label="Surface treatment diagnostics"
              aria-describedby={
                surfaceTreatmentDiagnostics.length === 0
                  ? undefined
                  : diagnosticId(diagnosticRootId, "surfaceTreatment")
              }
            >
              <SegmentedControl
                label="Surface treatment"
                value={value.surfaceTreatment}
                isDisabled={isDisabled}
                disabledMessage={disabledMessage}
                onChange={(nextValue: string) =>
                  emit({
                    _tag: "surface-treatment-changed",
                    value: nextValue,
                  })
                }
              >
                <SegmentedControlItem value="opaque" label="Opaque" />
                <SegmentedControlItem value="translucent" label="Translucent" />
              </SegmentedControl>
              <DiagnosticList
                diagnostics={surfaceTreatmentDiagnostics}
                id={diagnosticId(diagnosticRootId, "surfaceTreatment")}
              />
            </div>
            <div
              role="group"
              aria-label="Contrast diagnostics"
              aria-describedby={
                contrastDiagnostics.length === 0
                  ? undefined
                  : diagnosticId(diagnosticRootId, "contrast")
              }
            >
              <SegmentedControl
                label="Contrast"
                value={value.contrast}
                isDisabled={isDisabled}
                disabledMessage={disabledMessage}
                onChange={(nextValue: string) =>
                  emit({ _tag: "contrast-changed", value: nextValue })
                }
              >
                <SegmentedControlItem value="normal" label="Normal" />
                <SegmentedControlItem value="increased" label="Increased" />
              </SegmentedControl>
              <DiagnosticList
                diagnostics={contrastDiagnostics}
                id={diagnosticId(diagnosticRootId, "contrast")}
              />
            </div>
          </VStack>
        </Fieldset>

        <Fieldset label="Typography">
          <Grid columns={{ minWidth: 208, max: 3, repeat: "fit" }} gap={3}>
            <DiagnosticSelector
              label="UI font family"
              value={value.font.ui.family}
              options={uiFamilyOptions}
              diagnostics={uiFamilyDiagnostics}
              diagnosticRootId={diagnosticRootId}
              target="font.ui.family"
              isDisabled={isDisabled}
              disabledMessage={disabledMessage}
              onChange={(nextValue) => {
                if (nextValue === "outer.geist" || nextValue === "system.ui") {
                  emit({ _tag: "ui-font-family-changed", value: nextValue })
                }
              }}
            />
            <DiagnosticSelector
              label="UI regular weight"
              value={String(value.font.ui.weights.regular)}
              options={weightOptions}
              diagnostics={uiRegularDiagnostics}
              diagnosticRootId={diagnosticRootId}
              target="font.ui.weights.regular"
              isDisabled={isDisabled}
              disabledMessage={disabledMessage}
              onChange={(nextValue: string) =>
                emitWeight("ui", "regular", nextValue)
              }
            />
            <DiagnosticSelector
              label="UI strong weight"
              value={String(value.font.ui.weights.strong)}
              options={weightOptions}
              diagnostics={uiStrongDiagnostics}
              diagnosticRootId={diagnosticRootId}
              target="font.ui.weights.strong"
              isDisabled={isDisabled}
              disabledMessage={disabledMessage}
              onChange={(nextValue: string) =>
                emitWeight("ui", "strong", nextValue)
              }
            />
            <DiagnosticSelector
              label="Code font family"
              value={value.font.code.family}
              options={codeFamilyOptions}
              diagnostics={codeFamilyDiagnostics}
              diagnosticRootId={diagnosticRootId}
              target="font.code.family"
              isDisabled={isDisabled}
              disabledMessage={disabledMessage}
              onChange={(nextValue) => {
                if (
                  nextValue === "outer.geist-mono" ||
                  nextValue === "system.monospace"
                ) {
                  emit({ _tag: "code-font-family-changed", value: nextValue })
                }
              }}
            />
            <DiagnosticSelector
              label="Code regular weight"
              value={String(value.font.code.weights.regular)}
              options={weightOptions}
              diagnostics={codeRegularDiagnostics}
              diagnosticRootId={diagnosticRootId}
              target="font.code.weights.regular"
              isDisabled={isDisabled}
              disabledMessage={disabledMessage}
              onChange={(nextValue: string) =>
                emitWeight("code", "regular", nextValue)
              }
            />
            <DiagnosticSelector
              label="Code strong weight"
              value={String(value.font.code.weights.strong)}
              options={weightOptions}
              diagnostics={codeStrongDiagnostics}
              diagnosticRootId={diagnosticRootId}
              target="font.code.weights.strong"
              isDisabled={isDisabled}
              disabledMessage={disabledMessage}
              onChange={(nextValue: string) =>
                emitWeight("code", "strong", nextValue)
              }
            />
          </Grid>
        </Fieldset>

        {isDisabled && disabledMessage !== undefined ? (
          <div {...stylex.props(styles.disabledMessage)} id={disabledMessageId}>
            <Text type="supporting">{disabledMessage}</Text>
          </div>
        ) : null}
      </VStack>
    </fieldset>
  )
}
