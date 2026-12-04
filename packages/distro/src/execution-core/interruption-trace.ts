import { Cause, Context, Option } from "effect"
import type { StackFrame } from "effect/References"

const FRAMES_SHOWN = 12

type TracedFrame = { readonly name: string; readonly at: string | null }

function framesOf(frame: StackFrame | undefined) {
  const frames: Array<TracedFrame> = []
  let current = frame
  while (current !== undefined && frames.length < FRAMES_SHOWN) {
    const at = current.stack()?.trim().split("\n")[0]?.trim() ?? null
    frames.push({ name: current.name, at: at === "" ? null : at })
    current = current.parent
  }
  return frames
}

export function interruptionTrace(cause: Cause.Cause<unknown>) {
  return cause.reasons.filter(Cause.isInterruptReason).map((reason) => {
    const annotations = Cause.reasonAnnotations(reason)
    return {
      byFiber: reason.fiberId ?? null,
      byFrames: framesOf(
        Option.getOrUndefined(
          Context.getOption(annotations, Cause.InterruptorStackTrace),
        ),
      ),
      interruptedAtFrames: framesOf(
        Option.getOrUndefined(Context.getOption(annotations, Cause.StackTrace)),
      ),
    }
  })
}
