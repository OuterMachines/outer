import {
  decodeUiDocumentPresentationIntent,
  type UiDocumentImagePresentation,
  type UiDocumentPresentationInteractionState,
  type UiDocumentPresentationTarget,
} from "@outer/design-contract"
import {
  type AdmittedUiDocument,
  type UiDocumentFormField,
  type UiDocumentNode,
  type UiDocumentResourceRef,
  type UiDocumentRichTextRun,
} from "@outer/services/ui-document"
import * as stylex from "@stylexjs/stylex"
import { type FormEvent, type ReactNode } from "react"

import { useOuterThemeProviderBoundary } from "#internal/theme-provider-boundary"
import { uiDocumentStyles as styles } from "#ui-document.stylex"

export interface OuterUiDocumentProps {
  readonly document: AdmittedUiDocument
  readonly target: UiDocumentPresentationTarget
  readonly interactionState: UiDocumentPresentationInteractionState
  readonly images: ReadonlyArray<UiDocumentImagePresentation>
  readonly "aria-label": string
}

const sameResource = (
  left: UiDocumentResourceRef,
  right: UiDocumentResourceRef,
): boolean => {
  if (left.kind !== right.kind) return false
  if (left.kind === "artifact" && right.kind === "artifact") {
    return (
      left.artifactId === right.artifactId &&
      left.contentAddress === right.contentAddress
    )
  }
  if (left.kind === "folder_version" && right.kind === "folder_version") {
    return (
      left.folderId === right.folderId &&
      left.version === right.version &&
      left.contentAddress === right.contentAddress
    )
  }
  return false
}

const interactionFor = (
  state: UiDocumentPresentationInteractionState,
  nodeId: string,
) => state.find((entry) => entry.nodeId === nodeId)?.status

const interactionMessage = (
  state: ReturnType<typeof interactionFor>,
): string | undefined => {
  if (state?.kind === "pending") return "Pending"
  if (state?.kind === "refused") return `Refused: ${state.reason}`
  return undefined
}

const submitAction = (
  target: UiDocumentPresentationTarget,
  node:
    | Extract<UiDocumentNode, { kind: "button" | "action_link" }>
    | {
        readonly nodeId: string
        readonly action: Extract<
          UiDocumentRichTextRun,
          { kind: "action_link" }
        >["action"]
      },
) => {
  target.submit(
    decodeUiDocumentPresentationIntent({
      kind: "activate_action",
      nodeId: node.nodeId,
      action: node.action,
    }),
  )
}

const openResource = (
  target: UiDocumentPresentationTarget,
  node: Extract<UiDocumentNode, { kind: "artifact_link" }>,
) => {
  target.submit(
    decodeUiDocumentPresentationIntent({
      kind: "open_resource",
      nodeId: node.nodeId,
      resource: node.resource,
    }),
  )
}

const formInputEntry = (
  field: UiDocumentFormField,
  formData: FormData,
):
  | { readonly key: string; readonly value: string | number | boolean }
  | undefined => {
  if (field.kind === "checkbox") {
    return { key: field.inputKey, value: formData.has(field.inputKey) }
  }
  const raw = formData.get(field.inputKey)
  const value = typeof raw === "string" ? raw : ""
  if (value.length === 0 && !field.required) return undefined
  if (field.kind === "number") {
    const number = Number(value)
    return Number.isFinite(number)
      ? { key: field.inputKey, value: number }
      : undefined
  }
  return { key: field.inputKey, value }
}

const submitForm = (
  event: FormEvent<HTMLFormElement>,
  node: Extract<UiDocumentNode, { kind: "form" }>,
  target: UiDocumentPresentationTarget,
) => {
  event.preventDefault()
  if (node.disabled || !event.currentTarget.checkValidity()) return
  const formData = new FormData(event.currentTarget)
  const input = node.fields.flatMap((field) => {
    const entry = formInputEntry(field, formData)
    return entry === undefined ? [] : [entry]
  })
  target.submit(
    decodeUiDocumentPresentationIntent({
      kind: "submit_form",
      nodeId: node.nodeId,
      action: node.action,
      input,
    }),
  )
}

const fieldControl = (
  field: UiDocumentFormField,
  disabled: boolean,
): ReactNode => {
  const hintId = field.hint === undefined ? undefined : `${field.fieldId}-hint`
  const common = {
    "aria-describedby": hintId,
    disabled,
    id: field.fieldId,
    name: field.inputKey,
    required: field.required,
  }
  switch (field.kind) {
    case "text":
      return (
        <input
          {...common}
          {...stylex.props(styles.input)}
          defaultValue={field.initialValue}
          type="text"
        />
      )
    case "multiline":
      return (
        <textarea
          {...common}
          {...stylex.props(styles.input, styles.textarea)}
          defaultValue={field.initialValue}
        />
      )
    case "number":
      return (
        <input
          {...common}
          {...stylex.props(styles.input)}
          defaultValue={field.initialValue}
          max={field.maximum}
          min={field.minimum}
          type="number"
        />
      )
    case "checkbox":
      return (
        <input
          {...common}
          {...stylex.props(styles.checkbox)}
          defaultChecked={field.initialValue}
          type="checkbox"
        />
      )
    case "select":
      return (
        <select
          {...common}
          {...stylex.props(styles.input)}
          defaultValue={field.initialValue ?? ""}
        >
          <option disabled={field.required} value="">
            Select an option
          </option>
          {field.options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )
    case "radio":
      return (
        <fieldset {...stylex.props(styles.choices)} disabled={disabled}>
          <legend {...stylex.props(styles.legend)}>{field.label}</legend>
          {field.options.map((option) => (
            <label {...stylex.props(styles.choice)} key={option.value}>
              <input
                defaultChecked={field.initialValue === option.value}
                name={field.inputKey}
                required={field.required}
                type="radio"
                value={option.value}
              />
              {option.label}
            </label>
          ))}
        </fieldset>
      )
  }
  return assertNever(field)
}

const FormField = (props: {
  readonly field: UiDocumentFormField
  readonly disabled: boolean
}) => {
  const control = fieldControl(props.field, props.disabled)
  if (props.field.kind === "radio") return control
  return (
    <div {...stylex.props(styles.field)}>
      <label htmlFor={props.field.fieldId}>{props.field.label}</label>
      {control}
      {props.field.hint === undefined ? null : (
        <p id={`${props.field.fieldId}-hint`} {...stylex.props(styles.hint)}>
          {props.field.hint}
        </p>
      )}
    </div>
  )
}

const assertNever = (value: never): never => {
  throw new Error(`Unrecognized admitted UI-document node: ${String(value)}`)
}

function UiDocumentNodeView(props: {
  readonly node: UiDocumentNode
  readonly target: UiDocumentPresentationTarget
  readonly interactionState: UiDocumentPresentationInteractionState
  readonly images: ReadonlyArray<UiDocumentImagePresentation>
}): ReactNode {
  const { node, target, interactionState, images } = props
  const interaction = interactionFor(interactionState, node.nodeId)
  const inert = interaction !== undefined
  const message = interactionMessage(interaction)
  const children = (nodes: ReadonlyArray<UiDocumentNode>) =>
    nodes.map((child) => (
      <UiDocumentNodeView
        images={images}
        interactionState={interactionState}
        key={child.nodeId}
        node={child}
        target={target}
      />
    ))
  switch (node.kind) {
    case "stack":
    case "row":
      return (
        <div
          data-ui-document-node={node.nodeId}
          {...stylex.props(
            node.kind === "stack" ? styles.stack : styles.row,
            node.gap === "compact" && styles.compact,
            (node.gap === "normal" || node.gap === undefined) && styles.normal,
            node.gap === "spacious" && styles.spacious,
          )}
        >
          {children(node.children)}
        </div>
      )
    case "group":
      return (
        <fieldset
          data-ui-document-node={node.nodeId}
          {...stylex.props(styles.group)}
        >
          <legend {...stylex.props(styles.legend)}>{node.label}</legend>
          {children(node.children)}
        </fieldset>
      )
    case "grid":
      return (
        <div
          data-columns={node.columns}
          data-ui-document-node={node.nodeId}
          {...stylex.props(styles.grid)}
        >
          {children(node.children)}
        </div>
      )
    case "divider":
      return (
        <hr
          data-ui-document-node={node.nodeId}
          {...stylex.props(styles.divider)}
        />
      )
    case "text":
      return (
        <p
          data-ui-document-node={node.nodeId}
          {...stylex.props(
            styles.text,
            node.tone === "muted" && styles.muted,
            node.tone === "danger" && styles.danger,
            node.tone === "success" && styles.success,
          )}
        >
          {node.text}
        </p>
      )
    case "heading": {
      const Heading = node.level === 2 ? "h2" : node.level === 3 ? "h3" : "h4"
      return (
        <Heading
          data-ui-document-node={node.nodeId}
          {...stylex.props(styles.heading)}
        >
          {node.text}
        </Heading>
      )
    }
    case "label":
      return (
        <span
          data-ui-document-node={node.nodeId}
          {...stylex.props(styles.label)}
        >
          {node.text}
        </span>
      )
    case "badge":
      return (
        <span
          data-ui-document-node={node.nodeId}
          {...stylex.props(styles.badge)}
        >
          {node.text}
        </span>
      )
    case "status":
      return (
        <span
          data-ui-document-node={node.nodeId}
          role="status"
          {...stylex.props(styles.status)}
        >
          <span
            aria-hidden="true"
            {...stylex.props(
              styles.statusMark,
              (node.status === "pending" ||
                node.status === "running" ||
                node.status === "warning") &&
                styles.statusPending,
              node.status === "success" && styles.statusSuccess,
              node.status === "error" && styles.statusError,
            )}
          />
          {node.label}
        </span>
      )
    case "progress":
      return (
        <label data-ui-document-node={node.nodeId}>
          {node.label}
          <progress
            max={node.maximum}
            value={node.value}
            {...stylex.props(styles.progress)}
          />
        </label>
      )
    case "callout":
      return (
        <aside
          data-ui-document-node={node.nodeId}
          role={node.tone === "danger" ? "alert" : "note"}
          {...stylex.props(
            styles.callout,
            node.tone === "success" && styles.calloutSuccess,
            node.tone === "warning" && styles.calloutWarning,
            node.tone === "danger" && styles.calloutDanger,
          )}
        >
          <strong>{node.title}</strong>
          <span>{node.body}</span>
        </aside>
      )
    case "code":
      return (
        <code
          data-language={node.language}
          data-ui-document-node={node.nodeId}
          {...stylex.props(styles.code)}
        >
          {node.text}
        </code>
      )
    case "preformatted":
      return (
        <pre
          data-language={node.language}
          data-ui-document-node={node.nodeId}
          {...stylex.props(styles.code)}
        >
          {node.text}
        </pre>
      )
    case "rich_text":
      return (
        <p data-ui-document-node={node.nodeId} {...stylex.props(styles.text)}>
          {node.runs.map((run, index) => {
            const key = `${run.kind}:${index}`
            switch (run.kind) {
              case "text":
                return <span key={key}>{run.text}</span>
              case "strong":
                return <strong key={key}>{run.text}</strong>
              case "emphasis":
                return <em key={key}>{run.text}</em>
              case "code":
                return <code key={key}>{run.text}</code>
              case "action_link":
                return (
                  <button
                    aria-label={run.accessibleName}
                    disabled={inert}
                    key={key}
                    type="button"
                    {...stylex.props(styles.control, styles.link)}
                    onClick={() =>
                      submitAction(target, {
                        nodeId: node.nodeId,
                        action: run.action,
                      })
                    }
                  >
                    {run.text}
                  </button>
                )
            }
            return assertNever(run)
          })}
        </p>
      )
    case "table":
      return (
        <div
          data-ui-document-node={node.nodeId}
          {...stylex.props(styles.tableContainer)}
        >
          <table {...stylex.props(styles.table)}>
            <caption {...stylex.props(styles.tableCaption)}>
              {node.caption}
            </caption>
            <thead>
              <tr>
                {node.columns.map((column) => (
                  <th
                    key={column.key}
                    scope="col"
                    {...stylex.props(
                      styles.tableCell,
                      column.align === "center" && styles.tableCellCenter,
                      column.align === "end" && styles.tableCellEnd,
                    )}
                  >
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {node.rows.map((row) => (
                <tr key={row.rowId}>
                  {node.columns.map((column) => (
                    <td
                      key={column.key}
                      {...stylex.props(
                        styles.tableCell,
                        column.align === "center" && styles.tableCellCenter,
                        column.align === "end" && styles.tableCellEnd,
                      )}
                    >
                      {row.cells.find((cell) => cell.columnKey === column.key)
                        ?.text ?? ""}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case "key_value":
      return (
        <dl
          data-ui-document-node={node.nodeId}
          {...stylex.props(styles.keyValue)}
        >
          {node.entries.map((entry) => (
            <div key={entry.key}>
              <dt {...stylex.props(styles.key)}>{entry.label}</dt>
              <dd {...stylex.props(styles.value)}>{entry.value}</dd>
            </div>
          ))}
        </dl>
      )
    case "image": {
      const presentation = images.find(
        (candidate) =>
          candidate.nodeId === node.nodeId &&
          sameResource(candidate.resource, node.resource),
      )
      return presentation === undefined ? (
        <div
          aria-label={node.accessibleName}
          data-ui-document-node={node.nodeId}
          role="img"
          {...stylex.props(styles.imageUnavailable)}
        >
          Image unavailable
        </div>
      ) : (
        <img
          alt={node.accessibleName}
          data-ui-document-node={node.nodeId}
          src={presentation.source}
          {...stylex.props(
            styles.image,
            node.fit === "cover" ? styles.imageCover : styles.imageContain,
          )}
        />
      )
    }
    case "artifact_link":
      return (
        <button
          aria-label={node.accessibleName}
          data-ui-document-node={node.nodeId}
          disabled={inert}
          type="button"
          {...stylex.props(styles.control, styles.link)}
          onClick={() => openResource(target, node)}
        >
          {node.label}
        </button>
      )
    case "form":
      return (
        <form
          aria-label={node.accessibleName}
          data-ui-document-node={node.nodeId}
          {...stylex.props(styles.form)}
          onSubmit={(event) => {
            if (inert) {
              event.preventDefault()
              return
            }
            submitForm(event, node, target)
          }}
        >
          {node.fields.map((field) => (
            <FormField
              disabled={node.disabled === true || inert}
              field={field}
              key={field.fieldId}
            />
          ))}
          <button
            disabled={node.disabled === true || inert}
            type="submit"
            {...stylex.props(styles.control, styles.primary)}
          >
            {node.submitLabel}
          </button>
          {message === undefined ? null : (
            <p aria-live="polite" {...stylex.props(styles.interactionState)}>
              {message}
            </p>
          )}
        </form>
      )
    case "button":
    case "action_link":
      return (
        <span data-ui-document-node={node.nodeId}>
          <button
            aria-label={node.accessibleName}
            disabled={node.disabled === true || inert}
            type="button"
            {...stylex.props(
              styles.control,
              node.kind === "action_link" && styles.link,
              node.tone === "primary" && styles.primary,
              node.tone === "danger" && styles.critical,
            )}
            onClick={() => submitAction(target, node)}
          >
            {node.label}
          </button>
          {message === undefined ? null : (
            <span aria-live="polite" {...stylex.props(styles.interactionState)}>
              {message}
            </span>
          )}
        </span>
      )
  }
  return assertNever(node)
}

export function OuterUiDocument({
  document,
  target,
  interactionState,
  images,
  "aria-label": ariaLabel,
}: OuterUiDocumentProps): ReactNode {
  if (!useOuterThemeProviderBoundary()) {
    throw new Error(
      "OuterUiDocument must be rendered within OuterThemeProvider.",
    )
  }
  return (
    <section
      aria-label={ariaLabel}
      data-outer-ui-document=""
      data-document-id={document.documentId}
      data-presentation-instance-id={document.presentationInstanceId}
      dir={document.direction}
      lang={document.locale}
      {...stylex.props(styles.root)}
    >
      <UiDocumentNodeView
        images={images}
        interactionState={interactionState}
        node={document.root}
        target={target}
      />
    </section>
  )
}
