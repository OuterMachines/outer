import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import { SPACE_VIEW_PAGE_ID_PATTERN } from "@outer/gate/contracts/space-rules"
import type { PlatformError } from "effect/PlatformError"
import { Effect, Schema } from "effect"
import {
  canonicalPresentationJson,
  presentationContentAddress,
} from "#services/presentation/canonical"
import * as Crypto from "@outer/utils/crypto"

export const UI_DOCUMENT_SCHEMA_VERSION = "ui-document.v1" as const
export const UI_DOCUMENT_UPDATE_SCHEMA_VERSION =
  "ui-document-update.v1" as const
export const UI_DOCUMENT_PROTOCOL_REF = Object.freeze({
  id: "outer.ui-document",
  version: 1,
} as const)

export const UI_DOCUMENT_CEILINGS = Object.freeze({
  maximumCanonicalBytes: 262_144,
  maximumDepth: 12,
  maximumNodes: 512,
  maximumTextBytes: 131_072,
  maximumTextBytesPerValue: 16_384,
  maximumCollectionItems: 128,
  maximumLayoutChildren: 64,
  maximumTableColumns: 16,
  maximumTableRows: 128,
  maximumChartPoints: 512,
  maximumChartUnitBytes: 32,
  maximumMediaReferences: 32,
  maximumActions: 64,
  maximumUpdatesPerBatch: 8,
  maximumUpdatesPerMinute: 60,
} as const)

const strictDecodeOptions = { onExcessProperty: "error" } as const
const UiDocumentBoundaryValueSchema = Schema.Unknown
type UiDocumentBoundaryValue = Schema.Schema.Type<
  typeof UiDocumentBoundaryValueSchema
>
const textEncoder = new TextEncoder()
const NonNegativeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)
const PositiveIntegerSchema = Schema.Int.check(Schema.isGreaterThan(0))
const IdentifierSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(160),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u),
)
export const UiDocumentIdentifierSchema = IdentifierSchema
export const UiDocumentInstantSchema = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.makeFilter((at) =>
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/u.test(
      at,
    ) && Number.isFinite(Date.parse(at))
      ? undefined
      : "UI-document times are ISO 8601 instants with a date, a time and an offset.",
  ),
).annotate({
  description:
    "An instant the viewer's app shows as a date in its own locale and time zone.",
})
const TextSchema = Schema.String.check(
  Schema.makeFilter((value) =>
    textEncoder.encode(value).byteLength <=
    UI_DOCUMENT_CEILINGS.maximumTextBytesPerValue
      ? undefined
      : `UI-document text values cannot exceed ${UI_DOCUMENT_CEILINGS.maximumTextBytesPerValue} UTF-8 bytes.`,
  ),
)
const NonEmptyTextSchema = TextSchema.check(Schema.isMinLength(1))
const LocaleSchema = Schema.String.check(
  Schema.isMinLength(2),
  Schema.isMaxLength(64),
  Schema.isPattern(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u),
)
const FiniteNumberSchema = Schema.Number.check(Schema.isFinite())
const BoundedChildrenSchema = <A, I, R>(schema: Schema.Codec<A, I, R>) =>
  Schema.Array(schema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(UI_DOCUMENT_CEILINGS.maximumLayoutChildren),
  )
const BoundedCollectionSchema = <A, I, R>(schema: Schema.Codec<A, I, R>) =>
  Schema.Array(schema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(UI_DOCUMENT_CEILINGS.maximumCollectionItems),
  )

export const UiDocumentProtocolRefSchema = Schema.Struct({
  id: Schema.Literal(UI_DOCUMENT_PROTOCOL_REF.id),
  version: Schema.Literal(UI_DOCUMENT_PROTOCOL_REF.version),
})

export const UiDocumentActionRefSchema = Schema.Struct({
  actionId: IdentifierSchema,
  inputSchemaFingerprint: GatewayContentAddressSchema,
})
export type UiDocumentActionRef = Schema.Schema.Type<
  typeof UiDocumentActionRefSchema
>

export const UiDocumentResourceRefSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("artifact"),
    artifactId: IdentifierSchema,
    contentAddress: GatewayContentAddressSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("folder_version"),
    folderId: IdentifierSchema,
    version: PositiveIntegerSchema,
    contentAddress: GatewayContentAddressSchema,
  }),
])
export type UiDocumentResourceRef = Schema.Schema.Type<
  typeof UiDocumentResourceRefSchema
>

const NodeBaseFields = {
  nodeId: IdentifierSchema,
}

const ActionBaseFields = {
  ...NodeBaseFields,
  accessibleName: NonEmptyTextSchema,
  action: UiDocumentActionRefSchema,
  disabled: Schema.optional(Schema.Boolean),
}

export type UiDocumentNode =
  | {
      readonly kind: "stack" | "row"
      readonly nodeId: string
      readonly gap?: "compact" | "normal" | "spacious"
      readonly children: ReadonlyArray<UiDocumentNode>
    }
  | {
      readonly kind: "group"
      readonly nodeId: string
      readonly label: string
      readonly children: ReadonlyArray<UiDocumentNode>
    }
  | {
      readonly kind: "grid"
      readonly nodeId: string
      readonly columns: 1 | 2 | 3 | 4
      readonly children: ReadonlyArray<UiDocumentNode>
    }
  | {
      readonly kind: "card"
      readonly nodeId: string
      readonly title?: string
      readonly badge?: string
      readonly children: ReadonlyArray<UiDocumentNode>
    }
  | {
      readonly kind: "metric"
      readonly nodeId: string
      readonly label: string
      readonly value: number
      readonly unit?: string
      readonly detail?: string
      readonly change?: string
      readonly note?: string
      readonly noteAt?: string
      readonly range?: UiDocumentMetricRange
      readonly layout?: "figure" | "row"
    }
  | {
      readonly kind: "metric_table"
      readonly nodeId: string
      readonly caption: string
      readonly columns: UiDocumentMetricColumns
      readonly children: ReadonlyArray<UiDocumentNode>
    }
  | {
      readonly kind: "page_link"
      readonly nodeId: string
      readonly page: string
      readonly accessibleName: string
      readonly children: ReadonlyArray<UiDocumentNode>
    }
  | {
      readonly kind: "split"
      readonly nodeId: string
      readonly main: ReadonlyArray<UiDocumentNode>
      readonly aside: ReadonlyArray<UiDocumentNode>
    }
  | { readonly kind: "divider"; readonly nodeId: string }
  | {
      readonly kind: "text"
      readonly nodeId: string
      readonly text: string
      readonly tone?: "default" | "muted" | "danger" | "success"
    }
  | {
      readonly kind: "heading"
      readonly nodeId: string
      readonly text: string
      readonly level: 2 | 3 | 4
    }
  | {
      readonly kind: "label" | "badge"
      readonly nodeId: string
      readonly text: string
    }
  | {
      readonly kind: "status"
      readonly nodeId: string
      readonly label: string
      readonly status:
        | "neutral"
        | "pending"
        | "running"
        | "success"
        | "warning"
        | "error"
    }
  | {
      readonly kind: "progress"
      readonly nodeId: string
      readonly label: string
      readonly value: number
      readonly maximum: number
    }
  | {
      readonly kind: "callout"
      readonly nodeId: string
      readonly title: string
      readonly body: string
      readonly tone: "info" | "success" | "warning" | "danger"
    }
  | {
      readonly kind: "code" | "preformatted"
      readonly nodeId: string
      readonly text: string
      readonly language?: string
    }
  | {
      readonly kind: "rich_text"
      readonly nodeId: string
      readonly runs: ReadonlyArray<UiDocumentRichTextRun>
    }
  | {
      readonly kind: "table"
      readonly nodeId: string
      readonly caption: string
      readonly columns: ReadonlyArray<UiDocumentTableColumn>
      readonly rows: ReadonlyArray<UiDocumentTableRow>
    }
  | {
      readonly kind: "key_value"
      readonly nodeId: string
      readonly entries: ReadonlyArray<UiDocumentKeyValueEntry>
    }
  | {
      readonly kind: "image"
      readonly nodeId: string
      readonly resource: UiDocumentResourceRef
      readonly accessibleName: string
      readonly fit?: "contain" | "cover"
    }
  | {
      readonly kind: "artifact_link"
      readonly nodeId: string
      readonly resource: UiDocumentResourceRef
      readonly accessibleName: string
      readonly label: string
    }
  | {
      readonly kind: "form"
      readonly nodeId: string
      readonly accessibleName: string
      readonly fields: ReadonlyArray<UiDocumentFormField>
      readonly submitLabel: string
      readonly action: UiDocumentActionRef
      readonly disabled?: boolean
    }
  | {
      readonly kind: "button" | "action_link"
      readonly nodeId: string
      readonly accessibleName: string
      readonly label: string
      readonly action: UiDocumentActionRef
      readonly disabled?: boolean
      readonly tone?: "default" | "primary" | "danger"
    }
  | {
      readonly kind: "line_chart"
      readonly nodeId: string
      readonly label: string
      readonly points: ReadonlyArray<UiDocumentChartPoint>
      readonly target?: number
      readonly unit?: string
      readonly headline?: "latest" | "none"
    }
  | {
      readonly kind: "task_reference"
      readonly nodeId: string
      readonly taskId: string
      readonly label?: string
    }

export type UiDocumentMetricColumns = {
  readonly label: string
  readonly range: string
  readonly value: string
  readonly detail: string
  readonly change: string
  readonly note: string
}

export type UiDocumentMetricRange = {
  readonly from: number
  readonly to: number
  readonly fromLabel: string
  readonly toLabel: string
}

export type UiDocumentChartPoint = {
  readonly at: string
  readonly value: number
}

export type UiDocumentRichTextRun =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "strong" | "emphasis" | "code"
      readonly text: string
    }
  | {
      readonly kind: "action_link"
      readonly text: string
      readonly accessibleName: string
      readonly action: UiDocumentActionRef
    }

export type UiDocumentTableColumn = {
  readonly key: string
  readonly label: string
  readonly align?: "start" | "center" | "end"
}

export type UiDocumentTableCell =
  | {
      readonly columnKey: string
      readonly text: string
      readonly taskId?: string
    }
  | {
      readonly columnKey: string
      readonly at: string
    }

export type UiDocumentTableRow = {
  readonly rowId: string
  readonly cells: ReadonlyArray<UiDocumentTableCell>
}

export type UiDocumentKeyValueEntry =
  | {
      readonly key: string
      readonly label: string
      readonly value: string
    }
  | {
      readonly key: string
      readonly label: string
      readonly at: string
    }
  | {
      readonly key: string
      readonly label: string
      readonly taskBudget: string
    }

export type UiDocumentFormField =
  | {
      readonly kind: "text" | "multiline"
      readonly fieldId: string
      readonly inputKey: string
      readonly label: string
      readonly required: boolean
      readonly initialValue?: string
      readonly hint?: string
    }
  | {
      readonly kind: "number"
      readonly fieldId: string
      readonly inputKey: string
      readonly label: string
      readonly required: boolean
      readonly initialValue?: number
      readonly minimum?: number
      readonly maximum?: number
      readonly hint?: string
    }
  | {
      readonly kind: "checkbox"
      readonly fieldId: string
      readonly inputKey: string
      readonly label: string
      readonly required: boolean
      readonly initialValue?: boolean
      readonly hint?: string
    }
  | {
      readonly kind: "select" | "radio"
      readonly fieldId: string
      readonly inputKey: string
      readonly label: string
      readonly required: boolean
      readonly options: ReadonlyArray<UiDocumentFormOption>
      readonly initialValue?: string
      readonly hint?: string
    }

export type UiDocumentFormOption = {
  readonly value: string
  readonly label: string
}

const UiDocumentRichTextRunSchema: Schema.Codec<UiDocumentRichTextRun> =
  Schema.Union([
    Schema.Struct({ kind: Schema.Literal("text"), text: TextSchema }),
    Schema.Struct({
      kind: Schema.Literals(["strong", "emphasis", "code"]),
      text: TextSchema,
    }),
    Schema.Struct({
      kind: Schema.Literal("action_link"),
      text: NonEmptyTextSchema,
      accessibleName: NonEmptyTextSchema,
      action: UiDocumentActionRefSchema,
    }),
  ])

const UiDocumentTableColumnSchema: Schema.Codec<UiDocumentTableColumn> =
  Schema.Struct({
    key: IdentifierSchema,
    label: NonEmptyTextSchema,
    align: Schema.optional(Schema.Literals(["start", "center", "end"])),
  })

const UiDocumentTableCellSchema: Schema.Codec<UiDocumentTableCell> =
  Schema.Union([
    Schema.Struct({
      columnKey: IdentifierSchema,
      text: TextSchema,
      taskId: Schema.optional(IdentifierSchema),
    }),
    Schema.Struct({
      columnKey: IdentifierSchema,
      at: UiDocumentInstantSchema,
    }),
  ])

export const UiDocumentPageIdSchema = Schema.String.check(
  Schema.isPattern(SPACE_VIEW_PAGE_ID_PATTERN),
).annotate({
  description:
    "A page of the same view: 1 to 64 lowercase letters, digits and hyphens, starting with a letter or digit.",
})

const UiDocumentTableRowSchema: Schema.Codec<UiDocumentTableRow> =
  Schema.Struct({
    rowId: IdentifierSchema,
    cells: Schema.Array(UiDocumentTableCellSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(UI_DOCUMENT_CEILINGS.maximumTableColumns),
    ),
  })

const UiDocumentKeyValueEntrySchema: Schema.Codec<UiDocumentKeyValueEntry> =
  Schema.Union([
    Schema.Struct({
      key: IdentifierSchema,
      label: NonEmptyTextSchema,
      value: TextSchema,
    }),
    Schema.Struct({
      key: IdentifierSchema,
      label: NonEmptyTextSchema,
      at: UiDocumentInstantSchema,
    }),
    Schema.Struct({
      key: IdentifierSchema,
      label: NonEmptyTextSchema,
      taskBudget: IdentifierSchema,
    }),
  ])

const UiDocumentChartPointSchema: Schema.Codec<UiDocumentChartPoint> =
  Schema.Struct({
    at: Schema.String.check(
      Schema.isMaxLength(64),
      Schema.makeFilter((at) =>
        /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2}))?$/u.test(
          at,
        ) && Number.isFinite(Date.parse(at))
          ? undefined
          : "UI-document chart points are timed with an ISO 8601 date or date and time.",
      ),
    ),
    value: FiniteNumberSchema,
  })

const UiDocumentFormOptionSchema: Schema.Codec<UiDocumentFormOption> =
  Schema.Struct({
    value: IdentifierSchema,
    label: NonEmptyTextSchema,
  })

const FormFieldBaseFields = {
  fieldId: IdentifierSchema,
  inputKey: IdentifierSchema,
  label: NonEmptyTextSchema,
  required: Schema.Boolean,
  hint: Schema.optional(TextSchema),
}

export const UiDocumentFormFieldSchema: Schema.Codec<UiDocumentFormField> =
  Schema.Union([
    Schema.Struct({
      ...FormFieldBaseFields,
      kind: Schema.Literals(["text", "multiline"]),
      initialValue: Schema.optional(TextSchema),
    }),
    Schema.Struct({
      ...FormFieldBaseFields,
      kind: Schema.Literal("number"),
      initialValue: Schema.optional(FiniteNumberSchema),
      minimum: Schema.optional(FiniteNumberSchema),
      maximum: Schema.optional(FiniteNumberSchema),
    }),
    Schema.Struct({
      ...FormFieldBaseFields,
      kind: Schema.Literal("checkbox"),
      initialValue: Schema.optional(Schema.Boolean),
    }),
    Schema.Struct({
      ...FormFieldBaseFields,
      kind: Schema.Literals(["select", "radio"]),
      options: BoundedCollectionSchema(UiDocumentFormOptionSchema),
      initialValue: Schema.optional(IdentifierSchema),
    }),
  ])

function uiDocumentFormFieldsIssue(
  fields: ReadonlyArray<UiDocumentFormField>,
): string | undefined {
  const fieldIds = fields.map((field) => field.fieldId)
  const inputKeys = fields.map((field) => field.inputKey)
  if (
    new Set(fieldIds).size !== fieldIds.length ||
    new Set(inputKeys).size !== inputKeys.length
  ) {
    return "UI-document form field IDs and input keys must be unique."
  }
  for (const field of fields) {
    if (
      field.kind === "number" &&
      field.minimum !== undefined &&
      field.maximum !== undefined &&
      field.minimum > field.maximum
    ) {
      return `UI-document number field ${field.fieldId} has inverted bounds.`
    }
    if (field.kind === "select" || field.kind === "radio") {
      const values = field.options.map((option) => option.value)
      if (new Set(values).size !== values.length) {
        return `UI-document field ${field.fieldId} option values must be unique.`
      }
      if (
        field.initialValue !== undefined &&
        !values.includes(field.initialValue)
      ) {
        return `UI-document field ${field.fieldId} initial value must name an option.`
      }
    }
  }
  return undefined
}

export const UiDocumentFormFieldsSchema = Schema.Array(
  UiDocumentFormFieldSchema,
).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(UI_DOCUMENT_CEILINGS.maximumCollectionItems),
  Schema.makeFilter((fields) => uiDocumentFormFieldsIssue(fields)),
)

const decodeFormFieldsStrict = Schema.decodeUnknownSync(
  UiDocumentFormFieldsSchema,
)

export function decodeUiDocumentFormFields(
  input: UiDocumentBoundaryValue,
): ReadonlyArray<UiDocumentFormField> {
  return decodeFormFieldsStrict(input, strictDecodeOptions)
}

export const UiDocumentNodeSchema: Schema.Codec<UiDocumentNode> =
  Schema.suspend(
    (): Schema.Codec<UiDocumentNode> =>
      // SAFETY: Schema.suspend ties this complete recursive node union to the UiDocumentNode contract consumed by the host decoder.
      Schema.Union([
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literals(["stack", "row"]),
          gap: Schema.optional(
            Schema.Literals(["compact", "normal", "spacious"]),
          ),
          children: BoundedChildrenSchema(UiDocumentNodeSchema),
        }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literal("group"),
          label: NonEmptyTextSchema,
          children: BoundedChildrenSchema(UiDocumentNodeSchema),
        }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literal("grid"),
          columns: Schema.Literals([1, 2, 3, 4]),
          children: BoundedChildrenSchema(UiDocumentNodeSchema),
        }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literal("card"),
          title: Schema.optional(NonEmptyTextSchema),
          badge: Schema.optional(NonEmptyTextSchema),
          children: BoundedChildrenSchema(UiDocumentNodeSchema),
        }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literal("metric"),
          label: NonEmptyTextSchema,
          value: FiniteNumberSchema,
          unit: Schema.optional(NonEmptyTextSchema),
          detail: Schema.optional(NonEmptyTextSchema),
          change: Schema.optional(NonEmptyTextSchema),
          note: Schema.optional(NonEmptyTextSchema),
          noteAt: Schema.optional(UiDocumentInstantSchema),
          range: Schema.optional(
            Schema.Struct({
              from: FiniteNumberSchema,
              to: FiniteNumberSchema,
              fromLabel: NonEmptyTextSchema,
              toLabel: NonEmptyTextSchema,
            }),
          ),
          layout: Schema.optional(Schema.Literals(["figure", "row"])),
        }),
        Schema.Struct({ ...NodeBaseFields, kind: Schema.Literal("divider") }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literal("text"),
          text: TextSchema,
          tone: Schema.optional(
            Schema.Literals(["default", "muted", "danger", "success"]),
          ),
        }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literal("heading"),
          text: NonEmptyTextSchema,
          level: Schema.Literals([2, 3, 4]),
        }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literals(["label", "badge"]),
          text: NonEmptyTextSchema,
        }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literal("status"),
          label: NonEmptyTextSchema,
          status: Schema.Literals([
            "neutral",
            "pending",
            "running",
            "success",
            "warning",
            "error",
          ]),
        }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literal("progress"),
          label: NonEmptyTextSchema,
          value: NonNegativeIntegerSchema,
          maximum: PositiveIntegerSchema,
        }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literal("callout"),
          title: NonEmptyTextSchema,
          body: TextSchema,
          tone: Schema.Literals(["info", "success", "warning", "danger"]),
        }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literals(["code", "preformatted"]),
          text: TextSchema,
          language: Schema.optional(IdentifierSchema),
        }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literal("rich_text"),
          runs: BoundedCollectionSchema(UiDocumentRichTextRunSchema),
        }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literal("table"),
          caption: NonEmptyTextSchema,
          columns: Schema.Array(UiDocumentTableColumnSchema).check(
            Schema.isMinLength(1),
            Schema.isMaxLength(UI_DOCUMENT_CEILINGS.maximumTableColumns),
          ),
          rows: Schema.Array(UiDocumentTableRowSchema).check(
            Schema.isMaxLength(UI_DOCUMENT_CEILINGS.maximumTableRows),
          ),
        }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literal("key_value"),
          entries: BoundedCollectionSchema(UiDocumentKeyValueEntrySchema),
        }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literal("image"),
          resource: UiDocumentResourceRefSchema,
          accessibleName: NonEmptyTextSchema,
          fit: Schema.optional(Schema.Literals(["contain", "cover"])),
        }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literal("artifact_link"),
          resource: UiDocumentResourceRefSchema,
          accessibleName: NonEmptyTextSchema,
          label: NonEmptyTextSchema,
        }),
        Schema.Struct({
          ...ActionBaseFields,
          kind: Schema.Literal("form"),
          fields: UiDocumentFormFieldsSchema,
          submitLabel: NonEmptyTextSchema,
        }),
        Schema.Struct({
          ...ActionBaseFields,
          kind: Schema.Literals(["button", "action_link"]),
          label: NonEmptyTextSchema,
          tone: Schema.optional(
            Schema.Literals(["default", "primary", "danger"]),
          ),
        }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literal("line_chart"),
          label: NonEmptyTextSchema,
          points: Schema.Array(UiDocumentChartPointSchema).check(
            Schema.isMaxLength(UI_DOCUMENT_CEILINGS.maximumChartPoints),
          ),
          target: Schema.optional(FiniteNumberSchema),
          unit: Schema.optional(
            NonEmptyTextSchema.check(
              Schema.makeFilter((unit) =>
                textEncoder.encode(unit).byteLength <=
                UI_DOCUMENT_CEILINGS.maximumChartUnitBytes
                  ? undefined
                  : `UI-document chart units cannot exceed ${UI_DOCUMENT_CEILINGS.maximumChartUnitBytes} UTF-8 bytes.`,
              ),
            ),
          ),
          headline: Schema.optional(Schema.Literals(["latest", "none"])),
        }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literal("metric_table"),
          caption: NonEmptyTextSchema,
          columns: Schema.Struct({
            label: NonEmptyTextSchema,
            range: NonEmptyTextSchema,
            value: NonEmptyTextSchema,
            detail: NonEmptyTextSchema,
            change: NonEmptyTextSchema,
            note: NonEmptyTextSchema,
          }),
          children: Schema.Array(UiDocumentNodeSchema).check(
            Schema.isMaxLength(UI_DOCUMENT_CEILINGS.maximumTableRows),
          ),
        }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literal("page_link"),
          page: UiDocumentPageIdSchema,
          accessibleName: NonEmptyTextSchema,
          children: BoundedChildrenSchema(UiDocumentNodeSchema),
        }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literal("split"),
          main: BoundedChildrenSchema(UiDocumentNodeSchema),
          aside: BoundedChildrenSchema(UiDocumentNodeSchema),
        }),
        Schema.Struct({
          ...NodeBaseFields,
          kind: Schema.Literal("task_reference"),
          taskId: IdentifierSchema,
          label: Schema.optional(NonEmptyTextSchema),
        }),
      ]) as Schema.Codec<UiDocumentNode>,
  )

export const UiDocumentSchema = Schema.Struct({
  schemaVersion: Schema.Literal(UI_DOCUMENT_SCHEMA_VERSION),
  protocol: UiDocumentProtocolRefSchema,
  documentId: IdentifierSchema,
  presentationInstanceId: IdentifierSchema,
  revision: NonNegativeIntegerSchema,
  status: Schema.Literals(["terminal", "live"]),
  locale: LocaleSchema,
  direction: Schema.Literals(["auto", "ltr", "rtl"]),
  projectionSchemaFingerprint: GatewayContentAddressSchema,
  projectionBasisRefs: Schema.Array(GatewayContentAddressSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(32),
  ),
  actionManifestFingerprint: GatewayContentAddressSchema,
  visibilityBasisFingerprint: GatewayContentAddressSchema,
  title: Schema.optional(NonEmptyTextSchema),
  talkTo: Schema.optional(IdentifierSchema),
  root: UiDocumentNodeSchema,
}).check(
  Schema.makeFilter((document) => uiDocumentBoundsIssue(document)),
  Schema.makeFilter((document) => uiDocumentStructuralIssue(document)),
)
export type UiDocument = Schema.Schema.Type<typeof UiDocumentSchema>

export const AdmittedUiDocumentSchema = UiDocumentSchema.pipe(
  Schema.brand("AdmittedUiDocument"),
)
export type AdmittedUiDocument = Schema.Schema.Type<
  typeof AdmittedUiDocumentSchema
>

export const UiDocumentUpdateBatchSchema = Schema.Struct({
  schemaVersion: Schema.Literal(UI_DOCUMENT_UPDATE_SCHEMA_VERSION),
  documentId: IdentifierSchema,
  presentationInstanceId: IdentifierSchema,
  updates: Schema.Array(UiDocumentSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(UI_DOCUMENT_CEILINGS.maximumUpdatesPerBatch),
    Schema.makeFilter((updates) => contiguousUpdateIssue(updates)),
  ),
})
export type UiDocumentUpdateBatch = Schema.Schema.Type<
  typeof UiDocumentUpdateBatchSchema
>

export const UiDocumentAdmittedActionSchema = UiDocumentActionRefSchema
export type UiDocumentAdmittedAction = UiDocumentActionRef

const decodeDocumentStrict = Schema.decodeUnknownSync(UiDocumentSchema)
const decodeAdmittedDocumentStrict = Schema.decodeUnknownSync(
  AdmittedUiDocumentSchema,
)
const decodeUpdateBatchStrict = Schema.decodeUnknownSync(
  UiDocumentUpdateBatchSchema,
)

function decodeUiDocument(input: UiDocumentBoundaryValue): UiDocument {
  return decodeDocumentStrict(input, strictDecodeOptions)
}

export function decodeUiDocumentUpdateBatch(
  input: UiDocumentBoundaryValue,
): UiDocumentUpdateBatch {
  const batch = decodeUpdateBatchStrict(input, strictDecodeOptions)
  const mismatched = batch.updates.find(
    (update) =>
      update.documentId !== batch.documentId ||
      update.presentationInstanceId !== batch.presentationInstanceId,
  )
  if (mismatched) {
    throw new Error(
      "UI-document update batches cannot cross document or presentation-instance identity.",
    )
  }
  return batch
}

export function admitUiDocumentUpdateBudget(input: {
  readonly acceptedInCurrentMinute: number
  readonly proposedBatchSize: number
}): void {
  if (
    !Number.isSafeInteger(input.acceptedInCurrentMinute) ||
    input.acceptedInCurrentMinute < 0 ||
    !Number.isSafeInteger(input.proposedBatchSize) ||
    input.proposedBatchSize < 1 ||
    input.proposedBatchSize > UI_DOCUMENT_CEILINGS.maximumUpdatesPerBatch
  ) {
    throw new Error(
      "UI-document update budget counts are outside the contract.",
    )
  }
  if (
    input.acceptedInCurrentMinute + input.proposedBatchSize >
    UI_DOCUMENT_CEILINGS.maximumUpdatesPerMinute
  ) {
    throw new Error(
      `UI-document updates cannot exceed ${UI_DOCUMENT_CEILINGS.maximumUpdatesPerMinute} per minute.`,
    )
  }
}

export function decodeAdmittedUiDocument(input: {
  readonly document: UiDocumentBoundaryValue
  readonly admittedActions: ReadonlyArray<UiDocumentAdmittedAction>
}): AdmittedUiDocument {
  const document = decodeUiDocument(input.document)
  const issue = uiDocumentActionBindingIssue(document, input.admittedActions)
  if (issue) throw new Error(issue)
  return decodeAdmittedDocumentStrict(document, strictDecodeOptions)
}

export function uiDocumentFingerprint(
  input: UiDocumentBoundaryValue,
): Effect.Effect<`sha256:${string}`, PlatformError, Crypto.Crypto> {
  return presentationContentAddress(decodeUiDocument(input))
}

export type UiDocumentConformanceFixture = {
  readonly id: string
  readonly places: ReadonlyArray<{
    readonly width: "narrow" | "wide"
    readonly theme: "light" | "dark" | "high_contrast"
    readonly reducedMotion: boolean
    readonly locale: string
    readonly direction: "ltr" | "rtl"
  }>
  readonly document: UiDocument
  readonly admittedActions: ReadonlyArray<UiDocumentAdmittedAction>
  readonly expectedFocusOrder: ReadonlyArray<string>
  readonly expectedAccessibleNames: ReadonlyArray<string>
  readonly expectedKeyboardActivations: ReadonlyArray<{
    readonly nodeId: string
    readonly keys: ReadonlyArray<"Enter" | "Space">
  }>
}

const hash = (character: string) => `sha256:${character.repeat(64)}`

export const UI_DOCUMENT_CONFORMANCE_FIXTURES: ReadonlyArray<UiDocumentConformanceFixture> =
  Object.freeze([
    {
      id: "accessible-responsive-form",
      places: [
        {
          width: "narrow",
          theme: "light",
          reducedMotion: true,
          locale: "en-US",
          direction: "ltr",
        },
        {
          width: "wide",
          theme: "dark",
          reducedMotion: false,
          locale: "en-US",
          direction: "ltr",
        },
        {
          width: "narrow",
          theme: "high_contrast",
          reducedMotion: true,
          locale: "ar",
          direction: "rtl",
        },
      ],
      document: decodeUiDocument({
        schemaVersion: UI_DOCUMENT_SCHEMA_VERSION,
        protocol: UI_DOCUMENT_PROTOCOL_REF,
        documentId: "document.conformance.form",
        presentationInstanceId: "presentation.conformance.form",
        revision: 0,
        status: "live",
        locale: "en-US",
        direction: "auto",
        projectionSchemaFingerprint: hash("1"),
        projectionBasisRefs: [hash("2")],
        actionManifestFingerprint: hash("3"),
        visibilityBasisFingerprint: hash("4"),
        root: {
          kind: "stack",
          nodeId: "root",
          children: [
            {
              kind: "heading",
              nodeId: "heading",
              text: "Review proposal",
              level: 2,
            },
            {
              kind: "form",
              nodeId: "review-form",
              accessibleName: "Proposal review form",
              fields: [
                {
                  kind: "text",
                  fieldId: "summary",
                  inputKey: "summary",
                  label: "Summary",
                  required: true,
                },
                {
                  kind: "select",
                  fieldId: "decision",
                  inputKey: "decision",
                  label: "Decision",
                  required: true,
                  options: [
                    { value: "accept", label: "Accept" },
                    { value: "decline", label: "Decline" },
                  ],
                },
              ],
              submitLabel: "Submit review",
              action: {
                actionId: "review.submit",
                inputSchemaFingerprint: hash("5"),
              },
            },
            {
              kind: "action_link",
              nodeId: "show-details",
              accessibleName: "Show proposal details",
              label: "Show details",
              action: {
                actionId: "review.details",
                inputSchemaFingerprint: hash("6"),
              },
            },
          ],
        },
      }),
      admittedActions: [
        {
          actionId: "review.submit",
          inputSchemaFingerprint: hash("5"),
        },
        {
          actionId: "review.details",
          inputSchemaFingerprint: hash("6"),
        },
      ],
      expectedFocusOrder: [
        "summary",
        "decision",
        "review-form",
        "show-details",
      ],
      expectedAccessibleNames: [
        "Proposal review form",
        "Summary",
        "Decision",
        "Show proposal details",
      ],
      expectedKeyboardActivations: [
        { nodeId: "review-form", keys: ["Enter"] },
        { nodeId: "show-details", keys: ["Enter", "Space"] },
      ],
    },
  ])

export const UI_DOCUMENT_REJECTION_FIXTURES = Object.freeze([
  {
    id: "arbitrary-html",
    mutate: (document: UiDocument) => ({
      ...document,
      root: { kind: "html", nodeId: "escape", html: "<script />" },
    }),
  },
  {
    id: "arbitrary-css",
    mutate: (document: UiDocument) => ({
      ...document,
      root: {
        kind: "text",
        nodeId: "styled",
        text: "No CSS authority",
        style: "position: fixed",
      },
    }),
  },
  {
    id: "event-handler",
    mutate: (document: UiDocument) => ({
      ...document,
      root: {
        kind: "button",
        nodeId: "handler",
        accessibleName: "Unsafe handler",
        label: "Unsafe",
        action: {
          actionId: "review.submit",
          inputSchemaFingerprint: hash("5"),
        },
        onClick: "executePluginCode()",
      },
    }),
  },
  {
    id: "raw-network-url",
    mutate: (document: UiDocument) => ({
      ...document,
      root: {
        kind: "image",
        nodeId: "network-image",
        accessibleName: "Network image",
        url: "https://example.invalid/image.png",
      },
    }),
  },
  {
    id: "executable-module",
    mutate: (document: UiDocument) => ({
      ...document,
      root: {
        kind: "module",
        nodeId: "module",
        source: "export default () => globalThis.fetch('/gateway')",
      },
    }),
  },
  {
    id: "unknown-node",
    mutate: (document: UiDocument) => ({
      ...document,
      root: {
        kind: "plugin_component",
        nodeId: "component",
        component: "PluginOwnedComponent",
      },
    }),
  },
  {
    id: "over-depth",
    mutate: (document: UiDocument) => {
      let root: UiDocumentNode = {
        kind: "text",
        nodeId: "deep-leaf",
        text: "Deep",
      }
      for (
        let depth = 0;
        depth < UI_DOCUMENT_CEILINGS.maximumDepth;
        depth += 1
      ) {
        root = {
          kind: "stack",
          nodeId: `deep-${depth}`,
          children: [root],
        }
      }
      return { ...document, root }
    },
  },
  {
    id: "oversize-text",
    mutate: (document: UiDocument) => ({
      ...document,
      root: {
        kind: "text",
        nodeId: "oversize-text",
        text: "x".repeat(UI_DOCUMENT_CEILINGS.maximumTextBytesPerValue + 1),
      },
    }),
  },
  {
    id: "oversize-collection",
    mutate: (document: UiDocument) => ({
      ...document,
      root: {
        kind: "stack",
        nodeId: "oversize-collection",
        children: Array.from(
          { length: UI_DOCUMENT_CEILINGS.maximumLayoutChildren + 1 },
          (_, index) => ({
            kind: "text",
            nodeId: `oversize-item-${index}`,
            text: String(index),
          }),
        ),
      },
    }),
  },
  {
    id: "action-schema-substitution",
    mutate: (document: UiDocument) => ({
      ...document,
      root: {
        kind: "button",
        nodeId: "substituted-action",
        accessibleName: "Substituted action",
        label: "Submit",
        action: {
          actionId: "review.submit",
          inputSchemaFingerprint: hash("0"),
        },
      },
    }),
  },
] as const)

export type UiDocumentHostDecoderConformanceReport = {
  readonly acceptedFixtureIds: ReadonlyArray<string>
  readonly rejectedFixtureIds: ReadonlyArray<string>
}

export function runUiDocumentHostDecoderConformance(input: {
  readonly decode: (input: unknown) => UiDocument
}): UiDocumentHostDecoderConformanceReport {
  const acceptedFixtureIds: string[] = []
  for (const fixture of UI_DOCUMENT_CONFORMANCE_FIXTURES) {
    const decoded = input.decode(fixture.document)
    decodeAdmittedUiDocument({
      document: decoded,
      admittedActions: fixture.admittedActions,
    })
    acceptedFixtureIds.push(fixture.id)
  }

  const base = UI_DOCUMENT_CONFORMANCE_FIXTURES[0]!.document
  const rejectedFixtureIds: string[] = []
  for (const fixture of UI_DOCUMENT_REJECTION_FIXTURES) {
    let rejected = false
    try {
      const decoded = input.decode(fixture.mutate(base))
      decodeAdmittedUiDocument({
        document: decoded,
        admittedActions: UI_DOCUMENT_CONFORMANCE_FIXTURES[0]!.admittedActions,
      })
    } catch {
      rejected = true
    }
    if (!rejected) {
      throw new Error(
        `UI-document host decoder accepted rejection fixture ${fixture.id}.`,
      )
    }
    rejectedFixtureIds.push(fixture.id)
  }
  return { acceptedFixtureIds, rejectedFixtureIds }
}

export function runUiDocumentProducerConformance(input: {
  readonly produce: (
    fixture: UiDocumentConformanceFixture,
  ) => UiDocumentBoundaryValue
}): Effect.Effect<ReadonlyArray<string>, Error, Crypto.Crypto> {
  return Effect.forEach(UI_DOCUMENT_CONFORMANCE_FIXTURES, (fixture) =>
    Effect.gen(function* () {
      const expected = yield* Effect.try({
        try: () =>
          decodeAdmittedUiDocument({
            document: fixture.document,
            admittedActions: fixture.admittedActions,
          }),
        catch: (cause) =>
          new Error(`UI-document fixture ${fixture.id} failed decoding.`, {
            cause,
          }),
      })
      const actual = yield* Effect.try({
        try: () =>
          decodeAdmittedUiDocument({
            document: input.produce(fixture),
            admittedActions: fixture.admittedActions,
          }),
        catch: (cause) =>
          new Error(`UI-document producer failed fixture ${fixture.id}.`, {
            cause,
          }),
      })
      const [expectedFingerprint, actualFingerprint] = yield* Effect.all([
        uiDocumentFingerprint(expected),
        uiDocumentFingerprint(actual),
      ])
      if (expectedFingerprint !== actualFingerprint) {
        return yield* Effect.fail(
          new Error(
            `UI-document producer changed conformance fixture ${fixture.id}.`,
          ),
        )
      }
      return fixture.id
    }),
  )
}

function nodeChildren(node: UiDocumentNode): ReadonlyArray<UiDocumentNode> {
  return node.kind === "stack" ||
    node.kind === "row" ||
    node.kind === "group" ||
    node.kind === "grid" ||
    node.kind === "card" ||
    node.kind === "metric_table" ||
    node.kind === "page_link"
    ? node.children
    : node.kind === "split"
      ? [...node.main, ...node.aside]
      : []
}

function nodeTextValues(node: UiDocumentNode): ReadonlyArray<string> {
  switch (node.kind) {
    case "text":
    case "heading":
    case "label":
    case "badge":
      return [node.text]
    case "status":
    case "progress":
      return [node.label]
    case "callout":
      return [node.title, node.body]
    case "code":
    case "preformatted":
      return [node.text]
    case "rich_text":
      return node.runs.flatMap((run) =>
        run.kind === "action_link"
          ? [run.text, run.accessibleName]
          : [run.text],
      )
    case "table":
      return [
        node.caption,
        ...node.columns.map((column) => column.label),
        ...node.rows.flatMap((row) =>
          row.cells.flatMap((cell) => ("text" in cell ? [cell.text] : [])),
        ),
      ]
    case "key_value":
      return node.entries.flatMap((entry) =>
        "value" in entry ? [entry.label, entry.value] : [entry.label],
      )
    case "image":
      return [node.accessibleName]
    case "artifact_link":
      return [node.accessibleName, node.label]
    case "form":
      return [
        node.accessibleName,
        node.submitLabel,
        ...node.fields.flatMap((field) => [
          field.label,
          ...(field.hint ? [field.hint] : []),
          ...("options" in field
            ? field.options.map((option) => option.label)
            : []),
        ]),
      ]
    case "button":
    case "action_link":
      return [node.accessibleName, node.label]
    case "line_chart":
      return [node.label, ...(node.unit === undefined ? [] : [node.unit])]
    case "task_reference":
      return node.label === undefined ? [] : [node.label]
    case "group":
      return [node.label]
    case "card":
      return [
        ...(node.title === undefined ? [] : [node.title]),
        ...(node.badge === undefined ? [] : [node.badge]),
      ]
    case "metric":
      return [
        node.label,
        ...(node.unit === undefined ? [] : [node.unit]),
        ...(node.detail === undefined ? [] : [node.detail]),
        ...(node.change === undefined ? [] : [node.change]),
        ...(node.note === undefined ? [] : [node.note]),
        ...(node.range === undefined
          ? []
          : [node.range.fromLabel, node.range.toLabel]),
      ]
    case "metric_table":
      return [node.caption, ...Object.values(node.columns)]
    case "page_link":
      return [node.accessibleName]
    case "stack":
    case "row":
    case "grid":
    case "split":
    case "divider":
      return []
  }
  return []
}

function walkNodes(root: UiDocumentNode) {
  const nodes: Array<{
    readonly node: UiDocumentNode
    readonly depth: number
  }> = []
  const visit = (node: UiDocumentNode, depth: number) => {
    nodes.push({ node, depth })
    for (const child of nodeChildren(node)) visit(child, depth + 1)
  }
  visit(root, 1)
  return nodes
}

function uiDocumentBoundsIssue(document: {
  readonly root: UiDocumentNode
}): string | undefined {
  const nodes = walkNodes(document.root)
  if (nodes.length > UI_DOCUMENT_CEILINGS.maximumNodes) {
    return `UI documents cannot exceed ${UI_DOCUMENT_CEILINGS.maximumNodes} nodes.`
  }
  if (nodes.some((entry) => entry.depth > UI_DOCUMENT_CEILINGS.maximumDepth)) {
    return `UI documents cannot exceed depth ${UI_DOCUMENT_CEILINGS.maximumDepth}.`
  }
  const textBytes = nodes.reduce(
    (total, entry) =>
      total +
      nodeTextValues(entry.node).reduce(
        (nodeTotal, value) => nodeTotal + textEncoder.encode(value).byteLength,
        0,
      ),
    0,
  )
  if (textBytes > UI_DOCUMENT_CEILINGS.maximumTextBytes) {
    return `UI documents cannot exceed ${UI_DOCUMENT_CEILINGS.maximumTextBytes} text bytes.`
  }
  const mediaCount = nodes.filter(
    (entry) =>
      entry.node.kind === "image" || entry.node.kind === "artifact_link",
  ).length
  if (mediaCount > UI_DOCUMENT_CEILINGS.maximumMediaReferences) {
    return `UI documents cannot exceed ${UI_DOCUMENT_CEILINGS.maximumMediaReferences} media references.`
  }
  const actionCount = nodes.reduce(
    (total, entry) => total + nodeActionRefs(entry.node).length,
    0,
  )
  if (actionCount > UI_DOCUMENT_CEILINGS.maximumActions) {
    return `UI documents cannot exceed ${UI_DOCUMENT_CEILINGS.maximumActions} action references.`
  }
  const canonicalBytes = textEncoder.encode(
    canonicalPresentationJson(document),
  ).byteLength
  return canonicalBytes > UI_DOCUMENT_CEILINGS.maximumCanonicalBytes
    ? `UI documents cannot exceed ${UI_DOCUMENT_CEILINGS.maximumCanonicalBytes} canonical bytes.`
    : undefined
}

function uiDocumentStructuralIssue(document: {
  readonly root: UiDocumentNode
}): string | undefined {
  const nodes = walkNodes(document.root).map((entry) => entry.node)
  const nodeIds = nodes.map((node) => node.nodeId)
  if (new Set(nodeIds).size !== nodeIds.length) {
    return "UI-document node IDs must be unique."
  }
  for (const node of nodes) {
    if (node.kind === "progress" && node.value > node.maximum) {
      return `Progress node ${node.nodeId} exceeds its maximum.`
    }
    if (node.kind === "table") {
      const columnKeys = node.columns.map((column) => column.key)
      if (new Set(columnKeys).size !== columnKeys.length) {
        return `Table ${node.nodeId} column keys must be unique.`
      }
      const allowed = new Set(columnKeys)
      for (const row of node.rows) {
        const cellKeys = row.cells.map((cell) => cell.columnKey)
        if (
          new Set(cellKeys).size !== cellKeys.length ||
          cellKeys.some((key) => !allowed.has(key))
        ) {
          return `Table ${node.nodeId} rows must contain unique declared column keys.`
        }
      }
    }
    if (node.kind === "metric_table") {
      const row = (child: UiDocumentNode) =>
        child.kind === "metric" && child.layout === "row"
      if (
        node.children.some(
          (child) =>
            !row(child) &&
            !(
              child.kind === "page_link" &&
              child.children.length === 1 &&
              child.children.every(row)
            ),
        )
      ) {
        return `Metric table ${node.nodeId} rows are row metrics, each alone or inside a page link.`
      }
    }
    if (
      node.kind === "metric" &&
      node.note !== undefined &&
      node.noteAt !== undefined
    ) {
      return `Metric ${node.nodeId} carries a note or a noteAt, not both.`
    }
    if (node.kind === "form") {
      const issue = uiDocumentFormFieldsIssue(node.fields)
      if (issue) {
        return `Form ${node.nodeId}: ${issue}`
      }
    }
  }
  return undefined
}

function nodeActionRefs(
  node: UiDocumentNode,
): ReadonlyArray<UiDocumentActionRef> {
  if (
    node.kind === "form" ||
    node.kind === "button" ||
    node.kind === "action_link"
  ) {
    return [node.action]
  }
  return node.kind === "rich_text"
    ? node.runs.flatMap((run) =>
        run.kind === "action_link" ? [run.action] : [],
      )
    : []
}

function uiDocumentActionBindingIssue(
  document: UiDocument,
  admittedActions: ReadonlyArray<UiDocumentAdmittedAction>,
): string | undefined {
  if (admittedActions.length > UI_DOCUMENT_CEILINGS.maximumActions) {
    return `Admitted action manifests cannot exceed ${UI_DOCUMENT_CEILINGS.maximumActions} entries.`
  }
  const actionIndex = new Map<string, string>()
  for (const action of admittedActions) {
    const decoded = Schema.decodeUnknownSync(UiDocumentAdmittedActionSchema)(
      action,
      strictDecodeOptions,
    )
    if (actionIndex.has(decoded.actionId)) {
      return `Admitted action ${decoded.actionId} is duplicated.`
    }
    actionIndex.set(decoded.actionId, decoded.inputSchemaFingerprint)
  }
  for (const entry of walkNodes(document.root)) {
    for (const action of nodeActionRefs(entry.node)) {
      const admittedFingerprint = actionIndex.get(action.actionId)
      if (!admittedFingerprint) {
        return `UI-document action ${action.actionId} is not admitted.`
      }
      if (admittedFingerprint !== action.inputSchemaFingerprint) {
        return `UI-document action ${action.actionId} substituted its admitted input schema fingerprint.`
      }
    }
  }
  return undefined
}

function contiguousUpdateIssue(
  updates: ReadonlyArray<UiDocument>,
): string | undefined {
  for (let index = 1; index < updates.length; index += 1) {
    if (updates[index]!.revision !== updates[index - 1]!.revision + 1) {
      return "UI-document update batches must contain contiguous revisions."
    }
  }
  return undefined
}
