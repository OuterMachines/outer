import { styles as s } from "#components/managed-control/managed-control.stylex"
import * as stylex from "@stylexjs/stylex"
import type { ReactNode } from "react"

export function LockedControl({
  reason,
  children,
}: {
  readonly reason: string
  readonly children: ReactNode
}) {
  return (
    <div
      role="group"
      aria-disabled="true"
      aria-label={reason}
      title={reason}
      {...stylex.props(s.frame)}
    >
      <div inert {...stylex.props(s.inert)}>
        {children}
      </div>
    </div>
  )
}

function isSafeSupportUrl(url: string): boolean {
  if (!URL.canParse(url)) return false
  const parsed = new URL(url)
  return (
    (parsed.protocol === "https:" || parsed.protocol === "http:") &&
    parsed.username === "" &&
    parsed.password === ""
  )
}

export function ManagedByNotice({
  organizations,
  supportUrl,
}: {
  readonly organizations: ReadonlyArray<string>
  readonly supportUrl?: string | undefined
}) {
  return (
    <p {...stylex.props(s.notice)}>
      Managed by {organizations.join(" and ")}
      {supportUrl === undefined || !isSafeSupportUrl(supportUrl) ? null : (
        <>
          {" · "}
          <a
            href={supportUrl}
            target="_blank"
            rel="noopener noreferrer"
            {...stylex.props(s.help)}
          >
            Get help
          </a>
        </>
      )}
    </p>
  )
}
