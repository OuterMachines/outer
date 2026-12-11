import { Schema } from "effect"

const IdentifierSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(160),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u),
)
const ContentAddressSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[0-9a-f]{64}$/u),
)
const UiDocumentPresentationNodeIdSchema = IdentifierSchema.pipe(
  Schema.brand("UiDocumentPresentationNodeId"),
)
const UiDocumentPresentationActionBindingSchema = Schema.Struct({
  actionId: IdentifierSchema,
  inputSchemaFingerprint: ContentAddressSchema,
})
const UiDocumentPresentationResourceBindingSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("artifact"),
    artifactId: IdentifierSchema,
    contentAddress: ContentAddressSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("folder_version"),
    folderId: IdentifierSchema,
    version: Schema.Int.check(Schema.isGreaterThan(0)),
    contentAddress: ContentAddressSchema,
  }),
])
const UiDocumentPresentationInputValueSchema = Schema.Union([
  Schema.String,
  Schema.Number.check(Schema.isFinite()),
  Schema.Boolean,
])
const UiDocumentPresentationInputEntrySchema = Schema.Struct({
  key: IdentifierSchema,
  value: UiDocumentPresentationInputValueSchema,
})
const UiDocumentPresentationInputSchema = Schema.Array(
  UiDocumentPresentationInputEntrySchema,
).check(
  Schema.isMaxLength(128),
  Schema.makeFilter((entries) =>
    new Set(entries.map((entry) => entry.key)).size === entries.length
      ? undefined
      : "UI-document presentation form input keys must be unique.",
  ),
)

export const UiDocumentPresentationIntentSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("activate_action"),
    nodeId: UiDocumentPresentationNodeIdSchema,
    action: UiDocumentPresentationActionBindingSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("submit_form"),
    nodeId: UiDocumentPresentationNodeIdSchema,
    action: UiDocumentPresentationActionBindingSchema,
    input: UiDocumentPresentationInputSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("open_resource"),
    nodeId: UiDocumentPresentationNodeIdSchema,
    resource: UiDocumentPresentationResourceBindingSchema,
  }),
])
export type UiDocumentPresentationIntent = Schema.Schema.Type<
  typeof UiDocumentPresentationIntentSchema
>
type UiDocumentPresentationIntentEncoded = Schema.Codec.Encoded<
  typeof UiDocumentPresentationIntentSchema
>

export const UiDocumentPresentationInteractionStateSchema = Schema.Array(
  Schema.Struct({
    nodeId: UiDocumentPresentationNodeIdSchema,
    status: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("pending") }),
      Schema.Struct({
        kind: Schema.Literal("refused"),
        reason: Schema.Literals([
          "unavailable",
          "stale",
          "forbidden",
          "failed",
        ]),
      }),
    ]),
  }),
).check(
  Schema.isMaxLength(128),
  Schema.makeFilter((entries) =>
    new Set(entries.map((entry) => entry.nodeId)).size === entries.length
      ? undefined
      : "UI-document presentation interaction state keys must be unique.",
  ),
)
export type UiDocumentPresentationInteractionState = Schema.Schema.Type<
  typeof UiDocumentPresentationInteractionStateSchema
>
type UiDocumentPresentationInteractionStateEncoded = Schema.Codec.Encoded<
  typeof UiDocumentPresentationInteractionStateSchema
>

const SafeRasterDataImagePattern =
  /^data:image\/(?:png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/]+={0,2}$/u
const SafeRendererAssetPattern =
  /^outer-renderer-asset:[A-Za-z0-9][A-Za-z0-9._/-]{0,255}$/u

function isRendererSafeImageSource(source: string): boolean {
  if (source.startsWith("blob:")) {
    if (!URL.canParse(source)) return false
    return new URL(source).protocol === "blob:"
  }
  if (source.startsWith("data:image/")) {
    return SafeRasterDataImagePattern.test(source)
  }
  if (source.startsWith("outer-renderer-asset:")) {
    return (
      SafeRendererAssetPattern.test(source) &&
      !source.includes("..") &&
      !source.includes("//")
    )
  }
  return false
}

const RendererSafeImageSourceSchema = Schema.String.check(
  Schema.makeFilter((source) =>
    isRendererSafeImageSource(source)
      ? undefined
      : "UI-document image presentations require a renderer-safe source.",
  ),
).pipe(Schema.brand("RendererSafeImageSource"))

const UiDocumentImagePresentationInputSchema = Schema.Struct({
  nodeId: UiDocumentPresentationNodeIdSchema,
  resource: UiDocumentPresentationResourceBindingSchema,
  source: RendererSafeImageSourceSchema,
})
type UiDocumentImagePresentationInput = Schema.Codec.Encoded<
  typeof UiDocumentImagePresentationInputSchema
>

class UiDocumentImagePresentationValue {
  readonly nodeId
  readonly resource
  readonly source

  constructor(
    input: Schema.Schema.Type<typeof UiDocumentImagePresentationInputSchema>,
  ) {
    this.nodeId = input.nodeId
    this.resource = Object.freeze(input.resource)
    this.source = input.source
  }
}

export type UiDocumentImagePresentation = UiDocumentImagePresentationValue

class UiDocumentPresentationTargetValue {
  readonly #submit

  constructor(submit: (intent: UiDocumentPresentationIntent) => void) {
    this.#submit = submit
  }

  readonly submit = (intent: UiDocumentPresentationIntent): void => {
    this.#submit(decodeUiDocumentPresentationIntent(intent))
  }
}

export type UiDocumentPresentationTarget = UiDocumentPresentationTargetValue

const decodeIntent = Schema.decodeUnknownSync(
  UiDocumentPresentationIntentSchema,
)
const decodeInteractionState = Schema.decodeUnknownSync(
  UiDocumentPresentationInteractionStateSchema,
)
const decodeImagePresentationInput = Schema.decodeUnknownSync(
  UiDocumentImagePresentationInputSchema,
)

const freezeIntent = (
  intent: UiDocumentPresentationIntent,
): UiDocumentPresentationIntent => {
  if (intent.kind === "submit_form") {
    Object.freeze(intent.action)
    for (const entry of intent.input) Object.freeze(entry)
    Object.freeze(intent.input)
  } else if (intent.kind === "activate_action") {
    Object.freeze(intent.action)
  } else {
    Object.freeze(intent.resource)
  }
  return Object.freeze(intent)
}

export function decodeUiDocumentPresentationIntent(
  input: UiDocumentPresentationIntentEncoded,
): UiDocumentPresentationIntent {
  return freezeIntent(decodeIntent(input, { onExcessProperty: "error" }))
}

export function decodeUiDocumentPresentationInteractionState(
  input: UiDocumentPresentationInteractionStateEncoded,
): UiDocumentPresentationInteractionState {
  const state = decodeInteractionState(input, { onExcessProperty: "error" })
  for (const entry of state) {
    Object.freeze(entry.status)
    Object.freeze(entry)
  }
  return Object.freeze(state)
}

export function makeUiDocumentImagePresentation(
  input: UiDocumentImagePresentationInput,
): UiDocumentImagePresentation {
  return Object.freeze(
    new UiDocumentImagePresentationValue(
      decodeImagePresentationInput(input, { onExcessProperty: "error" }),
    ),
  )
}

export function makeUiDocumentPresentationTarget(
  submit: (intent: UiDocumentPresentationIntent) => void,
): UiDocumentPresentationTarget {
  const target = new UiDocumentPresentationTargetValue(submit)
  Object.freeze(target)
  return target
}
