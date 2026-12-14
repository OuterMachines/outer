import * as stylex from "@stylexjs/stylex"
import { CardPagerHeading } from "#components/card-pager/card-pager"
import type { ReactNode } from "react"
import { styles } from "#components/config-draft-card/config-draft-card.stylex"
import { styles as question } from "#components/question-card/question-card.stylex"
import { useInDockedCard } from "#internal/presentation/docked-card"
import { Icon } from "#components/icon/icon"
import { RunningIcon } from "#icons/running/running"

export type LocationRequestAnswer = "shared" | "declined" | "answered"

export function LocationRequest({
  requesterName,
  question: prompt,
  questionContent,
  answer,
  error,
  disabled,
  pending,
  docked,
  onShare,
  onDeny,
  onOpenSettings,
  children,
}: {
  readonly requesterName: string
  readonly question?: string
  readonly questionContent?: ReactNode
  readonly answer?: LocationRequestAnswer
  readonly error?: string
  readonly disabled: boolean
  readonly pending: boolean
  /** Renders flush inside a Unified Card message footer without outer chrome. */
  readonly docked?: boolean
  readonly onShare: () => void
  readonly onDeny: () => void
  readonly onOpenSettings?: () => void
  readonly children?: ReactNode
}) {
  const inDockedCard = useInDockedCard()
  const isDocked = docked ?? inDockedCard
  const title = `Share your current location with ${requesterName}?`
  const done = answer === "shared" || answer === "answered"
  return (
    <section
      {...stylex.props(question.card, isDocked && question.dockedCard)}
      aria-label={`${requesterName} requested your location`}
      aria-busy={pending || undefined}
      data-outer-card-docked={isDocked ? "" : undefined}
    >
      <CardPagerHeading>
        {questionContent === undefined ? (
          prompt === undefined || prompt === "" ? null : (
            <p {...stylex.props(question.question)}>{prompt}</p>
          )
        ) : (
          <div {...stylex.props(question.question)}>{questionContent}</div>
        )}
      </CardPagerHeading>
      <div {...stylex.props(question.list)}>
        <div
          {...stylex.props(
            question.row,
            question.settledRow,
            done && question.chosenRow,
            answer === "declined" && question.dimmed,
          )}
        >
          <span
            aria-hidden="true"
            {...stylex.props(question.badge, done && question.chosenBadge)}
          >
            <Icon
              name={
                done ? "check" : answer === "declined" ? "close" : "location"
              }
              size={16}
              tone="inherit"
            />
          </span>
          <span {...stylex.props(question.copy)}>
            <span {...stylex.props(question.label)}>
              {answer === "shared"
                ? `Location shared with ${requesterName}`
                : answer === "declined"
                  ? "Location not shared"
                  : answer === "answered"
                    ? "Location request answered"
                    : title}
            </span>
          </span>
        </div>
        {error === undefined ? null : (
          <div
            role="alert"
            {...stylex.props(question.row, question.settledRow)}
          >
            <span aria-hidden="true" {...stylex.props(question.badge)}>
              <Icon name="alert" size={16} tone="inherit" />
            </span>
            <span {...stylex.props(question.copy)}>
              <span {...stylex.props(question.description, styles.error)}>
                {error}
              </span>
            </span>
          </div>
        )}
      </div>
      <div {...stylex.props(styles.footer)}>
        {children === undefined ? null : (
          <span {...stylex.props(styles.status)}>{children}</span>
        )}
        {answer === undefined ? (
          <div {...stylex.props(styles.actions)}>
            {onOpenSettings === undefined ? null : (
              <button
                type="button"
                onClick={onOpenSettings}
                {...stylex.props(styles.discard)}
              >
                Open Settings
              </button>
            )}
            <button
              type="button"
              disabled={disabled}
              onClick={onDeny}
              {...stylex.props(styles.discard)}
            >
              Not now
            </button>
            <button
              type="button"
              disabled={disabled}
              aria-busy={pending || undefined}
              title="Share your current location"
              onClick={onShare}
              {...stylex.props(styles.submit, pending && styles.sending)}
            >
              {pending ? (
                <>
                  <span {...stylex.props(styles.sendingLabel)}>
                    Share location
                  </span>
                  <span {...stylex.props(styles.spinner)}>
                    <RunningIcon size={14} tone="inherit" />
                  </span>
                </>
              ) : (
                "Share location"
              )}
            </button>
          </div>
        ) : null}
      </div>
    </section>
  )
}
