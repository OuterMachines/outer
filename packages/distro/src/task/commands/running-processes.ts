import { redactCredentialTextForModel } from "@outer/utils/credential-text"
import { Effect } from "effect"
import type { DeclaredJobHost } from "#outer/execution-host/declared-job-peer"
import { jobLookup } from "#outer/execution-host/declared-job-store"
import { TaskVerbRejection } from "#outer/task/errors"

export function jobProcesses(
  host: DeclaredJobHost["Service"] | undefined,
  taskId: string,
  now: number,
) {
  if (!host) return Effect.succeed([])
  return host.control({ taskId, mode: "check" }).pipe(
    Effect.map((jobs) =>
      jobs.map(({ request, startedAt }) => {
        const { workload } = request.job
        const command =
          workload.kind === "command" ? workload.argv[0] : workload.tool
        const seconds = Math.max(
          0,
          Math.round((now - (startedAt ?? now)) / 1000),
        )
        return (
          "- " +
          command +
          " in " +
          request.executor.placeId +
          " (job " +
          jobLookup(request).receiptId +
          ", running " +
          String(seconds) +
          " s)"
        )
      }),
    ),
  )
}

export function runningProcessRefusal(
  taskId: string,
  own: boolean,
  running: readonly string[],
  commands: readonly string[] = [],
  blockingHandles: readonly string[] = [],
) {
  if (
    running.length === 0 &&
    commands.length === 0 &&
    blockingHandles.length === 0
  )
    return undefined
  const listed = [...running, ...commands, ...blockingHandles].join("\n")
  const counted = [
    ...(running.length === 0
      ? []
      : [
          running.length === 1
            ? "a process Outer started"
            : `${String(running.length)} processes Outer started`,
        ]),
    ...(commands.length === 0
      ? []
      : [
          commands.length === 1
            ? "a command child"
            : `${String(commands.length)} command children`,
        ]),
    ...(blockingHandles.length === 0
      ? []
      : [
          blockingHandles.length === 1
            ? "an active handle that blocks settlement"
            : `${String(blockingHandles.length)} active handles that block settlement`,
        ]),
  ].join(" and ")
  const blockers = redactCredentialTextForModel(listed)
    .split("\n")
    .slice(0, 4)
    .map((line) => line.slice(0, 240))
    .join("\n")
  const commandsLine =
    commands.length === 0
      ? ""
      : own
        ? " A command child wakes you with its result when it finishes. You can cancel it by Task ID or use TaskStop for a background command."
        : ` A command child ends when it finishes, or when Task ${taskId} or the person cancels it.`
  return new TaskVerbRejection({
    reason: "processes_running",
    message: own
      ? `processes_running: You still have ${counted} running, so you did not settle:\n${listed}\nWait for each process to finish or stop it with the tool that started it.${commandsLine} Then settle again.`
      : `processes_running: Task ${taskId} still has ${counted} running, so it was not settled:\n${listed}\nWait for each process to finish or ask Task ${taskId} to stop it.${commandsLine} Then settle it again. Canceling Task ${taskId} ends them all.`,
    explanation:
      "processes_running: " +
      (own ? "You" : "Task " + taskId) +
      (own ? " still have " : " still has ") +
      counted +
      " running" +
      ".\n" +
      blockers +
      "\nWait for it to finish or stop it, then settle again.",
  })
}
