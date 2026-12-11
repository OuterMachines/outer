/// <reference lib="dom" />

import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Queue,
  Schema,
  Semaphore,
} from "effect"

import type { ConstellationApplication } from "#contracts/application"
import {
  type ReactDomCommandKeymapV1,
  ReactDomCommandKeymapV1Schema,
} from "#contracts/react-dom-command-keymap"
import { dispatchApplicationCommand } from "#internal/application-action-access"
import { applicationPhysicalDefectRecipientFor } from "#internal/application-physical-defect-recipient"

const installedApplications = new WeakSet<object>()

interface ShortcutAdmission {
  readonly commandId: ReactDomCommandKeymapV1["entries"][number]["commandId"]
}

const decodeKeymap = (
  input: ReactDomCommandKeymapV1,
): ReactDomCommandKeymapV1 => {
  const decoded = Schema.decodeUnknownSync(ReactDomCommandKeymapV1Schema)(
    input,
    { onExcessProperty: "error" },
  )
  return Object.freeze({
    version: 1,
    entries: Object.freeze(
      decoded.entries.map((entry) =>
        Object.freeze({ ...entry, chord: Object.freeze({ ...entry.chord }) }),
      ),
    ),
  })
}

const chordKey = (event: KeyboardEvent): string =>
  `${event.code}:${Number(event.altKey)}:${Number(event.ctrlKey)}:${Number(event.metaKey)}:${Number(event.shiftKey)}`

const configuredChordKey = (
  chord: ReactDomCommandKeymapV1["entries"][number]["chord"],
): string =>
  `${chord.code}:${Number(chord.alt)}:${Number(chord.control)}:${Number(chord.meta)}:${Number(chord.shift)}`

const editableRoles = new Set([
  "textbox",
  "searchbox",
  "combobox",
  "spinbutton",
])

const isEditablePath = (event: KeyboardEvent): boolean =>
  event.composedPath().some((target) => {
    if (!(target instanceof Element)) return false
    const tag = target.tagName.toLowerCase()
    return (
      tag === "input" ||
      tag === "textarea" ||
      tag === "select" ||
      (target instanceof HTMLElement && target.isContentEditable) ||
      editableRoles.has(target.getAttribute("role") ?? "")
    )
  })

const isShortcutRecorderPath = (event: KeyboardEvent): boolean =>
  event
    .composedPath()
    .some(
      (target) =>
        target instanceof Element &&
        target.hasAttribute("data-keyboard-shortcut-recorder"),
    )

const isGlobalCommandChord = (event: KeyboardEvent): boolean =>
  event.altKey || event.ctrlKey || event.metaKey

const combine = (
  causes: ReadonlyArray<Cause.Cause<never>>,
): Cause.Cause<never> | undefined => {
  const [first, ...rest] = causes
  return first === undefined
    ? undefined
    : rest.reduce((current, cause) => Cause.combine(current, cause), first)
}

export const installReactDomCommandShortcutsImplementation = (options: {
  readonly application: ConstellationApplication
  readonly keymap: ReactDomCommandKeymapV1
}): Effect.Effect<void, never, import("effect").Scope.Scope> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const keymap = decodeKeymap(options.keymap)
      const recipient = yield* applicationPhysicalDefectRecipientFor(
        options.application,
      )
      const queue = yield* Queue.bounded<ShortcutAdmission, Cause.Done>(64)
      const closePermit = yield* Semaphore.make(1)
      const terminal = yield* Deferred.make<void>()
      const commandByChord = new Map(
        keymap.entries.map((entry) => [configuredChordKey(entry.chord), entry]),
      )
      const callbackCauses: Array<Cause.Cause<never>> = []
      let accepting = true
      let listenerInstalled = false
      let installationClaimed = false
      let closeExit: Exit.Exit<void> | undefined

      const removeListener = (): void => {
        if (!listenerInstalled) return
        listenerInstalled = false
        try {
          window.removeEventListener("keydown", onKeyDown, { capture: true })
        } catch (cause) {
          callbackCauses.push(Cause.die(cause))
        }
      }

      const fence = (): void => {
        if (!accepting) return
        accepting = false
        removeListener()
        Queue.endUnsafe(queue)
      }

      const signalTerminal = (cause: Cause.Cause<never>): void => {
        callbackCauses.push(cause)
        fence()
        Deferred.doneUnsafe(terminal, Effect.void)
      }

      const failBodyThenCleanup = (
        bodyCause: Cause.Cause<never>,
        cleanup: Effect.Effect<void>,
      ): Effect.Effect<never> =>
        Effect.exit(cleanup).pipe(
          Effect.flatMap((cleanupExit) =>
            Effect.failCause(
              Exit.isFailure(cleanupExit)
                ? Cause.combine(bodyCause, cleanupExit.cause)
                : bodyCause,
            ),
          ),
        )

      function onKeyDown(event: KeyboardEvent): void {
        if (
          !accepting ||
          event.defaultPrevented ||
          event.isComposing ||
          event.repeat ||
          isShortcutRecorderPath(event) ||
          (isEditablePath(event) && !isGlobalCommandChord(event))
        ) {
          return
        }
        const entry = commandByChord.get(chordKey(event))
        if (entry === undefined) return
        if (
          entry.textInputFocused !== undefined &&
          entry.textInputFocused !== isEditablePath(event)
        )
          return
        const commandId = entry.commandId
        const admitted = Queue.offerUnsafe(queue, Object.freeze({ commandId }))
        if (!admitted) {
          signalTerminal(
            Cause.die(
              new Error("React DOM command shortcut FIFO capacity exceeded."),
            ),
          )
          return
        }
        event.preventDefault()
      }

      const worker = yield* Effect.forkScoped(
        Effect.forever(
          Queue.take(queue).pipe(
            Effect.flatMap(({ commandId }) =>
              dispatchApplicationCommand(options.application, commandId).pipe(
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.failCause(cause)
                    : Effect.sync(() => signalTerminal(cause)),
                ),
              ),
            ),
          ),
        ).pipe(
          Effect.catch(() => Effect.void),
          Effect.onExit((exit) =>
            Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
              ? Effect.sync(() => signalTerminal(exit.cause))
              : Effect.void,
          ),
        ),
      )

      const terminalOwner = yield* Effect.forkScoped(
        Effect.uninterruptibleMask((restore) =>
          restore(Deferred.await(terminal)).pipe(
            Effect.andThen(Fiber.await(worker)),
            Effect.andThen(Queue.shutdown(queue)),
            Effect.andThen(
              Effect.suspend(() => {
                const cause = combine(callbackCauses)
                callbackCauses.length = 0
                return cause === undefined
                  ? Effect.void
                  : recipient.offer(cause)
              }),
            ),
          ),
        ),
      )

      const close = closePermit.withPermit(
        Effect.uninterruptible(
          Effect.gen(function* () {
            if (closeExit !== undefined) {
              if (Exit.isFailure(closeExit))
                yield* Effect.failCause(closeExit.cause)
              return
            }
            fence()
            const workerExit = yield* Fiber.await(worker)
            const terminalOwnerExit = yield* Deferred.isDoneUnsafe(terminal)
              ? Fiber.await(terminalOwner)
              : Fiber.interrupt(terminalOwner).pipe(
                  Effect.andThen(Fiber.await(terminalOwner)),
                )
            yield* Queue.shutdown(queue)
            if (installationClaimed) {
              installationClaimed = false
              installedApplications.delete(options.application)
            }
            const causes = [
              ...callbackCauses,
              ...(Exit.isFailure(terminalOwnerExit) &&
              !Cause.hasInterruptsOnly(terminalOwnerExit.cause)
                ? [terminalOwnerExit.cause]
                : []),
            ]
            if (
              Exit.isFailure(workerExit) &&
              !Cause.hasInterruptsOnly(workerExit.cause) &&
              !Deferred.isDoneUnsafe(terminal)
            ) {
              causes.push(workerExit.cause)
            }
            callbackCauses.length = 0
            const cause = combine(causes)
            closeExit = cause === undefined ? Exit.void : Exit.failCause(cause)
            if (cause !== undefined) yield* Effect.failCause(cause)
          }),
        ),
      )

      const claimExit = yield* Effect.exit(
        Effect.sync(() => {
          if (installedApplications.has(options.application)) {
            throw new TypeError(
              "A Constellation application may install one React DOM command shortcut adapter.",
            )
          }
          installedApplications.add(options.application)
          installationClaimed = true
        }),
      )
      if (Exit.isFailure(claimExit)) {
        yield* failBodyThenCleanup(claimExit.cause, close)
      }
      const registrationExit = yield* Effect.exit(recipient.register(close))
      const unregister = yield* Exit.isFailure(registrationExit)
        ? failBodyThenCleanup(registrationExit.cause, close)
        : Effect.succeed(registrationExit.value)
      const listenerExit = yield* Effect.exit(
        restore(
          Effect.sync(() => {
            listenerInstalled = true
            window.addEventListener("keydown", onKeyDown, { capture: true })
          }),
        ),
      )
      if (Exit.isFailure(listenerExit)) {
        yield* failBodyThenCleanup(listenerExit.cause, unregister)
      }
    }),
  )
