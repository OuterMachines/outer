import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Predicate,
  Ref,
} from "effect"
import {
  createContext,
  createElement,
  // oxlint-disable-next-line outer/no-raw-react-lifecycle-imports -- this package-private renderer adapter owns Command Registration receipt setup and cleanup.
  useContext,
  // oxlint-disable-next-line outer/no-raw-react-lifecycle-imports -- this package-private renderer adapter owns Command Registration receipt setup and cleanup.
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react"

import type { ActionDefinition } from "#contracts/action"
import type { CommandDefinition } from "#contracts/registration"
import type { AdmittedSurfaceInstance } from "#contracts/surface-admission"
import {
  type ApplicationActionAccess,
  inspectApplicationActionAccessFor,
  registerApplicationCommand,
} from "#internal/application-action-access"
import type {
  CommandRegistrationInput,
  CommandRegistrationReceipt,
} from "#internal/command-registration"
import { inspectCommandDefinition } from "#internal/command-definition"
import type { RuntimeIdentity } from "#internal/runtime-identity"
import { inspectAdmittedSurfaceInstance } from "#internal/surface-admission"

const teardownNonResidentMessages = new Set([
  "Action access requires this application's current admitted Surface instance.",
  "Surface work requires a resident nominal owner.",
  "Command Registration requires a resident Surface owner.",
  "Command Registration registry is closed.",
])

const isTeardownNonResidentCause = (cause: Cause.Cause<unknown>): boolean => {
  const defect = Cause.squash(cause)
  const message = Predicate.isString(defect)
    ? defect
    : defect instanceof Error
      ? defect.message
      : undefined
  return message !== undefined && teardownNonResidentMessages.has(message)
}

const isOwnerReleased = (
  instance: AdmittedSurfaceInstance,
): Effect.Effect<boolean> => {
  const admitted = Option.getOrUndefined(
    inspectAdmittedSurfaceInstance(instance),
  )
  if (admitted === undefined) return Effect.succeed(false)
  return admitted.owner.residence.pipe(
    Effect.map((residence) => residence.status !== "resident"),
    Effect.catchCause(() => Effect.succeed(false)),
  )
}

const sameEncodedInput = <Value>(left: Value, right: Value): boolean => {
  if (Object.is(left, right)) return true
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false
    if (left.length !== right.length) return false
    for (let index = 0; index < left.length; index += 1) {
      if (!sameEncodedInput(left[index], right[index])) return false
    }
    return true
  }
  if (!Predicate.isObject(left) || !Predicate.isObject(right)) {
    return false
  }
  if (
    Object.getPrototypeOf(left) !== Object.prototype ||
    Object.getPrototypeOf(right) !== Object.prototype
  ) {
    return false
  }
  const leftEntries = Object.entries(left)
  const rightMap = new Map(Object.entries(right))
  if (leftEntries.length !== rightMap.size) return false
  for (const [key, value] of leftEntries) {
    if (!rightMap.has(key) || !sameEncodedInput(value, rightMap.get(key))) {
      return false
    }
  }
  return true
}

const sameCommandRegistrationInput = <Action extends ActionDefinition>(
  left: CommandRegistrationInput<Action>,
  right: CommandRegistrationInput<Action>,
): boolean =>
  left.enabled === right.enabled &&
  Object.is(left.priority, right.priority) &&
  sameEncodedInput(left.input, right.input)

interface CommandRegistrationReceiptTask {
  readonly hasTask: boolean
  readonly removable: boolean
  readonly registered: boolean
  beginClose(): void
  processNext(): Effect.Effect<void>
  releaseAfterWorker(): Effect.Effect<void>
  unmount(): void
}

type ReceiptOperation<Action extends ActionDefinition> =
  | {
      readonly _tag: "active"
      readonly input: CommandRegistrationInput<Action>
    }
  | { readonly _tag: "release" }

const maximumReceiptOperations = 64

class ReactDomCommandRegistrationReceipt<
  Action extends ActionDefinition,
> implements CommandRegistrationReceiptTask {
  readonly #access: ApplicationActionAccess
  readonly #instance: AdmittedSurfaceInstance
  readonly #definition: CommandDefinition<Action>
  readonly #operations: Array<ReceiptOperation<Action>> = []
  readonly #signal: () => void
  #receipt: CommandRegistrationReceipt<Action> | undefined
  #operationRunning = false
  #closing = false
  #mounted = false

  constructor(options: {
    readonly access: ApplicationActionAccess
    readonly instance: AdmittedSurfaceInstance
    readonly definition: CommandDefinition<Action>
    readonly signal: () => void
  }) {
    this.#access = options.access
    this.#instance = options.instance
    this.#definition = options.definition
    this.#signal = options.signal
  }

  get definition(): CommandDefinition<Action> {
    return this.#definition
  }

  get hasTask(): boolean {
    return this.#operations.length > 0
  }

  get removable(): boolean {
    return (
      !this.#mounted &&
      this.#operations.length === 0 &&
      this.#receipt === undefined
    )
  }

  get registered(): boolean {
    return this.#receipt !== undefined
  }

  mount(input: CommandRegistrationInput<Action>): void {
    this.#mounted = true
    this.#enqueue({ _tag: "active", input })
  }

  update(input: CommandRegistrationInput<Action>): void {
    if (!this.#mounted) return
    this.#enqueue({ _tag: "active", input })
  }

  unmount(): void {
    if (!this.#mounted) return
    this.#mounted = false
    this.#enqueue({ _tag: "release" })
  }

  beginClose(): void {
    this.#closing = true
    this.#mounted = false
    this.#operations.length = 0
  }

  releaseAfterWorker(): Effect.Effect<void> {
    const receipt = this.#receipt
    this.#receipt = undefined
    this.#operations.length = 0
    return receipt?.release ?? Effect.void
  }

  processNext(): Effect.Effect<void> {
    if (this.#closing) return Effect.void
    const operation = this.#operations.shift()
    if (operation === undefined) return Effect.void
    if (operation._tag === "release") {
      const receipt = this.#receipt
      if (receipt === undefined) return Effect.void
      return this.#runOperation(
        Effect.uninterruptible(
          receipt.release.pipe(
            Effect.ensuring(
              Effect.sync(() => {
                this.#receipt = undefined
              }),
            ),
          ),
        ),
      )
    }
    const receipt = this.#receipt
    if (receipt !== undefined) {
      return this.#runOperation(receipt.update(operation.input))
    }
    return this.#runOperation(
      Effect.uninterruptibleMask((restore) =>
        Effect.gen({ self: this }, function* () {
          if (this.#closing || (yield* isOwnerReleased(this.#instance))) {
            return
          }
          const exit = yield* Effect.exit(
            restore(
              registerApplicationCommand(
                this.#access,
                this.#instance,
                this.#definition,
                operation.input,
              ),
            ),
          )
          if (Exit.isFailure(exit)) {
            if (Cause.hasInterruptsOnly(exit.cause)) {
              yield* Effect.failCause(exit.cause)
              return
            }
            if (
              (this.#closing || (yield* isOwnerReleased(this.#instance))) &&
              isTeardownNonResidentCause(exit.cause)
            ) {
              return
            }
            yield* Effect.failCause(exit.cause)
            return
          }
          const acquired = exit.value
          if (this.#closing || (yield* isOwnerReleased(this.#instance))) {
            yield* acquired.release
            return
          }
          this.#receipt = acquired
        }),
      ),
    )
  }

  #runOperation(effect: Effect.Effect<void>): Effect.Effect<void> {
    return Effect.suspend(() => {
      this.#operationRunning = true
      return effect.pipe(
        Effect.ensuring(
          Effect.sync(() => {
            this.#operationRunning = false
          }),
        ),
      )
    })
  }

  #enqueue(operation: ReceiptOperation<Action>): void {
    const previous = this.#operations.at(-1)
    if (
      previous?._tag === "release" &&
      operation._tag === "active" &&
      this.#receipt === undefined &&
      !this.#operationRunning
    ) {
      this.#operations.pop()
      const predecessor = this.#operations.at(-1)
      if (predecessor?._tag === "active") {
        this.#operations[this.#operations.length - 1] = operation
      } else {
        this.#operations.push(operation)
      }
      this.#signal()
      return
    }
    if (previous?._tag === "active" && operation._tag === "active") {
      this.#operations[this.#operations.length - 1] = operation
      this.#signal()
      return
    }
    if (previous?._tag === "release" && operation._tag === "release") return
    if (this.#operations.length >= maximumReceiptOperations) {
      throw new TypeError(
        "React DOM Command Registration exceeded its bounded receipt transaction roster.",
      )
    }
    this.#operations.push(operation)
    this.#signal()
  }
}

export interface ReactDomCommandRegistrationBinding {
  readonly close: Effect.Effect<void>
  readonly makeReceipt: <Action extends ActionDefinition>(
    definition: CommandDefinition<Action>,
  ) => ReactDomCommandRegistrationReceipt<Action>
  readonly mount: <Action extends ActionDefinition>(
    receipt: ReactDomCommandRegistrationReceipt<Action>,
    input: CommandRegistrationInput<Action>,
  ) => void
  readonly update: <Action extends ActionDefinition>(
    receipt: ReactDomCommandRegistrationReceipt<Action>,
    input: CommandRegistrationInput<Action>,
  ) => void
  readonly unmount: (receipt: CommandRegistrationReceiptTask) => void
  readonly census: Effect.Effect<{
    readonly phase: "idle" | "running" | "closing" | "closed"
    readonly receiptCount: number
    readonly registrationCount: number
  }>
}

const physicalCommandRegistrationBindings = new WeakMap<
  RuntimeIdentity,
  ReactDomCommandRegistrationBinding
>()

export const registerReactDomPhysicalCommandRegistrationBinding = (
  physicalBinding: RuntimeIdentity,
  commandRegistrationBinding: ReactDomCommandRegistrationBinding,
): void => {
  physicalCommandRegistrationBindings.set(
    physicalBinding,
    commandRegistrationBinding,
  )
}

const CommandRegistrationBindingContext =
  createContext<ReactDomCommandRegistrationBinding | null>(null)

export const ReactDomCommandRegistrationBindingProvider = ({
  binding,
  children,
}: {
  readonly binding: ReactDomCommandRegistrationBinding
  readonly children?: ReactNode
}): ReactNode =>
  createElement(
    CommandRegistrationBindingContext.Provider,
    { value: binding },
    children,
  )

const replayCloseExit = (exit: Exit.Exit<void>): Effect.Effect<void> =>
  Exit.isFailure(exit) ? Effect.failCause(exit.cause) : Effect.void

export const makeReactDomCommandRegistrationBinding = (options: {
  readonly access: ApplicationActionAccess
  readonly deferCurrentnessUntilRegistration?: boolean
  readonly instance: AdmittedSurfaceInstance
  readonly fork: (effect: Effect.Effect<void>) => Fiber.Fiber<void>
}): Effect.Effect<ReactDomCommandRegistrationBinding> =>
  inspectApplicationActionAccessFor(options.access, options.instance).pipe(
    Effect.flatMap((inspection) =>
      (options.deferCurrentnessUntilRegistration === true
        ? Effect.void
        : inspection.assertCurrent
      ).pipe(
        Effect.andThen(
          Effect.gen(function* () {
            const receipts = new Set<CommandRegistrationReceiptTask>()
            const issued = new WeakSet<CommandRegistrationReceiptTask>()
            let phase: "idle" | "running" | "closing" | "closed" = "idle"
            let revision = 0
            let resume: ((effect: Effect.Effect<void>) => void) | undefined
            let worker: Fiber.Fiber<void> | undefined
            const closeClaim = yield* Ref.make(false)
            const closeGate = yield* Deferred.make<void>()

            const signal = (): void => {
              revision += 1
              const current = resume
              resume = undefined
              current?.(Effect.void)
            }

            const awaitChange = (observed: number): Effect.Effect<void> =>
              Effect.callback<void>((wake) => {
                if (revision !== observed) {
                  wake(Effect.void)
                  return Effect.void
                }
                resume = wake
                return Effect.sync(() => {
                  if (resume === wake) resume = undefined
                })
              })

            const runWorker = Effect.suspend(() => {
              const loop: Effect.Effect<void> = Effect.gen(function* () {
                let progressed = false
                for (const receipt of receipts) {
                  if (receipt.hasTask) {
                    progressed = true
                    yield* receipt.processNext()
                  }
                  if (receipt.removable) receipts.delete(receipt)
                }
                if (phase === "closing" && receipts.size === 0) {
                  phase = "closed"
                  return
                }
                if (progressed) {
                  yield* Effect.yieldNow
                  yield* loop
                  return
                }
                const observed = revision
                yield* awaitChange(observed)
                yield* loop
              })
              return loop
            })

            const start = (): void => {
              if (phase !== "idle") return
              phase = "running"
              worker = options.fork(
                Effect.yieldNow.pipe(Effect.andThen(runWorker)),
              )
            }

            const close: Effect.Effect<void> = Effect.uninterruptible(
              Effect.gen(function* () {
                const winner = yield* Ref.modify(
                  closeClaim,
                  (claimed) => [!claimed, true] as const,
                )
                if (!winner) return yield* Deferred.await(closeGate)
                phase = "closing"
                for (const receipt of receipts) receipt.beginClose()
                const workerExit =
                  worker === undefined
                    ? Exit.void
                    : yield* Fiber.interrupt(worker).pipe(
                        Effect.andThen(Fiber.await(worker)),
                      )
                resume = undefined
                const releaseExits = yield* Effect.forEach(
                  receipts,
                  (receipt) => Effect.exit(receipt.releaseAfterWorker()),
                )
                receipts.clear()
                phase = "closed"
                const causes = [
                  ...(Exit.isFailure(workerExit) &&
                  !Cause.hasInterruptsOnly(workerExit.cause)
                    ? [workerExit.cause]
                    : []),
                  ...releaseExits.flatMap((exit) =>
                    Exit.isFailure(exit) ? [exit.cause] : [],
                  ),
                ]
                const [first, ...rest] = causes
                const closeExit =
                  first === undefined
                    ? Exit.void
                    : Exit.failCause(
                        rest.reduce(
                          (combined, cause) => Cause.combine(combined, cause),
                          first,
                        ),
                      )
                yield* Deferred.done(closeGate, closeExit)
                return yield* replayCloseExit(closeExit)
              }),
            )

            return {
              close,
              makeReceipt: (definition) => {
                if (phase === "closing" || phase === "closed") {
                  throw new TypeError(
                    "React DOM Command Registration binding is closed.",
                  )
                }
                const command = Option.getOrUndefined(
                  inspectCommandDefinition(definition),
                )
                if (
                  command === undefined ||
                  !inspection.actionDefinitionIds.has(command.action.id)
                ) {
                  throw new TypeError(
                    "React DOM Command Registration requires a genuine Command whose Action is declared by its admitted Surface.",
                  )
                }
                const receipt = new ReactDomCommandRegistrationReceipt({
                  access: options.access,
                  instance: options.instance,
                  definition,
                  signal,
                })
                issued.add(receipt)
                return receipt
              },
              mount: (receipt, input) => {
                if (
                  phase === "closing" ||
                  phase === "closed" ||
                  !issued.has(receipt)
                ) {
                  throw new TypeError(
                    "React DOM Command Registration requires its current issued receipt.",
                  )
                }
                receipts.add(receipt)
                receipt.mount(input)
                start()
              },
              update: (receipt, input) => {
                if (
                  phase === "closing" ||
                  phase === "closed" ||
                  !issued.has(receipt)
                ) {
                  throw new TypeError(
                    "React DOM Command Registration requires its current issued receipt.",
                  )
                }
                receipt.update(input)
                start()
              },
              unmount: (receipt) => {
                if (
                  phase === "closing" ||
                  phase === "closed" ||
                  !receipts.has(receipt)
                ) {
                  return
                }
                receipt.unmount()
                signal()
              },
              census: Effect.sync(() => ({
                phase,
                receiptCount: receipts.size,
                registrationCount: [...receipts].filter(
                  (receipt) => receipt.registered,
                ).length,
              })),
            } satisfies ReactDomCommandRegistrationBinding
          }),
        ),
      ),
    ),
  )

export const useCommandRegistration = <Action extends ActionDefinition>(
  definition: CommandDefinition<Action>,
  options: CommandRegistrationInput<Action>,
): void => {
  const binding = useContext(CommandRegistrationBindingContext)
  if (binding === null) {
    throw new TypeError(
      "useCommandRegistration requires a current React DOM Surface binding.",
    )
  }
  const receiptRef =
    useRef<ReactDomCommandRegistrationReceipt<Action>>(undefined)
  let receipt = receiptRef.current
  if (receipt === undefined) {
    receipt = binding.makeReceipt(definition)
    receiptRef.current = receipt
  } else if (receipt.definition !== definition) {
    throw new TypeError(
      "useCommandRegistration requires one nominal Command definition per hook receipt.",
    )
  }

  const committedOptionsRef =
    useRef<CommandRegistrationInput<Action>>(undefined)
  useLayoutEffect(() => {
    binding.mount(receipt, options)
    committedOptionsRef.current = options
    return () => {
      binding.unmount(receipt)
    }
  }, [binding, receipt])

  useLayoutEffect(() => {
    if (
      committedOptionsRef.current === undefined ||
      !sameCommandRegistrationInput(committedOptionsRef.current, options)
    ) {
      binding.update(receipt, options)
      committedOptionsRef.current = options
    }
  }, [binding, options, receipt])
}
