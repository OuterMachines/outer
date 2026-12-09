import type { CSSProperties, ReactNode } from "react"
import type { OuterIdentityColorId } from "@outer/gate/contracts/identity-palette"

export type Tone = "neutral" | "info" | "success" | "warning" | "danger"

export type Color = OuterIdentityColorId

const toneOf = (tone: Tone | undefined) =>
  tone === undefined || tone === "neutral" ? undefined : tone

export function Page(props: {
  readonly title: string
  readonly summary?: string
  readonly width?: "column" | "wide"
  readonly sources?: ReadonlyArray<string>
  readonly children?: ReactNode
}) {
  return (
    <main className="oa-page" data-width={props.width ?? "column"}>
      <header className="oa-page-header">
        <h1>{props.title}</h1>
        {props.summary === undefined ? null : <p>{props.summary}</p>}
      </header>
      {props.children}
      {props.sources === undefined || props.sources.length === 0 ? null : (
        <footer className="oa-sources">
          Sources: {props.sources.join(" · ")}
        </footer>
      )}
    </main>
  )
}

export function Section(props: {
  readonly heading?: string
  readonly caption?: string
  readonly children?: ReactNode
}) {
  return (
    <section className="oa-section">
      {props.heading === undefined && props.caption === undefined ? null : (
        <div className="oa-section-head">
          {props.heading === undefined ? null : <h2>{props.heading}</h2>}
          {props.caption === undefined ? null : <p>{props.caption}</p>}
        </div>
      )}
      {props.children}
    </section>
  )
}

export function Text(props: {
  readonly tone?: "default" | "muted"
  readonly size?: "default" | "small"
  readonly children?: ReactNode
}) {
  return (
    <p
      className="oa-text"
      data-tone={props.tone ?? "default"}
      data-size={props.size ?? "default"}
    >
      {props.children}
    </p>
  )
}

export function Stack(props: {
  readonly direction?: "column" | "row"
  readonly gap?: number
  readonly children?: ReactNode
}) {
  const style: CSSProperties & Record<"--oa-gap", string> = {
    "--oa-gap": `${props.gap ?? 12}px`,
  }
  return (
    <div
      className="oa-stack"
      data-direction={props.direction ?? "column"}
      style={style}
    >
      {props.children}
    </div>
  )
}

export function Grid(props: {
  readonly minColumnWidth?: number
  readonly children?: ReactNode
}) {
  const style: CSSProperties & Record<"--oa-min", string> = {
    "--oa-min": `${props.minColumnWidth ?? 220}px`,
  }
  return (
    <div className="oa-grid" style={style}>
      {props.children}
    </div>
  )
}

export function Card(props: {
  readonly title?: string
  readonly children?: ReactNode
}) {
  return (
    <div className="oa-card">
      {props.title === undefined ? null : <h3>{props.title}</h3>}
      {props.children}
    </div>
  )
}

export type Metric = {
  readonly label: string
  readonly value: string | number
  readonly detail?: string
  readonly tone?: Tone
  readonly color?: Color
}

export function Metrics(props: { readonly metrics: ReadonlyArray<Metric> }) {
  return (
    <div className="oa-metrics">
      {props.metrics.map((metric, index) => (
        <div className="oa-metric" key={`${metric.label}-${index}`}>
          <div
            className="oa-metric-value"
            data-tone={toneOf(metric.tone)}
            data-color={metric.color}
          >
            {metric.value}
          </div>
          <div className="oa-metric-label">{metric.label}</div>
          {metric.detail === undefined ? null : (
            <div className="oa-metric-detail">{metric.detail}</div>
          )}
        </div>
      ))}
    </div>
  )
}

export type ChartPoint = {
  readonly label: string
  readonly value: number
  readonly color?: Color
}

const chartHeight = (height: number | undefined) => {
  const style: CSSProperties & Record<"--oa-chart-height", string> = {
    "--oa-chart-height": `${height ?? 200}px`,
  }
  return style
}

const shown = (
  value: number,
  format: ((value: number) => string) | undefined,
) => (format === undefined ? value.toLocaleString() : format(value))

export function BarChart(props: {
  readonly data: ReadonlyArray<ChartPoint>
  readonly color?: Color
  readonly highlight?: number
  readonly height?: number
  readonly caption?: string
  readonly format?: (value: number) => string
}) {
  const peak = Math.max(0, ...props.data.map((point) => point.value))
  return (
    <figure
      className="oa-chart oa-figure"
      data-color={props.color}
      style={chartHeight(props.height)}
    >
      <div className="oa-bars" role="list">
        {props.data.map((point, index) => {
          const highlighted = props.highlight === index
          const label = `${point.label}: ${shown(point.value, props.format)}`
          return (
            <div
              className="oa-bar-slot"
              key={`${point.label}-${index}`}
              role="listitem"
              aria-label={label}
              title={label}
              data-color={point.color}
            >
              <span className="oa-bar-value" data-shown={highlighted}>
                {shown(point.value, props.format)}
              </span>
              <div
                className="oa-bar"
                data-highlight={highlighted}
                style={{
                  height: `${peak === 0 ? 0 : Math.max(0, point.value / peak) * 100}%`,
                }}
              />
            </div>
          )
        })}
      </div>
      <div className="oa-axis" aria-hidden="true">
        {props.data.map((point, index) => (
          <span
            key={`${point.label}-${index}`}
            data-highlight={props.highlight === index}
          >
            {point.label}
          </span>
        ))}
      </div>
      {props.caption === undefined ? null : (
        <figcaption className="oa-chart-caption">{props.caption}</figcaption>
      )}
    </figure>
  )
}

export function LineChart(props: {
  readonly data: ReadonlyArray<ChartPoint>
  readonly color?: Color
  readonly height?: number
  readonly caption?: string
  readonly format?: (value: number) => string
}) {
  const values = props.data.map((point) => point.value)
  const low = Math.min(...values)
  const high = Math.max(...values)
  const span = high - low === 0 ? 1 : high - low
  const last = Math.max(1, props.data.length - 1)
  const points = props.data
    .map(
      (point, index) =>
        `${(index / last) * 100},${100 - ((point.value - low) / span) * 100}`,
    )
    .join(" ")
  const first = props.data.at(0)
  const final = props.data.at(-1)
  return (
    <figure
      className="oa-chart oa-figure"
      data-color={props.color}
      style={chartHeight(props.height)}
    >
      {props.data.length === 0 ? null : (
        <div className="oa-line-range">
          <span>
            Low {shown(low, props.format)} · High {shown(high, props.format)}
          </span>
          <span>{shown(final?.value ?? 0, props.format)}</span>
        </div>
      )}
      <svg
        className="oa-line"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        role="img"
        aria-label={props.data
          .map((point) => `${point.label} ${shown(point.value, props.format)}`)
          .join(", ")}
      >
        {props.data.length < 2 ? null : (
          <>
            <polygon points={`0,100 ${points} 100,100`} />
            <polyline points={points} />
          </>
        )}
      </svg>
      {first === undefined || final === undefined ? null : (
        <div className="oa-line-range">
          <span>{first.label}</span>
          <span>{final.label}</span>
        </div>
      )}
      {props.caption === undefined ? null : (
        <figcaption className="oa-chart-caption">{props.caption}</figcaption>
      )}
    </figure>
  )
}

export type TableCell =
  | string
  | number
  | null
  | {
      readonly text: string | number
      readonly tone?: Tone
      readonly color?: Color
      readonly align?: "start" | "center" | "end"
    }

export type TableColumn =
  | string
  | { readonly label: string; readonly align?: "start" | "center" | "end" }

const columnOf = (column: TableColumn) =>
  typeof column === "string" ? { label: column, align: undefined } : column

const cellOf = (cell: TableCell) =>
  cell === null
    ? { text: "", tone: undefined, color: undefined, align: undefined }
    : typeof cell === "object"
      ? cell
      : {
          text: cell,
          tone: undefined,
          color: undefined,
          align: typeof cell === "number" ? ("end" as const) : undefined,
        }

export function Table(props: {
  readonly columns: ReadonlyArray<TableColumn>
  readonly rows: ReadonlyArray<ReadonlyArray<TableCell>>
}) {
  const columns = props.columns.map(columnOf)
  return (
    <div className="oa-table-wrap">
      <table className="oa-table">
        <thead>
          <tr>
            {columns.map((column, index) => (
              <th key={`${column.label}-${index}`} data-align={column.align}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((raw, cellIndex) => {
                const cell = cellOf(raw)
                return (
                  <td
                    key={cellIndex}
                    className="oa-cell"
                    data-tone={toneOf(cell.tone)}
                    data-color={cell.color}
                    data-align={cell.align ?? columns[cellIndex]?.align}
                  >
                    {cell.text}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export type Option<Value extends string> = {
  readonly value: Value
  readonly label: string
}

export function Segmented<Value extends string>(props: {
  readonly options: ReadonlyArray<Option<Value>>
  readonly value: Value
  readonly onChange: (value: Value) => void
  readonly label?: string
}) {
  return (
    <div className="oa-segmented" role="group" aria-label={props.label}>
      {props.options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === props.value}
          onClick={() => props.onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

export function Callout(props: {
  readonly tone?: Tone
  readonly title?: string
  readonly children?: ReactNode
}) {
  return (
    <div className="oa-callout" data-tone={toneOf(props.tone)} role="note">
      {props.title === undefined ? null : <strong>{props.title}</strong>}
      <div>{props.children}</div>
    </div>
  )
}

export function Badge(props: {
  readonly tone?: Tone
  readonly color?: Color
  readonly children?: ReactNode
}) {
  return (
    <span
      className="oa-badge"
      data-tone={toneOf(props.tone)}
      data-color={props.color}
    >
      {props.children}
    </span>
  )
}

export function List(props: {
  readonly items: ReadonlyArray<ReactNode>
  readonly ordered?: boolean
}) {
  const items = props.items.map((item, index) => <li key={index}>{item}</li>)
  return props.ordered === true ? (
    <ol className="oa-list">{items}</ol>
  ) : (
    <ul className="oa-list">{items}</ul>
  )
}

export function Code(props: { readonly children?: ReactNode }) {
  return <pre className="oa-code">{props.children}</pre>
}

export function Image(props: {
  readonly src: string
  readonly alt: string
  readonly caption?: string
}) {
  return (
    <figure className="oa-figure">
      <img className="oa-image" src={props.src} alt={props.alt} />
      {props.caption === undefined ? null : (
        <figcaption>{props.caption}</figcaption>
      )}
    </figure>
  )
}

export function Button(props: {
  readonly onClick: () => void
  readonly variant?: "primary" | "secondary"
  readonly disabled?: boolean
  readonly children?: ReactNode
}) {
  return (
    <button
      className="oa-button"
      type="button"
      data-variant={props.variant ?? "secondary"}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  )
}

export function Divider() {
  return <hr className="oa-divider" />
}

export function Progress(props: {
  readonly value: number
  readonly max?: number
  readonly label?: string
  readonly tone?: Tone
  readonly color?: Color
}) {
  const max = props.max ?? 100
  const share = max <= 0 ? 0 : Math.min(1, Math.max(0, props.value / max))
  return (
    <div
      className="oa-progress"
      data-tone={toneOf(props.tone)}
      data-color={props.color}
    >
      {props.label === undefined ? null : (
        <div className="oa-progress-head">
          <span>{props.label}</span>
          <span>{Math.round(share * 100)}%</span>
        </div>
      )}
      <div
        className="oa-progress-track"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={props.value}
        aria-label={props.label}
      >
        <div
          className="oa-progress-fill"
          style={{ width: `${share * 100}%` }}
        />
      </div>
    </div>
  )
}

export function Slider(props: {
  readonly label: string
  readonly value: number
  readonly min: number
  readonly max: number
  readonly step?: number
  readonly onChange: (value: number) => void
  readonly format?: (value: number) => string
}) {
  return (
    <label className="oa-field">
      <span className="oa-field-head">
        <span>{props.label}</span>
        <span>{shown(props.value, props.format)}</span>
      </span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step ?? 1}
        value={props.value}
        onChange={(event) => props.onChange(Number(event.currentTarget.value))}
      />
    </label>
  )
}

export function Input(props: {
  readonly label: string
  readonly value: string
  readonly onChange: (value: string) => void
  readonly placeholder?: string
  readonly kind?: "text" | "number"
}) {
  return (
    <label className="oa-field">
      <span className="oa-field-head">
        <span>{props.label}</span>
      </span>
      <input
        type={props.kind ?? "text"}
        value={props.value}
        placeholder={props.placeholder}
        onChange={(event) => props.onChange(event.currentTarget.value)}
      />
    </label>
  )
}
