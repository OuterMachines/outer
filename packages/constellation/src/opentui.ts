import {
  BaseRenderable,
  isRenderable,
  Renderable,
  TextRenderable,
} from "@opentui/core"
import { flushSync } from "@opentui/react"
import { Deferred, Effect, Exit, Option, Ref, Schema } from "effect"
import { createElement, StrictMode, type ReactNode } from "react"

import type { ConstellationApplication } from "#contracts/application"
import {
  decodeSemanticObservation,
  type SemanticObservation,
  type SemanticRole,
} from "#contracts/semantic-observation"
import {
  type SurfaceDefinition,
  SurfaceDetachedResidenceSchema,
  SurfaceRendererKeySchema,
} from "#contracts/surface"
import type {
  AdmittedSurfaceInstance,
  SurfaceBindingInput,
  SurfaceRendererRegistration,
} from "#contracts/surface-admission"
import { inspectCurrentApplicationSurface } from "#internal/application-runtime"
import { makeSurfaceRendererRegistration } from "#internal/surface-catalog"
import { useProjection } from "#internal/use-projection"
import {
  issueProbeApplicationPhysicalBinding,
  type ProbeApplicationPhysicalBinding,
  type ProbeApplicationProjection,
} from "#testing/probe-physical-binding"
import { ProbeSurface } from "#testing/probe-surface"
import type { SemanticInspection } from "#testing/semantic-inspection"
import type {
  PhysicalSurfaceBindingCensus,
  PhysicalSurfaceHandle,
  SurfacePhysicalDriver,
} from "#testing/surface-driver"

export type OpenTuiSurfaceExecutable<
  Definition extends SurfaceDefinition = SurfaceDefinition,
> = (binding: SurfaceBindingInput<Definition>) => ReactNode

/** A logical React root created, retained, and eventually destroyed by the host. */
export interface OpenTuiSurfaceHost {
  readonly root: {
    readonly render: (node: ReactNode) => void
    readonly unmount: () => void
  }
  readonly flush: Effect.Effect<void>
}

export interface OpenTuiSurfaceBinding {
  readonly census: Effect.Effect<PhysicalSurfaceBindingCensus>
  readonly semantics: SemanticInspection
  readonly release: Effect.Effect<void>
  readonly awaitReleased: Effect.Effect<void>
}

interface OpenTuiMountState {
  phase: "mounted" | "released"
  mounts: number
  unmounts: number
  rootHeld: boolean
  ownedRoot: Renderable | undefined
}

const executables = new WeakMap<
  SurfaceRendererRegistration,
  OpenTuiSurfaceExecutable
>()
const mountedInstances = new WeakSet<AdmittedSurfaceInstance>()
const mountedRoots = new WeakSet<OpenTuiSurfaceHost["root"]>()

const register = <Definition extends SurfaceDefinition>(input: {
  readonly definition: Definition
  readonly key: Omit<
    Schema.Codec.Encoded<typeof SurfaceRendererKeySchema>,
    "renderer"
  > & { readonly renderer: "opentui" }
  readonly detachedResidence: Schema.Codec.Encoded<
    typeof SurfaceDetachedResidenceSchema
  >
  readonly executable: OpenTuiSurfaceExecutable<Definition>
}): SurfaceRendererRegistration<Definition> => {
  const key = Schema.decodeUnknownSync(SurfaceRendererKeySchema)(input.key, {
    onExcessProperty: "error",
  })
  if (key.renderer !== "opentui") {
    throw new TypeError(
      "OpenTUI Surface registration requires the opentui renderer key.",
    )
  }
  if (typeof input.executable !== "function") {
    throw new TypeError(
      "OpenTUI Surface registration requires an executable component function.",
    )
  }
  const registration = makeSurfaceRendererRegistration({
    definition: input.definition,
    key,
    detachedResidence: input.detachedResidence,
  })
  executables.set(
    registration,
    // SAFETY: Renderer-key admission pairs this registration with its definition, so mounting supplies only that definition's decoded binding input.
    // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- Admission pairs the registration with its own definition and decoded binding input.
    input.executable as OpenTuiSurfaceExecutable,
  )
  return registration
}

const collapseText = (value: string): string | null => {
  const collapsed = value.replace(/\p{White_Space}+/gu, " ").trim()
  return collapsed === "" ? null : collapsed
}

const mountedChildren = (node: BaseRenderable): ReadonlyArray<Renderable> =>
  node
    .getChildren()
    .filter(
      (child): child is Renderable =>
        isRenderable(child) && child.visible && child.opacity > 0,
    )

const semanticRole = (node: Renderable): SemanticRole =>
  node instanceof TextRenderable ? "text" : "group"

interface OpenTuiSemanticNode {
  readonly id: string
  readonly role: SemanticRole
  readonly name: string | null
  readonly state: {
    readonly disabled: boolean
    readonly busy: boolean
    readonly selected: null
    readonly expanded: null
    readonly checked: null
    readonly pressed: null
  }
  readonly accessibility: {
    readonly description: null
    readonly valueText: null
    readonly focusable: boolean
    readonly focused: boolean
    readonly live: "off"
    readonly level: null
  }
  readonly relationships: readonly []
  readonly actions: readonly []
  readonly children: ReadonlyArray<OpenTuiSemanticNode>
}

const encodeMountedNode = (
  node: Renderable,
  id: string,
): OpenTuiSemanticNode => {
  const role = semanticRole(node)
  return {
    id,
    role,
    name: node instanceof TextRenderable ? collapseText(node.plainText) : null,
    state: {
      disabled: false,
      busy: false,
      selected: null,
      expanded: null,
      checked: null,
      pressed: null,
    },
    accessibility: {
      description: null,
      valueText: null,
      focusable: node.focusable,
      focused: node.focusable && node.focused,
      live: "off",
      level: null,
    },
    relationships: [],
    actions: [],
    children: mountedChildren(node).map((child, index) =>
      encodeMountedNode(child, `${id}_${index}`),
    ),
  }
}

const deriveSemanticObservation = (
  ownedRoot: Renderable,
): SemanticObservation =>
  decodeSemanticObservation({
    version: 1,
    root: {
      id: "sn_0",
      role: "application",
      name: null,
      state: {
        disabled: false,
        busy: false,
        selected: null,
        expanded: null,
        checked: null,
        pressed: null,
      },
      accessibility: {
        description: null,
        valueText: null,
        focusable: false,
        focused: false,
        live: "off",
        level: null,
      },
      relationships: [],
      actions: [],
      children: mountedChildren(ownedRoot).map((child, index) =>
        encodeMountedNode(child, `sn_0_${index}`),
      ),
    },
  })

const mount = (options: {
  readonly application: ConstellationApplication
  readonly instance: AdmittedSurfaceInstance
  readonly host: OpenTuiSurfaceHost
  readonly strictMode?: boolean
}): Effect.Effect<OpenTuiSurfaceBinding> =>
  Effect.gen(function* () {
    const admitted = Option.getOrUndefined(
      yield* inspectCurrentApplicationSurface(
        options.application,
        options.instance,
      ),
    )
    if (admitted === undefined) {
      return yield* Effect.die(
        "OpenTUI Surface mounting requires this application's current admitted Surface instance.",
      )
    }
    if (admitted.registration.key.renderer !== "opentui") {
      return yield* Effect.die(
        "OpenTUI Surface mounting requires an opentui renderer registration.",
      )
    }
    const executable = executables.get(admitted.registration)
    if (executable === undefined) {
      return yield* Effect.die(
        "OpenTUI Surface mounting requires a registration created by this renderer subpath.",
      )
    }
    const releaseClaim = yield* Ref.make(false)
    const releaseGate = yield* Deferred.make<void>()
    const state: OpenTuiMountState = {
      phase: "mounted",
      mounts: 0,
      unmounts: 0,
      rootHeld: false,
      ownedRoot: undefined,
    }
    const performRelease: Effect.Effect<void> = Effect.uninterruptible(
      Effect.gen(function* () {
        const winner = yield* Ref.modify(
          releaseClaim,
          (claimed) => [!claimed, true] as const,
        )
        if (!winner) return yield* Deferred.await(releaseGate)
        const releaseExit = yield* Effect.exit(
          Effect.gen(function* () {
            const heldRoot = state.rootHeld
            state.phase = "released"
            state.rootHeld = false
            state.ownedRoot = undefined
            mountedInstances.delete(options.instance)
            mountedRoots.delete(options.host.root)
            if (heldRoot) {
              state.unmounts += 1
              flushSync(() => options.host.root.unmount())
              yield* options.host.flush
            }
          }),
        )
        yield* Deferred.done(releaseGate, releaseExit)
        return yield* Exit.isFailure(releaseExit)
          ? Effect.failCause(releaseExit.cause)
          : Effect.void
      }),
    )

    const presentation = createElement(executable, admitted.bindingInput)
    const surfaceTree =
      options.strictMode === true
        ? createElement(StrictMode, null, presentation)
        : presentation
    const tree = createElement(
      "box",
      {
        ref: (node: Renderable | null) => {
          state.ownedRoot = node ?? undefined
        },
      },
      surfaceTree,
    )

    yield* admitted.owner.runBinding<void, never, never>(
      Effect.acquireRelease(
        Effect.gen(function* () {
          if (mountedInstances.has(options.instance)) {
            return yield* Effect.die(
              "OpenTUI Surface mounting admits one live binding per admitted instance.",
            )
          }
          if (mountedRoots.has(options.host.root)) {
            return yield* Effect.die(
              "OpenTUI Surface mounting admits one Constellation binding per host root.",
            )
          }
          mountedInstances.add(options.instance)
          mountedRoots.add(options.host.root)
          state.rootHeld = true
          state.mounts += 1
          const mountExit = yield* Effect.exit(
            Effect.gen(function* () {
              flushSync(() => options.host.root.render(tree))
              yield* options.host.flush
              if (state.ownedRoot === undefined) {
                return yield* Effect.die(
                  "OpenTUI Surface mounting requires its binding-owned wrapper to be mounted.",
                )
              }
              return undefined
            }),
          )
          if (Exit.isFailure(mountExit)) {
            yield* performRelease
            return yield* Effect.failCause(mountExit.cause)
          }
          return undefined
        }),
        () => performRelease,
      ),
    )

    const observe = options.host.flush.pipe(
      Effect.andThen(
        Effect.sync(() => {
          if (state.phase !== "mounted" || !state.rootHeld) {
            throw new TypeError(
              "OpenTUI semantic observation requires a mounted binding.",
            )
          }
          const ownedRoot = state.ownedRoot
          if (ownedRoot === undefined) {
            throw new TypeError(
              "OpenTUI semantic observation requires the binding-owned wrapper.",
            )
          }
          return deriveSemanticObservation(ownedRoot)
        }),
      ),
    )

    return {
      census: Effect.sync(() => ({
        phase: state.phase,
        mounts: state.mounts,
        unmounts: state.unmounts,
        annotationCount: 0,
        containedDefects: 0,
        rootHeld: state.rootHeld,
      })),
      semantics: { observe },
      release: performRelease,
      awaitReleased: Deferred.await(releaseGate),
    }
  })

export const SurfaceRenderer = { register, mount }

export const makePhysicalSurfaceDriver = (options: {
  readonly application: ConstellationApplication
  readonly host: OpenTuiSurfaceHost
  readonly captureFrame: Effect.Effect<string>
  readonly strictMode?: boolean
}): SurfacePhysicalDriver => ({
  renderer: "opentui",
  mount: (instance) =>
    Effect.gen(function* () {
      const binding = yield* Effect.acquireRelease(
        mount({
          application: options.application,
          instance,
          host: options.host,
          strictMode: options.strictMode ?? true,
        }),
        (current) => current.release,
      )
      return {
        release: binding.release,
        awaitReleased: binding.awaitReleased,
        census: binding.census,
        semantics: binding.semantics,
        text: options.captureFrame,
      } satisfies PhysicalSurfaceHandle
    }),
})

interface ProbeApplicationPresentationCell {
  projection: ProbeApplicationProjection | undefined
}

const makeProbeApplicationExecutable =
  (cell: ProbeApplicationPresentationCell) => (): ReactNode => {
    const projection = cell.projection
    if (projection === undefined) {
      throw new TypeError(
        "Probe application physical presentation mounted before its Resource Projection was bound.",
      )
    }
    const state = useProjection(projection, (snapshot) => snapshot.value)
    const value =
      state.status === "ready" || state.status === "refreshing"
        ? state.value
        : { count: 0, latest: null }
    return createElement(
      "box",
      { id: "constellation.probe.root", flexDirection: "column" },
      createElement("text", { id: "constellation.probe.heading" }, "Probe v1"),
      createElement(
        "box",
        { id: "constellation.probe.messages", flexDirection: "column" },
        value.latest === null
          ? null
          : createElement(
              "text",
              { id: "constellation.probe.latest" },
              value.latest,
            ),
      ),
      createElement(
        "text",
        { id: "constellation.probe.count" },
        `${value.count} delivered`,
      ),
      createElement(
        "box",
        { id: "constellation.probe.action", focusable: true },
        createElement("text", null, "Append message"),
      ),
    )
  }

export const makeProbeApplicationPhysicalBinding = (options: {
  readonly host: OpenTuiSurfaceHost
  readonly captureFrame: Effect.Effect<string>
}): ProbeApplicationPhysicalBinding<"opentui"> => {
  const cell: ProbeApplicationPresentationCell = { projection: undefined }
  const rendererKey = Schema.decodeUnknownSync(SurfaceRendererKeySchema)(
    { renderer: "opentui", id: "constellation.probe.application" },
    { onExcessProperty: "error" },
  )
  if (rendererKey.renderer !== "opentui") {
    throw new TypeError(
      "OpenTUI Probe physical bindings require an opentui renderer key.",
    )
  }
  const registration = register({
    definition: ProbeSurface,
    key: { renderer: "opentui", id: rendererKey.id },
    detachedResidence: "retention-allowed",
    executable: makeProbeApplicationExecutable(cell),
  })
  return issueProbeApplicationPhysicalBinding({
    renderer: "opentui",
    rendererKey: { renderer: "opentui", id: rendererKey.id },
    registration,
    bindProjection: (projection) =>
      Effect.sync(() => {
        if (cell.projection !== undefined) {
          throw new TypeError(
            "Probe application physical bindings admit one active journey.",
          )
        }
        cell.projection = projection
      }),
    clearProjection: Effect.sync(() => {
      cell.projection = undefined
    }),
    makeDriver: (application) =>
      makePhysicalSurfaceDriver({
        application,
        host: options.host,
        captureFrame: options.captureFrame,
        strictMode: true,
      }),
  })
}
