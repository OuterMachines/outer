import { useRef, useSyncExternalStore } from "react"
import { Predicate, Schema } from "effect"

import type { Projection, ProjectionSnapshot } from "#contracts/projection"
import {
  instrumentationForProjection,
  makeProjectionSelectionDiagnosticDefect,
} from "#internal/projection"

type ContextFreeCodec = Schema.Codec<unknown, unknown> & {
  readonly "~type.optionality": "required"
  readonly "~encoded.optionality": "required"
}

class ProjectionSelectionInvariantDefect extends Error {
  readonly _tag = "ProjectionSelectionInvariantDefect"
}

const isThenable = (value: unknown): boolean => {
  const owner =
    Predicate.isObject(value) || Predicate.isFunction(value) ? value : undefined
  return (
    owner !== undefined && "then" in owner && Predicate.isFunction(owner.then)
  )
}

const requireSynchronous = <Value>(value: Value, source: string): Value => {
  if (isThenable(value)) {
    throw new ProjectionSelectionInvariantDefect(
      `Projection ${source} must return synchronously and cannot return a thenable.`,
    )
  }
  return value
}

interface SelectionInput<Value extends ContextFreeCodec, Selected> {
  readonly selector: (snapshot: ProjectionSnapshot<Value>) => Selected
  readonly equals: (previous: Selected, next: Selected) => boolean
}

interface SelectionCache<Value extends ContextFreeCodec, Selected> {
  readonly snapshot: ProjectionSnapshot<Value>
  readonly selector: SelectionInput<Value, Selected>["selector"]
  readonly equals: SelectionInput<Value, Selected>["equals"]
  readonly selected: Selected
}

interface SelectionStore<Value extends ContextFreeCodec, Selected> {
  readonly projection: Projection<Value>
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => Selected
}

const makeProjectionSelectionStore = <Value extends ContextFreeCodec, Selected>(
  projection: Projection<Value>,
  input: { current: SelectionInput<Value, Selected> },
): SelectionStore<Value, Selected> => {
  let cache: SelectionCache<Value, Selected> | undefined

  const getSnapshot = (): Selected => {
    const snapshot = requireSynchronous(
      projection.getSnapshot(),
      "snapshot getter",
    )
    const current = input.current
    const instrumentation = instrumentationForProjection(projection)
    if (
      cache !== undefined &&
      cache.snapshot === snapshot &&
      cache.selector === current.selector &&
      cache.equals === current.equals
    ) {
      return cache.selected
    }

    // oxlint-disable-next-line typescript-eslint/no-unnecessary-type-parameters -- The generic retains the thrown selector defect's exact identity while routing diagnostic measurement.
    const recordDefectAndThrow = <Defect>(error: Defect): never => {
      const measurementCause = instrumentation?.recordEvaluation("defects")
      if (measurementCause !== undefined) {
        throw makeProjectionSelectionDiagnosticDefect(error, measurementCause)
      }
      throw error
    }

    let next: Selected
    try {
      next = requireSynchronous(current.selector(snapshot), "selector")
    } catch (error) {
      return recordDefectAndThrow(error)
    }

    if (cache !== undefined) {
      let equivalent: boolean
      try {
        equivalent = requireSynchronous(
          current.equals(cache.selected, next),
          "equality predicate",
        )
        if (typeof equivalent !== "boolean") {
          throw new ProjectionSelectionInvariantDefect(
            "Projection equality predicates must return a boolean.",
          )
        }
      } catch (error) {
        return recordDefectAndThrow(error)
      }
      if (equivalent) {
        instrumentation?.recordEvaluation("suppressions")
        cache = {
          snapshot,
          selector: current.selector,
          equals: current.equals,
          selected: cache.selected,
        }
        return cache.selected
      }
    }

    instrumentation?.recordEvaluation(
      cache === undefined ? "initializations" : "invalidations",
    )
    cache = {
      snapshot,
      selector: current.selector,
      equals: current.equals,
      selected: next,
    }
    return next
  }

  return {
    projection,
    subscribe: (listener) => projection.subscribe(listener),
    getSnapshot,
  }
}

export const useProjection = <Value extends ContextFreeCodec, Selected>(
  projection: Projection<Value>,
  selector: (snapshot: ProjectionSnapshot<Value>) => Selected,
  equals: (previous: Selected, next: Selected) => boolean = Object.is,
): Selected => {
  const input = useRef({
    selector,
    equals,
  } satisfies SelectionInput<Value, Selected>)
  input.current = { selector, equals }

  const storeRef = useRef<SelectionStore<Value, Selected> | undefined>(
    undefined,
  )
  let store = storeRef.current
  if (store === undefined || store.projection !== projection) {
    store = makeProjectionSelectionStore(projection, input)
    storeRef.current = store
  }

  return useSyncExternalStore(store.subscribe, store.getSnapshot)
}
