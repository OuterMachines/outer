import { TaskRunsAsSchema } from "@outer/gate/contracts/task-graph"
import { GatewayRecordSchema } from "@outer/gate/contracts/common"
import {
  OuterTaskToolInputSchemas,
  OuterTaskToolNames,
  outerTaskToolAddress,
  FolderResolutionsSchema,
  TaskFilesToHandSchema,
  ForwardedMessageIdsSchema,
  checkedOuterToolHelpExamples,
  publishedCreateTaskInputJsonSchema,
  publishedDraftConfigInputJsonSchema,
  publishedSendMessageInputJsonSchema,
  publishedToolInputJsonSchema,
  publishedUpdateTaskInputJsonSchema,
  outerToolHelpAnswer,
} from "@outer/gate/contracts/task-tools"
import { TaskWhenBusySchema } from "@outer/gate/contracts/task-intake"
import type { AttemptStartInput } from "@outer/gate/contracts/invocation"
import {
  decodePublishedCallable,
  fittedOuterToolDescription,
  type PublishedCallable,
} from "@outer/services/tool"
import { configDraftCatalog } from "@outer/gate/contracts/config-draft"
import { Option, Schema } from "effect"
import {
  type TaskVerbName,
  taskVerbOutputSchema,
} from "#outer/task/composition/task-verb-outputs"

const TaskVerbProviderId = "task-verbs"

checkedOuterToolHelpExamples()

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))

export const TaskTurnInputSchema = Schema.Struct({
  taskId: Schema.optional(NonEmptyString),
  text: Schema.optional(NonEmptyString),
  key: Schema.optional(NonEmptyString),
  whenBusy: Schema.optional(TaskWhenBusySchema),
  interrupt: Schema.optional(Schema.Boolean),
  files: Schema.optional(TaskFilesToHandSchema),
  forward: Schema.optional(ForwardedMessageIdsSchema),
  runsAs: Schema.optional(TaskRunsAsSchema),
})

export const TaskControlInputSchema = Schema.Struct({
  taskId: Schema.optional(NonEmptyString),
  reason: NonEmptyString,
})

export const TaskAnswerInputSchema = Schema.Struct({
  taskId: NonEmptyString,
  answer: GatewayRecordSchema,
  personMessage: Schema.optional(NonEmptyString),
})

export const FolderMergeInputSchema = Schema.Struct({
  taskId: Schema.optional(NonEmptyString),
  paths: Schema.optional(Schema.Array(NonEmptyString)),
  preview: Schema.optional(Schema.Boolean),
  resolve: Schema.optional(FolderResolutionsSchema),
  options: Schema.optional(Schema.Record(Schema.String, NonEmptyString)),
})

export const TaskSettleInputSchema = Schema.Struct({
  taskId: Schema.optional(NonEmptyString),
  discard: Schema.optional(Schema.Boolean),
})

export const FolderRebaseInputSchema = Schema.Struct({
  taskId: NonEmptyString,
  note: NonEmptyString,
})

function verbCallable(input: {
  readonly name: TaskVerbName
  readonly description: string
  readonly effects: "read_only" | "mutating"
  readonly inputSchema: object
}) {
  return decodePublishedCallable({
    schemaVersion: 1,
    kind: "published_callable",
    protocol: { id: "outer.tool", version: "1.0.0" },
    address: outerTaskToolAddress(input.name),
    name: input.name,
    description: fittedOuterToolDescription({
      tool: input.name,
      description: input.description,
    }),
    effects: input.effects,
    consequence: "inconsequential",
    inputSchema: input.inputSchema,
    outputSchema: taskVerbOutputSchema(input.name),
    authority: { kind: "preflight" },
    provenance: {
      publisher: {
        kind: "dynamic_source",
        sourceKind: "runtime_provider",
        sourceId: TaskVerbProviderId,
        providerId: TaskVerbProviderId,
        sourceAddress: `outer://system/task/dynamic-sources/runtime-provider/${TaskVerbProviderId}`,
      },
    },
    visibility: "system",
  })
}

const CreateTaskCallable = verbCallable({
  name: OuterTaskToolNames.createTask,
  effects: "mutating",
  description: `Create Tasks in one Space, admitted or refused together: parts of your work to run at the same time, on another machine, as a check or to merge; new root Tasks; or Tasks in another Space. Use tools.tasks.spawn for a single independent agent. Keep small, coupled steps in this Task. nodes is a flat list: each node has its own key, parent names its parent node by key, and dependsOn names nodes by key or existing Tasks by id or short id. A node with no parent is your own child unless the call sets parent, roots or space, and a node with child nodes starts only after they settle. Parts, then a summary: nodes "api" and "ui", and "report" with "dependsOn": ["api", "ui"]. A child knows only what you give it, so its goal says everything it needs. Its node can narrow your tools and budgets. It starts with the Space’s default model and Places. Set model or place on a child to override its defaults. Your children's results wake you after your turn ends, at once when one fails, unless a node sets resultsTo; a result over 2 KB arrives as a preview with a releaseRef for tools.tasks.read. A child that ends its turn without settling is done, its changes unmerged on its branch: settle it, follow it up, merge its changes with tools.files.task or cancel it. A card a Task below you shows the person also reaches you as a turn: the person already sees it, so say at most one line and never quote its ids. The outer-docs skill's create-task reference covers the rest: building on another Task's branch, continuing a closed Task, new roots and other Spaces, recurring actions, budgets and every field.`,
  inputSchema: publishedCreateTaskInputJsonSchema(),
})

const UpdateTaskCallable = verbCallable({
  name: OuterTaskToolNames.updateTask,
  effects: "mutating",
  description: `Act on a task, yourself unless taskId names another, with one action. message: a turn on the task, steering it while it runs or resuming it when stopped or waiting, its goal unchanged; interrupt true stops a running Attempt first so the message lands right away without waiting for an in-flight command to finish; a closed task takes none, so carry on from it with tools.tasks.create continues. stop: ends its current Attempt and leaves it open, its dependents waiting, until a message resumes it. cancel: ends it for good; its Attempts are torn down and the Tasks waiting on it are told. settle: yourself when this turn ends, or a Task below you that is done, never while it has changes not merged or thrown away unless discard is true, which drops any unmerged folder changes on the branch (still refusing while a merge waits to land); or a question task, with the answer. Settled is final, and settling a Task also settles the done Tasks below it; a Task another Task waits on without being its parent settles when its turn ends. open_port: opens for the person a port of a server the task runs, yourself or a Task below you, with web true for a web page; its answer gives the port's reference ({taskId, placeId, port}) for tools.tasks.sendMessage's links and whether anything listens there yet, and waitSeconds waits up to that many seconds for it to listen or returns immediately if the target Task stops or ends. close_port closes one. add_trigger: gives yourself or a Task below you a trigger, as trigger says; remove_trigger removes one by key. Use tools.files.task for changes to files.`,
  inputSchema: publishedUpdateTaskInputJsonSchema(),
})

const TaskFilesCallable = verbCallable({
  name: OuterTaskToolNames.taskFiles,
  effects: "mutating",
  description: `Look at and change a Task's files: your own, another Task's by taskId, or the Folder alone with origin true. Paths are relative to your Task folder, and what a Folder ignores is left out. You have your own branch of each Folder you change, from your first checkout or write, and the Folder changes only when you merge. read (a page of lines at a time), list (with glob, every folder below) and search (a regular expression in text files) run nothing, and each answer says what it shows and at which of the Folder's versions: your working copy where that part is checked out, otherwise the Folder as it is now with your changes laid over it. Any Task your person can see can be read, a lighter way to look at its work than a child. write, edit (exact text) and remove change your working copy where there is one, and otherwise your branch on the Gateway, with no checkout and nothing copied: tools.files.task and tools.tasks.sendMessage see the change at once, commands once you check out. Such a change is based on the version you last read, comes along when you check out, and is never pulled: if the Folder changed the same lines, merge says so; read the file with origin true, write it again and merge. checkout makes a working copy of your branch of what folders names, your changes with it, in the Place you name or the Place selected for this Attempt, and nothing else goes there: call it before you change files with another tool or a command, which see none of your files until then, and name only what the work needs. With taskId, checkout and fetch start from another Task's branch: your merge then goes back into that branch and wakes that Task, or into the Folder once it has nothing unmerged left. fetch brings a commit in under a name your git or jj uses, changes no file and lists what changed since your base. pull fetches and merges what the Folder changed into your working copy, keeping your changes and combining edits to different lines: all of it or, when something clashes, nothing; with commits of your own on an older commit it stops after the fetch for you to rebase or merge them. sync takes what a process still running in a place changed since its command returned. merge lands your changes, a done Task's below you, or only the paths named, when you call it, and answers with what landed or why not: call it when your changes belong in the Folder, and again for edits made after it. What has to wait, such as a change your person must approve or a Folder on a computer that is off, lands later exactly as it is at the call, and the answer says so. A clash changes nothing in that Folder and returns the clashing paths. save makes a version of your branch, such as v3, to come back to, and Outer makes one at the end of each turn that changed it; versions lists them, newest first; restore takes a whole Folder, or the files named, back to the base or to a version; drop deletes your branch of a Folder for good, or with options a named branch or bookmark.`,
  inputSchema: publishedToolInputJsonSchema(
    OuterTaskToolInputSchemas.task_files,
  ),
})

const SearchTasksCallable = verbCallable({
  name: OuterTaskToolNames.searchTasks,
  effects: "read_only",
  description: `Find tasks: in a Space conversation or a Task created for one of its turns, the Task of this Space and of every Space mounted beneath it in the author's tree, within the author's visibility; elsewhere, the Task of this Space. To resolve "it" or "that", list this root's Tasks and read the relevant one. With no query it lists them, most recently changed first; parent lists only the tasks created directly under one task. Returns each task's own, root Task and Space references, short id, title (when it has one), status, and pending questions.`,
  inputSchema: publishedToolInputJsonSchema(
    OuterTaskToolInputSchemas.search_tasks,
  ),
})

const SendMessageCallable = verbCallable({
  name: OuterTaskToolNames.sendMessage,
  effects: "mutating",
  description: `Send a message to a person (final text alone is never delivered) to this Task's thread unless to or channel says otherwise; use for answers, questions, or progress.
Never paste diffs or before/after code in text: save a .diff file under .outer/files/, attach in files, and summarize what changed; for merge previews, attach the file tools.files.task (action "merge", preview true) writes.
Put public web URLs/ports in links (opens in Outer's built-in browser pane on Desktop or their browser elsewhere; use links—or open_port + links for local servers—instead of tools.browser when asked to open a browser pane for the person) and artifacts/files in files; signed-in URLs (email, doc, ticket, PR) go inline in text as [Acme](https://…), never in links or bare. Never quote request IDs, Task IDs, local paths, localhost, or ports in prose.
In-app chips render live titles and open when clicked, so do not repeat the name: [cite:<fullTaskId>], [space:<spaceId>] (from tools.tasks.search, .outer/account/spaces.json, or an applied change), [folder:<mentionHandle>] or [folder:<mentionHandle>/<path>] for a folder or file inside it (such as [folder:marketing/launch-kit.md], from .outer/account/folders.json), [place:<placeId>]. Person messages use the same chips.`,
  inputSchema: publishedSendMessageInputJsonSchema(),
})

const ReactCallable = verbCallable({
  name: OuterTaskToolNames.react,
  effects: "mutating",
  description: `Add or remove your emoji reaction on a message. Repeating an action never toggles it, and remove takes away only your own reaction.`,
  inputSchema: publishedToolInputJsonSchema(OuterTaskToolInputSchemas.react),
})

const RequestLocationCallable = verbCallable({
  name: OuterTaskToolNames.requestLocation,
  effects: "mutating",
  description: `Ask the person to share their location once, saying why in prompt. Outer offers device capture with a preview, and external channels accept a "latitude, longitude" reply. The person may decline; nothing is read silently or tracked. Device answers carry accuracy and capture time; typed coordinates do not.`,
  inputSchema: publishedToolInputJsonSchema(
    OuterTaskToolInputSchemas.request_location,
  ),
})

const DraftConfigCallable = verbCallable({
  name: OuterTaskToolNames.draftConfig,
  effects: "mutating",
  description: `Draft a change to the person's Spaces, folders, agents and models, model providers, computers, devices or plugins as a form in a message, pre-filled with your values: the person edits and submits it, and their submit makes the change as them; you change nothing. Prefer it to the Gateway API whenever a form below covers the change; a setting no form has, or a change asked for as a file edit, is an edit to the Space's files, such as .outer/space.json. Draft even with values unknown, leaving them for the person, rather than asking for them in text first. Read ids for target via the Gateway API using the outer CLI (outer-api, not tools.search): productPlugins.names lists every plugin, installed or not. Draft a change for an image you made yourself rather than handing it to another Task, which cannot read your files. Each draft is one form; several asked at once go in one call, with more. What the person did with each comes back as a turn: applied, the change made, so report it without reading it back, with a Space's spaceId for a [space:<spaceId>] chip; or discarded. The forms and their values: ${configDraftCatalog()}.`,
  inputSchema: publishedDraftConfigInputJsonSchema(),
})

const RaiseCallable = verbCallable({
  name: OuterTaskToolNames.raise,
  effects: "mutating",
  description: `Raise a problem you cannot deal with yourself, {summary, detail}, without naming who handles it. It goes up: an open Task above you first, then whatever the Space has catching problems, then the person's conversation in the Space, which deals with it for them; it becomes a card only when that conversation raised it itself. Raising it again while it is open only counts again. A run of yours that fails while nothing waits on you is raised for you, and your next successful run closes it. When a turn hands you a raise, deal with it and call {raiseId, handled: true, note}, or {raiseId, passOn: true, reason}, with to for whose conversation gets it; ending your turn without either passes it on. The conversation a problem reached closes it with {raiseId, handled: true, note}. A raise never comes back to the Task that raised it or anyone who passed it on, except the person's conversation at the end. Approvals and questions are never raised: ask the person with tools.tasks.sendMessage's question, or the Task above you with tools.tasks.create's question.`,
  inputSchema: publishedToolInputJsonSchema(OuterTaskToolInputSchemas.raise),
})

const PlacesCallable = verbCallable({
  name: OuterTaskToolNames.places,
  effects: "mutating",
  description:
    "List this Space’s Places and the one selected for this Attempt. See each computer, OS, shell, working copy, reachability, permissions, network access, tools, ports and VMs. A named call uses that Place without changing the Attempt’s default. The first operation that needs a VM holds it for this Task. To share a VM with another Task, list it with task and name the VM, for example firecracker@omarchy:vm-3k9. Each Task keeps its own branch. Use claim to hold a VM in advance or release to let it go. Settlement and cancellation release the Task’s holds. Outer discards a VM when its last holder lets go. Use wait to end the turn until a requested Place is available.",
  inputSchema: publishedToolInputJsonSchema(OuterTaskToolInputSchemas.places),
})

const ModelsCallable = verbCallable({
  name: OuterTaskToolNames.models,
  effects: "read_only",
  description: `List the Space’s harnesses, sign-ins, options and models. Use a returned model in tools.tasks.create.`,
  inputSchema: publishedToolInputJsonSchema(OuterTaskToolInputSchemas.models),
})

const SpacesCallable = verbCallable({
  name: OuterTaskToolNames.spaces,
  effects: "read_only",
  description: `The Spaces you can create Tasks in. With no space, it lists this Space and every Space mounted beneath it that the person can see, each with its name, slug, id and description, its default model in the form tools.tasks.create's model takes, and its places, each with its computer, its state as tools.places.list reports it (running, idle, asleep or unreachable), whether it is the default and why it cannot run now. With space, by id or slug, it reads that one Space: its rules (.outer/instructions.md and every .outer/rules/*.md, where orchestration.md names the model, reasoning and place each kind of work runs on), its places as tools.places.list describes them and its harnesses and models from tools.resources.models. Before you create one piece of work in another Space, read that Space and set tools.tasks.create's model and place to what the person named or its rules name; leave them out when that Space should plan the work itself. Reading a Space counts as reading its content.`,
  inputSchema: publishedToolInputJsonSchema(OuterTaskToolInputSchemas.spaces),
})

export const TaskVerbCallables: ReadonlyArray<PublishedCallable> = [
  CreateTaskCallable,
  UpdateTaskCallable,
  TaskFilesCallable,
  SearchTasksCallable,
  SendMessageCallable,
  ReactCallable,
  RequestLocationCallable,
  DraftConfigCallable,
  RaiseCallable,
  PlacesCallable,
  ModelsCallable,
  SpacesCallable,
]

export function taskVerbPublishedCallables(): ReadonlyArray<PublishedCallable> {
  return TaskVerbCallables
}

const AskedQuestionArgumentsSchema = Schema.Struct({
  question: Schema.Struct({
    fields: Schema.Array(Schema.Struct({ kind: Schema.String })),
  }),
})

export function asksQuestion(input: {
  readonly callable: PublishedCallable
  readonly arguments: AttemptStartInput["input"]
}) {
  if (
    outerToolHelpAnswer(input.callable.name, input.arguments).kind !==
    "not_help"
  )
    return false
  if (
    input.callable.address === RequestLocationCallable.address ||
    input.callable.address === DraftConfigCallable.address
  )
    return true
  if (
    input.callable.address !== CreateTaskCallable.address &&
    input.callable.address !== SendMessageCallable.address
  )
    return false
  const asked = Schema.decodeUnknownOption(AskedQuestionArgumentsSchema)(
    input.arguments,
  )
  return Option.isSome(asked)
}
