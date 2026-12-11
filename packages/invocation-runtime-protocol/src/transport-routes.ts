import { canonicalJson } from "@outer/utils/canonical-json"
import {
  RunnerTransportResourceExhaustedError,
  type RunnerTransportDirection,
  type RunnerTransportPolicy,
  type RunnerTransportPriority,
} from "#transport-policy"
import type {
  RunnerEnvelope,
  RunnerTurnRef,
} from "@outer/invocation-runtime-protocol"

type RunnerTransportRouteClass =
  | "bootstrap"
  | "request"
  | "stream"
  | "response"
  | "cancellation"
  | "acknowledgement"
  | "lifecycle"
  | "reverse_control"
  | "terminal"

type RunnerTransportLateFrameBehavior = "refuse" | "terminal_no_mutation"

type RunnerTransportRoute = {
  readonly direction: RunnerTransportDirection
  readonly routeClass: RunnerTransportRouteClass
  readonly priority: RunnerTransportPriority
  readonly settlement: "opens" | "continues" | "settles" | "observes"
  readonly lateFrameBehavior: RunnerTransportLateFrameBehavior
  readonly addressBinding: "turn" | "attempt" | "attempt_manifest" | "session"
}

type RunnerTransportRouteFamily =
  | "host_rpc"
  | "workspace_file"
  | "tool_program_resolution"
  | "steer"

type RunnerTransportDispatchDecision = {
  readonly route: RunnerTransportRoute
  readonly disposition: "dispatch" | "terminal_no_mutation"
}

type RunnerTransportPendingRoute = {
  readonly family: RunnerTransportRouteFamily
  readonly correlationId: string
  readonly openedBy: RunnerEnvelope["kind"]
}

type RunnerTransportDispatcherSnapshot = {
  readonly closed: boolean
  readonly pending: ReadonlyArray<RunnerTransportPendingRoute>
  readonly retainedTerminalIdentities: number
}

export type RunnerTransportDispatcher = {
  readonly dispatch: (input: {
    readonly envelope: RunnerEnvelope
    readonly direction: RunnerTransportDirection
  }) => RunnerTransportDispatchDecision
  readonly abandon: (envelope: RunnerEnvelope) => void
  readonly close: () => ReadonlyArray<RunnerTransportPendingRoute>
  readonly snapshot: () => RunnerTransportDispatcherSnapshot
}

const RUNNER_TRANSPORT_ROUTES = {
  "executor.open": {
    direction: "hostToRunner",
    routeClass: "bootstrap",
    priority: "critical",
    settlement: "opens",
    lateFrameBehavior: "refuse",
    addressBinding: "session",
  },
  "executor.opened": {
    direction: "runnerToHost",
    routeClass: "acknowledgement",
    priority: "critical",
    settlement: "settles",
    lateFrameBehavior: "refuse",
    addressBinding: "session",
  },
  "executor.spare": {
    direction: "hostToRunner",
    routeClass: "bootstrap",
    priority: "critical",
    settlement: "opens",
    lateFrameBehavior: "refuse",
    addressBinding: "session",
  },
  "executor.close": {
    direction: "hostToRunner",
    routeClass: "request",
    priority: "critical",
    settlement: "opens",
    lateFrameBehavior: "refuse",
    addressBinding: "session",
  },
  "executor.unhost": {
    direction: "hostToRunner",
    routeClass: "request",
    priority: "critical",
    settlement: "opens",
    lateFrameBehavior: "refuse",
    addressBinding: "session",
  },
  "executor.closed": {
    direction: "runnerToHost",
    routeClass: "acknowledgement",
    priority: "critical",
    settlement: "settles",
    lateFrameBehavior: "refuse",
    addressBinding: "session",
  },
  "executor.model.request": {
    direction: "runnerToHost",
    routeClass: "request",
    priority: "ordinary",
    settlement: "opens",
    lateFrameBehavior: "refuse",
    addressBinding: "session",
  },
  "executor.model.response": {
    direction: "hostToRunner",
    routeClass: "response",
    priority: "ordinary",
    settlement: "settles",
    lateFrameBehavior: "refuse",
    addressBinding: "session",
  },
  "executor.model.stream": {
    direction: "hostToRunner",
    routeClass: "stream",
    priority: "ordinary",
    settlement: "continues",
    lateFrameBehavior: "refuse",
    addressBinding: "session",
  },
  "executor.model.working": {
    direction: "hostToRunner",
    routeClass: "stream",
    priority: "critical",
    settlement: "continues",
    lateFrameBehavior: "refuse",
    addressBinding: "session",
  },
  "executor.model.cancel": {
    direction: "runnerToHost",
    routeClass: "cancellation",
    priority: "critical",
    settlement: "continues",
    lateFrameBehavior: "refuse",
    addressBinding: "session",
  },
  "executor.pack": {
    direction: "runnerToHost",
    routeClass: "request",
    priority: "ordinary",
    settlement: "opens",
    lateFrameBehavior: "refuse",
    addressBinding: "session",
  },
  "executor.packed": {
    direction: "hostToRunner",
    routeClass: "response",
    priority: "ordinary",
    settlement: "settles",
    lateFrameBehavior: "refuse",
    addressBinding: "session",
  },
  "executor.compact": {
    direction: "hostToRunner",
    routeClass: "request",
    priority: "ordinary",
    settlement: "opens",
    lateFrameBehavior: "refuse",
    addressBinding: "session",
  },
  "executor.compact.stop": {
    direction: "hostToRunner",
    routeClass: "request",
    priority: "critical",
    settlement: "opens",
    lateFrameBehavior: "refuse",
    addressBinding: "session",
  },
  "executor.compaction": {
    direction: "runnerToHost",
    routeClass: "response",
    priority: "ordinary",
    settlement: "settles",
    lateFrameBehavior: "refuse",
    addressBinding: "session",
  },
  "place.file": {
    direction: "hostToRunner",
    routeClass: "request",
    priority: "ordinary",
    settlement: "opens",
    lateFrameBehavior: "refuse",
    addressBinding: "session",
  },
  "place.filed": {
    direction: "runnerToHost",
    routeClass: "response",
    priority: "ordinary",
    settlement: "settles",
    lateFrameBehavior: "refuse",
    addressBinding: "session",
  },
  "executor.turn": {
    direction: "hostToRunner",
    routeClass: "bootstrap",
    priority: "ordinary",
    settlement: "opens",
    lateFrameBehavior: "refuse",
    addressBinding: "turn",
  },
  "executor.steer": {
    direction: "hostToRunner",
    routeClass: "reverse_control",
    priority: "critical",
    settlement: "opens",
    lateFrameBehavior: "terminal_no_mutation",
    addressBinding: "attempt",
  },
  "executor.steered": {
    direction: "runnerToHost",
    routeClass: "acknowledgement",
    priority: "critical",
    settlement: "settles",
    lateFrameBehavior: "terminal_no_mutation",
    addressBinding: "attempt",
  },
  "executor.interrupt": {
    direction: "hostToRunner",
    routeClass: "reverse_control",
    priority: "critical",
    settlement: "settles",
    lateFrameBehavior: "terminal_no_mutation",
    addressBinding: "attempt",
  },
  "runner.event": {
    direction: "runnerToHost",
    routeClass: "lifecycle",
    priority: "ordinary",
    settlement: "observes",
    lateFrameBehavior: "terminal_no_mutation",
    addressBinding: "attempt",
  },
  "runner.final": {
    direction: "runnerToHost",
    routeClass: "terminal",
    priority: "critical",
    settlement: "settles",
    lateFrameBehavior: "terminal_no_mutation",
    addressBinding: "attempt",
  },
  "host.tool_program.resolve": {
    direction: "hostToRunner",
    routeClass: "reverse_control",
    priority: "critical",
    settlement: "opens",
    lateFrameBehavior: "refuse",
    addressBinding: "attempt_manifest",
  },
  "runner.tool_program.resolution_ack": {
    direction: "runnerToHost",
    routeClass: "acknowledgement",
    priority: "critical",
    settlement: "settles",
    lateFrameBehavior: "terminal_no_mutation",
    addressBinding: "attempt_manifest",
  },
  "host.rpc.request": {
    direction: "runnerToHost",
    routeClass: "request",
    priority: "ordinary",
    settlement: "opens",
    lateFrameBehavior: "refuse",
    addressBinding: "turn",
  },
  "host.rpc.cancel": {
    direction: "runnerToHost",
    routeClass: "cancellation",
    priority: "critical",
    settlement: "continues",
    lateFrameBehavior: "terminal_no_mutation",
    addressBinding: "turn",
  },
  "host.rpc.cancelled": {
    direction: "hostToRunner",
    routeClass: "acknowledgement",
    priority: "critical",
    settlement: "settles",
    lateFrameBehavior: "terminal_no_mutation",
    addressBinding: "turn",
  },
  "host.rpc.response": {
    direction: "hostToRunner",
    routeClass: "response",
    priority: "ordinary",
    settlement: "settles",
    lateFrameBehavior: "terminal_no_mutation",
    addressBinding: "turn",
  },
  "host.rpc.stream": {
    direction: "hostToRunner",
    routeClass: "stream",
    priority: "ordinary",
    settlement: "continues",
    lateFrameBehavior: "terminal_no_mutation",
    addressBinding: "turn",
  },
  "host.rpc.working": {
    direction: "hostToRunner",
    routeClass: "stream",
    priority: "critical",
    settlement: "continues",
    lateFrameBehavior: "terminal_no_mutation",
    addressBinding: "turn",
  },
  "runner.file.request": {
    direction: "hostToRunner",
    routeClass: "request",
    priority: "ordinary",
    settlement: "opens",
    lateFrameBehavior: "refuse",
    addressBinding: "attempt",
  },
  "runner.file.response": {
    direction: "runnerToHost",
    routeClass: "response",
    priority: "ordinary",
    settlement: "settles",
    lateFrameBehavior: "terminal_no_mutation",
    addressBinding: "attempt",
  },
} as const satisfies Record<RunnerEnvelope["kind"], RunnerTransportRoute>

class RunnerTransportRouteError extends Error {
  readonly code = "runner_transport_route_refused" as const

  constructor(message: string) {
    super(message)
    this.name = "RunnerTransportRouteError"
  }
}

function routeFamily(
  envelope: RunnerEnvelope,
): RunnerTransportRouteFamily | undefined {
  switch (envelope.kind) {
    case "runner.file.request":
    case "runner.file.response":
      return "workspace_file"
    case "host.rpc.request":
    case "host.rpc.cancel":
    case "host.rpc.cancelled":
    case "host.rpc.response":
    case "host.rpc.stream":
    case "host.rpc.working":
      return "host_rpc"
    case "host.tool_program.resolve":
    case "runner.tool_program.resolution_ack":
      return "tool_program_resolution"
    case "executor.steer":
    case "executor.steered":
      return "steer"
    default:
      return undefined
  }
}

function routeBinding(envelope: RunnerEnvelope): string {
  switch (envelope.kind) {
    case "host.tool_program.resolve":
      return canonicalJson({
        owner: envelope.payload.owner,
        executionId: envelope.payload.command.executionId,
        manifestFingerprint: envelope.payload.manifestFingerprint,
      })
    case "runner.tool_program.resolution_ack":
      return canonicalJson({
        owner: envelope.payload.owner,
        executionId: envelope.payload.executionId,
        manifestFingerprint: envelope.payload.manifestFingerprint,
      })
    default:
      return "bound-by-route-admission"
  }
}

function turnForEnvelope(envelope: RunnerEnvelope): RunnerTurnRef | undefined {
  switch (envelope.kind) {
    case "executor.turn":
      return {
        attemptId: envelope.payload.attemptId,
        grantId: envelope.payload.grantId,
      }
    case "host.rpc.request":
    case "host.rpc.cancel":
    case "host.rpc.cancelled":
    case "host.rpc.response":
    case "host.rpc.stream":
    case "host.rpc.working":
      return envelope.payload.turn
    case "runner.event":
    case "runner.final":
    case "host.tool_program.resolve":
    case "runner.tool_program.resolution_ack":
    case "runner.file.request":
    case "runner.file.response":
    case "executor.steer":
    case "executor.steered":
    case "executor.interrupt":
      return {
        attemptId: envelope.payload.attemptId,
        grantId: envelope.payload.grantId,
      }
    default:
      return undefined
  }
}

function runnerTransportCorrelationId(
  envelope: RunnerEnvelope,
): string | undefined {
  switch (envelope.kind) {
    case "runner.file.request":
    case "runner.file.response":
      return envelope.payload.requestId
    case "host.rpc.request":
    case "host.rpc.cancel":
    case "host.rpc.cancelled":
    case "host.rpc.response":
    case "host.rpc.stream":
    case "host.rpc.working":
      return envelope.payload.requestId
    case "host.tool_program.resolve":
      return envelope.payload.command.resolutionId
    case "runner.tool_program.resolution_ack":
      return envelope.payload.resolutionId
    case "executor.steer":
    case "executor.steered":
      return envelope.payload.steerId
    case "runner.event":
      return envelope.payload.type === "runner.tool_program.lifecycle"
        ? envelope.payload.frame.eventId
        : undefined
    default:
      return undefined
  }
}

export function runnerTransportPriority(
  envelope: RunnerEnvelope,
): RunnerTransportPriority {
  if (envelope.kind !== "runner.event") {
    return RUNNER_TRANSPORT_ROUTES[envelope.kind].priority
  }
  return envelope.payload.type === "runner.tool_program.lifecycle" ||
    (envelope.payload.type === "runner.state" &&
      ["cancelling", "completed", "failed", "closed"].includes(
        envelope.payload.state,
      ))
    ? "critical"
    : "ordinary"
}

function admitRunnerTransportRoute(input: {
  readonly envelope: RunnerEnvelope
  readonly direction: RunnerTransportDirection
  readonly turn: RunnerTurnRef
  readonly runtimeManifestFingerprint?: string
}): RunnerTransportRoute {
  const route = RUNNER_TRANSPORT_ROUTES[input.envelope.kind]
  if (route.addressBinding === "session")
    throw new RunnerTransportRouteError(
      "Executor session frames cannot enter an Attempt dispatcher.",
    )
  if (route.direction !== input.direction) {
    throw new RunnerTransportRouteError(
      `Runner route ${input.envelope.kind} is ${route.direction}, not ${input.direction}.`,
    )
  }
  const turn = turnForEnvelope(input.envelope)
  if (
    turn &&
    (turn.attemptId !== input.turn.attemptId ||
      turn.grantId !== input.turn.grantId)
  ) {
    throw new RunnerTransportRouteError(
      `Runner route ${input.envelope.kind} does not match the live turn's Attempt and grant.`,
    )
  }
  const lifecycleManifestFingerprint =
    input.envelope.kind === "runner.event" &&
    input.envelope.payload.type === "runner.tool_program.lifecycle"
      ? input.envelope.payload.frame.manifestFingerprint
      : undefined
  if (
    route.addressBinding === "attempt_manifest" ||
    lifecycleManifestFingerprint !== undefined
  ) {
    const manifestFingerprint =
      input.envelope.kind === "host.tool_program.resolve" ||
      input.envelope.kind === "runner.tool_program.resolution_ack"
        ? input.envelope.payload.manifestFingerprint
        : lifecycleManifestFingerprint
    if (
      !input.runtimeManifestFingerprint ||
      manifestFingerprint !== input.runtimeManifestFingerprint
    ) {
      throw new RunnerTransportRouteError(
        `Runner route ${input.envelope.kind} does not match the active runtime manifest.`,
      )
    }
  }
  return route
}

/**
 * Stateful semantic dispatcher for one initialized duplex runner channel.
 * It is deliberately independent of byte/queue admission: callers apply the
 * transport policy first, then use this dispatcher before retaining or
 * delivering an authoritative frame.
 */
export function makeRunnerTransportDispatcher(input: {
  readonly turn: RunnerTurnRef
  readonly policy: RunnerTransportPolicy
  readonly runtimeManifestFingerprint?: string
}): RunnerTransportDispatcher {
  type Pending = RunnerTransportPendingRoute & {
    readonly binding: string
    nextSequence?: number
  }

  const pending = new Map<string, Pending>()
  const pendingIdentity = (family: RunnerTransportRouteFamily, id: string) =>
    `${family}:${id}`
  const terminal = new Set<string>()
  const terminalOrder: string[] = []
  const terminalResolutions = new Set<string>()
  const terminalCapacity = input.policy.maxInFlightCorrelatedOperations
  let closed = false
  let runnerTerminalSeen = false
  let lastRunnerEventSequence = 0
  const lifecycleSequences = new Map<string, number>()
  const releasedLifecycleKeys = new Set<string>()

  const isTerminalIdentity = (
    family: RunnerTransportRouteFamily,
    identity: string,
  ) =>
    family === "tool_program_resolution"
      ? terminalResolutions.has(identity)
      : terminal.has(identity)

  const rememberTerminal = (
    family: RunnerTransportRouteFamily,
    identity: string,
  ) => {
    if (family === "tool_program_resolution") {
      terminalResolutions.add(identity)
      return
    }
    if (terminal.has(identity)) return
    terminal.add(identity)
    terminalOrder.push(identity)
    while (terminalOrder.length > terminalCapacity) {
      const oldest = terminalOrder.shift()
      if (oldest) terminal.delete(oldest)
    }
  }

  const findPendingByCorrelation = (correlationId: string) =>
    [...pending.values()].find(
      (candidate) => candidate.correlationId === correlationId,
    )

  const dispatch: RunnerTransportDispatcher["dispatch"] = (dispatchInput) => {
    if (closed) {
      throw new RunnerTransportRouteError(
        `Runner route ${dispatchInput.envelope.kind} arrived after transport close.`,
      )
    }
    const route = admitRunnerTransportRoute({
      ...dispatchInput,
      turn: input.turn,
      ...(input.runtimeManifestFingerprint
        ? { runtimeManifestFingerprint: input.runtimeManifestFingerprint }
        : {}),
    })

    if (runnerTerminalSeen && dispatchInput.direction === "runnerToHost") {
      return { route, disposition: "terminal_no_mutation" }
    }

    if (dispatchInput.envelope.kind === "runner.final") {
      runnerTerminalSeen = true
      return { route, disposition: "dispatch" }
    }

    if (dispatchInput.envelope.kind === "runner.event") {
      const event = dispatchInput.envelope.payload
      if (event.sequence <= lastRunnerEventSequence) {
        throw new RunnerTransportRouteError(
          `Runner event sequence ${event.sequence} is out of order; expected a value greater than ${lastRunnerEventSequence}.`,
        )
      }
      if (event.type === "runner.tool_program.lifecycle") {
        const sequenceKey = JSON.stringify([
          event.frame.owner.controllerToolCallId,
          event.frame.executionId,
        ])
        if (releasedLifecycleKeys.has(sequenceKey)) {
          throw new RunnerTransportRouteError(
            `Runner Tool Program lifecycle sequence replayed after lease_released for ${event.frame.executionId}.`,
          )
        }
        const expected = lifecycleSequences.get(sequenceKey) ?? 0
        if (
          !lifecycleSequences.has(sequenceKey) &&
          lifecycleSequences.size >=
            input.policy.maxInFlightCorrelatedOperations
        ) {
          throw new RunnerTransportResourceExhaustedError(
            "Runner route dispatcher exhausted its lifecycle-sequence capacity.",
          )
        }
        if (event.frame.sequence !== expected) {
          throw new RunnerTransportRouteError(
            `Runner Tool Program lifecycle sequence ${event.frame.sequence} is out of order; expected ${expected}.`,
          )
        }
        if (event.frame.kind === "lease_released") {
          lifecycleSequences.delete(sequenceKey)
          releasedLifecycleKeys.add(sequenceKey)
        } else {
          lifecycleSequences.set(sequenceKey, expected + 1)
        }
      }
      lastRunnerEventSequence = event.sequence
      return { route, disposition: "dispatch" }
    }

    const family = routeFamily(dispatchInput.envelope)
    const correlationId = runnerTransportCorrelationId(dispatchInput.envelope)
    if (!family || !correlationId) {
      return { route, disposition: "dispatch" }
    }

    const identity = pendingIdentity(family, correlationId)
    const active = pending.get(identity)
    const colliding = findPendingByCorrelation(correlationId)

    if (route.settlement === "opens") {
      if (active || isTerminalIdentity(family, identity)) {
        throw new RunnerTransportRouteError(
          `Runner route ${dispatchInput.envelope.kind} reused correlation id ${correlationId}.`,
        )
      }
      if (colliding) {
        throw new RunnerTransportRouteError(
          `Runner route ${dispatchInput.envelope.kind} crossed correlation id ${correlationId} from ${colliding.family}.`,
        )
      }
      if (pending.size >= input.policy.maxInFlightCorrelatedOperations) {
        throw new RunnerTransportResourceExhaustedError(
          "Runner route dispatcher exhausted its correlated-operation capacity.",
        )
      }
      pending.set(identity, {
        family,
        correlationId,
        openedBy: dispatchInput.envelope.kind,
        binding: routeBinding(dispatchInput.envelope),
        ...(dispatchInput.envelope.kind === "host.rpc.request"
          ? { nextSequence: 0 }
          : {}),
      })
      return { route, disposition: "dispatch" }
    }

    if (!active) {
      if (colliding) {
        throw new RunnerTransportRouteError(
          `Runner route ${dispatchInput.envelope.kind} crossed correlation id ${correlationId} from ${colliding.family}.`,
        )
      }
      if (
        dispatchInput.envelope.kind === "host.rpc.cancel" ||
        (dispatchInput.envelope.kind === "host.rpc.cancelled" &&
          dispatchInput.envelope.payload.status === "already_terminal")
      ) {
        return { route, disposition: "dispatch" }
      }
      if (route.lateFrameBehavior === "terminal_no_mutation") {
        return { route, disposition: "terminal_no_mutation" }
      }
      throw new RunnerTransportRouteError(
        `Runner route ${dispatchInput.envelope.kind} has no outstanding correlation ${correlationId}.`,
      )
    }

    if (routeBinding(dispatchInput.envelope) !== active.binding) {
      throw new RunnerTransportRouteError(
        `Runner route ${dispatchInput.envelope.kind} does not match correlation ${correlationId}'s controller or runtime-manifest binding.`,
      )
    }

    if (dispatchInput.envelope.kind === "host.rpc.stream") {
      const expected = active.nextSequence ?? 0
      if (dispatchInput.envelope.payload.sequence !== expected) {
        throw new RunnerTransportRouteError(
          `Runner host RPC stream sequence ${dispatchInput.envelope.payload.sequence} is out of order; expected ${expected}.`,
        )
      }
      active.nextSequence = expected + 1
    }

    if (route.settlement === "settles") {
      pending.delete(identity)
      rememberTerminal(family, identity)
    }
    return { route, disposition: "dispatch" }
  }

  const close = () => {
    if (closed && pending.size === 0) return []
    closed = true
    const outstanding = [...pending.values()].map(
      ({ family, correlationId, openedBy }) => ({
        family,
        correlationId,
        openedBy,
      }),
    )
    pending.clear()
    lifecycleSequences.clear()
    return outstanding
  }

  const abandon: RunnerTransportDispatcher["abandon"] = (envelope) => {
    const family = routeFamily(envelope)
    const correlationId = runnerTransportCorrelationId(envelope)
    if (!family || !correlationId) return
    const identity = pendingIdentity(family, correlationId)
    const entry = pending.get(identity)
    if (entry !== undefined) {
      pending.delete(identity)
      rememberTerminal(entry.family, identity)
    }
  }

  return {
    dispatch,
    abandon,
    close,
    snapshot: () => ({
      closed,
      pending: [...pending.values()].map(
        ({ family, correlationId, openedBy }) => ({
          family,
          correlationId,
          openedBy,
        }),
      ),
      retainedTerminalIdentities: terminal.size,
    }),
  }
}
