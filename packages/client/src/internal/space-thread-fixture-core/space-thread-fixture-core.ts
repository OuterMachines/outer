import { FIXTURE_SPACE_COLORS } from "#internal/client-fixture-spaces"
import audioDemoUrl from "@outer/client/fixture-audio.wav"
import pointerDemoUrl from "@outer/client/fixture-video.webm"
import { currentLocationAttachment } from "@outer/gate/contracts/current-location"
import { projectSpaceThreadReplyCounts } from "#internal/space-thread-projection"
import { spaceThreadRunningTaskCount } from "#internal/space-thread-activity"
import type { ResourceObserverPublisher } from "@outer/constellation"
import {
  Clock,
  type Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Queue,
  Schema,
  type Types,
} from "effect"

import { citedTaskIds } from "#internal/space-thread-references"
import {
  type SpaceThreadAttachment,
  type SpaceThreadCitation,
  type SpaceThreadHistoryPage,
  type SpaceThreadMessage,
  type SpaceThreadDocuments,
  type SpaceThreadPluginView,
  type SpaceThreadPluginViewPage,
  type SpaceThreadPluginViews,
  type SpaceThreadParticipant,
  type SpaceThreadReply,
  type SpaceThreadTask,
  type SpaceThreadTaskStatus,
  type SpaceThreadTranscript,
  type SpaceThreadTranscriptEncoded,
  SpaceThreadAskAnswerInputSchema,
  SpaceThreadTranscriptSchema,
  updateSpaceThreadReaction,
  spaceThreadMessageExcerpt,
  projectSpaceThreadTarget,
  spaceThreadTargetExists,
  spaceThreadTargetKey,
} from "#internal/space-thread-contract"
import {
  OuterIdentityColorIdSchema,
  type OuterIdentityColorId,
} from "#internal/identity-palette"
import {
  OuterClientSpaceThread,
  type OuterClientSpaceThreadService,
  spaceThreadUnavailable,
} from "#internal/space-thread"
import { makeSpaceVmFixture } from "#internal/space-vm-fixture"
import { makeSpaceAppsFixture } from "#internal/space-apps-fixture"
import { OFFICE_FIXTURE_ATTACHMENTS } from "#internal/office-fixtures"

export const SpaceThreadFixtureId = "space-thread-transcript" as const

const decodeTranscript = Schema.decodeUnknownSync(SpaceThreadTranscriptSchema, {
  onExcessProperty: "error",
})
const encodeTranscript = Schema.encodeSync(SpaceThreadTranscriptSchema)

/** The fixture viewer; authored turns are attributed to this participant. */
export const SPACE_THREAD_FIXTURE_VIEWER: SpaceThreadParticipant =
  Object.freeze({
    id: "jack",
    name: "Jack",
    isSelf: true,
    color: "charcoal",
  })

const spaceColor = (
  slug: string,
): { readonly color?: OuterIdentityColorId } => {
  const color = FIXTURE_SPACE_COLORS.get(slug)
  return color === undefined ? {} : { color }
}

const landscapePreview = (sky: string, water: string): string =>
  `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="960" viewBox="0 0 480 240"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky}"/><stop offset="0.55" stop-color="#cfe6f5"/></linearGradient><linearGradient id="w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${water}"/><stop offset="1" stop-color="#1c3f58"/></linearGradient></defs><rect width="480" height="240" fill="url(#s)"/><path d="M0 150 60 96 120 132 180 78 240 126 300 84 360 138 420 96 480 144V240H0z" fill="#5b6f7a"/><path d="M0 150 60 96 120 132 180 78 240 126 300 84 360 138 420 96 480 144V166H0z" fill="#8fa3ad" opacity="0.6"/><rect y="166" width="480" height="74" fill="url(#w)"/><path d="M40 166c40-20 80-28 120-20s70 20 110 22 80-14 120-18 60 4 90 12v14H40z" fill="#2f6b3d"/></svg>`,
  )}`

const pointerDemoPoster = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480"><defs><linearGradient id="p" x2="1" y2="1"><stop stop-color="#f787b9"/><stop offset="1" stop-color="#f52db9"/></linearGradient></defs><rect width="640" height="480" fill="url(#p)"/><rect x="250" y="450" width="140" height="24" rx="6" fill="#ffffff33"/><rect x="264" y="454" width="20" height="16" rx="3" fill="#55c2fb"/><rect x="302" y="454" width="20" height="16" rx="3" fill="#3c4556"/><rect x="340" y="454" width="20" height="16" rx="3" fill="#2fd7c3"/><path d="M120 190v18l5-5 4 8 3-2-4-8h7z" fill="white"/></svg>')}`

const alpineLakePreview = landscapePreview("#6fb3e0", "#3f7fa8")

const toggledFixtureReactions = (
  previous: ReadonlyArray<{
    readonly emoji: string
    readonly count: number
    readonly self: boolean
  }>,
  emoji: string,
) => {
  const existing = previous.find((reaction) => reaction.emoji === emoji)
  const others = previous.flatMap((reaction) => {
    const count = reaction.count - (reaction.self ? 1 : 0)
    return count === 0 ? [] : [{ ...reaction, count, self: false }]
  })
  return existing?.self
    ? others
    : [
        ...others.filter((reaction) => reaction.emoji !== emoji),
        { emoji, count: (existing?.count ?? 0) + 1, self: true },
      ]
}

type FixtureThreadTask = {
  readonly id: string
  readonly turns?: SpaceThreadTask["turns"]
  readonly messages?: SpaceThreadTask["messages"]
  readonly tasks?: ReadonlyArray<SpaceThreadTask>
}

const fixtureThreadTask = (
  tasks: ReadonlyArray<FixtureThreadTask>,
  taskId: string,
): FixtureThreadTask | undefined => {
  for (const task of tasks) {
    if (task.id === taskId) return task
    const below = fixtureThreadTask(task.tasks ?? [], taskId)
    if (below !== undefined) return below
  }
  return undefined
}

const reactedFixtureTasks = <Task extends FixtureThreadTask>(
  tasks: ReadonlyArray<Task>,
  reacted: {
    readonly task: string
    readonly messageId: string
    readonly reactions: ReturnType<typeof toggledFixtureReactions>
  },
): Array<Task> =>
  tasks.map((task) => {
    const said = <Item extends { readonly id: string }>(item: Item) =>
      item.id === reacted.messageId
        ? { ...item, reactions: reacted.reactions }
        : item
    return task.id === reacted.task
      ? {
          ...task,
          turns: task.turns?.map(said),
          messages: task.messages?.map(said),
        }
      : task.tasks === undefined
        ? task
        : { ...task, tasks: reactedFixtureTasks(task.tasks, reacted) }
  })

const at = (hour: number, minute: number): string =>
  new Date(Date.UTC(2026, 7, 24, hour, minute, 0)).toISOString()

const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString()

const fixtureAutoApprove = (
  parent: string,
  number: number,
  minute: number,
  status: SpaceThreadTaskStatus = "finished",
): SpaceThreadTask => ({
  id: `${parent}-approve-${number}`,
  shortId: `a${number}`,
  title: `Auto Approve #${number}`,
  detail:
    status === "failed"
      ? "Could not decide on the request"
      : status === "running"
        ? "Reviewing the request"
        : "Approved the request",
  elapsed: "4s",
  status,
  startedAt: at(16, minute),
  processor: "Kernel loop",
  model: "Claude Sonnet 5",
  effort: "low",
})

const fixtureWorkspaceCommand = (
  parent: string,
  index: number,
  minute: number,
  command: string,
): SpaceThreadTask => ({
  id: `${parent}-command-${index}`,
  shortId: `c${index}`,
  title: "Workspace command",
  detail: "bun run check",
  elapsed: "12s",
  status: command.startsWith("running") ? "running" : "finished",
  command,
  startedAt: at(16, minute),
})

const activityAt = (daysAgo: number, hour: number, minute: number) => {
  const date = new Date()
  date.setDate(date.getDate() - daysAgo)
  date.setHours(hour, minute, 0, 0)
  return date.toISOString()
}

const SPACE_NAMES = new Map<string, string>([
  ["outer", "Main"],
  ["design", "Design"],
  ["research", "Research"],
  ["planning", "Planning"],
  ["personal", "Personal"],
  ["notes", "Notes"],
  ["team", "Team"],
])

const spaceThread = (slug: string): SpaceThreadParticipant => ({
  id: "outer",
  name: SPACE_NAMES.get(slug) ?? slug,
  ...spaceColor(slug),
})

const outer = spaceThread("outer")

const heroTask = {
  taskId: "design-hero-task",
  space: "design",
  rootId: "design-hero",
  shortId: "3f9a",
  title: "Refresh the landing hero",
} as const

const surveyTask = {
  taskId: "research-survey-task",
  space: "research",
  rootId: "research-survey",
  shortId: "b72c",
  title: "Summarize the onboarding survey",
} as const

const fixtureDocuments = (space: string): SpaceThreadDocuments => ({
  space,
  enabled: true,
  directory: ".outer/documents/",
  versionId: "fixture-documents-1",
  people: [{ id: "person-jack", name: "Jack", isViewer: true }],
  documents: [
    {
      path: "index.md",
      updatedAt: "2026-10-15T16:48:00.000Z",
      updatedBy: { ...heroTask, status: "running" },
      citations: [
        { ...heroTask, status: "running" },
        { ...surveyTask, status: "finished" },
      ],
      content: [
        "icon: ✨",
        "# What's happening",
        "",
        "> Design is refreshing the landing hero this afternoon, and Research finished the onboarding survey summary. @Jack, the crop choice is waiting on you.",
        "",
        "## Now",
        "",
        `- [ ] Refresh the landing hero with the two crops we agreed on [cite:${heroTask.taskId}]`,
        "- [ ] Check headline contrast over the sky on mobile",
        "",
        "## Up next",
        "",
        "These are suggested next steps, not commitments.",
        "",
        "- [ ] Compare both crops at mobile size and pick one",
        "- [ ] Share the final direction with Design, using the [crop plan](plan.md)",
        "",
        "## Recently completed",
        "",
        "### October 15",
        "",
        `- [x] Summarized the onboarding survey [cite:${surveyTask.taskId}]`,
        "- [x] Collected the reference photos for the hero",
        "",
        "## Projects and topics",
        "",
        "- [Crop plan](plan.md)",
        "- [Research notes](space:research/index.md)",
      ].join("\n"),
    },
    {
      path: "plan.md",
      updatedAt: "2026-10-15T15:10:00.000Z",
      citations: [],
      content: [
        "# Crop plan",
        "",
        "Keep the lake as the focal point and leave room for the headline.",
        "",
        "![The wide crop](assets/wide-crop.svg)",
        "",
        "| Crop | Keeps | Loses |",
        "| --- | --- | --- |",
        "| Wide | The full ridge and reflection | Headline room on mobile |",
        "| Square | The lake and foreground trees | The ridge line |",
        "",
        "See the [benchmarks](plan/benchmarks.md) for load times.",
      ].join("\n"),
    },
    {
      path: "plan/benchmarks.md",
      updatedAt: "2026-10-15T14:20:00.000Z",
      citations: [],
      content: [
        "# Hero load times",
        "",
        "- Wide crop: 182 KB, 410 ms on 4G",
        "- Square crop: 141 KB, 330 ms on 4G",
      ].join("\n"),
    },
  ],
  images: {
    "assets/wide-crop.svg": `data:image/svg+xml;utf8,${encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 240"><rect width="640" height="240" fill="#9cc3e6"/><path d="M0 170 L180 70 L300 150 L420 60 L640 170 V240 H0 Z" fill="#4f6f52"/><rect y="190" width="640" height="50" fill="#5b8fb9"/></svg>',
    )}`,
  },
})

const fixtureHash = (character: string) => `sha256:${character.repeat(64)}`

const fixtureGoalTask = (slug: string, shortId: string, title: string) =>
  ({
    taskId: `goal-${slug}-task`,
    space: "outer",
    rootId: `goal-${slug}`,
    shortId,
    title,
  }) as const

const flakyGoalTask = fixtureGoalTask("flaky", "9c1e", "Fewer flaky tests")
const readingGoalTask = fixtureGoalTask("reading", "4d7a", "Reading habit")
const latencyGoalTask = fixtureGoalTask("latency", "e05b", "Quick API")

const fixtureReadings = (values: ReadonlyArray<number>) =>
  values.map((value, index) => ({
    at: new Date(Date.UTC(2026, 9, 1 + index * 2, 16)).toISOString(),
    value,
  }))

type FixtureGoal = {
  readonly page: string
  readonly title: string
  readonly kind: string
  readonly metric: string
  readonly unit: string
  readonly readings: ReadonlyArray<number>
  readonly notes: ReadonlyArray<string>
  readonly baseline: number
  readonly target?: number
  readonly change: string
  readonly owner: string
  readonly linked: ReadonlyArray<string>
}

const fixtureGoalMetric = (
  goal: FixtureGoal,
  nodeId: string,
  layout: "figure" | "row",
): typeof Schema.Json.Type => {
  const readings = fixtureReadings(goal.readings)
  const latest = readings.at(-1)
  const shared = {
    kind: "metric",
    nodeId,
    layout,
    label: layout === "row" ? goal.title : goal.metric,
    value: latest?.value ?? goal.baseline,
    unit: goal.unit,
    change: goal.change,
  }
  const row = latest === undefined ? shared : { ...shared, noteAt: latest.at }
  if (goal.target === undefined)
    return layout === "row"
      ? { ...row, detail: "\u2014" }
      : { ...shared, detail: `Baseline ${goal.baseline} ${goal.unit}` }
  const range = {
    from: goal.baseline,
    to: goal.target,
    fromLabel: `Baseline ${goal.baseline} ${goal.unit}`,
    toLabel: `Target ${goal.target} ${goal.unit}`,
  }
  return layout === "row"
    ? { ...row, detail: `${goal.target} ${goal.unit}`, range }
    : { ...shared, range }
}

type FixtureJson = typeof Schema.Json.Type

const fixtureGoalPageRoot = (goal: FixtureGoal): FixtureJson => {
  const readings = fixtureReadings(goal.readings)
  const tasks: ReadonlyArray<FixtureJson> = [
    {
      kind: "task_reference",
      nodeId: "goal-owner",
      taskId: goal.owner,
      label: "Owns this goal",
    },
    ...goal.linked.map(
      (taskId, row): FixtureJson => ({
        kind: "task_reference",
        nodeId: `goal-task-${row}`,
        taskId,
      }),
    ),
  ]
  const columns: ReadonlyArray<FixtureJson> = [
    { key: "value", label: "Value" },
    { key: "note", label: "Note" },
    { key: "at", label: "Date", align: "end" },
    { key: "task", label: "Measured by" },
  ]
  const rows = readings
    .map(
      (reading, index): FixtureJson => ({
        rowId: `reading-${index}`,
        cells: [
          { columnKey: "value", text: `${reading.value} ${goal.unit}` },
          { columnKey: "note", text: goal.notes[index] ?? "" },
          { columnKey: "at", at: reading.at },
          { columnKey: "task", text: "Owning Task", taskId: goal.owner },
        ],
      }),
    )
    .reverse()
  return {
    kind: "split",
    nodeId: "goal",
    main: [
      fixtureGoalMetric(goal, "goal-figure", "figure"),
      goal.target === undefined
        ? {
            kind: "line_chart",
            nodeId: "goal-chart",
            label: goal.metric,
            unit: goal.unit,
            headline: "none",
            points: readings,
          }
        : {
            kind: "line_chart",
            nodeId: "goal-chart",
            label: goal.metric,
            unit: goal.unit,
            headline: "none",
            target: goal.target,
            points: readings,
          },
      { kind: "stack", nodeId: "goal-tasks", gap: "compact", children: tasks },
      {
        kind: "table",
        nodeId: "goal-readings",
        caption: "Readings",
        columns,
        rows,
      },
    ],
    aside: [
      {
        kind: "key_value",
        nodeId: "goal-properties",
        entries: [
          { key: "kind", label: "Kind", value: goal.kind },
          { key: "metric", label: "Metric", value: goal.metric },
          {
            key: "target",
            label: "Target",
            value:
              goal.target === undefined
                ? "None"
                : `${goal.target} ${goal.unit}`,
          },
          {
            key: "baseline",
            label: "Baseline",
            value: `${goal.baseline} ${goal.unit}`,
          },
          { key: "budget", label: "Budget", taskBudget: goal.owner },
          { key: "started", label: "Started", at: "2026-09-28T16:00:00.000Z" },
        ],
      },
    ],
  }
}

const fixtureGoals: ReadonlyArray<FixtureGoal> = [
  {
    page: "goal-flaky",
    title: "Cut flaky test failures to five a week",
    kind: "Ongoing",
    metric: "flaky failures per week",
    unit: "failures",
    readings: [38, 33, 29, 24],
    notes: ["", "Quarantined the slow login test", "", "Fixed the retry race"],
    baseline: 40,
    target: 5,
    change: "\u221216 in 7 days",
    owner: flakyGoalTask.taskId,
    linked: [heroTask.taskId],
  },
  {
    page: "goal-reading",
    title: "Read 300 pages this month",
    kind: "One-time",
    metric: "pages read",
    unit: "pages",
    readings: [40, 85, 120],
    notes: [],
    baseline: 0,
    target: 300,
    change: "+120 in 7 days",
    owner: readingGoalTask.taskId,
    linked: [surveyTask.taskId],
  },
  {
    page: "goal-latency",
    title: "Keep median API latency low",
    kind: "Ongoing",
    metric: "p50 latency",
    unit: "ms",
    readings: [150],
    notes: ["First reading after the cache change"],
    baseline: 180,
    change: "\u221230 in 7 days",
    owner: latencyGoalTask.taskId,
    linked: [],
  },
]

const fixtureGoalTasks: SpaceThreadPluginView["tasks"] = [
  {
    ...flakyGoalTask,
    status: "running",
    budget: [
      {
        meter: "usd",
        period: "month",
        limit: 20_000_000,
        spent: 6_420_000,
        left: 13_580_000,
      },
    ],
  },
  { ...readingGoalTask, status: "running" },
  { ...latencyGoalTask, status: "running" },
  { ...heroTask, status: "finished" },
  { ...surveyTask, status: "running" },
]

const fixtureGoalsDocument = (
  documentId: string,
  root: typeof Schema.Json.Type,
  title?: string,
  talkTo?: string,
): typeof Schema.Json.Type => {
  const base = {
    schemaVersion: "ui-document.v1",
    protocol: { id: "outer.ui-document", version: 1 },
    documentId,
    presentationInstanceId: `${documentId}-view`,
    revision: 3,
    status: "live",
    locale: "en-US",
    direction: "auto",
    projectionSchemaFingerprint: fixtureHash("1"),
    projectionBasisRefs: [fixtureHash("2")],
    actionManifestFingerprint: fixtureHash("3"),
    visibilityBasisFingerprint: fixtureHash("4"),
  }
  const titled = title === undefined ? base : { ...base, title }
  const named = talkTo === undefined ? titled : { ...titled, talkTo }
  return { ...named, root }
}

const fixturePluginViews = (space: string): SpaceThreadPluginViews => ({
  space,
  views: [
    {
      pluginId: "fixture-goals",
      label: "Goals",
      icon: "goal",
      description: "Measured outcomes this Space is working toward.",
      digest: "fixture-goals-1",
      tasks: fixtureGoalTasks,
      document: fixtureGoalsDocument("fixture-goals", {
        kind: "metric_table",
        nodeId: "goals",
        caption: "Open goals",
        columns: {
          label: "Goal",
          range: "Progress",
          value: "Current",
          detail: "Target",
          change: "Last 7 days",
          note: "Updated",
        },
        children: fixtureGoals.map((goal, index) => ({
          kind: "page_link",
          nodeId: `goal-${index}-row`,
          page: goal.page,
          accessibleName: `Open ${goal.title}`,
          children: [fixtureGoalMetric(goal, `goal-${index}-metric`, "row")],
        })),
      }),
    },
  ],
})

const fixturePluginViewPage = (
  space: string,
  pluginId: string,
  pageId: string,
): SpaceThreadPluginViewPage => {
  const goal = fixtureGoals.find((candidate) => candidate.page === pageId)
  if (pluginId !== "fixture-goals")
    return { state: "view_missing", space, pluginId, pageId }
  if (goal === undefined)
    return { state: "page_missing", space, pluginId, pageId }
  return {
    state: "shown",
    space,
    pluginId,
    pageId,
    label: "Goals",
    digest: `fixture-${pageId}-1`,
    tasks: fixtureGoalTasks,
    talkTo: goal.owner,
    document: fixtureGoalsDocument(
      `fixture-${pageId}`,
      fixtureGoalPageRoot(goal),
      goal.title,
      goal.owner,
    ),
  }
}

const openingQuestion = [
  "I want this space to be somewhere the team can return to throughout the week, not just a place to send a quick request. When someone opens it after a few days away, they should be able to understand what changed and why.",
  "",
  "Could you help me think through how we tell that story without making every update feel like a long report?",
].join("\n")

const firstReply = [
  "The conversation can carry that story if each update starts with the thing that changed. Someone catching up should be able to read the first sentence, decide whether the update matters to them, and then continue into the details when they need more context.",
  "",
  "For example, a design update could explain that we have settled on a shared shell for desktop and web, describe the tradeoff that led to that choice, and end with the one question still open. That gives the team a useful record of the decision without requiring everyone to follow every step of the work.",
].join("\n")

const phoneFollowUp =
  "That makes sense. I’d also like the longer updates to feel easy to read on my phone, especially when there’s a decision I need to make."

const longReply = [
  "I’d keep the decision near the beginning and let the supporting detail follow in a few short paragraphs. The reader should never have to reach the end of a long update just to discover what you need from them. That matters most when someone is catching up on a phone, where even a fairly ordinary explanation can take more than one screen.",
  "",
  "For this space, that might sound like: we’re ready to try the new conversation layout with the team. The shared structure keeps each sender, timestamp, and message together, while longer explanations have enough room to breathe. The remaining question is whether the latest update gives you enough context to continue, or whether you still need to open the earlier conversation.",
  "",
  "The first pass should preserve the whole discussion. Shortening the visible area is different from shortening what was said: a long answer still belongs in the transcript, and it should remain possible to read it from beginning to end. A summary can help someone get oriented, but it should not quietly replace the explanation or hide the reasoning that led to a decision.",
  "",
  "I also want to separate catching up from replying. If you scroll back to compare an earlier suggestion with the latest result, the conversation should stay where you put it. New messages can arrive below without moving the paragraph you are reading. When you are ready to return, one small control can take you back to the latest message instead of asking you to scroll through the entire history again.",
  "",
  "The same principle applies when an answer is still being written. Following the latest response makes sense while you are already at the bottom. Once you move upward to read an earlier part, that choice should be respected. Otherwise a long response becomes surprisingly difficult to read: the sentence you were following keeps moving, and you spend more time finding your place than understanding the update.",
  "",
  "For the first team trial, I would give everyone one simple question: can you return to this space after a day away and understand what changed? That question covers more than how the interface looks. It asks whether the names and timestamps are clear, whether replies preserve enough context, and whether the distinction between a proposed next step and a completed result is easy to spot.",
  "",
  "We should try that with real conversations of different lengths:",
  "",
  "- A **short exchange** will tell us whether the interface feels lightweight.",
  "- A **long explanation** will show whether the reading width, paragraph spacing, and scroll behavior hold up.",
  "- A conversation with **several people** will tell us whether the sender information does its job without turning every message into a separate card.",
  "",
  "I would keep the first review focused on those reading behaviors. We can note ideas for richer attachments and task details without adding them to this pass. That gives us a useful baseline: a conversation that is comfortable to follow, honest about what has happened, and easy to come back to when the work continues.",
].join("\n")

const outerMessages: ReadonlyArray<SpaceThreadMessage> = [
  {
    id: "outer-1",
    sender: SPACE_THREAD_FIXTURE_VIEWER,
    sentAt: at(16, 24),
    body: openingQuestion,
    attachments: [],
  },
  {
    id: "outer-2",
    sender: outer,
    sentAt: at(16, 24),
    body: firstReply,
    attachments: [],
  },
  {
    id: "outer-3",
    sender: SPACE_THREAD_FIXTURE_VIEWER,
    sentAt: at(16, 25),
    body: phoneFollowUp,
    attachments: [],
  },
  {
    id: "outer-4",
    sender: outer,
    sentAt: at(16, 25),
    body: longReply,
    reply: {
      messageId: "outer-3",
      senderName: "Jack",
      sentAt: at(16, 25),
      excerpt: phoneFollowUp,
    },
    attachments: [],
  },
  {
    id: "outer-5",
    sender: SPACE_THREAD_FIXTURE_VIEWER,
    sentAt: at(16, 42),
    body: "Here’s the photo and brief for the next update. Could you review them together?",
    attachments: [
      {
        id: "alpine-lake",
        name: "Alpine lake.png",
        description: "2.8 MB",
        preview: {
          src: alpineLakePreview,
          alt: "A still alpine lake below a mountain ridge",
        },
      },
      {
        id: "creative-brief",
        name: "Creative brief.pdf",
        description: "PDF · 2 pages",
        document: {
          mediaType: "application/pdf",
          src: "data:application/pdf;base64,JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUiA1IDAgUl0gL0NvdW50IDIgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA2MTIgNzkyXSAvUmVzb3VyY2VzIDw8IC9Gb250IDw8IC9GMSA3IDAgUiA+PiA+PiAvQ29udGVudHMgNCAwIFIgPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCAyNTAgPj4Kc3RyZWFtCkJUIC9GMSAyNiBUZiA1NCA3MjAgVGQgKENyZWF0aXZlIGJyaWVmKSBUaiAvRjEgMTMgVGYgMCAtNDggVGQgKEF1dHVtbiBwcm9kdWN0IHVwZGF0ZSkgVGogMCAtMjYgVGQgKEdvYWw6IG1ha2UgZXZlcnkgYXR0YWNobWVudCBlYXN5IHRvIGluc3BlY3QuKSBUaiAwIC0yNiBUZCAoVXNlIGNhbG0gc3BhY2luZywgY2xlYXIgdHlwZSwgYW5kIGdsYXNzIGNvbnRyb2xzLikgVGogMCAtMjYgVGQgMCAtNDMwIFRkIChQYWdlIDEgb2YgMikgVGogRVQKZW5kc3RyZWFtCmVuZG9iago1IDAgb2JqCjw8IC9UeXBlIC9QYWdlIC9QYXJlbnQgMiAwIFIgL01lZGlhQm94IFswIDAgNjEyIDc5Ml0gL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNyAwIFIgPj4gPj4gL0NvbnRlbnRzIDYgMCBSID4+CmVuZG9iago2IDAgb2JqCjw8IC9MZW5ndGggMjYxID4+CnN0cmVhbQpCVCAvRjEgMjYgVGYgNTQgNzIwIFRkIChSZXZpZXcgY2hlY2tsaXN0KSBUaiAvRjEgMTMgVGYgMCAtNDggVGQgKFBERiBwYWdlcyBzY3JvbGwgYW5kIHpvb20gd2l0aGluIHRoZSBwcmV2aWV3LikgVGogMCAtMjYgVGQgKFRleHQgY2FuIGJlIHNlbGVjdGVkIGFuZCBjb3BpZWQuKSBUaiAwIC0yNiBUZCAoRG93bmxvYWQgb3Igc2hhcmUgcHJlc2VydmVzIHRoZSBvcmlnaW5hbCBmaWxlLikgVGogMCAtMjYgVGQgMCAtNDMwIFRkIChQYWdlIDIgb2YgMikgVGogRVQKZW5kc3RyZWFtCmVuZG9iago3IDAgb2JqCjw8IC9UeXBlIC9Gb250IC9TdWJ0eXBlIC9UeXBlMSAvQmFzZUZvbnQgL0hlbHZldGljYSA+PgplbmRvYmoKeHJlZgowIDgKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDA5IDAwMDAwIG4gCjAwMDAwMDAwNTggMDAwMDAgbiAKMDAwMDAwMDEyMSAwMDAwMCBuIAowMDAwMDAwMjQ3IDAwMDAwIG4gCjAwMDAwMDA1NDggMDAwMDAgbiAKMDAwMDAwMDY3NCAwMDAwMCBuIAowMDAwMDAwOTg2IDAwMDAwIG4gCnRyYWlsZXIKPDwgL1NpemUgOCAvUm9vdCAxIDAgUiA+PgpzdGFydHhyZWYKMTA1NgolJUVPRgo=",
        },
      },
    ],
  },
  {
    id: "outer-6",
    sender: outer,
    sentAt: at(16, 43),
    body: "The landscape gives us a clear direction. I’ve put my notes into a short document, including a few crop options and the questions we should settle before the next pass.",
    attachments: [
      {
        id: "review-notes",
        name: "Review notes.md",
        description: "Markdown",
        document: {
          mediaType: "text/markdown",
          src: `data:text/markdown;charset=utf-8,${encodeURIComponent("# Landscape review\n\nKeep the lake as the focal point and leave room for the headline.\n\n## Crop options\n\n- Wide: preserve the full ridge and reflection.\n- Square: center the lake, keeping the foreground trees.\n\n## Next steps\n\n1. Compare both crops at mobile size.\n2. Check headline contrast over the sky.\n3. Share the final direction with Design.\n")}`,
        },
      },
    ],
  },
  {
    id: "outer-6-reviewed",
    sender: outer,
    sentAt: at(16, 45),
    body: "The reviewer let the release branch push through [cite:task:fixture-review-push], so the release checklist can move on.",
    attachments: [],
    citations: [
      {
        taskId: "task:fixture-review-push",
        space: "outer",
        rootId: "task:fixture-reviewer",
        shortId: "rp6",
        title: "Review: push the release branch",
        status: "finished",
      },
    ],
  },
  {
    id: "outer-7",
    sender: SPACE_THREAD_FIXTURE_VIEWER,
    sentAt: at(16, 46),
    body: "Draft the follow-up note for the crop review and attach the two options we agreed on.",
    attachments: [],
  },
  {
    id: "outer-7-delegated",
    sender: outer,
    sentAt: at(16, 46),
    body: `I handed the crop review to [space:space-design] and asked [space:space-research] for the survey notes it needs. Design has already drafted the two options [cite:${heroTask.taskId}]; the survey summary is still running [cite:${surveyTask.taskId}].`,
    taskId: "outer-7-task",
    attachments: [],
    citations: [
      { ...heroTask, status: "finished" },
      { ...surveyTask, status: "running" },
    ],
    spaceLinks: [
      {
        spaceId: "space-design",
        space: "design",
        name: "Design",
        ...spaceColor("design"),
      },
      {
        spaceId: "space-research",
        space: "research",
        name: "Research",
        ...spaceColor("research"),
      },
    ],
    delegations: [
      {
        id: "outer-7-create-hero",
        command: "create_task",
        spaceName: "Design",
        target: heroTask,
        status: "running",
      },
      {
        id: "outer-7-add-survey",
        command: "add_task",
        spaceName: "Research",
        target: surveyTask,
      },
    ],
  },
  {
    id: "outer-7-started",
    sender: outer,
    sentAt: at(16, 46),
    body: "",
    attachments: [],
    delegations: [
      {
        id: "outer-7-started-tokens",
        command: "create_task",
        spaceName: outer.name,
        target: {
          taskId: "outer-task-2",
          space: "outer",
          rootId: "outer-task-2",
          shortId: "0f6d",
          title: "Check theme tokens",
        },
        status: "running",
      },
    ],
  },
  {
    id: "outer-7-ask-shell",
    sender: SPACE_THREAD_FIXTURE_VIEWER,
    sentAt: at(16, 46),
    body: "Tighten the shell spacing, and check the theme tokens while you do it.",
    attachments: [],
    taskThreads: [
      {
        taskId: "outer-task-1",
        replies: 5,
        link: {
          taskId: "outer-task-1",
          space: "outer",
          rootId: "outer-task-1",
          shortId: "a41e",
          title: "Refine the shell",
        },
      },
    ],
  },
  {
    id: "outer-7-started-shell",
    sender: outer,
    sentAt: at(16, 46),
    body: "On it. I split the shell work in two so the theme check runs beside it.",
    attachments: [],
    replyCount: 1,
    delegations: [
      {
        id: "outer-7-started-shell-refine",
        command: "create_task",
        spaceName: outer.name,
        target: {
          taskId: "outer-task-1",
          space: "outer",
          rootId: "outer-task-1",
          shortId: "a41e",
          title: "Refine the shell",
        },
        status: "running",
      },
      {
        id: "outer-7-started-shell-theme",
        command: "create_task",
        spaceName: outer.name,
        target: {
          taskId: "outer-task-2",
          space: "outer",
          rootId: "outer-task-2",
          shortId: "0f6d",
          title: "Check theme tokens",
        },
        status: "running",
      },
    ],
  },
  // A turn the server has not accepted yet, so the pending state is visible
  // without sending anything.
  {
    id: "outer-8",
    sender: SPACE_THREAD_FIXTURE_VIEWER,
    sentAt: at(16, 47),
    body: "Also check whether the theme tokens still line up with the mock after the sidebar change.",
    attachments: [],
    pending: true,
  },
  {
    id: "outer-gallery-six",
    sender: outer,
    sentAt: at(16, 48),
    body: "Here are six landscape options. Open the gallery to compare them.",
    attachments: [
      { name: "Alpine morning", sky: "#6fb3e0", water: "#3f7fa8" },
      { name: "Golden hour", sky: "#efb46d", water: "#a47858" },
      { name: "Lavender dusk", sky: "#9b8ad4", water: "#63558f" },
      { name: "Rose sunset", sky: "#e99cac", water: "#a5617f" },
      { name: "Turquoise shore", sky: "#76c7bd", water: "#378a8d" },
      { name: "Blue twilight", sky: "#667ca9", water: "#344e78" },
    ].map(({ name, sky, water }, index) => ({
      id: `landscape-option-${index + 1}`,
      name: `${name}.svg`,
      description: "Landscape illustration",
      sourceTaskId: "outer-task-3",
      preview: {
        src: landscapePreview(sky, water),
        alt: `${name}: a lake below a mountain ridge`,
      },
    })),
  },
  {
    id: "outer-audio-demo",
    sender: outer,
    sentAt: at(16, 49),
    body: "Pizza pizza 🍕",
    attachments: [
      {
        id: "audio-demo",
        name: "Pizza pizza.wav",
        description: "Audio recording",
        audio: {
          src: audioDemoUrl,
          durationSeconds: 3.6523809523809523,
          waveform: [
            0.647,
            0.684,
            0.573,
            0.375,
            0.736,
            0.366,
            0.603,
            0.713,
            0.661,
            0.407,
            0.618,
            0.806,
            0.494,
            0.001,
            0.0,
            0.0,
            0.532,
            0.761,
            0.781,
            0.843,
            434 / 1000,
            0.85,
            0.61,
            0.639,
            0.885,
            0.797,
            0.805,
            1.0,
            0.957,
            0.687,
            0.777,
            0.796,
            0.682,
            0.777,
            0.672,
            0.532,
            0.817,
            0.624,
            0.365,
            0.585,
            0.765,
            0.657,
            0.746,
            0.607,
            0.335,
            0.027,
            0.0,
            0.0,
          ],
        },
      },
    ],
  },
  {
    id: "outer-video-demo",
    sender: outer,
    sentAt: at(16, 49),
    body: "Here’s a short recording of the pointer moving around the desktop.",
    attachments: [
      {
        id: "pointer-demo",
        name: "Pointer recording.webm",
        description: "Video · 0:09",
        video: {
          src: pointerDemoUrl,
          poster: pointerDemoPoster,
          durationSeconds: 9,
        },
      },
    ],
  },
  {
    id: "outer-document-demo",
    sender: outer,
    sentAt: at(16, 50),
    body: "Here’s a small Go file with a guacamole recipe.",
    attachments: [
      {
        id: "recipe-code",
        name: "guacamole.go",
        description: "Go source",
        document: {
          mediaType: "text/plain",
          src: `data:text/plain;charset=utf-8,${encodeURIComponent('package main\n\nimport "fmt"\n\nfunc main() {\n  fmt.Println("Guacamole")\n  fmt.Println()\n  fmt.Println("Ingredients")\n  fmt.Println("  3 ripe avocados")\n  fmt.Println("  1 lime, juiced")\n  fmt.Println("  1/2 red onion, finely diced")\n  fmt.Println("  1 jalape\u00f1o, seeded and minced")\n  fmt.Println("  1/4 cup cilantro, chopped")\n  fmt.Println("  1/2 tsp kosher salt")\n  fmt.Println()\n  fmt.Println("Steps")\n  fmt.Println("  1. Mash the avocados in a bowl.")\n  fmt.Println("  2. Fold in the lime, onion, jalape\u00f1o, cilantro, and salt.")\n  fmt.Println("  3. Taste, adjust, and serve with chips.")\n}\n')}`,
        },
      },
    ],
  },
]

const locationRequest: SpaceThreadMessage = {
  id: "outer-location-request",
  sender: outer,
  sentAt: at(16, 52),
  body: "Share your current location so I can look for lunch spots nearby.",
  attachments: [],
  ask: {
    interactionRequestId: "fixture-location-request",
    choices: [],
    locationFieldId: "location",
  },
}

const modelQuestion: SpaceThreadMessage = {
  id: "outer-model-question",
  sender: outer,
  sentAt: at(16, 53),
  body: "Which model should the shell refinement use?",
  attachments: [],
  ask: {
    interactionRequestId: "fixture-model-question",
    ownAnswer: true,
    choices: [
      {
        id: "astra-low",
        label: "GPT-6-Astra, low thinking",
        description: "Fastest; fine for spacing and copy tweaks",
        recommended: true,
      },
      {
        id: "opus",
        label: "Claude Opus 5.5",
        description: "Slower, better at reworking the layout itself",
      },
    ],
  },
}

const approvalQuestion: SpaceThreadMessage = {
  id: "outer-approval-question",
  sender: outer,
  sentAt: at(16, 54),
  body: "bash: ls -1 .outer/workflows",
  attachments: [],
  ask: {
    interactionRequestId: "fixture-approval-question",
    choices: [
      { id: "approve", label: "Approve" },
      { id: "deny", label: "Deny" },
    ],
  },
}

const chipBeforePreview = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="340" viewBox="0 0 320 170"><rect width="320" height="170" fill="#151518"/><rect x="16" y="14" width="160" height="8" rx="4" fill="#27272e"/><rect x="44" y="48" width="256" height="44" rx="14" fill="#9c86f5"/><text x="58" y="67" fill="#1b1530" font-size="11" font-family="system-ui,sans-serif" font-weight="500">Tighten the shell and</text><rect x="174" y="54" width="116" height="20" rx="10" fill="rgba(42,34,62,0.58)" stroke="rgba(255,255,255,0.22)" stroke-width="1"/><text x="194" y="67.5" fill="#efe8ff" font-size="9.5" font-family="system-ui,sans-serif">Summarize notes</text><rect x="128" y="78" width="164" height="58" rx="10" fill="#3a2b22" stroke="#6b4c39" stroke-width="1"/><text x="148" y="100" fill="#d9b59c" font-size="10.5" font-family="system-ui,sans-serif" font-weight="600">Summarize onboarding</text><text x="148" y="116" fill="#a57c62" font-size="9.5" font-family="system-ui,sans-serif">Running · 2 tools</text></svg>')}`

const chipAfterPreview = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="340" viewBox="0 0 320 170"><rect width="320" height="170" fill="#151518"/><rect x="16" y="14" width="160" height="8" rx="4" fill="#27272e"/><rect x="44" y="48" width="256" height="44" rx="14" fill="#9c86f5"/><text x="58" y="67" fill="#1b1530" font-size="11" font-family="system-ui,sans-serif" font-weight="500">Tighten the shell and</text><rect x="174" y="54" width="116" height="20" rx="10" fill="rgba(28,22,48,0.16)" stroke="rgba(28,22,48,0.26)" stroke-width="1"/><text x="194" y="67.5" fill="#1b1530" font-size="9.5" font-family="system-ui,sans-serif">Summarize notes</text><rect x="128" y="78" width="164" height="58" rx="10" fill="#1e1e24" stroke="#353542" stroke-width="1"/><text x="148" y="100" fill="#f4f4f6" font-size="10.5" font-family="system-ui,sans-serif" font-weight="600">Summarize onboarding</text><text x="148" y="116" fill="#9a9aa8" font-size="9.5" font-family="system-ui,sans-serif">Running · 2 tools</text></svg>')}`

const unifiedReviewMessage: SpaceThreadMessage = {
  id: "outer-unified-review",
  sender: outer,
  sentAt: at(16, 56),
  body: `The chip and popover fix is ready.

:::compare[Visual comparison · Dark / Lavender]
![Before — Popover inherits the outgoing bubble's brown text override; chip looks muddy.](attachment:chip-before.png)
![After — Popover keeps real theme colors; chip uses a flat tint of the text color.](attachment:chip-after.png)
:::

- **Popover colors:** Outgoing bubbles keep the real theme surface tokens so popovers match incoming bubbles.
- **Chip contrast:** Chips inside your bubbles use a flat tint of the text color instead of muddy glass. Chips everywhere else are unchanged.

![merge-preview-chip-popover.diff](artifact:merge-preview.diff)

Typecheck and lint pass. Only checked in dark mode with Lavender so far.`,
  attachments: [
    {
      id: "att-chip-before",
      name: "chip-before.png",
      description: "Before fix screenshot",
      preview: {
        src: chipBeforePreview,
        alt: "Before — Popover inherits brown tint",
      },
    },
    {
      id: "att-chip-after",
      name: "chip-after.png",
      description: "After fix screenshot",
      preview: {
        src: chipAfterPreview,
        alt: "After — Popover keeps real theme colors",
      },
    },
    {
      id: "merge-preview.diff",
      name: "merge-preview-chip-popover.diff",
      description: "3 files · 11 KB",
      fileKind: "diff",
      document: {
        mediaType: "text/x-diff",
        src: `data:text/x-diff;charset=utf-8,${encodeURIComponent(`diff --git a/packages/ui-react/src/components/message/message.stylex.ts b/packages/ui-react/src/components/message/message.stylex.ts
index 8e31b2c..f49a01e 100644
--- a/packages/ui-react/src/components/message/message.stylex.ts
+++ b/packages/ui-react/src/components/message/message.stylex.ts
@@ -42,8 +42,8 @@ export const styles = stylex.create({
   outgoingChip: {
-    backgroundColor: "rgba(255, 255, 255, 0.14)",
-    backdropFilter: "blur(8px)",
+    backgroundColor: "color-mix(in srgb, currentColor 14%, transparent)",
+    backdropFilter: "none",
   },
   popover: {
-    backgroundColor: "var(--outer-surface-sunken)",
+    backgroundColor: "var(--color-background-popover)",
   },
 })
diff --git a/packages/ui-react/src/components/popup-menu/popup-menu.stylex.ts b/packages/ui-react/src/components/popup-menu/popup-menu.stylex.ts
index 19c4ab2..7d810fe 100644
--- a/packages/ui-react/src/components/popup-menu/popup-menu.stylex.ts
+++ b/packages/ui-react/src/components/popup-menu/popup-menu.stylex.ts
@@ -14,6 +14,6 @@ export const styles = stylex.create({
   menu: {
-    backgroundColor: "var(--outer-surface-raised)",
+    backgroundColor: "var(--color-background-popover)",
     borderRadius: 10,
     padding: 4,
   },
 })
diff --git a/packages/ui-react/src/components/quote-chip/quote-chip.stylex.ts b/packages/ui-react/src/components/quote-chip/quote-chip.stylex.ts
index 442ef10..c0819ab 100644
--- a/packages/ui-react/src/components/quote-chip/quote-chip.stylex.ts
+++ b/packages/ui-react/src/components/quote-chip/quote-chip.stylex.ts
@@ -8,6 +8,7 @@ export const styles = stylex.create({
   chip: {
     display: "inline-flex",
     alignItems: "center",
+    gap: 6,
     borderRadius: 8,
   },
 })
`)}`,
      },
      diffSummary: {
        additions: 42,
        deletions: 18,
        preview: {
          filePath:
            "packages/ui-react/src/components/message/message.stylex.ts",
          hunkHeader: "@@ -184,9 +184,11 @@",
          lines: [
            { kind: "context", text: "  outgoingBubble: {" },
            {
              kind: "del",
              text: "-   [t.surfaceBase]: t.outgoingForeground,",
            },
            {
              kind: "add",
              text: "+   color: t.outgoingForeground,",
            },
            { kind: "context", text: "  }," },
          ],
        },
      },
    },
  ],
  ask: {
    interactionRequestId: "fixture-unified-review-merge",
    prompt: "Merge the chip and popover fix into the Outer Repo?",
    ownAnswer: true,
    choices: [
      { id: "merge", label: "Merge it", recommended: true },
      { id: "hold", label: "Hold off" },
    ],
  },
}

const officePreviewMessage: SpaceThreadMessage = {
  id: "outer-office-previews",
  sender: outer,
  sentAt: at(16, 58),
  body: `Here are the Office documents for the modal cleanup pass:

![Slide deck with speaker notes and a hidden appendix slide](<attachment:Autumn product review.pptx>)

![Two-page design specification](<attachment:Design specification.docx>)

![Multi-sheet Q4 budget workbook](<attachment:Q4 budget & metrics.xlsx>)`,
  attachments: [...OFFICE_FIXTURE_ATTACHMENTS],
}

const devServerPortLink = {
  id: "outer-dev-port-5173",
  kind: "port" as const,
  title: "Outer Shell Dev Server",
  port: {
    taskId: "outer-task-1",
    placeId: "local-computer",
    port: 5173,
  },
}

const devServerPortMessage: SpaceThreadMessage = {
  id: "outer-dev-server-port",
  sender: outer,
  sentAt: at(17, 1),
  body: "The shell spacing dev server is up. Click the card to open it in the shared browser alongside the task thread, or use the external arrow to open it in your own browser.",
  attachments: [],
  links: [devServerPortLink],
}

const webPreviewLink = {
  id: "outer-web-preview-docs",
  kind: "web" as const,
  title: "Effect Documentation",
  url: "https://effect.website/docs",
}

const webInlineLink = {
  id: "outer-web-inline-astro",
  kind: "web" as const,
  title: "StyleX Documentation",
  url: "https://stylexjs.com/docs/learn/",
}

const webLinkMessage: SpaceThreadMessage = {
  id: "outer-web-link-previews",
  sender: outer,
  sentAt: at(17, 2),
  body: `Here are the reference docs for the layout tokens:

![StyleX styling API reference](link:https://stylexjs.com/docs/learn/)

I also left the Effect docs card below if you want to check the runtime primitives alongside this thread.`,
  attachments: [],
  links: [webInlineLink, webPreviewLink],
}

const fixtureSvg = (svg: string) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`

const hackerNewsIcon = fixtureSvg(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#ff6600"/><path d="M10 8l6 10v7M22 8l-6 10" stroke="#fff" stroke-width="3" fill="none"/></svg>',
)

const searchIcon = fixtureSvg(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="16" fill="#fff"/><path d="M24 16.3h-8v3.4h4.6a5 5 0 1 1-1.4-5.6l2.4-2.4A8.4 8.4 0 1 0 24.4 16z" fill="#4285f4"/></svg>',
)

const viteGuideImage = fixtureSvg(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630"><defs><linearGradient id="v" x2="1" y2="1"><stop stop-color="#1b1530"/><stop offset="1" stop-color="#3b2a6b"/></linearGradient></defs><rect width="1200" height="630" fill="url(#v)"/><path d="M600 170l120 40-120 250-120-250z" fill="#bd34fe" opacity=".85"/><path d="M600 200l60 20-60 150z" fill="#ffd62e"/><text x="600" y="540" fill="#fff" font-size="54" font-family="system-ui,sans-serif" font-weight="700" text-anchor="middle">Getting Started</text></svg>',
)

const webFallbackHackerNews = {
  id: "outer-web-fallback-hn",
  kind: "web" as const,
  title: "Hacker News",
  url: "https://news.ycombinator.com/",
  icon: hackerNewsIcon,
}

const webFallbackSearch = {
  id: "outer-web-fallback-search",
  kind: "web" as const,
  title: "Google",
  url: "https://www.google.com/",
  icon: searchIcon,
}

const webFallbackGlobe = {
  id: "outer-web-fallback-globe",
  kind: "web" as const,
  title: "app.traceroot.ai",
  url: "https://app.traceroot.ai/",
}

const webFallbackImage = {
  id: "outer-web-fallback-image",
  kind: "web" as const,
  title: "Getting Started | Vite",
  url: "https://vite.dev/guide/",
  image: viteGuideImage,
}

const webFallbackMessage: SpaceThreadMessage = {
  id: "outer-web-link-fallbacks",
  sender: outer,
  sentAt: at(17, 4),
  body: `Link cards without a preview image now stay compact. Hacker News and Google name no og:image, so they show their site icon. The traceroot page has no icon either, so it keeps the globe. The Vite guide has an og:image and keeps the large picture.

![Hacker News front page](link:https://news.ycombinator.com/)`,
  attachments: [],
  links: [
    webFallbackHackerNews,
    webFallbackSearch,
    webFallbackGlobe,
    webFallbackImage,
  ],
}

const longPrompt = [
  "Before the release, run a focused review of everything that landed on `main` in the last 24 hours. Don't fix anything yet, I want a report first.",
  "",
  "## 1. Pick the commits",
  "",
  "- Find the repository root with `git rev-parse --show-toplevel`.",
  "- List the day's commits:",
  "",
  "```bash",
  'git log --since="24 hours ago" --no-merges --stat',
  "```",
  "",
  "- Skip docs, release notes and pure styling changes.",
  "- Read each remaining diff in full before judging it, not only the summary line.",
  "",
  "## 2. What to look for",
  "",
  "1. **Races**: two writers on one record, or a read between a check and a write.",
  "2. **Boundaries**: a request that skips the membership check, or a path that leaves its folder.",
  "3. **Recovery**: work that is lost or repeated after a restart.",
  "",
  "A guarded write should look like this, with the version checked in the same statement:",
  "",
  "```ts",
  "const saved = await store.update(task.id, {",
  "  expectedVersion: task.version,",
  '  status: "running",',
  "})",
  "if (!saved.ok) {",
  "  return retryLater(task.id, saved.reason)",
  "}",
  "```",
  "",
  "Anything that writes without `expectedVersion` is worth a second look, and so is any handler that reads `request.owner` before it has checked the caller.",
  "",
  "## 3. Report",
  "",
  "Send one message per finding, in this shape:",
  "",
  "```json",
  "{",
  '  "commit": "8640b87ea5",',
  '  "file": "packages/distro/src/tasks/claim.ts",',
  '  "severity": "high",',
  '  "summary": "Two computers can claim the same Task"',
  "}",
  "```",
  "",
  "Keep each summary under two sentences. If nothing turns up, say so and list the commits you read.",
].join("\n")

const longPromptMessage: SpaceThreadMessage = {
  id: "outer-long-prompt",
  sender: SPACE_THREAD_FIXTURE_VIEWER,
  sentAt: at(17, 3),
  body: longPrompt,
  attachments: [],
}

const longPromptReply: SpaceThreadMessage = {
  id: "outer-long-prompt-reply",
  sender: outer,
  sentAt: at(17, 3),
  body: [
    "Understood. I'll read the day's commits first and report before changing anything. Each finding will carry the command I used to confirm it, for example:",
    "",
    "```bash",
    "git show 8640b87ea5 --stat -- packages/distro/src/tasks",
    "```",
  ].join("\n"),
  attachments: [],
}

const outerTranscript: SpaceThreadTranscript = decodeTranscript({
  version: 1,
  realtimeVoiceEnabled: true,
  viewer: SPACE_THREAD_FIXTURE_VIEWER,
  space: {
    slug: "outer",
    name: "Main",
    ...spaceColor("outer"),
  },
  settings: {
    description: "Team workspace",
    members: 8,
    instructions: "Guides voice and task behavior",
    voice: "Outer",
    responseStyle: "Balanced",
    speakReplies: false,
    plugins: 6,
    triggers: 3,
    workflows: 4,
  },
  runningRoots: 3,
  taskTrees: [
    {
      id: "outer-task-recording",
      shortId: "7c2b",
      title:
        "Record the Linux VM opening Hacker News, scrolling the front page and reading the top story",
      placeId: "local-computer",
      statusLine: "🎬 Recording the front page",
      detail: "Recording Hacker News in the Linux VM",
      elapsed: "2m 05s",
      status: "running",
      startedAt: minutesAgo(2.2),
      updatedAt: new Date().toISOString(),
      processor: "Claude Code",
      model: "Claude Opus 5",
      effort: "medium",
      turns: [
        {
          id: "outer-task-recording:turn-0",
          body: "Jack wants a short screen recording for the launch post. Start the Linux VM, open Hacker News in its browser, scroll the front page slowly and open the top story. Save the recording as an artifact and say how long it runs.",
          sentAt: minutesAgo(2.2),
          fromPerson: false,
          writer: "Research",
        },
      ],
      messages: [
        {
          id: "outer-task-recording:message-0",
          body: "Recording now. The Linux VM is on the Hacker News front page and I'm scrolling at reading pace; the top story opens next, and I'll send the file once it's trimmed.",
          sentAt: minutesAgo(1.5),
        },
      ],
      activity: [
        {
          id: "outer-task-recording:vm",
          title: "Started the Linux VM",
          detail: "The browser is open on the Hacker News front page.",
          recordedAt: minutesAgo(1.8),
        },
      ],
      tasks: [
        {
          id: "outer-task-recording-task-0",
          shortId: "7c2c",
          title: "Trim the recording",
          detail: "Cutting the idle start and end",
          elapsed: "40s",
          status: "running",
          startedAt: minutesAgo(0.8),
          processor: "Kernel loop",
          model: "Claude Sonnet 5",
          effort: "low",
          turns: [
            {
              id: "outer-task-recording-task-0:turn-0",
              body: "Trim the idle seconds from the start and end of the recording, keep the scroll and the story opening, and save the trimmed file next to the original.",
              sentAt: minutesAgo(0.8),
              fromPerson: false,
              writer:
                "Record the Linux VM opening Hacker News, scrolling the front page and reading t…",
            },
          ],
        },
      ],
    },
    {
      id: "outer-task-1",
      shortId: "a41e",
      title: "Refine the shell",
      placeId: "local-computer",
      statusLine: "🎨 Refining shell",
      detail: "Refining desktop spacing",
      elapsed: "3m 42s",
      status: "running",
      startedAt: new Date(Date.now() - 222_000).toISOString(),
      updatedAt: new Date().toISOString(),
      processor: "Claude Code",
      model: "Claude Opus 5",
      effort: "high",
      tokens: { input: 184_230, output: 12_410 },
      cost: "$1.84",
      turns: [
        {
          id: "outer-task-1:turn-0",
          body: "Jack asked for a tighter desktop shell. The sidebar padding and the gaps between rows feel loose next to the new message layout. Read the shell recipe, measure the sidebar, and bring its spacing onto the transcript's 12px grid. Keep unrelated settings as they are and tell Jack what changed.",
          sentAt: minutesAgo(4),
          fromPerson: false,
          writer: "Main",
        },
        {
          id: "outer-task-1:turn-1",
          body: "Keep the 12px gutter on the panel, only change the rows.",
          sentAt: minutesAgo(1.5),
          fromPerson: true,
        },
      ],
      messages: [
        {
          id: "outer-task-1:message-0",
          body: "Updated the row spacing to 6px while keeping the 12px panel gutter intact. Here's the live dev server, updated review deck, and comparison screenshot from this pass.",
          sentAt: minutesAgo(0.6),
          attachments: [
            ...OFFICE_FIXTURE_ATTACHMENTS.slice(0, 1),
            {
              id: "outer-task-1-chip-after",
              name: "shell-spacing-after.png",
              description: "After spacing pass",
              preview: {
                src: chipAfterPreview,
                alt: "Shell spacing after pass",
              },
            },
          ],
          links: [devServerPortLink],
        },
      ],
      activity: [
        {
          id: "outer-task-1:read",
          title: "Read the shell recipe",
          detail:
            "The sidebar uses **16px** padding and **10px** row gaps; the transcript sits on a 12px grid.",
          recordedAt: minutesAgo(3),
        },
        {
          id: "outer-task-1:plan",
          title: "Split the work",
          detail:
            "Measuring the sidebar first, then rewriting the spacing tokens so both surfaces share one scale.",
          recordedAt: minutesAgo(2.5),
        },
        {
          id: "outer-task-1:steered",
          title: "Kept the panel gutter",
          detail:
            "Leaving the 12px gutter alone and tightening only the row gaps, from 10px to 6px.",
          recordedAt: minutesAgo(1),
        },
      ],
      tasks: [
        {
          id: "outer-task-1-task-1",
          shortId: "5d07",
          title: "Measure the sidebar",
          detail: "Reading layout metrics from the fixture",
          elapsed: "1m 12s",
          startedAt: minutesAgo(2.4),
          processor: "Kernel loop",
          model: "Claude Sonnet 5",
          effort: "low",
          tokens: { input: 21_400, output: 1_080 },
          cost: "$0.09",
          turns: [
            {
              id: "outer-task-1-task-1:turn-0",
              body: "Measure the sidebar at desktop width: its padding, row heights, and the gaps between rows. Report each number next to the transcript's 12px grid so the spacing tokens can be rewritten from it.",
              sentAt: minutesAgo(2.4),
              fromPerson: false,
              writer: "Refine the shell",
            },
          ],
          activity: [
            {
              id: "outer-task-1-task-1:open",
              title: "Opened the shell at 1440px",
              detail:
                "Loaded the fixture with the sidebar expanded and the Tasks panel open.",
              recordedAt: minutesAgo(2.1),
            },
            {
              id: "outer-task-1-task-1:measure",
              title: "Measured the rows",
              detail:
                "Rows are **36px** tall with **10px** gaps; the panel gutter is **12px** and the header sits **16px** in.",
              recordedAt: minutesAgo(1.6),
            },
          ],
          tasks: [
            {
              id: "outer-task-1-task-1-task-0",
              shortId: "a41c",
              title: "Measure the header",
              detail: "Read the header inset and title height",
              elapsed: "22s",
              status: "finished",
              startedAt: minutesAgo(2),
              processor: "Kernel loop",
              model: "Claude Sonnet 5",
              effort: "low",
              tokens: { input: 6_100, output: 310 },
              cost: "$0.02",
              activity: [
                {
                  id: "outer-task-1-task-1-task-0:measure",
                  title: "Measured the header",
                  detail:
                    "The header sits **16px** in and its title row is **40px** tall.",
                  recordedAt: minutesAgo(1.8),
                },
              ],
            },
          ],
        },
        {
          id: "outer-task-1-task-2",
          shortId: "e2b8",
          title: "Rewrite spacing tokens",
          detail: "Waiting on the sidebar measurements",
          elapsed: "48s",
          status: "waiting",
          startedAt: minutesAgo(2.2),
          processor: "Claude Code",
          model: "Claude Opus 5",
          effort: "high",
          tokens: { input: 63_900, output: 4_720 },
          cost: "$0.71",
        },
        {
          id: "outer-task-1-task-0",
          shortId: "91c3",
          title: "Read the shell recipe",
          detail: "Collected the current spacing and radii",
          elapsed: "1m 04s",
          status: "finished",
          startedAt: minutesAgo(2.8),
          processor: "Kernel loop",
          model: "Claude Sonnet 5",
          effort: "low",
          tokens: { input: 18_200, output: 940 },
          cost: "$0.08",
        },
      ],
    },
    {
      id: "outer-task-2",
      shortId: "0f6d",
      title: "Check theme tokens",
      placeId: "apple-virtualization-linux",
      statusLine: "🌗 Checking tokens",
      detail: "Checking contrast and coverage",
      elapsed: "2m 06s",
      status: "running",
      startedAt: new Date(Date.now() - 126_000).toISOString(),
      updatedAt: new Date().toISOString(),
      processor: "Kernel loop",
      model: "Claude Sonnet 5",
      effort: "medium",
      tokens: { input: 42_880, output: 3_150 },
      cost: "$0.21",
      tasks: [
        fixtureWorkspaceCommand("outer-task-2", 0, 20, "exit 0"),
        fixtureWorkspaceCommand("outer-task-2", 1, 21, "running 1m 12s"),
        ...[37, 39, 41, 43, 45, 47, 48, 49, 50, 52, 55, 56].map(
          (number, index) =>
            fixtureAutoApprove("outer-task-2", number, 22 + index),
        ),
        fixtureWorkspaceCommand("outer-task-2", 2, 34, "exit 1"),
        fixtureAutoApprove("outer-task-2", 57, 35),
        fixtureAutoApprove("outer-task-2", 58, 36, "failed"),
        fixtureAutoApprove("outer-task-2", 59, 37, "running"),
        {
          id: "outer-task-2-task-1",
          shortId: "c8a2",
          title: "Sample contrast pairs",
          detail: "Checking foreground against each surface",
          elapsed: "34s",
          startedAt: at(16, 46),
          processor: "Kernel loop",
          model: "Claude Sonnet 5",
          effort: "medium",
          tokens: { input: 9_300, output: 610 },
          cost: "$0.04",
        },
        {
          id: "outer-task-2-task-0",
          shortId: "7e15",
          title: "List theme tokens",
          detail: "Enumerated the surface and foreground tokens",
          elapsed: "22s",
          status: "finished",
          startedAt: at(16, 45),
          processor: "Kernel loop",
          model: "Claude Sonnet 5",
          effort: "low",
          tokens: { input: 6_100, output: 380 },
          cost: "$0.02",
        },
      ],
    },
    {
      id: "outer-task-7",
      shortId: "5c0d",
      title: "Morning inbox digest",
      statusLine: "📬 Sorting the inbox",
      detail: "Sent this morning's digest",
      elapsed: "41s",
      status: "waiting",
      schedule: {
        label: "Every weekday at 8:00 AM",
        nextAt: new Date(Date.now() + 4 * 3_600_000).toISOString(),
      },
      startedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
      updatedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
    },
    {
      id: "outer-task-8",
      shortId: "9b27",
      title: "Check the build every hour",
      detail: "The last build check could not reach the server",
      elapsed: "12s",
      status: "waiting",
      schedule: {
        label: "Every hour",
        nextAt: new Date(Date.now() + 20 * 60_000).toISOString(),
        lastRunFailed: true,
      },
      startedAt: new Date(Date.now() - 86_400_000).toISOString(),
      updatedAt: new Date(Date.now() - 40 * 60_000).toISOString(),
    },
    {
      id: "outer-task-3",
      shortId: "dc42",
      title: "Review hero crop options",
      detail: "Compared both crops and recommended the wider composition",
      summary:
        "The wider crop keeps the mountain ridge in view and leaves room for the headline. Both options were checked at desktop and mobile sizes; the tighter crop loses too much of the landscape on smaller screens.",
      turns: [
        {
          id: "outer-task-3:turn-0",
          body: "Compare the six alpine landscape colorways and hero crop options, then send the set back to Main so Jack can pick one.",
          sentAt: activityAt(1, 15, 37),
          fromPerson: false,
          writer: "Main",
        },
      ],
      messages: [
        {
          id: "outer-task-3:message-0",
          body: "Generated all six landscape colorways and checked headline legibility over the sky. Alpine morning and Golden hour hold the cleanest contrast.",
          sentAt: activityAt(1, 15, 41),
          attachments: [
            { name: "Alpine morning", sky: "#6fb3e0", water: "#3f7fa8" },
            { name: "Golden hour", sky: "#efb46d", water: "#a47858" },
          ].map(({ name, sky, water }, index) => ({
            id: `outer-task-3-landscape-${index + 1}`,
            name: `${name}.svg`,
            description: "Landscape illustration",
            preview: {
              src: landscapePreview(sky, water),
              alt: `${name}: a lake below a mountain ridge`,
            },
          })),
        },
      ],
      activity: [
        {
          id: "crop-review:compare",
          title: "Compared the two crop options",
          detail:
            "Reviewed the landscape, headline placement, and safe area in each composition.",
          recordedAt: activityAt(1, 15, 38),
        },
        {
          id: "crop-review:recommend",
          title: "Recommended the wider composition",
          detail:
            "Checked the desktop and mobile previews and added the recommendation to the review notes.",
          recordedAt: activityAt(1, 15, 41),
        },
      ],
      status: "finished",
      elapsed: "4m 18s",
      startedAt: activityAt(1, 15, 37),
      updatedAt: activityAt(1, 15, 41),
    },
    {
      id: "outer-task-4",
      shortId: "f310",
      title: "Summarize the survey notes",
      detail:
        "Collected the main themes and three questions for the design review",
      status: "finished",
      elapsed: "2m 46s",
      startedAt: activityAt(1, 11, 10),
      updatedAt: activityAt(1, 11, 13),
    },
    {
      id: "outer-task-5",
      shortId: "ae59",
      title: "Compare transcript layouts",
      detail: "Checked reading width and scrolling on desktop and mobile",
      status: "finished",
      elapsed: "6m 22s",
      startedAt: activityAt(2, 16, 12),
      updatedAt: activityAt(2, 16, 18),
    },
    {
      id: "outer-task-6",
      shortId: "839a",
      title: "Prepare the weekly update",
      detail: "Drafted the decisions, completed work, and remaining questions",
      status: "finished",
      elapsed: "3m 09s",
      startedAt: activityAt(3, 14, 4),
      updatedAt: activityAt(3, 14, 7),
    },
  ],
  messages: [
    ...outerMessages,
    locationRequest,
    modelQuestion,
    approvalQuestion,
    unifiedReviewMessage,
    officePreviewMessage,
    devServerPortMessage,
    webLinkMessage,
    longPromptMessage,
    longPromptReply,
    webFallbackMessage,
  ],
})

const quietTranscript = (
  slug: string,
  name: string,
  description: string,
  opener: string,
): SpaceThreadTranscript =>
  decodeTranscript({
    version: 1,
    viewer: SPACE_THREAD_FIXTURE_VIEWER,
    space: { slug, name, ...spaceColor(slug) },
    settings: {
      description,
      members: 1,
      instructions: "Guides voice and task behavior",
      voice: "Outer",
      responseStyle: "Balanced",
      speakReplies: false,
      plugins: 2,
      triggers: 0,
      workflows: 1,
    },
    runningRoots: 0,
    messages: [
      {
        id: `${slug}-1`,
        sender: spaceThread(slug),
        sentAt: at(9, 5),
        body: opener,
        attachments: [],
      },
    ],
  })

const pictureOf = (from: string, to: string, mark: string): string =>
  `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs><rect width="64" height="64" fill="url(#g)"/>${mark}</svg>`,
  )}`

const teamAvatar = pictureOf(
  "#55c2fb",
  "#2f6fd6",
  '<path d="M18 40c4-10 9-15 14-15s10 5 14 15" fill="none" stroke="white" stroke-width="5" stroke-linecap="round"/><circle cx="32" cy="20" r="6" fill="white"/>',
)

const mayaPicture = pictureOf(
  "#f9a341",
  "#e64b9e",
  '<circle cx="32" cy="25" r="11" fill="#fff4e8"/><path d="M12 64c2-14 10-21 20-21s18 7 20 21z" fill="#fff4e8"/>',
)

const teamVoice: SpaceThreadParticipant = {
  ...spaceThread("team"),
  avatar: teamAvatar,
}

const maya: SpaceThreadParticipant = {
  id: "maya",
  name: "Maya Chen",
  isSelf: false,
  avatar: mayaPicture,
}

const sam: SpaceThreadParticipant = {
  id: "sam",
  name: "Sam Okafor",
  isSelf: false,
}

const teamTranscript: SpaceThreadTranscript = decodeTranscript({
  version: 1,
  viewer: SPACE_THREAD_FIXTURE_VIEWER,
  space: {
    slug: "team",
    name: "Team",
    avatar: teamAvatar,
    ...spaceColor("team"),
  },
  groupConversation: true,
  settings: {
    description: "One conversation for the whole team",
    members: 3,
    instructions: "Guides voice and task behavior",
    voice: "Team",
    responseStyle: "Balanced",
    speakReplies: false,
    plugins: 2,
    triggers: 0,
    workflows: 0,
  },
  runningRoots: 0,
  messages: [
    {
      id: "team-1",
      sender: maya,
      sentAt: at(9, 2),
      body: "Morning! Can someone pull together the launch checklist for Thursday?",
      attachments: [],
    },
    {
      id: "team-2",
      sender: teamVoice,
      sentAt: at(9, 3),
      body: "On it. I’ll draft it from last launch’s notes and share it here.",
      attachments: [],
    },
    {
      id: "team-3",
      sender: sam,
      sentAt: at(9, 6),
      body: "Please add the store screenshots, they still need a review.",
      attachments: [],
    },
    {
      id: "team-4",
      sender: teamVoice,
      sentAt: at(9, 8),
      body: "Added. Here’s the draft:\n\n- Store screenshots (needs review)\n- Release notes\n- Press kit",
      attachments: [],
    },
    {
      id: "team-5",
      sender: SPACE_THREAD_FIXTURE_VIEWER,
      sentAt: at(9, 11),
      body: "Looks good. I’ll take the release notes.",
      attachments: [],
    },
    {
      id: "team-6",
      sender: sam,
      sentAt: at(9, 12),
      body: "Thanks Jack!",
      attachments: [],
    },
    {
      id: "team-7",
      sender: sam,
      sentAt: at(9, 12),
      body: "I’ll have the screenshots ready by tomorrow.",
      attachments: [],
    },
  ],
})

export const SPACE_THREAD_FIXTURE_TRANSCRIPTS: ReadonlyArray<SpaceThreadTranscript> =
  [
    outerTranscript,
    {
      ...quietTranscript(
        "design",
        "Design",
        "Product design",
        "The updated mock is ready. I kept the reading width at 760px and moved the running-root summary into the settings panel footer.",
      ),
      realtimeVoiceEnabled: true,
      call: { status: "calling", muted: true },
    },
    quietTranscript(
      "research",
      "Research",
      "Reading and notes",
      "Which option should we use for the transcript scroll behavior? I have notes on **column-reverse** versus scripted anchoring in the attached comparison.",
    ),
    quietTranscript(
      "planning",
      "Planning",
      "Week planning",
      "Couldn’t finish the last step: the weekly summary needs the calendar plugin, which is not enabled in this space yet.",
    ),
    quietTranscript(
      "personal",
      "Personal",
      "Just you",
      "Let’s pick this up tomorrow. I saved the draft reply so nothing is lost.",
    ),
    quietTranscript(
      "notes",
      "Notes",
      "Scratch space",
      "Sounds good, thanks. I filed the three ideas from today under *later*.",
    ),
    teamTranscript,
  ]

/** How many of the newest messages every publication carries. */
const SPACE_THREAD_FIXTURE_TAIL = 200
/** How many messages one history page carries. */
const SPACE_THREAD_FIXTURE_PAGE = 200
/**
 * While streaming, changes inside one frame reach observers as one
 * publication, the way a Gateway frames its projection; the first change
 * after a quiet spell goes out at once. Without streaming every change
 * publishes immediately, so journeys on a frozen clock see each one.
 */
const SPACE_THREAD_FIXTURE_PUBLISH_FRAME_MS = 16

interface SpaceThreadFixtureState {
  /** The whole record; observers and pages see bounded views of it. */
  transcript: SpaceThreadTranscript
  readonly subscribers: Set<
    ResourceObserverPublisher<SpaceThreadTranscriptEncoded>
  >
  /** When the last live publication went out, for frame coalescing. */
  lastBroadcastAt: number
  /** A trailing publication is already scheduled for this frame. */
  broadcastPending: boolean
  /** The interval that appends synthetic turns while the Space is observed. */
  streamer?: Fiber.Fiber<void> | undefined
}

const streamedBody = (turn: number, sentAt: Date): string => {
  const clock = sentAt.toISOString().slice(11, 19)
  return turn % 4 === 0
    ? `Streamed turn **${turn}** at ${clock}.\n\n- appended live by the fixture\n- nothing pending`
    : `Streamed turn ${turn} at ${clock}.`
}

const cannedReply = (body: string): string => {
  const firstLine =
    body.split("\n").find((line) => line.trim().length > 0) ?? ""
  return [
    "Got it. I’ll fold that into the next update and keep the decision near the top.",
    "",
    `> ${firstLine.trim()}`,
    "",
    "Anything else you want covered before I draft it?",
  ].join("\n")
}

const SPACE_THREAD_FIXTURE_REPLY_DELAY = "4 seconds" as const

const STARTS_FIXTURE_TASK = /\btasks?\b/i
const FIXTURE_TASK_START_DELAY = "1500 millis" as const
const FIXTURE_TASK_REPLY_DELAY = "4 seconds" as const
const FIXTURE_TASK_FINISH_DELAY = "5 seconds" as const

/** How long the fixture server takes to accept an authored turn. */
// Long enough that the sending state reads as a state, not a flicker.
const SPACE_THREAD_FIXTURE_ACCEPT_DELAY = "700 millis" as const

/**
 * An in-memory Space Thread: every observer receives the current transcript
 * as its initial publication, each authored turn is appended and republished
 * live, the Space answers with a canned reply after a short beat, and
 * settings changes republish the transcript.
 */
export const makeSpaceThreadFixtureLayer = (
  transcripts: ReadonlyArray<SpaceThreadTranscript> = SPACE_THREAD_FIXTURE_TRANSCRIPTS,
  options?: {
    readonly transcriptFor?: (slug: string) => SpaceThreadTranscript | undefined
    readonly now?: () => Date
    /** Delay before the canned Space reply; `false` disables replies. */
    readonly replyDelay?: Duration.Input | false
    /** Delay before the server accepts an authored turn. */
    readonly acceptDelay?: Duration.Input
    /**
     * Appends a synthetic Space turn on this interval for as long as a Space
     * has an observer, so append and re-render behaviour can be watched.
     */
    readonly stream?:
      | {
          readonly every: Duration.Input
          /** Coalescing frame in milliseconds; 0 publishes every change. */
          readonly frame?: number | undefined
        }
      | undefined
    /**
     * Seeds every Space with this many synthetic turns ahead of its shipped
     * transcript, for exercising long histories.
     */
    readonly preload?: { readonly messages: number } | undefined
  },
): Layer.Layer<OuterClientSpaceThread> =>
  Layer.sync(OuterClientSpaceThread, () => {
    const now = options?.now ?? (() => new Date())
    const replyDelay = options?.replyDelay ?? SPACE_THREAD_FIXTURE_REPLY_DELAY
    const acceptDelay =
      options?.acceptDelay ?? SPACE_THREAD_FIXTURE_ACCEPT_DELAY
    const stream = options?.stream
    const frameMs =
      stream === undefined
        ? 0
        : (stream.frame ?? SPACE_THREAD_FIXTURE_PUBLISH_FRAME_MS)
    const preloaded = (transcript: SpaceThreadTranscript) => {
      const count = options?.preload?.messages ?? 0
      if (count <= 0) return transcript
      const slug = transcript.space.slug
      const sender =
        transcript.messages.find((message) => message.sender.id === "outer")
          ?.sender ?? spaceThread(slug)
      // One turn a second, ending just before the shipped transcript starts.
      const firstShipped = transcript.messages[0]?.sentAt
      const end =
        firstShipped === undefined ? now().getTime() : Date.parse(firstShipped)
      const history: Array<SpaceThreadMessage> = Array.from(
        { length: count },
        (_, index) => {
          const sentAt = new Date(end - (count - index) * 1_000)
          return {
            id: `${slug}-preload-${index + 1}`,
            sender,
            sentAt: sentAt.toISOString(),
            body: streamedBody(index + 1, sentAt),
            attachments: [],
          }
        },
      )
      return { ...transcript, messages: [...history, ...transcript.messages] }
    }
    const spaces = new Map<string, SpaceThreadFixtureState>(
      transcripts.map((transcript) => [
        transcript.space.slug,
        {
          transcript: {
            ...preloaded(transcript),
            threadRepliesSupported: true,
            reactionsSupported: true,
          },
          subscribers: new Set(),
          lastBroadcastAt: Number.NEGATIVE_INFINITY,
          broadcastPending: false,
        },
      ]),
    )
    let sequence = 0
    const requireSpace = (space: string) => {
      let state = spaces.get(space)
      if (state === undefined) {
        const transcript = options?.transcriptFor?.(space)
        if (transcript) {
          state = {
            transcript,
            subscribers: new Set(),
            lastBroadcastAt: Number.NEGATIVE_INFINITY,
            broadcastPending: false,
          }
          spaces.set(space, state)
        }
      }
      return state === undefined
        ? Effect.fail(spaceThreadUnavailable("space-not-found"))
        : Effect.succeed(state)
    }
    // What observers see: the newest stretch of the record, never the whole
    // thing, with the cursor for what lies before it. Clients fold each
    // publication into what they already hold.
    const tailOf = (state: SpaceThreadFixtureState): SpaceThreadTranscript => {
      const messages = state.transcript.messages
      const anchor = Math.max(0, messages.length - SPACE_THREAD_FIXTURE_TAIL)
      const first = messages[anchor]
      const counts = projectSpaceThreadReplyCounts(messages, true)
      return {
        ...state.transcript,
        runningRoots: spaceThreadRunningTaskCount(
          state.transcript.taskTrees ?? [],
        ),
        replyCounts: Object.fromEntries(counts),
        messages: messages.slice(anchor).map((message) => ({
          ...message,
          replyCount: counts.get(spaceThreadTargetKey(message.id)) ?? 0,
        })),
        ...(anchor > 0 && first !== undefined ? { earlier: first.id } : {}),
      }
    }
    const broadcast = (state: SpaceThreadFixtureState) =>
      Effect.gen(function* () {
        state.lastBroadcastAt = yield* Clock.currentTimeMillis
        const encoded = encodeTranscript(tailOf(state))
        yield* Effect.forEach(
          Array.from(state.subscribers),
          (subscriber) => subscriber.live(encoded),
          { discard: true },
        )
      })
    const publishTranscript = (state: SpaceThreadFixtureState) =>
      Effect.gen(function* () {
        // A trailing publication already scheduled will carry this change.
        if (state.broadcastPending) return
        const now = yield* Clock.currentTimeMillis
        if (frameMs <= 0 || now - state.lastBroadcastAt >= frameMs) {
          yield* broadcast(state)
          return
        }
        state.broadcastPending = true
        yield* Effect.forkDetach(
          Effect.sleep(`${frameMs} millis`).pipe(
            Effect.andThen(
              Effect.suspend(() => {
                state.broadcastPending = false
                return broadcast(state)
              }),
            ),
          ),
        )
      })
    const append = (
      state: SpaceThreadFixtureState,
      message: SpaceThreadMessage,
    ) => {
      state.transcript = {
        ...state.transcript,
        messages: [...state.transcript.messages, message],
      }
    }
    const voiceOf = (state: SpaceThreadFixtureState, space: string) =>
      state.transcript.messages.find((message) => message.sender.id === "outer")
        ?.sender ?? spaceThread(space)
    const streamTurns = (space: string, state: SpaceThreadFixtureState) =>
      Effect.gen(function* () {
        if (stream === undefined) return
        let turn = 0
        while (true) {
          yield* Effect.sleep(stream.every)
          turn += 1
          const sentAt = now()
          append(state, {
            id: `${space}-stream-${turn}`,
            sender: voiceOf(state, space),
            sentAt: sentAt.toISOString(),
            body: streamedBody(turn, sentAt),
            attachments: [],
          })
          yield* publishTranscript(state)
        }
      })
    const pendingReplies = new Set<string>()
    const accept = (state: SpaceThreadFixtureState, messageId: string) => {
      const authored = state.transcript.messages.find(
        (message) => message.id === messageId,
      )
      if (!authored) return
      state.transcript = {
        ...state.transcript,
        typing: [
          ...(state.transcript.typing ?? []),
          ...(pendingReplies.has(messageId)
            ? [
                {
                  id: messageId,
                  participant: voiceOf(state, state.transcript.space.slug),
                  ...(authored.reply
                    ? { replyToMessageId: authored.reply.messageId }
                    : {}),
                },
              ]
            : []),
        ],
        messages: state.transcript.messages.map((message) =>
          message.id === messageId ? { ...message, pending: false } : message,
        ),
      }
    }
    const settle = (state: SpaceThreadFixtureState, messageId: string) => {
      pendingReplies.delete(messageId)
      state.transcript = {
        ...state.transcript,
        typing: (state.transcript.typing ?? []).filter(
          (typing) => typing.id !== messageId,
        ),
      }
    }
    const setStartedTaskStatus = (
      state: SpaceThreadFixtureState,
      messageId: string,
      status: SpaceThreadTaskStatus,
    ) => {
      state.transcript = {
        ...state.transcript,
        messages: state.transcript.messages.map((message) =>
          message.id === messageId
            ? {
                ...message,
                delegations: message.delegations?.map((delegation) => ({
                  ...delegation,
                  status,
                })),
              }
            : message,
        ),
      }
    }
    const replyAfterStartingTask = (
      state: SpaceThreadFixtureState,
      space: string,
      authoredId: string,
      reply: () => void,
    ) =>
      Effect.gen(function* () {
        yield* Effect.sleep(FIXTURE_TASK_START_DELAY)
        settle(state, authoredId)
        const startedId = `${authoredId}-started`
        const taskId = `${authoredId}-task`
        state.transcript = { ...state.transcript, conversationRunning: true }
        append(state, {
          id: startedId,
          sender: voiceOf(state, space),
          sentAt: now().toISOString(),
          body: "",
          attachments: [],
          delegations: [
            {
              id: `${startedId}-create`,
              command: "create_task",
              spaceName: voiceOf(state, space).name,
              target: {
                taskId,
                space,
                rootId: taskId,
                shortId: taskId.slice(-4),
                title: "Look into it",
              },
              status: "running",
            },
          ],
        })
        yield* publishTranscript(state)
        yield* Effect.sleep(FIXTURE_TASK_REPLY_DELAY)
        reply()
        state.transcript = { ...state.transcript, conversationRunning: false }
        yield* publishTranscript(state)
        yield* Effect.sleep(FIXTURE_TASK_FINISH_DELAY)
        setStartedTaskStatus(state, startedId, "finished")
        yield* publishTranscript(state)
      })
    const documentWatchers = new Map<string, Set<Queue.Queue<void>>>()
    const { documentsEnabled, ...apps } = makeSpaceAppsFixture({
      onChange: (space) => {
        for (const watcher of documentWatchers.get(space) ?? [])
          Queue.offerUnsafe(watcher, undefined)
      },
    })
    const documentsOf = (space: string) => ({
      ...fixtureDocuments(space),
      enabled: documentsEnabled(space),
    })
    const endTask = (
      space: string,
      task: string,
      status: "finished" | "canceled",
    ) =>
      Effect.gen(function* () {
        const state = yield* requireSpace(space)
        const roots = state.transcript.taskTrees ?? []
        if (!roots.some((root) => root.id === task))
          return yield* Effect.fail(
            spaceThreadUnavailable("thread-unavailable"),
          )
        const endedAt = now().toISOString()
        state.transcript = {
          ...state.transcript,
          taskTrees: roots.map((root) =>
            root.id === task
              ? {
                  ...root,
                  status,
                  updatedAt: endedAt,
                  ...(root.thread === undefined
                    ? {}
                    : {
                        thread: {
                          ...root.thread,
                          status,
                          resolved: true,
                        },
                      }),
                }
              : root,
          ),
        }
        yield* publishTranscript(state)
        return undefined
      })
    const steerTask = (input: {
      readonly space: string
      readonly task: string
      readonly body: string
      readonly attachments: ReadonlyArray<SpaceThreadAttachment>
      readonly replyTo: SpaceThreadReply | undefined
      readonly clientMessageId: string | undefined
    }) =>
      Effect.gen(function* () {
        const state = yield* requireSpace(input.space)
        const roots = state.transcript.taskTrees ?? []
        if (!roots.some((root) => root.id === input.task))
          return yield* Effect.fail(
            spaceThreadUnavailable("thread-unavailable"),
          )
        sequence += 1
        const sentAt = now().toISOString()
        state.transcript = {
          ...state.transcript,
          taskTrees: roots.map((root) =>
            root.id === input.task
              ? {
                  ...root,
                  updatedAt: sentAt,
                  turns: [
                    ...(root.turns ?? []),
                    {
                      id: `${input.task}:steer-${sequence}`,
                      body: input.body,
                      sentAt,
                      fromPerson: true,
                      attachments: input.attachments,
                      reply: input.replyTo,
                      ...(input.clientMessageId === undefined
                        ? {}
                        : { clientMessageId: input.clientMessageId }),
                    },
                  ],
                }
              : root,
          ),
        }
        yield* publishTranscript(state)
        return undefined
      })
    const reactInTaskThread = (input: {
      readonly space: string
      readonly task: string
      readonly messageId: string
      readonly emoji: string
    }) =>
      Effect.gen(function* () {
        const state = yield* requireSpace(input.space)
        const roots = state.transcript.taskTrees ?? []
        const thread = fixtureThreadTask(roots, input.task)
        const held = [
          ...(thread?.turns ?? []),
          ...(thread?.messages ?? []),
        ].find((item) => item.id === input.messageId)
        if (held === undefined)
          return yield* Effect.fail(
            spaceThreadUnavailable("thread-unavailable"),
          )
        const reactions = toggledFixtureReactions(
          held.reactions ?? [],
          input.emoji,
        )
        state.transcript = {
          ...state.transcript,
          taskTrees: reactedFixtureTasks(roots, {
            task: input.task,
            messageId: input.messageId,
            reactions,
          }),
        }
        yield* publishTranscript(state)
        return reactions
      })
    const service: OuterClientSpaceThreadService = {
      ...makeSpaceVmFixture({ now }),
      ...apps,
      call: ({ space, operation }) =>
        Effect.gen(function* () {
          const state = yield* requireSpace(space)
          if (state.transcript.realtimeVoiceEnabled !== true)
            return yield* Effect.fail(
              spaceThreadUnavailable("thread-unavailable"),
            )
          const current = state.transcript.call
          if (operation === "hang-up" && current?.status === "connected") {
            const endedAt = yield* Clock.currentTimeMillis
            sequence += 1
            state.transcript = {
              ...state.transcript,
              messages: [
                ...state.transcript.messages,
                {
                  id: `${space}-call-${sequence}`,
                  sender:
                    state.transcript.viewer ?? SPACE_THREAD_FIXTURE_VIEWER,
                  sentAt: now().toISOString(),
                  body: "Call ended",
                  callSummary: {
                    durationSeconds: Math.max(
                      0,
                      Math.floor((endedAt - current.connectedAt) / 1000),
                    ),
                  },
                  attachments: [],
                },
              ],
            }
          }
          if (
            (operation === "toggle-mute" || operation === "toggle-speaker") &&
            current === undefined
          )
            return yield* Effect.fail(
              spaceThreadUnavailable("thread-unavailable"),
            )
          state.transcript = {
            ...state.transcript,
            call:
              operation === "hang-up"
                ? undefined
                : operation === "toggle-mute" && current !== undefined
                  ? { ...current, muted: !current.muted }
                  : operation === "toggle-speaker" && current !== undefined
                    ? { ...current, speaker: !(current.speaker ?? true) }
                    : (current ?? { status: "calling", muted: true }),
          }
          return yield* publishTranscript(state)
        }),
      observeDocuments: ({ space, publish }) =>
        Effect.gen(function* () {
          yield* requireSpace(space)
          const changes = yield* Queue.unbounded<void>()
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              const watchers = documentWatchers.get(space) ?? new Set()
              watchers.add(changes)
              documentWatchers.set(space, watchers)
            }),
            () =>
              Effect.sync(() => {
                const watchers = documentWatchers.get(space)
                watchers?.delete(changes)
                if (watchers?.size === 0) documentWatchers.delete(space)
              }),
          )
          yield* publish.initial(documentsOf(space))
          yield* publish.drain
          yield* Effect.forever(
            Queue.take(changes).pipe(
              Effect.flatMap(() => publish.live(documentsOf(space))),
            ),
          )
        }),
      observePluginViews: ({ space, publish }) =>
        Effect.gen(function* () {
          yield* requireSpace(space)
          yield* publish.initial(fixturePluginViews(space))
          yield* publish.drain
          return yield* Effect.never
        }),
      observePluginViewPage: ({ space, pluginId, pageId, publish }) =>
        Effect.gen(function* () {
          yield* requireSpace(space)
          yield* publish.initial(fixturePluginViewPage(space, pluginId, pageId))
          yield* publish.drain
          return yield* Effect.never
        }),
      observe: ({ space, publish }) =>
        Effect.gen(function* () {
          const state = yield* requireSpace(space)
          // The fixture has no replay history: the initial tail is all the
          // observer needs, so it drains straight into live.
          yield* publish.initial(encodeTranscript(tailOf(state)))
          state.subscribers.add(publish)
          if (state.transcript.realtimeVoiceEnabled === true) {
            yield* Effect.forever(
              Effect.gen(function* () {
                yield* Effect.sleep("2 seconds")
                const call = state.transcript.call
                if (call?.status !== "calling") return
                const connectedAt = yield* Clock.currentTimeMillis
                state.transcript = {
                  ...state.transcript,
                  call: { ...call, status: "connected", connectedAt },
                }
                yield* publishTranscript(state)
              }),
            ).pipe(Effect.forkScoped)
          }
          // One stream per Space, alive from the first observer to the last.
          if (stream !== undefined && state.streamer === undefined) {
            state.streamer = yield* Effect.forkDetach(streamTurns(space, state))
          }
          yield* Effect.addFinalizer(() =>
            Effect.gen(function* () {
              state.subscribers.delete(publish)
              const streamer = state.streamer
              if (state.subscribers.size === 0 && streamer !== undefined) {
                state.streamer = undefined
                yield* Fiber.interrupt(streamer)
              }
            }),
          )
          yield* publish.drain
          // An observer stays open for its whole lifetime; completing here
          // would end the observation, so wait for the observer scope to close.
          yield* Effect.never
        }),
      history: ({ space, before }) =>
        Effect.gen(function* () {
          const state = yield* requireSpace(space)
          const messages = state.transcript.messages
          const index = messages.findIndex((message) => message.id === before)
          // An unknown cursor, or the first message, has nothing before it.
          if (index <= 0) {
            return {
              version: 1,
              space,
              messages: [],
            } satisfies SpaceThreadHistoryPage
          }
          const start = Math.max(0, index - SPACE_THREAD_FIXTURE_PAGE)
          const counts = projectSpaceThreadReplyCounts(messages, true)
          const page = messages.slice(start, index).map((message) => ({
            ...message,
            replyCount: counts.get(spaceThreadTargetKey(message.id)) ?? 0,
          }))
          const first = page[0]
          return {
            version: 1,
            space,
            messages: page,
            ...(start > 0 && first !== undefined ? { earlier: first.id } : {}),
          } satisfies SpaceThreadHistoryPage
        }),
      react: ({ space, messageId, target, emoji, task }) =>
        Effect.gen(function* () {
          if (task !== undefined)
            return yield* reactInTaskThread({ space, task, messageId, emoji })
          const state = yield* requireSpace(space)
          const message = state.transcript.messages.find(
            (item) => item.id === messageId,
          )
          if (message === undefined || emoji.length === 0 || emoji.length > 32)
            return yield* Effect.fail(
              spaceThreadUnavailable("thread-unavailable"),
            )
          if (!spaceThreadTargetExists(message, target))
            return yield* Effect.fail(
              spaceThreadUnavailable("thread-unavailable"),
            )
          const reactions = toggledFixtureReactions(
            projectSpaceThreadTarget(message, target).reactions ?? [],
            emoji,
          )
          state.transcript = {
            ...state.transcript,
            messages: state.transcript.messages.map((item) =>
              updateSpaceThreadReaction(item, {
                messageId,
                target,
                reactions,
              }),
            ),
          }
          yield* publishTranscript(state)
          return reactions
        }),
      submitConfigDraft: (input) =>
        Effect.succeed({
          outcome: {
            outcome: "applied" as const,
            summary: "Saved the change",
            values: input.values,
          },
          answered: true,
        }),
      answerAsk: (input) =>
        Effect.gen(function* () {
          const {
            space,
            interactionRequestId,
            locationAnswer,
            optionId,
            ownAnswer,
          } = yield* Schema.decodeUnknownEffect(
            SpaceThreadAskAnswerInputSchema,
          )(input).pipe(
            Effect.mapError(() => spaceThreadUnavailable("thread-unavailable")),
          )
          const state = yield* requireSpace(space)
          const request = state.transcript.messages.find(
            (message) =>
              message.ask?.interactionRequestId === interactionRequestId,
          )
          const ask = request?.ask
          const answer =
            optionId !== undefined
              ? { kind: "choice" as const, optionId }
              : ownAnswer !== undefined
                ? { kind: "own_words" as const, text: ownAnswer }
                : undefined
          if (
            ask !== undefined &&
            ask.answer === undefined &&
            ask.locationFieldId === undefined &&
            answer !== undefined
          ) {
            state.transcript = {
              ...state.transcript,
              messages: state.transcript.messages.map((message) =>
                message.ask?.interactionRequestId === interactionRequestId
                  ? { ...message, ask: { ...ask, answer } }
                  : message,
              ),
            }
            yield* publishTranscript(state)
            return "answered" as const
          }
          if (
            request === undefined ||
            locationAnswer === undefined ||
            request.ask?.locationFieldId !== locationAnswer.fieldId
          )
            return yield* Effect.fail(
              spaceThreadUnavailable("thread-unavailable"),
            )
          const location = locationAnswer.value
          state.transcript = {
            ...state.transcript,
            messages: state.transcript.messages.map((message) => {
              if (message.id !== request.id) return message
              const { ask: _ask, ...answered } = message
              return answered
            }),
          }
          sequence += 1
          const answerId = `${space}-location-answer-${sequence}`
          append(state, {
            id: answerId,
            sender: state.transcript.viewer ?? SPACE_THREAD_FIXTURE_VIEWER,
            sentAt: now().toISOString(),
            body:
              location === null ? "Not now." : "Here’s my current location.",
            attachments:
              location === null ? [] : [currentLocationAttachment(location)],
            reply: {
              messageId: request.id,
              senderName: request.sender.name,
              sentAt: request.sentAt,
              excerpt: request.body,
            },
          })
          append(state, {
            id: `${answerId}-reply`,
            sender: voiceOf(state, space),
            sentAt: now().toISOString(),
            body:
              location === null
                ? "No problem. Tell me a city or neighborhood to search instead."
                : "Thanks—I can use this location to look nearby.",
            attachments: [],
          })
          yield* publishTranscript(state)
          return "answered" as const
        }),
      settle: ({ space, task }) => endTask(space, task, "finished"),
      cancel: ({ space, task }) => endTask(space, task, "canceled"),
      servedPort: (port) =>
        Effect.succeed({
          state: "open" as const,
          web: true,
          listens: `localhost:${String(port.port)}`,
          url: `http://localhost:${String(port.port)}/`,
          address: null,
          reason: null,
        }),
      send: ({ space, task, body, attachments, replyTo, clientMessageId }) =>
        Effect.gen(function* () {
          if (task !== undefined)
            return yield* steerTask({
              space,
              task,
              body,
              attachments,
              replyTo,
              clientMessageId,
            })
          const state = yield* requireSpace(space)
          const parent =
            replyTo === undefined
              ? undefined
              : state.transcript.messages.find(
                  (message) => message.id === replyTo.messageId,
                )
          if (
            replyTo !== undefined &&
            (parent === undefined ||
              !spaceThreadTargetExists(parent, replyTo.target))
          )
            return yield* Effect.fail(
              spaceThreadUnavailable("thread-unavailable"),
            )

          sequence += 1
          const citations = citedTaskIds(body).flatMap((taskId) => {
            const root = state.transcript.taskTrees?.find(
              (taskTree) => taskTree.id === taskId,
            )
            if (root === undefined) return []
            const citation: Types.Mutable<SpaceThreadCitation> = {
              taskId,
              space,
              rootId: root.id,
              shortId: root.shortId,
            }
            if (root.title !== undefined) citation.title = root.title
            if (root.status !== undefined) citation.status = root.status
            return [citation]
          })
          const authored: SpaceThreadMessage = {
            reply:
              parent === undefined
                ? undefined
                : {
                    messageId: parent.id,
                    target: replyTo?.target,
                    senderName: parent.sender.name,
                    sentAt: parent.sentAt,
                    excerpt: spaceThreadMessageExcerpt(parent, replyTo?.target),
                  },
            id: `${space}-authored-${sequence}`,
            clientMessageId,
            sender: SPACE_THREAD_FIXTURE_VIEWER,
            sentAt: now().toISOString(),
            body,
            attachments,
            citations,
            // The server has not accepted the turn yet.
            pending: replyDelay !== false ? true : undefined,
          }
          append(state, authored)
          if (replyDelay !== false) pendingReplies.add(authored.id)
          yield* publishTranscript(state)
          if (replyDelay === false) return undefined
          const reply = () => {
            settle(state, authored.id)
            append(state, {
              id: `${authored.id}-reply`,
              sender: voiceOf(state, space),
              sentAt: now().toISOString(),
              body: cannedReply(body),
              reply: {
                messageId: authored.id,
                senderName: authored.sender.name,
                sentAt: authored.sentAt,
                excerpt: body,
              },
              attachments: [],
              citations,
            })
          }
          yield* Effect.forkDetach(
            STARTS_FIXTURE_TASK.test(body)
              ? replyAfterStartingTask(state, space, authored.id, reply)
              : Effect.sleep(replyDelay).pipe(
                  Effect.andThen(
                    Effect.suspend(() => {
                      reply()
                      return publishTranscript(state)
                    }),
                  ),
                ),
          )
          yield* Effect.sleep(acceptDelay)
          accept(state, authored.id)
          yield* publishTranscript(state)
          return undefined
        }),
      updateSettings: ({ space, patch }) =>
        Effect.gen(function* () {
          const state = yield* requireSpace(space)
          const {
            displayName,
            spaceAvatar,
            spaceColor: color,
            speakerIdentity,
            ...settings
          } = patch
          const identity = {
            ...state.transcript.space,
            ...(displayName === undefined ? {} : { name: displayName }),
          }
          const { avatar: _avatar, ...withoutAvatar } = identity
          const avatared =
            spaceAvatar === undefined
              ? identity
              : spaceAvatar === null
                ? withoutAvatar
                : { ...identity, avatar: spaceAvatar }
          const palette = Schema.decodeUnknownOption(
            OuterIdentityColorIdSchema,
          )(color)
          const colored = Option.isSome(palette)
            ? { ...avatared, color: palette.value }
            : avatared
          state.transcript = {
            ...state.transcript,
            space: colored,
            settings: {
              ...state.transcript.settings,
              ...settings,
              ...(speakerIdentity === undefined ? {} : { speakerIdentity }),
            },
            messages: state.transcript.messages.map((message) =>
              message.sender.id === "outer"
                ? {
                    ...message,
                    sender: {
                      ...message.sender,
                      name: colored.name,
                      ...(colored.color === undefined
                        ? {}
                        : { color: colored.color }),
                    },
                  }
                : message,
            ),
          }
          yield* publishTranscript(state)
        }),
    }
    return service
  })
