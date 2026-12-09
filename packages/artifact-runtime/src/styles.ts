import { OUTER_IDENTITY_PALETTE } from "@outer/gate/contracts/identity-palette"

const tokens = (fallback: {
  readonly background: string
  readonly surface: string
  readonly text: string
  readonly muted: string
  readonly faint: string
  readonly border: string
  readonly positive: string
  readonly attention: string
  readonly critical: string
  readonly scheme: "light" | "dark"
}) => `
  --oa-bg: var(--host-background, ${fallback.background});
  --oa-surface: var(--host-surface, ${fallback.surface});
  --oa-text: var(--host-text, ${fallback.text});
  --oa-muted: var(--host-muted, ${fallback.muted});
  --oa-faint: var(--host-faint, ${fallback.faint});
  --oa-border: var(--host-border, ${fallback.border});
  --oa-success: var(--host-positive, ${fallback.positive});
  --oa-warning: var(--host-attention, ${fallback.attention});
  --oa-danger: var(--host-critical, ${fallback.critical});
  color-scheme: ${fallback.scheme};
`

const lightTokens = tokens({
  background: "#fcfcfc",
  surface: "#f3f3f4",
  text: "#141414",
  muted: "rgba(20, 20, 20, 0.62)",
  faint: "rgba(20, 20, 20, 0.4)",
  border: "rgba(20, 20, 20, 0.1)",
  positive: "#00813f",
  attention: "#b86a12",
  critical: "#d23a32",
  scheme: "light",
})

const darkTokens = tokens({
  background: "#0b0b0c",
  surface: "#161618",
  text: "#f4f4f5",
  muted: "rgba(244, 244, 245, 0.64)",
  faint: "rgba(244, 244, 245, 0.4)",
  border: "rgba(255, 255, 255, 0.1)",
  positive: "#a8dc4a",
  attention: "#f9a341",
  critical: "#fe5b52",
  scheme: "dark",
})

const palette = OUTER_IDENTITY_PALETTE.map(
  (entry) => `--oa-color-${entry.id}: ${entry.value};`,
).join("\n  ")

const paletteColors = OUTER_IDENTITY_PALETTE.map(
  (entry) =>
    `[data-color="${entry.id}"] { --oa-chart: var(--oa-color-${entry.id}); --oa-tone: var(--oa-color-${entry.id}); --oa-tone-soft: color-mix(in srgb, var(--oa-color-${entry.id}) 16%, transparent); }`,
).join("\n")

export const ARTIFACT_STYLES = `
:root {
  ${palette}
  --oa-chart: var(--oa-color-sky);
  --oa-accent: var(--oa-color-sky);
}
:root, :root[data-theme="light"] {${lightTokens}}
:root[data-theme="dark"] {${darkTokens}}
@media (prefers-color-scheme: dark) { :root[data-theme="auto"] {${darkTokens}} }
:root {
  --oa-surface-strong: color-mix(in srgb, var(--oa-text) 8%, var(--oa-surface));
  --oa-accent-soft: color-mix(in srgb, var(--oa-accent) 18%, transparent);
  --oa-success-soft: color-mix(in srgb, var(--oa-success) 14%, transparent);
  --oa-warning-soft: color-mix(in srgb, var(--oa-warning) 14%, transparent);
  --oa-danger-soft: color-mix(in srgb, var(--oa-danger) 14%, transparent);
}
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; min-height: 100%; background: var(--oa-bg); color: var(--oa-text); }
body {
  font-family: "Geist", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  font-size: 15px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
  -webkit-text-size-adjust: 100%;
}
#root { min-height: 100vh; }
.oa-page { max-width: 760px; margin: 0 auto; padding: 32px 20px 56px; display: flex; flex-direction: column; gap: 32px; }
.oa-page[data-width="wide"] { max-width: 1120px; }
.oa-page-header h1 { margin: 0; font-size: 26px; line-height: 1.2; font-weight: 600; letter-spacing: -0.02em; text-wrap: balance; }
.oa-page-header p { margin: 8px 0 0; color: var(--oa-muted); font-size: 15px; text-wrap: pretty; }
.oa-sources { color: var(--oa-faint); font-size: 12px; border-top: 1px solid var(--oa-border); padding-top: 12px; }
.oa-section { display: flex; flex-direction: column; gap: 12px; }
.oa-section-head h2 { margin: 0; font-size: 18px; line-height: 1.3; font-weight: 600; letter-spacing: -0.01em; }
.oa-section-head p { margin: 4px 0 0; color: var(--oa-muted); font-size: 13px; }
.oa-text { margin: 0; text-wrap: pretty; }
.oa-text[data-tone="muted"] { color: var(--oa-muted); }
.oa-text[data-size="small"] { font-size: 13px; }
.oa-stack { display: flex; flex-direction: column; gap: var(--oa-gap, 12px); }
.oa-stack[data-direction="row"] { flex-direction: row; flex-wrap: wrap; align-items: center; }
.oa-grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(var(--oa-min, 220px), 1fr)); }
.oa-card { background: var(--oa-surface); border: 1px solid var(--oa-border); border-radius: 14px; padding: 16px; display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.oa-card h3 { margin: 0; font-size: 15px; font-weight: 600; }
.oa-metrics { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); }
.oa-metric { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.oa-metric-value { font-size: 26px; line-height: 1.15; font-weight: 600; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.oa-metric-label { color: var(--oa-muted); font-size: 13px; }
.oa-metric-detail { color: var(--oa-faint); font-size: 12px; }
[data-tone="success"] { --oa-tone: var(--oa-success); --oa-tone-soft: var(--oa-success-soft); }
[data-tone="warning"] { --oa-tone: var(--oa-warning); --oa-tone-soft: var(--oa-warning-soft); }
[data-tone="danger"] { --oa-tone: var(--oa-danger); --oa-tone-soft: var(--oa-danger-soft); }
[data-tone="info"] { --oa-tone: var(--oa-accent); --oa-tone-soft: var(--oa-accent-soft); }
${paletteColors}
.oa-metric-value[data-tone], .oa-cell[data-tone], .oa-metric-value[data-color], .oa-cell[data-color] { color: var(--oa-tone, inherit); }
.oa-chart { background: var(--oa-surface); border: 1px solid var(--oa-border); border-radius: 14px; padding: 16px 14px 12px; }
.oa-bars { display: flex; align-items: flex-end; gap: 4px; height: var(--oa-chart-height, 200px); }
.oa-bar-slot { flex: 1 1 0; min-width: 0; height: 100%; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; gap: 4px; }
.oa-bar { width: 100%; max-width: 40px; border-radius: 4px 4px 2px 2px; background: color-mix(in srgb, var(--oa-chart) 45%, transparent); min-height: 2px; }
.oa-bar[data-highlight="true"] { background: var(--oa-chart); }
.oa-bar-slot[data-color] .oa-bar { background: var(--oa-chart); }
.oa-bar-slot:hover .oa-bar { background: var(--oa-chart); }
.oa-bar-value { font-size: 11px; color: var(--oa-muted); font-variant-numeric: tabular-nums; white-space: nowrap; visibility: hidden; }
.oa-bar-slot:hover .oa-bar-value, .oa-bar-value[data-shown="true"] { visibility: visible; }
.oa-axis { display: flex; gap: 4px; margin-top: 6px; }
.oa-axis span { flex: 1 1 0; min-width: 0; text-align: center; font-size: 11px; color: var(--oa-faint); overflow: hidden; text-overflow: clip; white-space: nowrap; }
.oa-axis span[data-highlight="true"] { color: var(--oa-text); font-weight: 600; }
.oa-line { display: block; width: 100%; height: var(--oa-chart-height, 200px); overflow: visible; }
.oa-line polyline { fill: none; stroke: var(--oa-chart); stroke-width: 2; vector-effect: non-scaling-stroke; stroke-linejoin: round; stroke-linecap: round; }
.oa-line polygon { fill: color-mix(in srgb, var(--oa-chart) 18%, transparent); stroke: none; }
.oa-line-range { display: flex; justify-content: space-between; font-size: 11px; color: var(--oa-faint); font-variant-numeric: tabular-nums; margin-bottom: 4px; }
.oa-chart-caption { margin-top: 10px; font-size: 12px; color: var(--oa-muted); }
.oa-table-wrap { overflow-x: auto; border: 1px solid var(--oa-border); border-radius: 12px; -webkit-overflow-scrolling: touch; }
.oa-table { width: 100%; border-collapse: collapse; font-size: 14px; font-variant-numeric: tabular-nums; }
.oa-table th { text-align: left; font-weight: 500; color: var(--oa-muted); font-size: 12px; padding: 10px 12px; border-bottom: 1px solid var(--oa-border); white-space: nowrap; background: var(--oa-surface); }
.oa-table td { padding: 10px 12px; border-bottom: 1px solid var(--oa-border); vertical-align: top; }
.oa-table tr:last-child td { border-bottom: 0; }
.oa-table [data-align="end"] { text-align: right; }
.oa-table [data-align="center"] { text-align: center; }
.oa-segmented { display: inline-flex; flex-wrap: wrap; gap: 4px; padding: 3px; background: var(--oa-surface); border: 1px solid var(--oa-border); border-radius: 999px; align-self: flex-start; max-width: 100%; }
.oa-segmented button { appearance: none; border: 0; background: transparent; color: var(--oa-muted); font: inherit; font-size: 13px; padding: 6px 12px; border-radius: 999px; cursor: pointer; white-space: nowrap; }
.oa-segmented button[aria-pressed="true"] { background: var(--oa-bg); color: var(--oa-text); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12); font-weight: 500; }
.oa-callout { display: flex; flex-direction: column; gap: 4px; padding: 12px 14px; border-radius: 12px; background: var(--oa-tone-soft, var(--oa-surface)); border: 1px solid var(--oa-border); }
.oa-callout strong { color: var(--oa-tone, var(--oa-text)); font-weight: 600; }
.oa-badge { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 500; background: var(--oa-tone-soft, var(--oa-surface-strong)); color: var(--oa-tone, var(--oa-text)); white-space: nowrap; }
.oa-list { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 6px; }
.oa-code { margin: 0; padding: 12px 14px; background: var(--oa-surface); border: 1px solid var(--oa-border); border-radius: 12px; overflow-x: auto; font-family: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; line-height: 1.55; white-space: pre; }
.oa-image { display: block; max-width: 100%; height: auto; border-radius: 12px; border: 1px solid var(--oa-border); }
.oa-figure { margin: 0; display: flex; flex-direction: column; gap: 6px; }
.oa-figure figcaption { font-size: 12px; color: var(--oa-muted); }
.oa-button { appearance: none; font: inherit; font-size: 14px; font-weight: 500; border-radius: 999px; padding: 8px 16px; cursor: pointer; border: 1px solid var(--oa-border); background: var(--oa-surface); color: var(--oa-text); }
.oa-button[data-variant="primary"] { background: var(--oa-text); color: var(--oa-bg); border-color: transparent; }
.oa-button:disabled { opacity: 0.5; cursor: default; }
.oa-divider { border: 0; border-top: 1px solid var(--oa-border); margin: 4px 0; width: 100%; }
.oa-progress { display: flex; flex-direction: column; gap: 6px; }
.oa-progress-head { display: flex; justify-content: space-between; gap: 12px; font-size: 13px; }
.oa-progress-head span:last-child { color: var(--oa-muted); font-variant-numeric: tabular-nums; }
.oa-progress-track { height: 8px; border-radius: 999px; background: var(--oa-surface-strong); overflow: hidden; }
.oa-progress-fill { height: 100%; border-radius: 999px; background: var(--oa-tone, var(--oa-chart)); }
.oa-field { display: flex; flex-direction: column; gap: 6px; font-size: 13px; }
.oa-field-head { display: flex; justify-content: space-between; gap: 12px; }
.oa-field-head span:last-child { color: var(--oa-muted); font-variant-numeric: tabular-nums; }
.oa-field input[type="range"] { width: 100%; accent-color: var(--oa-accent); }
.oa-field input[type="text"], .oa-field input[type="number"] { font: inherit; font-size: 15px; color: var(--oa-text); background: var(--oa-bg); border: 1px solid var(--oa-border); border-radius: 10px; padding: 8px 10px; width: 100%; }
.oa-error { max-width: 560px; margin: 48px auto; padding: 0 20px; display: flex; flex-direction: column; gap: 8px; }
.oa-error h1 { margin: 0; font-size: 18px; font-weight: 600; }
.oa-error p { margin: 0; color: var(--oa-muted); }
.oa-error pre { margin: 8px 0 0; padding: 12px; border-radius: 10px; background: var(--oa-danger-soft); color: var(--oa-danger); white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
@media (max-width: 520px) {
  .oa-page { padding: 24px 16px 48px; gap: 28px; }
  .oa-page-header h1 { font-size: 22px; }
  .oa-metric-value { font-size: 22px; }
}
`
