import type { AdmitSubmissionTaskPlan } from "@outer/gate/contracts/admit-submission"
import { detachedText } from "#outer/util/detached-text"
import type { TaskForkedTurns } from "@outer/gate/contracts/task-execution"
import {
  type TaskCreateNode,
  taskCreateNodeDetached,
} from "@outer/gate/contracts/task-graph"
import { taskStatusLineOf } from "@outer/gate/contracts/task"
import type { Types } from "effect"

const TASK_TITLE_MAX_LENGTH = 80

export function startFolderRefusalText(key: string, folder: string) {
  return `start_folder_refused: Task ${key} names ${folder} to start in, which is not one of this Space's folder Folders; name one by its folder name, or leave folder out to start in the Space folder.`
}

export function startFolderElsewhereText(key: string) {
  return `start_folder_refused: Task ${key} works in its creator's copy, with place "<place>:parent", so it takes no folder to start in.`
}

export function taskTitleLineOf(text: string) {
  const line =
    text
      .split("\n")
      .map((part) => part.replace(/\s+/g, " ").trim())
      .find((part) => part.length > 0) ?? text.trim()
  return line.length > TASK_TITLE_MAX_LENGTH
    ? `${detachedText(line.slice(0, TASK_TITLE_MAX_LENGTH - 1).trimEnd())}…`
    : detachedText(line)
}

export function taskTitleOf(node: Pick<TaskCreateNode, "title" | "goal">) {
  if (node.title !== undefined) return node.title
  return taskTitleLineOf(node.goal.statement)
}

export function nodeTaskPlan(input: {
  readonly node: TaskCreateNode
  readonly forkTurns: TaskForkedTurns | undefined
  readonly child: boolean
}): Types.Mutable<AdmitSubmissionTaskPlan> {
  const node = input.node
  const plan: Types.Mutable<AdmitSubmissionTaskPlan> = {
    goal: node.goal,
    title: taskTitleOf(node),
  }
  const statusLine = taskStatusLineOf(node.statusLine)
  if (statusLine !== undefined) plan.statusLine = statusLine
  if (node.instructions !== undefined) plan.instructions = node.instructions
  if (node.budgets !== undefined) plan.budgets = node.budgets
  const detached = input.child
    ? taskCreateNodeDetached(node)
    : (node.detached ?? false)
  if (node.detached !== undefined || detached) plan.detached = detached
  if (node.wake !== undefined) plan.wake = node.wake
  if (node.tools !== undefined) plan.tools = node.tools
  if (node.executor !== undefined) plan.executor = node.executor
  if (node.standing !== undefined) plan.standing = node.standing
  if (node.triggers !== undefined) plan.triggers = node.triggers
  if (node.cwd !== undefined) plan.cwd = node.cwd
  if (node.outwardEffects !== undefined)
    plan.outwardEffects = node.outwardEffects
  if (node.reach !== undefined) plan.reach = node.reach
  if (input.forkTurns !== undefined) plan.forkTurns = input.forkTurns
  return plan
}
