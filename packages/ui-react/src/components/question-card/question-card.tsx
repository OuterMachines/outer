import * as stylex from "@stylexjs/stylex"
import { CardPagerHeading } from "#components/card-pager/card-pager"
import { Children, useState, type ReactNode } from "react"
import { Icon } from "#components/icon/icon"
import { RunningIcon } from "#icons/running/running"
import { styles } from "#components/question-card/question-card.stylex"
import { useInDockedCard } from "#internal/presentation/docked-card"

export type QuestionCardAnswer =
  | { readonly kind: "choice"; readonly optionId: string }
  | { readonly kind: "own_words"; readonly text: string }
  | { readonly kind: "other" }

export type QuestionCardOption = {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly recommended?: boolean
}

const optionLetter = (index: number) => String.fromCharCode(65 + index)

function QuestionCardTrack({
  hidden,
  children,
}: {
  readonly hidden: boolean
  readonly children: ReactNode
}) {
  return (
    <div
      {...stylex.props(styles.track, hidden && styles.hiddenTrack)}
      aria-hidden={hidden || undefined}
      inert={hidden || undefined}
    >
      <div {...stylex.props(styles.clip)}>{children}</div>
    </div>
  )
}

function AnsweredMark({ pending }: { readonly pending: boolean }) {
  return pending ? (
    <RunningIcon size={16} tone="inherit" />
  ) : (
    <Icon name="check" size={16} tone="inherit" />
  )
}

export function QuestionCard({
  question,
  questionContent,
  options,
  ownAnswer = false,
  answer,
  pending = false,
  docked,
  onChoose,
  onAnswer,
  children,
}: {
  readonly question: string
  readonly questionContent?: ReactNode
  readonly options: ReadonlyArray<QuestionCardOption>
  readonly ownAnswer?: boolean
  readonly answer?: QuestionCardAnswer
  readonly pending?: boolean
  /** Renders flush inside a Unified Card message footer without outer chrome. */
  readonly docked?: boolean
  readonly onChoose: (optionId: string) => void
  readonly onAnswer?: (text: string) => void
  readonly children?: ReactNode
}) {
  const inDockedCard = useInDockedCard()
  const isDocked = docked ?? inDockedCard
  const [draft, setDraft] = useState("")
  const typed = draft.trim()
  const settled = answer !== undefined
  const locked = settled || pending
  const ownWords = answer?.kind === "own_words" ? answer.text : undefined
  const showOwnRow = ownAnswer && onAnswer !== undefined
  const evenRows = options.some((option) => option.description !== undefined)
  const typedOnly = options.length === 0
  const compact =
    (answer?.kind === "choice" &&
      options.some((option) => option.id === answer.optionId)) ||
    (ownWords !== undefined && showOwnRow)
  const submitOwn = () => {
    if (typed && !locked) onAnswer?.(typed)
  }
  return (
    <section
      {...stylex.props(styles.card, isDocked && styles.dockedCard)}
      aria-label={question}
      aria-busy={pending || undefined}
      data-outer-card="question"
      data-outer-card-docked={isDocked ? "" : undefined}
    >
      <CardPagerHeading>
        {questionContent === undefined ? (
          <p {...stylex.props(styles.question)}>{question}</p>
        ) : (
          <div {...stylex.props(styles.question)}>{questionContent}</div>
        )}
      </CardPagerHeading>
      {options.length === 0 && !showOwnRow ? null : (
        <div
          role="group"
          aria-label="Answers"
          {...stylex.props(styles.list, compact && styles.compactList)}
        >
          {options.map((option, index) => {
            const chosen =
              answer?.kind === "choice" && answer.optionId === option.id
            return (
              <QuestionCardTrack key={option.id} hidden={compact && !chosen}>
                <button
                  type="button"
                  aria-pressed={chosen}
                  disabled={locked}
                  onClick={() => {
                    if (!locked) onChoose(option.id)
                  }}
                  {...stylex.props(
                    styles.row,
                    evenRows && styles.evenRow,
                    locked && styles.settledRow,
                    chosen && styles.chosenRow,
                    settled && !chosen && styles.dimmed,
                  )}
                >
                  <span
                    aria-hidden="true"
                    {...stylex.props(
                      styles.badge,
                      chosen && styles.chosenBadge,
                    )}
                  >
                    {chosen ? (
                      <AnsweredMark pending={pending} />
                    ) : (
                      optionLetter(index)
                    )}
                  </span>
                  <span {...stylex.props(styles.copy)}>
                    <span {...stylex.props(styles.labelLine)}>
                      <span {...stylex.props(styles.label)}>
                        {option.label}
                      </span>
                      {option.recommended === true ? (
                        <span {...stylex.props(styles.recommended)}>
                          Recommended
                        </span>
                      ) : null}
                    </span>
                    {option.description === undefined ? null : (
                      <span {...stylex.props(styles.description)}>
                        {option.description}
                      </span>
                    )}
                  </span>
                </button>
              </QuestionCardTrack>
            )
          })}
          {showOwnRow ? (
            <QuestionCardTrack hidden={compact && ownWords === undefined}>
              {ownWords !== undefined ? (
                <div
                  {...stylex.props(
                    styles.row,
                    evenRows && styles.evenRow,
                    styles.settledRow,
                    styles.chosenRow,
                  )}
                >
                  <span
                    aria-hidden="true"
                    {...stylex.props(styles.badge, styles.chosenBadge)}
                  >
                    <AnsweredMark pending={pending} />
                  </span>
                  <span {...stylex.props(styles.copy)}>
                    <span {...stylex.props(styles.label)}>{ownWords}</span>
                  </span>
                </div>
              ) : (
                <form
                  aria-label="Your own answer"
                  onSubmit={(event) => {
                    event.preventDefault()
                    submitOwn()
                  }}
                  {...stylex.props(
                    styles.row,
                    styles.ownRow,
                    evenRows && styles.evenRow,
                    locked && styles.settledRow,
                    settled && styles.dimmed,
                  )}
                >
                  <span aria-hidden="true" {...stylex.props(styles.badge)}>
                    {optionLetter(options.length)}
                  </span>
                  <input
                    {...stylex.props(styles.input)}
                    aria-label={typedOnly ? "Your answer" : "Something else"}
                    placeholder={
                      typedOnly
                        ? "Type your answer"
                        : settled
                          ? "Something else"
                          : "Type your own answer"
                    }
                    value={draft}
                    disabled={locked}
                    autoComplete="off"
                    onChange={(event) => setDraft(event.currentTarget.value)}
                  />
                  {typed && !locked ? (
                    <button
                      type="submit"
                      aria-label="Send"
                      {...stylex.props(styles.send)}
                    >
                      <Icon name="send" size={14} tone="inherit" />
                    </button>
                  ) : null}
                </form>
              )}
            </QuestionCardTrack>
          ) : null}
        </div>
      )}
      {Children.toArray(children).length === 0 ? null : (
        <div {...stylex.props(styles.footer)}>{children}</div>
      )}
    </section>
  )
}
