import type { TriggerSource } from "#services/trigger/protocol"

export type EventTriggerSource = Extract<
  TriggerSource,
  { readonly shape: "event" }
>

export type TurnTriggerSource = Extract<
  TriggerSource,
  { readonly shape: "turn" }
>

export const isEventTriggerSource = (
  source: TriggerSource,
): source is EventTriggerSource => source.shape === "event"

export const isTurnTriggerSource = (
  source: TriggerSource,
): source is TurnTriggerSource => source.shape === "turn"
