import { Schema } from "effect"

export const TaskWhenBusySchema = Schema.Literals([
  "steer",
  "followUp",
  "reject",
]).annotate({
  identifier: "TaskWhenBusy",
  description:
    'When a message to a Task that is running is taken: "steer" (the default) steers the running Attempt; "followUp" is recorded at once and read by the Task\'s next Attempt, which starts when the current one ends, and the Task does not settle while one is unread; "reject" refuses the message with task_busy and records nothing while an Attempt runs. A Task that is not running takes any of them at once.',
})
export type TaskWhenBusy = Schema.Schema.Type<typeof TaskWhenBusySchema>

export const TaskBusyRefusalCode = "task_busy" as const
