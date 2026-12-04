import { styles as s0 } from "#components/approval-request/approval-request.stylex"
import * as stylex from "@stylexjs/stylex"
import { Fragment, useState, type ReactNode } from "react"
import { CopyCodeButton } from "#components/copyable-code/copyable-code"
import { Icon } from "#components/icon/icon"
import {
  ReferenceChip,
  ReferencePreview,
} from "#components/task-bubble/task-bubble"
import { type UiIconName } from "#icons/types"

export type ApprovalRequestFile = {
  readonly path: string
  readonly name: string
  readonly folder?: string
}

export type ApprovalRequestCommand = {
  readonly command: string
  readonly summary: string
}

export type ApprovalRequestPresentation =
  | {
      readonly kind: "files"
      readonly access: "read" | "edit"
      readonly files: ReadonlyArray<ApprovalRequestFile>
    }
  | {
      readonly kind: "commands"
      readonly outsideSandbox?: true
      readonly commands: ReadonlyArray<ApprovalRequestCommand>
    }

const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  "avif",
  "gif",
  "heic",
  "jpeg",
  "jpg",
  "png",
  "svg",
  "webp",
])

const CODE_EXTENSIONS: ReadonlySet<string> = new Set([
  "c",
  "css",
  "go",
  "html",
  "js",
  "json",
  "jsx",
  "mjs",
  "py",
  "rs",
  "sh",
  "swift",
  "toml",
  "ts",
  "tsx",
  "yaml",
  "yml",
])

export const approvalFileIcon = (name: string): UiIconName => {
  const dot = name.lastIndexOf(".")
  if (dot <= 0) return "file"
  const extension = name.slice(dot + 1).toLowerCase()
  return IMAGE_EXTENSIONS.has(extension)
    ? "image"
    : CODE_EXTENSIONS.has(extension)
      ? "code"
      : "file"
}

const parentPath = (path: string) => {
  const slash = path.replace(/\/+$/u, "").lastIndexOf("/")
  return slash <= 0 ? "/" : path.slice(0, slash)
}

export function ApprovalFileChip({
  file,
  openLabel,
  onOpen,
}: {
  readonly file: ApprovalRequestFile
  readonly openLabel?: string
  readonly onOpen?: () => void
}) {
  const icon = approvalFileIcon(file.name)
  return (
    <ReferenceChip
      name={file.name}
      icon={icon}
      {...(file.folder === undefined ? {} : { detail: file.folder })}
      preview={
        <ReferencePreview
          name={file.name}
          icon={icon}
          meta={parentPath(file.path)}
          {...(onOpen === undefined || openLabel === undefined
            ? {}
            : { details: [{ label: "Click", value: openLabel }] })}
        />
      }
      {...(onOpen === undefined ? {} : { onOpen })}
    />
  )
}

function ApprovalCommand({
  command,
}: {
  readonly command: ApprovalRequestCommand
}) {
  const [open, setOpen] = useState(false)
  return (
    <div {...stylex.props(s0.command)}>
      <span {...stylex.props(s0.summary)}>
        <Icon name="terminal" size={14} tone="inherit" />
        <span>{command.summary}</span>
      </span>
      <span {...stylex.props(s0.codeRow)}>
        <button
          type="button"
          {...stylex.props(s0.codeButton)}
          aria-expanded={open}
          aria-label={
            open ? "Show less of the command" : "Show the whole command"
          }
          title={open ? undefined : command.command}
          onClick={() => setOpen(!open)}
        >
          <code {...stylex.props(s0.code, open && s0.codeOpen)}>
            {command.command}
          </code>
        </button>
        <CopyCodeButton
          text={command.command}
          label="Copy command"
          xstyle={s0.copy}
        />
      </span>
    </div>
  )
}

export function ApprovalRequest({
  request,
  place,
  renderFile = (file) => <ApprovalFileChip file={file} />,
}: {
  readonly request: ApprovalRequestPresentation
  readonly place?: ReactNode
  readonly renderFile?: (file: ApprovalRequestFile) => ReactNode
}) {
  if (request.kind === "files")
    return (
      <div {...stylex.props(s0.request)} data-outer-approval-request="files">
        {place === undefined ? null : <div>{place}</div>}
        <p {...stylex.props(s0.files)}>
          <span {...stylex.props(s0.verb)}>
            {request.access === "read" ? "Read" : "Change"}
          </span>
          {request.files.map((file) => (
            <Fragment key={file.path}>{renderFile(file)}</Fragment>
          ))}
        </p>
      </div>
    )
  return (
    <div {...stylex.props(s0.request)} data-outer-approval-request="commands">
      {place === undefined ? null : <div>{place}</div>}
      {request.commands.map((command) => (
        <ApprovalCommand key={command.command} command={command} />
      ))}
      {request.outsideSandbox === true ? (
        <span {...stylex.props(s0.note)}>Runs outside the sandbox</span>
      ) : null}
    </div>
  )
}
