import {
  USAGE_LIMIT_TRIGGER_KEY,
  USAGE_LIMIT_WAIT_ENDED_OPENING,
} from "@outer/gate/contracts/task-trigger"
import type {
  SpaceThreadMessage,
  SpaceThreadUsageLimit,
} from "#internal/space-thread-contract"

type UsageLimitSelection = {
  readonly processorId: string
  readonly modelRouteRef: {
    readonly accessProviderId: string
    readonly routeId: string
  }
}

type UsageLimitAttempt = {
  readonly metrics?: {
    readonly time: { readonly completedAt?: string | null | undefined }
  }
  readonly settlement?: {
    readonly terminalOutcome?: {
      readonly kind: string
      readonly summary: string
      readonly recordedAt: string
    } | null
  } | null
}

type UsageLimitTask = {
  readonly content: { readonly taskId: string }
  readonly triggers?: ReadonlyArray<{
    readonly key: string
    readonly nextAt?: string | null | undefined
  }>
  readonly executionSelection?: {
    readonly selection?: UsageLimitSelection
  }
  readonly attempts?: ReadonlyArray<UsageLimitAttempt>
}

const PROVIDER_NAMES: ReadonlyArray<readonly [RegExp, string]> = [
  [/anthropic|claude/iu, "Claude"],
  [/openai|codex|chatgpt|gpt/iu, "ChatGPT"],
  [/cursor/iu, "Cursor"],
  [/opencode/iu, "OpenCode"],
  [/google|gemini/iu, "Gemini"],
  [/copilot|github/iu, "GitHub Copilot"],
  [/xai|grok/iu, "Grok"],
  [/mistral/iu, "Mistral"],
  [/deepseek/iu, "DeepSeek"],
  [/openrouter/iu, "OpenRouter"],
]

const capitalized = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1)

export const usageLimitProviderName = (selection: UsageLimitSelection) => {
  const { routeId, accessProviderId } = selection.modelRouteRef
  const colon = routeId.indexOf(":")
  const candidates = [
    colon < 0 ? "" : routeId.slice(0, colon),
    routeId,
    accessProviderId,
    selection.processorId,
  ]
  for (const candidate of candidates)
    for (const [pattern, name] of PROVIDER_NAMES)
      if (pattern.test(candidate)) return name
  return capitalized(selection.processorId)
}

const usageLimitDay = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
})
const usageLimitTime = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
})

const usageLimitWhen = (at: string, now: number) => {
  const time = new Date(at)
  const today = new Date(now)
  const tomorrow = new Date(now)
  tomorrow.setDate(today.getDate() + 1)
  const clock = usageLimitTime.format(time)
  if (time.toDateString() === today.toDateString()) return `today at ${clock}`
  if (time.toDateString() === tomorrow.toDateString())
    return `tomorrow at ${clock}`
  return `${usageLimitDay.format(time)} at ${clock}`
}

const usageLimitText = (usageLimit: SpaceThreadUsageLimit, now: number) => {
  const when = usageLimitWhen(usageLimit.resetsAt, now)
  if (usageLimit.state === "reset")
    return {
      title: "Limit reset, carrying on",
      detail: `${usageLimit.provider}'s usage limit reset ${when}.`,
    }
  return {
    title: `${usageLimit.provider} usage limit reached`,
    detail:
      Date.parse(usageLimit.resetsAt) <= now
        ? `It was due to reset ${when}; Outer is trying again now. Messages you send are kept and answered then.`
        : `It resets ${when}, and the conversation carries on then. Messages you send are kept and answered then.`,
  }
}

const usageLimitBody = (usageLimit: SpaceThreadUsageLimit) => {
  const text = usageLimitText(usageLimit, Date.now())
  return `**${text.title}**\n\n${text.detail}`
}

const heldStarts = new Map<
  string,
  { readonly since: string; readonly provider: string }
>()

const usageLimitMessage = (input: {
  readonly taskId: string
  readonly sender: SpaceThreadMessage["sender"]
  readonly since: string
  readonly usageLimit: SpaceThreadUsageLimit
}): SpaceThreadMessage => ({
  id: `usage-limit:${input.taskId}:${input.since}`,
  taskId: input.taskId,
  sender: input.sender,
  sentAt: input.since,
  body: usageLimitBody(input.usageLimit),
  attachments: [],
  usageLimit: input.usageLimit,
})

const endedWaitReset = (attempt: UsageLimitAttempt) => {
  const outcome = attempt.settlement?.terminalOutcome
  if (outcome === undefined || outcome === null) return undefined
  if (!outcome.summary.startsWith(USAGE_LIMIT_WAIT_ENDED_OPENING))
    return undefined
  const resetsAt = outcome.summary
    .slice(USAGE_LIMIT_WAIT_ENDED_OPENING.length)
    .trim()
    .split(";")[0]
  return resetsAt === undefined || Number.isNaN(Date.parse(resetsAt))
    ? undefined
    : resetsAt
}

export const spaceThreadShowsUsageLimit = (task: {
  readonly triggers?: ReadonlyArray<{ readonly key: string }>
  readonly attempts?: ReadonlyArray<UsageLimitAttempt>
}) =>
  task.triggers?.some((trigger) => trigger.key === USAGE_LIMIT_TRIGGER_KEY) ===
    true ||
  task.attempts?.some((attempt) => endedWaitReset(attempt) !== undefined) ===
    true

export const spaceThreadUsageLimitMessages = (input: {
  readonly task: UsageLimitTask
  readonly sender: SpaceThreadMessage["sender"]
  readonly answeredAt: string | undefined
}): ReadonlyArray<SpaceThreadMessage> => {
  const selection = input.task.executionSelection?.selection
  if (selection === undefined) return []
  const taskId = input.task.content.taskId
  const provider = usageLimitProviderName(selection)
  const attempts = input.task.attempts ?? []
  const held = heldStarts.get(taskId)
  const stillHeld =
    held !== undefined &&
    held.provider === provider &&
    (input.answeredAt === undefined || input.answeredAt < held.since)
  if (held !== undefined && !stillHeld) heldStarts.delete(taskId)
  const reset = attempts.flatMap((attempt) => {
    const resetsAt = endedWaitReset(attempt)
    const since = attempt.metrics?.time.completedAt
    return resetsAt === undefined || since === undefined || since === null
      ? []
      : [
          usageLimitMessage({
            taskId,
            sender: input.sender,
            since,
            usageLimit: {
              state: "reset",
              provider,
              processorId: selection.processorId,
              resetsAt,
            },
          }),
        ]
  })
  const resetsAt = input.task.triggers?.find(
    (trigger) => trigger.key === USAGE_LIMIT_TRIGGER_KEY,
  )?.nextAt
  const limitedAt = attempts.at(-1)?.metrics?.time.completedAt
  if (
    resetsAt === undefined ||
    resetsAt === null ||
    limitedAt === undefined ||
    limitedAt === null
  )
    return reset
  const since = stillHeld ? held.since : limitedAt
  if (!stillHeld) heldStarts.set(taskId, { since, provider })
  return [
    ...reset.filter((message) => message.sentAt !== since),
    usageLimitMessage({
      taskId,
      sender: input.sender,
      since,
      usageLimit: {
        state: "waiting",
        provider,
        processorId: selection.processorId,
        resetsAt,
      },
    }),
  ]
}
