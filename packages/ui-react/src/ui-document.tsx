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
import {
  Fragment,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useState,
} from "react"

import { Icon } from "#components/icon/icon"
import {
  TaskStatusMark,
  type TaskBubbleStatus,
} from "#components/task-bubble/task-bubble"
import { useOuterThemeProviderBoundary } from "#internal/theme-provider-boundary"
import { uiDocumentStyles as styles } from "#ui-document.stylex"

export type UiDocumentTaskBudget = {
  readonly meter: "tokens" | "turns" | "time" | "usd"
  readonly period: "total" | "month"
  readonly limit: number
  readonly spent: number
  readonly left: number
}

export type UiDocumentTaskReference = {
  readonly title: string
  readonly status?: TaskBubbleStatus
  readonly statusLabel: string
  readonly onOpen?: () => void
  readonly budget?: ReadonlyArray<UiDocumentTaskBudget>
}

export interface OuterUiDocumentProps {
  readonly document: AdmittedUiDocument
  readonly target: UiDocumentPresentationTarget
  readonly interactionState: UiDocumentPresentationInteractionState
  readonly images: ReadonlyArray<UiDocumentImagePresentation>
  readonly "aria-label": string
  readonly taskReference?: (
    taskId: string,
  ) => UiDocumentTaskReference | undefined
  readonly variant?: "card" | "page"
  readonly openPage?: (page: string) => void
}

type UiDocumentChartNode = Extract<UiDocumentNode, { kind: "line_chart" }>

const budgetSeconds = (seconds: number) => {
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const rest = minutes % 60
  return rest === 0
    ? `${Math.floor(minutes / 60)} h`
    : `${Math.floor(minutes / 60)} h ${rest} min`
}

const budgetAmount = (
  meter: UiDocumentTaskBudget["meter"],
  amount: number,
  locale: string,
) => {
  if (meter === "usd")
    return amount > 0 && amount < 5_000
      ? `less than ${new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(0.01)}`
      : new Intl.NumberFormat(locale, {
          style: "currency",
          currency: "USD",
        }).format(amount / 1_000_000)
  if (meter === "time") return budgetSeconds(amount)
  return `${new Intl.NumberFormat(locale).format(amount)} ${meter}`
}

const sentenceStart = (text: string, locale: string) =>
  `${text.slice(0, 1).toLocaleUpperCase(locale)}${text.slice(1)}`

const UiDocumentTaskBudgetValue = ({
  reference,
  locale,
}: {
  readonly reference: UiDocumentTaskReference | undefined
  readonly locale: string
}) => {
  if (reference === undefined)
    return <span {...stylex.props(styles.budgetQuiet)}>Not available</span>
  if (reference.budget === undefined || reference.budget.length === 0)
    return <span {...stylex.props(styles.budgetQuiet)}>Not set</span>
  return (
    <span {...stylex.props(styles.budgetLines)}>
      {reference.budget.map((limit) => (
        <span
          key={`${limit.meter}-${limit.period}`}
          data-task-budget={limit.meter}
          {...stylex.props(styles.budgetLine)}
        >
          <span>
            {budgetAmount(limit.meter, limit.limit, locale)}
            {limit.period === "month" ? " a month" : " total"}
          </span>
          <span {...stylex.props(styles.budgetQuiet)}>
            {sentenceStart(
              `${budgetAmount(limit.meter, limit.spent, locale)} spent, ${budgetAmount(limit.meter, limit.left, locale)} left`,
              locale,
            )}
          </span>
        </span>
      ))}
    </span>
  )
}

const niceStep = (span: number, count: number) => {
  const raw = span / Math.max(1, count)
  const power = 10 ** Math.floor(Math.log10(raw))
  const fraction = raw / power
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10
  return nice * power
}

const chartDomain = (values: ReadonlyArray<number>) => {
  const low = Math.min(...values)
  const high = Math.max(...values)
  const spread = high - low === 0 ? Math.max(1, Math.abs(high)) : high - low
  const step = niceStep(spread, 3)
  const start = Math.floor((low - (high === low ? step : 0)) / step) * step
  const end = Math.ceil((high + (high === low ? step : 0)) / step) * step
  const ticks: Array<number> = []
  for (let tick = end; tick >= start - step / 2; tick -= step)
    ticks.push(Number(tick.toPrecision(12)))
  return { low: start, high: end === start ? start + step : end, ticks }
}

function UiDocumentLineChart(props: {
  readonly node: UiDocumentChartNode
  readonly locale: string
}) {
  const { node, locale } = props
  const [hovered, setHovered] = useState<number>()
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 })
  const day = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  })
  const moment = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })
  const withUnit = (value: number) =>
    node.unit === undefined
      ? number.format(value)
      : `${number.format(value)} ${node.unit}`
  const points = node.points
    .map((point) => ({
      at: Date.parse(point.at),
      value: point.value,
      dated: point.at.length <= 10,
    }))
    .sort((left, right) => left.at - right.at)
  const first = points[0]
  const last = points.at(-1)
  if (first === undefined || last === undefined)
    return (
      <figure
        data-ui-document-node={node.nodeId}
        {...stylex.props(styles.chart)}
      >
        <figcaption {...stylex.props(styles.chartLabel)}>
          {node.label}
        </figcaption>
        <div {...stylex.props(styles.chartEmpty)}>No data yet</div>
      </figure>
    )
  const domain = chartDomain([
    ...points.map((point) => point.value),
    ...(node.target === undefined ? [] : [node.target]),
  ])
  const span = last.at - first.at
  const x = (at: number) => (span === 0 ? 50 : ((at - first.at) / span) * 100)
  const y = (value: number) =>
    ((domain.high - value) / (domain.high - domain.low)) * 100
  const line = points
    .map(
      (point, index) =>
        `${index === 0 ? "M" : "L"}${x(point.at)} ${y(point.value)}`,
    )
    .join(" ")
  const area = `${line} L${x(last.at)} 100 L${x(first.at)} 100 Z`
  const dateOf = (point: (typeof points)[number]) =>
    point.dated ? day.format(point.at) : moment.format(point.at)
  const shown = hovered === undefined ? undefined : points[hovered]
  const track = (event: ReactPointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect()
    const at =
      first.at +
      ((event.clientX - bounds.left) / Math.max(1, bounds.width)) * span
    let nearest = 0
    for (const [index, point] of points.entries())
      if (Math.abs(point.at - at) < Math.abs((points[nearest]?.at ?? 0) - at))
        nearest = index
    setHovered(nearest)
  }
  const summary = [
    `${node.label}: ${points.length === 1 ? "1 point" : `${points.length} points`} from ${dateOf(first)} to ${dateOf(last)}`,
    `latest ${withUnit(last.value)}`,
    ...(node.target === undefined ? [] : [`target ${withUnit(node.target)}`]),
  ].join(", ")
  return (
    <figure data-ui-document-node={node.nodeId} {...stylex.props(styles.chart)}>
      <div {...stylex.props(styles.chartHead)}>
        <span {...stylex.props(styles.chartTitle)}>
          <figcaption {...stylex.props(styles.chartLabel)}>
            {node.label}
          </figcaption>
          {node.headline === "none" ? null : (
            <span {...stylex.props(styles.chartLatest)}>
              {number.format(last.value)}
              {node.unit === undefined ? null : (
                <span {...stylex.props(styles.chartLatestUnit)}>
                  {node.unit}
                </span>
              )}
            </span>
          )}
        </span>
        {node.target === undefined ? null : (
          <span aria-hidden="true" {...stylex.props(styles.chartLegend)}>
            <span {...stylex.props(styles.chartLegendSwatch)} />
            <span>{`Target ${withUnit(node.target)}`}</span>
          </span>
        )}
      </div>
      <div {...stylex.props(styles.chartBody)}>
        <div aria-hidden="true" {...stylex.props(styles.chartAxis)}>
          {domain.ticks.map((tick) => (
            <span key={tick}>{number.format(tick)}</span>
          ))}
        </div>
        <div
          role="img"
          aria-label={summary}
          {...stylex.props(styles.chartPlot)}
          onPointerMove={track}
          onPointerDown={track}
          onPointerLeave={() => setHovered(undefined)}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            {...stylex.props(styles.chartSvg)}
          >
            {domain.ticks.map((tick) => (
              <line
                key={tick}
                x1={0}
                x2={100}
                y1={y(tick)}
                y2={y(tick)}
                vectorEffect="non-scaling-stroke"
                {...stylex.props(styles.chartGrid)}
              />
            ))}
            {points.length === 1 ? (
              <>
                <path
                  d={`M0 ${y(last.value)} L100 ${y(last.value)} L100 100 L0 100 Z`}
                  {...stylex.props(styles.chartArea)}
                />
                <line
                  x1={0}
                  x2={100}
                  y1={y(last.value)}
                  y2={y(last.value)}
                  vectorEffect="non-scaling-stroke"
                  {...stylex.props(styles.chartLevel)}
                />
              </>
            ) : (
              <path d={area} {...stylex.props(styles.chartArea)} />
            )}
            {node.target === undefined ? null : (
              <line
                x1={0}
                x2={100}
                y1={y(node.target)}
                y2={y(node.target)}
                vectorEffect="non-scaling-stroke"
                {...stylex.props(styles.chartTarget)}
              />
            )}
            <path
              d={line}
              vectorEffect="non-scaling-stroke"
              {...stylex.props(styles.chartLine)}
            />
          </svg>
          {shown === undefined ? null : (
            <span
              aria-hidden="true"
              {...stylex.props(
                styles.chartCrosshair,
                styles.chartAt(x(shown.at), 0),
              )}
            />
          )}
          <span
            aria-hidden="true"
            {...stylex.props(
              styles.chartMarker,
              styles.chartAt(x((shown ?? last).at), y((shown ?? last).value)),
            )}
          />
          {shown === undefined ? null : (
            <span
              aria-hidden="true"
              {...stylex.props(
                styles.chartTooltip,
                x(shown.at) > 60
                  ? styles.chartTooltipEnd
                  : styles.chartTooltipStart,
                styles.chartAt(x(shown.at), y(shown.value)),
              )}
            >
              <span {...stylex.props(styles.chartTooltipValue)}>
                {withUnit(shown.value)}
              </span>
              <span>{dateOf(shown)}</span>
            </span>
          )}
        </div>
        <div
          aria-hidden="true"
          {...stylex.props(
            styles.chartDates,
            points.length === 1 && styles.chartDatesSingle,
          )}
        >
          <span>{dateOf(first)}</span>
          {points.length > 1 ? <span>{dateOf(last)}</span> : null}
        </div>
      </div>
      <table {...stylex.props(styles.hidden)}>
        <caption>{node.label}</caption>
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">Value</th>
          </tr>
        </thead>
        <tbody>
          {points.map((point, index) => (
            <tr key={`${point.at}:${index}`}>
              <td>{dateOf(point)}</td>
              <td>{withUnit(point.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  )
}

function UiDocumentTaskReferenceView(props: {
  readonly node: Extract<UiDocumentNode, { kind: "task_reference" }>
  readonly reference: UiDocumentTaskReference | undefined
  readonly variant: "card" | "page"
}) {
  const { node, reference, variant } = props
  const title = reference?.title ?? node.label ?? "Task"
  const caption =
    reference?.title !== undefined &&
    node.label !== undefined &&
    node.label !== reference.title
      ? node.label
      : undefined
  const named = caption === undefined ? title : `${caption}: ${title}`
  const state = reference?.statusLabel ?? "Not available"
  const label =
    reference?.onOpen === undefined
      ? `${named}, ${state}`
      : `Open ${named}, ${state}`
  const mark = (
    <span aria-hidden="true" {...stylex.props(styles.taskMark)}>
      {reference?.status === undefined ? (
        <Icon name="roots" size={14} tone="inherit" />
      ) : (
        <TaskStatusMark status={reference.status} size={14} />
      )}
    </span>
  )
  if (variant === "page")
    return (
      <button
        type="button"
        data-ui-document-node={node.nodeId}
        data-task-id={node.taskId}
        aria-label={label}
        disabled={reference?.onOpen === undefined}
        onClick={reference?.onOpen}
        {...stylex.props(styles.taskRow)}
      >
        {mark}
        <span {...stylex.props(styles.taskRowLine)}>
          <span {...stylex.props(styles.taskRowTitle)}>{title}</span>
          {caption === undefined ? null : (
            <span {...stylex.props(styles.taskRowNote)}>{caption}</span>
          )}
        </span>
        <span {...stylex.props(styles.taskRowState)}>{state}</span>
        {reference?.onOpen === undefined ? null : (
          <span aria-hidden="true" {...stylex.props(styles.taskChevron)}>
            <Icon name="chevron" size={12} tone="inherit" />
          </span>
        )}
      </button>
    )
  return (
    <button
      type="button"
      data-ui-document-node={node.nodeId}
      data-task-id={node.taskId}
      aria-label={
        reference?.onOpen === undefined
          ? `${named}, ${state}`
          : `Open ${named}, ${state}`
      }
      disabled={reference?.onOpen === undefined}
      onClick={reference?.onOpen}
      {...stylex.props(styles.task)}
    >
      <span aria-hidden="true" {...stylex.props(styles.taskMark)}>
        {reference?.status === undefined ? (
          <Icon name="roots" size={16} tone="inherit" />
        ) : (
          <TaskStatusMark status={reference.status} size={16} />
        )}
      </span>
      {caption === undefined ? (
        <span {...stylex.props(styles.taskTitle)}>{title}</span>
      ) : (
        <span {...stylex.props(styles.taskNamed)}>
          <span {...stylex.props(styles.taskCaption)}>{caption}</span>
          <span {...stylex.props(styles.taskTitle)}>{title}</span>
        </span>
      )}
      <span {...stylex.props(styles.taskState)}>{state}</span>
      {reference?.onOpen === undefined ? null : (
        <span aria-hidden="true" {...stylex.props(styles.taskChevron)}>
          <Icon name="chevron" size={14} tone="inherit" />
        </span>
      )}
    </button>
  )
}

type UiDocumentMetricNode = Extract<UiDocumentNode, { kind: "metric" }>

const metricShare = (node: UiDocumentMetricNode) => {
  const range = node.range
  if (range === undefined) return undefined
  if (range.to === range.from) return node.value === range.to ? 100 : 0
  return Math.min(
    100,
    Math.max(0, ((node.value - range.from) / (range.to - range.from)) * 100),
  )
}

const shownDay = (at: string, locale: string) => {
  const date = new Date(at)
  const format =
    date.getFullYear() === new Date().getFullYear()
      ? new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" })
      : new Intl.DateTimeFormat(locale, {
          month: "short",
          day: "numeric",
          year: "numeric",
        })
  return format.format(date)
}

function UiDocumentTime(props: {
  readonly at: string
  readonly locale: string
}) {
  return <time dateTime={props.at}>{shownDay(props.at, props.locale)}</time>
}

const metricNoteText = (node: UiDocumentMetricNode, locale: string) =>
  node.noteAt === undefined ? node.note : shownDay(node.noteAt, locale)

const metricNote = (node: UiDocumentMetricNode, locale: string) =>
  node.noteAt === undefined ? (
    node.note
  ) : (
    <UiDocumentTime at={node.noteAt} locale={locale} />
  )

const metricValue = (node: UiDocumentMetricNode, locale: string) =>
  new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(node.value)

const metricNamed = (node: UiDocumentMetricNode, locale: string) => {
  const share = metricShare(node)
  return [
    `${node.label}: ${metricValue(node, locale)}${node.unit === undefined ? "" : ` ${node.unit}`}`,
    ...(node.detail === undefined ? [] : [node.detail]),
    ...(node.change === undefined ? [] : [node.change]),
    ...[metricNoteText(node, locale)].filter((note) => note !== undefined),
    ...(node.range === undefined || share === undefined
      ? []
      : [
          `${Math.round(share)}% of the way from ${node.range.fromLabel} to ${node.range.toLabel}`,
        ]),
  ].join(", ")
}

function UiDocumentMetricTrack(props: {
  readonly node: UiDocumentMetricNode
  readonly row: boolean
}) {
  const { node, row } = props
  const share = metricShare(node)
  if (share === undefined || node.range === undefined) return null
  return (
    <span
      role="meter"
      aria-label={`${node.label}, ${node.range.fromLabel} to ${node.range.toLabel}`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(share)}
      {...stylex.props(styles.metricTrack, row && styles.metricRowTrack)}
    >
      <span {...stylex.props(styles.metricFill, styles.metricShare(share))} />
    </span>
  )
}

function UiDocumentMetricTable(props: {
  readonly node: Extract<UiDocumentNode, { kind: "metric_table" }>
  readonly locale: string
  readonly openPage: ((page: string) => void) | undefined
}) {
  const { node, locale, openPage } = props
  const { columns } = node
  const cells = (metric: UiDocumentMetricNode) => (
    <>
      <span
        data-ui-document-node={metric.nodeId}
        title={metric.label}
        {...stylex.props(styles.metricCell, styles.metricCellLabel)}
      >
        {metric.label}
      </span>
      <span
        {...stylex.props(
          styles.metricCell,
          styles.metricCellRange,
          metric.range === undefined && styles.metricCellRangeEmpty,
        )}
      >
        <UiDocumentMetricTrack node={metric} row={false} />
      </span>
      <span {...stylex.props(styles.metricCell, styles.metricCellValue)}>
        <span {...stylex.props(styles.metricRowValue)}>
          {metricValue(metric, locale)}
        </span>
        {metric.unit === undefined ? null : (
          <span {...stylex.props(styles.metricRowUnit)}>{metric.unit}</span>
        )}
      </span>
      <span {...stylex.props(styles.metricCell, styles.metricCellDetail)}>
        {metric.detail}
      </span>
      <span {...stylex.props(styles.metricCell, styles.metricCellChange)}>
        {metric.change === undefined ? null : (
          <span {...stylex.props(styles.chip)}>{metric.change}</span>
        )}
      </span>
      <span {...stylex.props(styles.metricCell, styles.metricCellNote)}>
        {metricNote(metric, locale)}
      </span>
    </>
  )
  return (
    <section
      data-ui-document-node={node.nodeId}
      aria-label={node.caption}
      {...stylex.props(styles.metricTable)}
    >
      <div aria-hidden="true" {...stylex.props(styles.metricTableHead)}>
        <span
          {...stylex.props(
            styles.metricCell,
            styles.metricCellLabel,
            styles.metricCellLabelHead,
          )}
        >
          {columns.label}
        </span>
        <span
          {...stylex.props(
            styles.metricCell,
            styles.metricCellRange,
            styles.metricCellRangeHead,
          )}
        >
          {columns.range}
        </span>
        <span {...stylex.props(styles.metricCell, styles.metricCellValue)}>
          {columns.value}
        </span>
        <span {...stylex.props(styles.metricCell, styles.metricCellDetail)}>
          {columns.detail}
        </span>
        <span {...stylex.props(styles.metricCell, styles.metricCellChange)}>
          {columns.change}
        </span>
        <span {...stylex.props(styles.metricCell, styles.metricCellNote)}>
          {columns.note}
        </span>
      </div>
      {node.children.map((child) => {
        const link = child.kind === "page_link" ? child : undefined
        const metric = link === undefined ? child : link.children[0]
        if (metric?.kind !== "metric") return null
        const named = metricNamed(metric, locale)
        if (link === undefined)
          return (
            <div
              key={child.nodeId}
              role="group"
              aria-label={named}
              {...stylex.props(styles.metricTableRow)}
            >
              {cells(metric)}
            </div>
          )
        return (
          <button
            key={link.nodeId}
            type="button"
            role="link"
            data-ui-document-node={link.nodeId}
            data-ui-document-page={link.page}
            aria-label={`${link.accessibleName}. ${named}`}
            disabled={openPage === undefined}
            onClick={() => openPage?.(link.page)}
            {...stylex.props(styles.metricTableRow)}
          >
            {cells(metric)}
          </button>
        )
      })}
    </section>
  )
}

function UiDocumentMetric(props: {
  readonly node: UiDocumentMetricNode
  readonly locale: string
}) {
  const { node, locale } = props
  const value = metricValue(node, locale)
  const range = node.range
  const named = metricNamed(node, locale)
  const chip =
    node.change === undefined ? null : (
      <span
        {...stylex.props(
          styles.chip,
          node.layout === "row" && styles.metricRowChip,
        )}
      >
        {node.change}
      </span>
    )
  const track = (
    <UiDocumentMetricTrack node={node} row={node.layout === "row"} />
  )
  if (node.layout === "row")
    return (
      <div
        data-ui-document-node={node.nodeId}
        role="group"
        aria-label={named}
        {...stylex.props(styles.metricRow)}
      >
        <span {...stylex.props(styles.metricRowLabel)} title={node.label}>
          {node.label}
        </span>
        {track}
        <span {...stylex.props(styles.metricRowFigures)}>
          <span {...stylex.props(styles.metricRowValue)}>
            {value}
            {node.unit === undefined ? null : (
              <span {...stylex.props(styles.metricRowUnit)}>{node.unit}</span>
            )}
          </span>
          {node.detail === undefined ? null : (
            <span {...stylex.props(styles.metricRowDetail)}>{node.detail}</span>
          )}
        </span>
        {chip}
      </div>
    )
  return (
    <div
      data-ui-document-node={node.nodeId}
      role="group"
      aria-label={named}
      {...stylex.props(styles.metric)}
    >
      <div {...stylex.props(styles.metricLine)}>
        <span {...stylex.props(styles.metricFigure)}>
          <span {...stylex.props(styles.metricValue)}>{value}</span>
          {node.unit === undefined ? null : (
            <span {...stylex.props(styles.metricUnit)}>{node.unit}</span>
          )}
        </span>
        {chip}
        {node.detail === undefined ? null : (
          <span {...stylex.props(styles.metricDetail)}>{node.detail}</span>
        )}
        {node.note === undefined && node.noteAt === undefined ? null : (
          <span {...stylex.props(styles.metricNote)}>
            {metricNote(node, locale)}
          </span>
        )}
      </div>
      {range === undefined ? null : (
        <div {...stylex.props(styles.metricRange)}>
          {track}
          <div aria-hidden="true" {...stylex.props(styles.metricEnds)}>
            <span>{range.fromLabel}</span>
            <span>{range.toLabel}</span>
          </div>
        </div>
      )}
    </div>
  )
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
  readonly locale: string
  readonly taskReference:
    | ((taskId: string) => UiDocumentTaskReference | undefined)
    | undefined
  readonly variant: "card" | "page"
  readonly openPage: ((page: string) => void) | undefined
}): ReactNode {
  const {
    node,
    target,
    interactionState,
    images,
    locale,
    taskReference,
    variant,
    openPage,
  } = props
  const interaction = interactionFor(interactionState, node.nodeId)
  const inert = interaction !== undefined
  const message = interactionMessage(interaction)
  const children = (nodes: ReadonlyArray<UiDocumentNode>) =>
    nodes.map((child) => (
      <UiDocumentNodeView
        images={images}
        interactionState={interactionState}
        key={child.nodeId}
        locale={locale}
        node={child}
        target={target}
        taskReference={taskReference}
        variant={variant}
        openPage={openPage}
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
    case "card":
      return (
        <section
          data-ui-document-node={node.nodeId}
          aria-label={node.title}
          {...stylex.props(styles.card)}
        >
          {node.title === undefined && node.badge === undefined ? null : (
            <div {...stylex.props(styles.cardHead)}>
              {node.title === undefined ? (
                <span />
              ) : (
                <h2 {...stylex.props(styles.cardTitle)}>{node.title}</h2>
              )}
              {node.badge === undefined ? null : (
                <span {...stylex.props(styles.chip)}>{node.badge}</span>
              )}
            </div>
          )}
          {children(node.children)}
        </section>
      )
    case "metric":
      return <UiDocumentMetric locale={locale} node={node} />
    case "metric_table":
      return (
        <UiDocumentMetricTable
          locale={locale}
          node={node}
          openPage={openPage}
        />
      )
    case "page_link":
      return (
        <button
          type="button"
          role="link"
          data-ui-document-node={node.nodeId}
          data-ui-document-page={node.page}
          aria-label={node.accessibleName}
          disabled={openPage === undefined}
          onClick={() => openPage?.(node.page)}
          {...stylex.props(styles.pageLink)}
        >
          <span {...stylex.props(styles.pageLinkBody)}>
            {children(node.children)}
          </span>
          <span aria-hidden="true" {...stylex.props(styles.taskChevron)}>
            <Icon name="chevron" size={12} tone="inherit" />
          </span>
        </button>
      )
    case "split":
      return (
        <div
          data-ui-document-node={node.nodeId}
          {...stylex.props(styles.split)}
        >
          <div {...stylex.props(styles.splitMain)}>{children(node.main)}</div>
          <aside {...stylex.props(styles.splitAside)}>
            {children(node.aside)}
          </aside>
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
      if (variant === "page")
        return (
          <div
            data-ui-document-node={node.nodeId}
            {...stylex.props(styles.tableContainer)}
          >
            <table {...stylex.props(styles.quietTable)}>
              <caption {...stylex.props(styles.quietCaption)}>
                {node.caption}
              </caption>
              <thead>
                <tr>
                  {node.columns.map((column) => (
                    <th
                      key={column.key}
                      scope="col"
                      {...stylex.props(
                        styles.quietHead,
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
                    {node.columns.map((column, index) => {
                      const cell = row.cells.find(
                        (candidate) => candidate.columnKey === column.key,
                      )
                      const taskId =
                        cell !== undefined && "taskId" in cell
                          ? cell.taskId
                          : undefined
                      const reference =
                        taskId === undefined
                          ? undefined
                          : taskReference?.(taskId)
                      const timed = cell !== undefined && "at" in cell
                      return (
                        <td
                          key={column.key}
                          {...stylex.props(
                            styles.quietCell,
                            index === 0 && styles.quietCellFirst,
                            (index === 0 || timed || taskId !== undefined) &&
                              styles.quietCellWhole,
                            column.align === "center" && styles.tableCellCenter,
                            column.align === "end" && styles.tableCellEnd,
                          )}
                        >
                          {cell === undefined ? (
                            ""
                          ) : "at" in cell ? (
                            <UiDocumentTime at={cell.at} locale={locale} />
                          ) : taskId === undefined ? (
                            cell.text
                          ) : (
                            <button
                              type="button"
                              data-task-id={taskId}
                              disabled={reference?.onOpen === undefined}
                              onClick={reference?.onOpen}
                              {...stylex.props(styles.cellTask)}
                            >
                              {reference?.title ?? cell.text}
                            </button>
                          )}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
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
                  {node.columns.map((column) => {
                    const cell = row.cells.find(
                      (candidate) => candidate.columnKey === column.key,
                    )
                    return (
                      <td
                        key={column.key}
                        {...stylex.props(
                          styles.tableCell,
                          column.align === "center" && styles.tableCellCenter,
                          column.align === "end" && styles.tableCellEnd,
                        )}
                      >
                        {cell === undefined ? (
                          ""
                        ) : "at" in cell ? (
                          <UiDocumentTime at={cell.at} locale={locale} />
                        ) : (
                          cell.text
                        )}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case "key_value":
      if (variant === "page")
        return (
          <dl
            data-ui-document-node={node.nodeId}
            {...stylex.props(styles.properties)}
          >
            {node.entries.map((entry) => (
              <Fragment key={entry.key}>
                <dt {...stylex.props(styles.propertyTerm)}>{entry.label}</dt>
                <dd {...stylex.props(styles.propertyValue)}>
                  {"at" in entry ? (
                    <UiDocumentTime at={entry.at} locale={locale} />
                  ) : "taskBudget" in entry ? (
                    <UiDocumentTaskBudgetValue
                      reference={taskReference?.(entry.taskBudget)}
                      locale={locale}
                    />
                  ) : (
                    entry.value
                  )}
                </dd>
              </Fragment>
            ))}
          </dl>
        )
      return (
        <dl
          data-ui-document-node={node.nodeId}
          {...stylex.props(styles.keyValue)}
        >
          {node.entries.map((entry) => (
            <div key={entry.key}>
              <dt {...stylex.props(styles.key)}>{entry.label}</dt>
              <dd {...stylex.props(styles.value)}>
                {"at" in entry ? (
                  <UiDocumentTime at={entry.at} locale={locale} />
                ) : "taskBudget" in entry ? (
                  <UiDocumentTaskBudgetValue
                    reference={taskReference?.(entry.taskBudget)}
                    locale={locale}
                  />
                ) : (
                  entry.value
                )}
              </dd>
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
    case "line_chart":
      return <UiDocumentLineChart locale={locale} node={node} />
    case "task_reference":
      return (
        <UiDocumentTaskReferenceView
          node={node}
          reference={taskReference?.(node.taskId)}
          variant={variant}
        />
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
  taskReference,
  variant = "card",
  openPage,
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
      {...stylex.props(styles.root, variant === "page" && styles.page)}
    >
      <UiDocumentNodeView
        images={images}
        interactionState={interactionState}
        locale={document.locale}
        node={document.root}
        target={target}
        taskReference={taskReference}
        variant={variant}
        openPage={openPage}
      />
    </section>
  )
}
