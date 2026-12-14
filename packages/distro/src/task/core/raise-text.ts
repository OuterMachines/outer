import type { Question } from "@outer/gate/contracts/question"
import type { RaiseRecord } from "@outer/gate/contracts/raise"

const RAISE_DISMISS_FIELD_ID = "action" as const
const RAISE_DISMISS_OPTION_ID = "dismiss" as const

function timesText(count: number) {
  return count > 1 ? ` (${count} times while open)` : ""
}

type RaiseCatcherNames = ReadonlyMap<string, string>

function passedOnLines(raise: RaiseRecord, names: RaiseCatcherNames) {
  const passed = raise.route.filter((step) => step.outcome !== undefined)
  return passed.length === 0
    ? []
    : [
        "Passed on so far:",
        ...passed.map(
          (step) =>
            `- "${names.get(step.catcherTaskId) ?? "a Task"}" ${step.outcome === "passed_on" ? "passed it on" : step.outcome === "silent" ? "ended its turn without handling it" : step.outcome === "timed_out" ? "stayed busy past the deadline" : step.outcome === "crashed" ? "could not take it" : "handled it"}${step.reason === undefined ? "" : `: ${step.reason}`}`,
        ),
      ]
}

export function raiseTurnText(input: {
  readonly raise: RaiseRecord
  readonly raiserName: string
  readonly names: RaiseCatcherNames
}) {
  const { raise } = input
  return [
    `"${input.raiserName}" raised a problem${timesText(raise.count)}: ${raise.summary}`,
    ...(raise.detail === undefined || raise.detail.trim() === ""
      ? []
      : [raise.detail.trim()]),
    ...passedOnLines(raise, input.names),
    `Deal with it if you can, then call tools.tasks.raise with {"raiseId": "${raise.raiseId}", "handled": true, "note": "<what you did>"}. Otherwise pass it on with tools.tasks.raise {"raiseId": "${raise.raiseId}", "passOn": true, "reason": "<why>"}; add "to" with a person's context identity id to choose who hears it when it reaches a person. Ending your turn without either passes it on, and so does staying busy with it for five minutes.`,
  ].join("\n")
}

export function raiseCardQuestion(input: {
  readonly raise: RaiseRecord
  readonly raiserName: string
}): Question {
  const { raise } = input
  return {
    title: `${input.raiserName}: ${raise.summary}`,
    prompt: [
      `"${input.raiserName}" raised a problem${timesText(raise.count)} that nothing in the Space handled: ${raise.summary}`,
      ...(raise.detail === undefined || raise.detail.trim() === ""
        ? []
        : [raise.detail.trim()]),
      ...raise.route.flatMap((step) =>
        step.reason === undefined ? [] : [`Passed on: ${step.reason}`],
      ),
    ].join("\n\n"),
    fields: [
      {
        kind: "choice",
        id: RAISE_DISMISS_FIELD_ID,
        label: "When you have seen it",
        options: [{ id: RAISE_DISMISS_OPTION_ID, label: "Dismiss" }],
      },
    ],
  }
}

export function raiseConversationText(input: {
  readonly raise: RaiseRecord
  readonly raiserName: string
  readonly recipientIsYourPerson: boolean
  readonly names: RaiseCatcherNames
}) {
  const { raise } = input
  return [
    `"${input.raiserName}" raised a problem${timesText(raise.count)} that nothing in the Space handled, and it reached ${input.recipientIsYourPerson ? "your person" : "a person"} through you: ${raise.summary}`,
    ...(raise.detail === undefined || raise.detail.trim() === ""
      ? []
      : [raise.detail.trim()]),
    ...passedOnLines(raise, input.names),
    "No card was put in front of them, so they only hear of it from you. Deal with it for them: fix it yourself with tools.tasks.create or tools.tasks.update when you can. When they need to know or act, tell them in a line or two, in plain words, what is wrong and what to do, and put up the form or question that lets them do it. Never quote ids or this message, and say nothing when nothing is needed.",
    `Once it has been dealt with, or the person says to leave it, call tools.tasks.raise with {"raiseId": "${raise.raiseId}", "handled": true, "note": "<what was done>"}. Only you can: a Task you created for it cannot.`,
  ].join("\n")
}
