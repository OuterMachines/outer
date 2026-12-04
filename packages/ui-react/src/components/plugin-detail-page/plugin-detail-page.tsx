import { styles as s0 } from "#components/plugin-detail-page/plugin-detail-page.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"
import { Icon } from "#components/icon/icon"
import { PluginMark } from "#components/plugin-mark/plugin-mark"
import { LinkedText } from "#components/setup-steps/setup-steps"
import { Text } from "#components/text/text"

import {
  HarnessDownload,
  type HarnessDownloadOption,
} from "#components/onboarding-model-step/onboarding-model-step"

export function PluginDetailPage({
  name,
  description,
  monogram,
  image,
  color,
  status,
  meta,
  action,
  notice,
  alert,
  onBack,
  backLabel = "Plugins",
  footer,
  details,
  children,
  progress,
}: {
  readonly name: string
  readonly description: string
  readonly monogram: string
  readonly image?: string
  readonly color?: string
  readonly status: {
    readonly label: string
    readonly tone: "neutral" | "ready" | "attention"
  }
  readonly meta?: string
  readonly action?: ReactNode
  readonly progress?: HarnessDownloadOption
  readonly notice?: {
    readonly title: string
    readonly description?: string
    readonly action: ReactNode
  }
  readonly alert?: string
  readonly onBack?: () => void
  readonly backLabel?: string
  readonly footer?: ReactNode
  readonly details?: ReactNode
  readonly children?: ReactNode
}) {
  return (
    <section {...stylex.props(s0.page)} aria-label={name}>
      <div {...stylex.props(s0.column, s0.top)}>
        {onBack ? (
          <button type="button" {...stylex.props(s0.back)} onClick={onBack}>
            <Icon name="back" size={14} />
            {backLabel}
          </button>
        ) : null}
      </div>
      <header {...stylex.props(s0.column, s0.hero)}>
        <PluginMark monogram={monogram} image={image} color={color} size={64} />
        <div {...stylex.props(s0.copy)}>
          <div {...stylex.props(s0.titleRow)}>
            <h1 {...stylex.props(s0.name)}>{name}</h1>
            {action ? <div {...stylex.props(s0.actions)}>{action}</div> : null}
          </div>
          {description ? (
            <p {...stylex.props(s0.description)}>
              <LinkedText text={description} />
            </p>
          ) : null}
          <span
            {...stylex.props(s0.status)}
            aria-label={`Status: ${status.label}`}
          >
            <span
              {...stylex.props(
                s0.dot,
                status.tone === "ready" && s0.dotReady,
                status.tone === "attention" && s0.dotAttention,
              )}
            />
            {status.label}
            {meta ? (
              <>
                <span aria-hidden="true">·</span>
                {meta}
              </>
            ) : null}
          </span>
        </div>
      </header>
      {alert ? (
        <p role="alert" {...stylex.props(s0.column, s0.alert)}>
          {alert}
        </p>
      ) : null}
      {progress ? (
        <div {...stylex.props(s0.column)}>
          <HarnessDownload download={progress} />
        </div>
      ) : null}
      {notice ? (
        <div {...stylex.props(s0.column, s0.notice)} role="status">
          <div {...stylex.props(s0.noticeCopy)}>
            <Text size="caption" strong>
              {notice.title}
            </Text>
            {notice.description ? (
              <Text size="micro" tone="muted">
                {notice.description}
              </Text>
            ) : null}
          </div>
          {notice.action}
        </div>
      ) : null}
      {children ? (
        <div {...stylex.props(s0.column, s0.body)}>
          {children}
          {footer ? <div {...stylex.props(s0.footer)}>{footer}</div> : null}
        </div>
      ) : null}
      {details ? (
        <div {...stylex.props(s0.column, s0.body)}>{details}</div>
      ) : null}
    </section>
  )
}
