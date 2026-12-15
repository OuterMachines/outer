import type {
  TaskBudgetMeter,
  TaskBudgetPeriod,
} from "@outer/gate/contracts/task-execution"

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const

const MICROS_PER_DOLLAR = 1_000_000
const MICROS_PER_CENT = 10_000

const counted = new Intl.NumberFormat("en-US")
const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

type BudgetFigureText = {
  readonly name: string
  readonly meter: TaskBudgetMeter
  readonly period: TaskBudgetPeriod
  readonly limit: number
  readonly spent: number
  readonly month?: string | undefined
}

function plural(count: number, one: string, many: string) {
  return `${counted.format(count)} ${count === 1 ? one : many}`
}

function durationText(seconds: number) {
  const whole = Math.max(0, Math.round(seconds))
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor((whole % 3600) / 60)
  const rest = whole % 60
  const parts = [
    hours > 0 ? plural(hours, "hour", "hours") : undefined,
    minutes > 0 ? plural(minutes, "minute", "minutes") : undefined,
    rest > 0 && hours === 0 ? plural(rest, "second", "seconds") : undefined,
  ].filter((part) => part !== undefined)
  return parts.length === 0 ? "0 seconds" : parts.join(" ")
}

function budgetAmount(meter: TaskBudgetMeter, amount: number) {
  if (meter === "usd")
    return amount > 0 && amount < MICROS_PER_CENT / 2
      ? "less than $0.01"
      : dollars.format(amount / MICROS_PER_DOLLAR)
  if (meter === "time") return durationText(amount)
  if (meter === "turns") return plural(amount, "turn", "turns")
  return plural(amount, "token", "tokens")
}

const SECONDS_PER_HOUR = 3600
const SECONDS_PER_MINUTE = 60

export function shownAmountAtLeast(meter: TaskBudgetMeter, amount: number) {
  const whole = Math.max(0, Math.ceil(amount))
  if (meter === "usd")
    return Math.ceil(whole / MICROS_PER_CENT) * MICROS_PER_CENT
  if (meter === "time" && whole >= SECONDS_PER_HOUR)
    return Math.ceil(whole / SECONDS_PER_MINUTE) * SECONDS_PER_MINUTE
  return whole
}

function budgetAllowance(input: {
  readonly meter: TaskBudgetMeter
  readonly period: TaskBudgetPeriod
  readonly limit: number
}) {
  const amount = budgetAmount(input.meter, input.limit)
  return input.period === "month" ? `${amount} a month` : `${amount} total`
}

function monthName(month: string | undefined) {
  const index = month === undefined ? Number.NaN : Number(month.slice(5, 7))
  return MONTH_NAMES[index - 1] ?? "this month"
}

function nextMonthName(month: string | undefined) {
  const index = month === undefined ? Number.NaN : Number(month.slice(5, 7))
  return Number.isInteger(index) && index >= 1 && index <= 12
    ? MONTH_NAMES[index % 12]
    : "next month"
}

function budgetNoun(figure: Pick<BudgetFigureText, "period" | "month">) {
  return figure.period === "month"
    ? `${monthName(figure.month)} budget`
    : "budget"
}

function spentPhrase(
  figure: Pick<BudgetFigureText, "meter" | "spent" | "period" | "month">,
) {
  const spent = budgetAmount(figure.meter, figure.spent)
  return figure.period === "month"
    ? `${spent} spent in ${monthName(figure.month)}`
    : `${spent} spent`
}

export function pausedCardText(figure: BudgetFigureText) {
  return `${sentence(figure.name)} has used up its ${budgetNoun(figure)} of ${budgetAmount(figure.meter, figure.limit)} (${spentPhrase(figure)}). It and the Tasks under it are paused. Raise the budget to carry on, or decline to end it and the Tasks under it.`
}

export function requestCardText(input: {
  readonly name: string
  readonly meter: TaskBudgetMeter
  readonly period: TaskBudgetPeriod
  readonly asked: number
  readonly spent: number
  readonly month?: string | undefined
  readonly limit: number | null
  readonly replaces?:
    | {
        readonly period: TaskBudgetPeriod
        readonly limit: number
      }
    | undefined
  readonly reason?: string | undefined
}) {
  const asked = budgetAllowance({
    meter: input.meter,
    period: input.period,
    limit: input.asked,
  })
  const now =
    input.replaces !== undefined
      ? `, replacing ${budgetAllowance({ meter: input.meter, ...input.replaces })}`
      : input.limit !== null
        ? `, up from ${budgetAllowance({ meter: input.meter, period: input.period, limit: input.limit })}`
        : ""
  const spent =
    input.period === "month"
      ? `${budgetAmount(input.meter, input.spent)} spent in ${monthName(input.month)} counts toward it.`
      : `${budgetAmount(input.meter, input.spent)} spent so far counts toward it.`
  const reason = reasonText(input.reason)
  return `${sentence(input.name)} asks for a budget of ${asked}${now}. ${sentence(spent)}${reason === undefined ? "" : ` Reason: ${reason}`}`
}

export function raiseLabel(input: {
  readonly meter: TaskBudgetMeter
  readonly period: TaskBudgetPeriod
  readonly asked: number
  readonly paused: boolean
}) {
  return input.paused
    ? `Raise to ${budgetAmount(input.meter, input.asked)}`
    : `Allow ${budgetAllowance({ meter: input.meter, period: input.period, limit: input.asked })}`
}

export function answerTooLowText(input: {
  readonly name: string
  readonly meter: TaskBudgetMeter
  readonly limit: number
  readonly spent: number
  readonly period: TaskBudgetPeriod
  readonly month?: string | undefined
}) {
  return `A budget of ${budgetAmount(input.meter, input.limit)} would leave ${input.name} still over it (${spentPhrase(input)}). Choose at least ${budgetAmount(input.meter, shownAmountAtLeast(input.meter, input.spent + 1))}.`
}

const METER_BUDGET_NOUN = {
  tokens: "token budget",
  turns: "turn budget",
  time: "time budget",
  usd: "spending budget",
} satisfies Record<TaskBudgetMeter, string>

export function staleCardText(input: {
  readonly name: string
  readonly meter: TaskBudgetMeter
  readonly current:
    | { readonly period: TaskBudgetPeriod; readonly limit: number }
    | undefined
}) {
  const noun = METER_BUDGET_NOUN[input.meter]
  return input.current === undefined
    ? `This card is out of date, so nothing changed: ${input.name} now has no ${noun}.`
    : `This card is out of date, so nothing changed: the ${noun} of ${input.name} is now ${budgetAllowance({ meter: input.meter, ...input.current })}.`
}

export function pausedSummaryText(figure: BudgetFigureText) {
  const later =
    figure.period === "month"
      ? `, or when ${nextMonthName(figure.month)} begins`
      : ""
  return `Paused: ${figure.name} has used up its ${budgetNoun(figure)} of ${budgetAmount(figure.meter, figure.limit)} (${spentPhrase(figure)}). It carries on when the budget is raised${later}.`
}

export function raisedSummaryText(figure: BudgetFigureText) {
  return `${sentence(figure.name)}'s budget was raised to ${budgetAmount(figure.meter, figure.limit)} during this run, so a new run carries on under it.`
}

export function declinedReasonText(figure: BudgetFigureText) {
  return `${sentence(figure.name)} used up its ${budgetNoun(figure)} of ${budgetAmount(figure.meter, figure.limit)} (${spentPhrase(figure)}) and the person declined to raise it, so it and the Tasks under it ended.`
}

export function unstartableReasonText(input: {
  readonly name: string
  readonly above: string
}) {
  return `${sentence(input.name)} was paused on its budget and ${input.above}, above it, has ended, so it cannot carry on.`
}

export function agentAmount(meter: TaskBudgetMeter, amount: number) {
  if (meter === "usd")
    return `${budgetAmount(meter, amount)} (${plural(amount, "micro-dollar", "micro-dollars")})`
  if (meter === "time" && amount >= 60)
    return `${budgetAmount(meter, amount)} (${plural(amount, "second", "seconds")})`
  return budgetAmount(meter, amount)
}

export function agentBudgetText(figure: BudgetFigureText) {
  return `${sentence(figure.name)} has used up its ${budgetNoun(figure)} of ${agentAmount(figure.meter, figure.limit)} (${agentAmount(figure.meter, figure.spent)} spent)`
}

const NAME_LIMIT = 60

const REASON_LIMIT = 280

function oneLine(text: string) {
  return text.replace(/\s+/gu, " ").trim()
}

function clipped(text: string, limit: number) {
  const characters = Array.from(text)
  return characters.length <= limit
    ? text
    : `${characters
        .slice(0, limit - 1)
        .join("")
        .trimEnd()}…`
}

function sentence(text: string) {
  return text.length === 0 ? text : `${text[0]?.toUpperCase()}${text.slice(1)}`
}

export function taskNameOf(task: {
  readonly title?: string | null | undefined
  readonly goal?: string | null | undefined
}) {
  const title = oneLine(task.title ?? "")
  if (title.length > 0) return `“${clipped(title, NAME_LIMIT)}”`
  const goal = oneLine(task.goal ?? "")
  return goal.length > 0
    ? `the Task “${clipped(goal, NAME_LIMIT)}”`
    : "this Task"
}

export function taskViewNameOf(task: {
  readonly title?: string | null | undefined
  readonly goalContent: { readonly statement: string }
}) {
  return taskNameOf({ title: task.title, goal: task.goalContent.statement })
}

function reasonText(reason: string | undefined) {
  const paragraph = oneLine(reason ?? "")
  return paragraph.length === 0
    ? undefined
    : sentence(clipped(paragraph, REASON_LIMIT))
}
