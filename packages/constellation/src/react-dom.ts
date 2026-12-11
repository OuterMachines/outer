/// <reference lib="dom" />

import {
  computeAccessibleDescription,
  computeAccessibleName,
  getRole,
  isDisabled,
  isInaccessible,
} from "dom-accessibility-api"
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Equal,
  Exit,
  Fiber,
  FiberSet,
  Option,
  Predicate,
  PubSub,
  Ref,
  Schema,
  Scope,
  Stream,
} from "effect"
import {
  Component,
  createContext,
  createElement,
  StrictMode,
  Suspense,
  useContext,
  useLayoutEffect,
  useRef as useReactRef,
  useSyncExternalStore,
  type ReactNode,
  useCallback,
} from "react"
import { flushSync } from "react-dom"
import { createRoot, type Root, type RootOptions } from "react-dom/client"

import {
  type ActionDefinition,
  type ActionDefinitionId,
  ActionDefinitionIdSchema,
  type ActionExecutionState,
} from "#contracts/action"
import type {
  ConstellationApplication,
  ConstellationHost,
  SurfaceAdmissionRejected,
  SurfaceRouteAdmission,
} from "#contracts/application"
import type { ResourceDefinition, ResourceState } from "#contracts/resource"
import type { ProjectionSnapshot } from "#contracts/projection"
import {
  type ProductReadFamilyDefinition,
  ProductReadFamilyReadStateSchema,
} from "#contracts/product-read-family"
import type { CommandDefinition } from "#contracts/registration"
import {
  type ReactDomCommandKeymapV1,
  ReactDomCommandKeymapV1Schema,
} from "#contracts/react-dom-command-keymap"
import {
  decodeSemanticObservation,
  type SemanticObservation,
  type SemanticRole,
} from "#contracts/semantic-observation"
import {
  type SurfaceActivity,
  type SurfaceDefinition,
  type SurfaceDefinitionId,
  SurfaceDefinitionIdSchema,
  type SurfaceResidence,
  SurfaceDetachedResidenceSchema,
  SurfaceRendererKeySchema,
} from "#contracts/surface"
import type {
  AdmittedSurfaceInstance,
  SurfaceBindingInput,
  SurfaceRendererRegistration,
} from "#contracts/surface-admission"
import type { ViewStateDefinition } from "#contracts/view-state"
import {
  enterSynchronousRender,
  exitSynchronousRender,
} from "#internal/render-phase"
import {
  inspectCurrentApplicationActionAccess,
  type ApplicationActionAccess,
} from "#internal/application-action-access"
import {
  inspectApplicationProductReadFamilyAccess,
  type ApplicationProductReadFamilyAccess,
} from "#internal/application-product-read-family-access"
import {
  inspectApplicationHostBindingPort,
  type ApplicationHostBindingPort,
} from "#internal/application-host-access"
import {
  inspectCurrentApplicationResourceAccess,
  inspectCurrentApplicationSurface,
  type ApplicationResourceAccess,
} from "#internal/application-resource-access"
import type { AdmittedSurfaceInstanceInspection } from "#internal/surface-admission"
import { makeSurfaceRendererRegistration } from "#internal/surface-catalog"
import {
  makeReactDomActionBinding,
  registerReactDomPhysicalActionBinding,
  ReactDomActionBindingProvider,
  useAction as useActionImplementation,
  type ReactDomActionBinding,
} from "#internal/react-dom-action-binding"
import {
  makeReactDomCommandRegistrationBinding,
  registerReactDomPhysicalCommandRegistrationBinding,
  ReactDomCommandRegistrationBindingProvider,
  useCommandRegistration as useCommandRegistrationImplementation,
  type ReactDomCommandRegistrationBinding,
} from "#internal/react-dom-command-registration-binding"
import {
  makeReactDomProductReadFamilyBinding,
  type ReactDomProductReadFamilyBinding,
  type ReactDomProductReadFamilyReceipt,
} from "#internal/react-dom-product-read-family-binding"
import {
  makeReactResourceBinding,
  ReactResourceBindingProvider,
  useResource as useResourceImplementation,
  type ReactResourceBinding,
} from "#internal/react-resource-binding"
import {
  aliasReactDomPhysicalViewStateBinding,
  makeReactDomViewStateBinding,
  registerReactDomPhysicalViewStateBinding,
  ReactDomViewStateBindingProvider,
  useViewState as useViewStateImplementation,
  type ReactDomViewStateBinding,
} from "#internal/react-dom-view-state-binding"
import {
  activateCurrentViewStateOwners,
  acquireCurrentViewStateOwners,
  acquireProvisionalViewStateOwners,
  sealProvisionalViewStateOwners,
} from "#internal/view-state-owner"
import { useProjection } from "#internal/use-projection"
import { installReactDomCommandShortcutsImplementation } from "#internal/react-dom-command-shortcuts"
import { useModifierKeyHeld } from "#hooks/use-modifier-key-state/use-modifier-key-state"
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
      "main",
      null,
      createElement("h1", null, "Probe v1"),
      createElement(
        "section",
        { "aria-label": "Messages" },
        createElement(
          "ul",
          null,
          value.latest === null
            ? null
            : createElement(
                "li",
                { "aria-label": value.latest, key: value.latest },
                value.latest,
              ),
        ),
      ),
      createElement(
        "output",
        { "aria-label": "Delivery count" },
        `${value.count} delivered`,
      ),
      createElement("button", { type: "button" }, "Append message"),
    )
  }

export type ReactDomSurfaceExecutable<
  Definition extends SurfaceDefinition = SurfaceDefinition,
> = (binding: SurfaceBindingInput<Definition>) => ReactNode

export const useResource: <
  Input extends Schema.Codec<unknown, unknown>,
  Value extends Schema.Codec<unknown, unknown>,
  Failure extends Schema.Codec<unknown, unknown>,
  Requires extends ReadonlyArray<Context.Service.Any>,
  Key extends Schema.Codec<unknown, string>,
  Mode extends "request" | "observer",
  Facts extends Schema.Codec<unknown, unknown> = never,
>(
  definition: ResourceDefinition<
    Input,
    Value,
    Failure,
    Requires,
    Key,
    Mode,
    Facts
  >,
  encodedInput: Schema.Codec.Encoded<Input>,
) => ResourceState<Value, Failure> = useResourceImplementation

const ProductReadFamilyBindingContext = createContext<
  ReactDomProductReadFamilyBinding | undefined
>(undefined)

const ReactDomProductReadFamilyBindingProvider = (options: {
  readonly binding: ReactDomProductReadFamilyBinding
  readonly children?: ReactNode
}): ReactNode =>
  createElement(
    ProductReadFamilyBindingContext.Provider,
    { value: options.binding },
    options.children,
  )

export const useProductReadFamily: <Selected>(
  family: ProductReadFamilyDefinition,
  encodedKey: string,
  selector: (
    snapshot: ProjectionSnapshot<
      ReturnType<
        typeof ProductReadFamilyReadStateSchema<
          ProductReadFamilyDefinition["value"]
        >
      >
    >,
  ) => Selected,
  equals?: (previous: Selected, next: Selected) => boolean,
) => Selected = <Selected>(
  family: ProductReadFamilyDefinition,
  encodedKey: string,
  selector: (
    snapshot: ProjectionSnapshot<
      ReturnType<
        typeof ProductReadFamilyReadStateSchema<
          ProductReadFamilyDefinition["value"]
        >
      >
    >,
  ) => Selected,
  equals?: (previous: Selected, next: Selected) => boolean,
): Selected => {
  const binding = useContext(ProductReadFamilyBindingContext)
  if (binding === undefined) {
    throw new TypeError(
      "useProductReadFamily requires a mounted React DOM Surface binding.",
    )
  }
  const current = useReactRef<
    | {
        readonly family: ProductReadFamilyDefinition
        readonly encodedKey: string
        readonly receipt: ReactDomProductReadFamilyReceipt
      }
    | undefined
  >(undefined)
  if (
    current.current === undefined ||
    current.current.family !== family ||
    current.current.encodedKey !== encodedKey
  ) {
    current.current = Object.freeze({
      family,
      encodedKey,
      receipt: binding.receipt(family, encodedKey),
    })
  }
  const receipt = current.current.receipt
  useLayoutEffect(() => {
    receipt.mount()
    return () => receipt.unmount()
  }, [receipt])
  return useProjection(receipt.projection, selector, equals)
}

export const useAction: <
  Input extends Schema.Codec<unknown, unknown>,
  Success extends Schema.Codec<unknown, unknown>,
  Failure extends Schema.Codec<unknown, unknown>,
  Requires extends ReadonlyArray<Context.Service.Any>,
  Key extends Schema.Codec<unknown, unknown>,
  Diagnostics extends Schema.Codec<{ readonly redacted: true }, unknown>,
  FailurePresentation extends Schema.Codec<unknown, unknown>,
  Idempotency extends Schema.Codec<unknown, unknown>,
  OutcomeFact extends Schema.Codec<unknown, unknown> = never,
>(
  definition: ActionDefinition<
    Input,
    Success,
    Failure,
    Requires,
    Key,
    Diagnostics,
    FailurePresentation,
    Idempotency,
    OutcomeFact
  >,
) => Readonly<{
  readonly execute: (encodedInput: Schema.Codec.Encoded<Input>) => void
  readonly state: ActionExecutionState<Success, Failure, FailurePresentation>
}> = useActionImplementation

export const useViewState: <
  State extends Schema.Codec<unknown, unknown> & {
    readonly "~type.optionality": "required"
    readonly "~encoded.optionality": "required"
  },
  Event extends Schema.Codec<unknown, unknown> & {
    readonly "~type.optionality": "required"
    readonly "~encoded.optionality": "required"
  },
  Selected,
>(
  definition: ViewStateDefinition<State, Event>,
  selector: (snapshot: ProjectionSnapshot<State>) => Selected,
  equals?: (previous: Selected, next: Selected) => boolean,
) => Readonly<{
  readonly state: Selected
  readonly dispatch: (event: Schema.Codec.Encoded<Event>) => void
}> = useViewStateImplementation

export const useCommandRegistration: <Action extends ActionDefinition>(
  definition: CommandDefinition<Action>,
  options: {
    readonly input: Schema.Codec.Encoded<Action["input"]>
    readonly enabled: boolean
    readonly priority: number
  },
) => void = useCommandRegistrationImplementation

export { useModifierKeyHeld }
export type { ModifierKeyState } from "#hooks/use-modifier-key-state/use-modifier-key-state"

export { ReactDomCommandKeymapV1Schema }
export type { ReactDomCommandKeymapV1 }

export const installReactDomCommandShortcuts: (options: {
  readonly application: ConstellationApplication
  readonly keymap: ReactDomCommandKeymapV1
}) => Effect.Effect<void, never, Scope.Scope> =
  installReactDomCommandShortcutsImplementation

export type ReactDomSurfaceAnnotation =
  | {
      readonly element: Element
      readonly reference: {
        readonly kind: "action"
        readonly id: string
        readonly availability: "enabled" | "disabled"
      }
    }
  | {
      readonly element: Element
      readonly reference: {
        readonly kind: "labelled-by" | "described-by" | "controls"
        readonly target: Element
      }
    }

export interface ReactDomSurfaceBinding {
  readonly annotate: (
    annotation: ReactDomSurfaceAnnotation,
  ) => Effect.Effect<void>
  readonly census: Effect.Effect<PhysicalSurfaceBindingCensus>
  readonly semantics: SemanticInspection
  readonly release: Effect.Effect<void>
  readonly awaitReleased: Effect.Effect<void>
}

const ReactDomCommittedSurfaceBindingTypeId: unique symbol = Symbol(
  "@outer/constellation/react-dom/ReactDomCommittedSurfaceBinding",
)

export interface ReactDomCommittedSurfaceBinding extends ReactDomSurfaceBinding {
  readonly [ReactDomCommittedSurfaceBindingTypeId]: true
}

const AnnotationAvailabilitySchema = Schema.Literals(["enabled", "disabled"])
const AnnotationRelationshipKindSchema = Schema.Literals([
  "labelled-by",
  "described-by",
  "controls",
])

const executables = new WeakMap<
  SurfaceRendererRegistration,
  ReactDomSurfaceExecutable
>()

const mountedInstances = new WeakSet<AdmittedSurfaceInstance>()

// A root that passes its own error handlers replaces React's default logging,
// so without this a Surface that throws while rendering leaves a blank window
// and nothing in the console.
const logRenderError: NonNullable<RootOptions["onCaughtError"]> = (
  error,
  info,
) => {
  console.error(
    "A React DOM Surface threw while rendering.",
    error,
    info.componentStack,
  )
}

const isPhysicalElement = (candidate: unknown): candidate is Element =>
  typeof Element !== "undefined" && candidate instanceof Element

const ReactDomSurfaceResidenceAttachmentSchema = Schema.Literals([
  "unhosted",
  "hosted-detached",
  "hosted-connected",
])

/**
 * Development-visible residence facts for one Surface container.
 *
 * `attachment` and `hostDefinitionId` describe the residence host the
 * container currently sits in, if any. `admittedDefinitionId` is the
 * definition of the live admitted binding whose physical root is inside the
 * container; it comes from this renderer's own admission bookkeeping, never
 * from markup, so it is `undefined` for a released or never-admitted
 * container. A hosted container with no admitted definition is "registered
 * but not admitted"; a hosted container whose admitted definition differs
 * from the host's is "the visible tree is not this Surface's renderer".
 */
export const ReactDomSurfaceResidenceInspectionSchema = Schema.Struct({
  version: Schema.Literal(1),
  attachment: ReactDomSurfaceResidenceAttachmentSchema,
  hostDefinitionId: Schema.UndefinedOr(SurfaceDefinitionIdSchema),
  admittedDefinitionId: Schema.UndefinedOr(SurfaceDefinitionIdSchema),
})

export type ReactDomSurfaceResidenceInspection =
  typeof ReactDomSurfaceResidenceInspectionSchema.Type

const decodeReactDomSurfaceResidenceInspection = Schema.decodeUnknownSync(
  ReactDomSurfaceResidenceInspectionSchema,
  { onExcessProperty: "error" },
)

const ReactDomSurfaceResidenceHostAttribute =
  "data-constellation-surface-residence-host"
const ReactDomSurfaceResidenceDefinitionAttribute =
  "data-constellation-surface-definition"
const ReactDomSurfaceLogicalRootAttribute = "data-outer-surface-root"

/**
 * Physical roots created by `admitAndMountSurface`, keyed by the root element
 * so residence inspection can name the admitted definition without trusting
 * markup. Entries are removed when the admission scope releases the root.
 */
const admittedLogicalRoots = new WeakMap<Element, SurfaceDefinitionId>()

const inspectAdmittedDefinition = (
  container: Element,
): SurfaceDefinitionId | undefined => {
  // The most recently appended root wins: a same-container replacement mounts
  // its successor before the predecessor's root is removed.
  for (let index = container.children.length - 1; index >= 0; index -= 1) {
    const child = container.children[index]
    if (child === undefined) continue
    if (!child.hasAttribute(ReactDomSurfaceLogicalRootAttribute)) continue
    const definitionId = admittedLogicalRoots.get(child)
    if (definitionId !== undefined) return definitionId
  }
  return undefined
}

export const inspectReactDomSurfaceResidence = (
  container: Element,
): ReactDomSurfaceResidenceInspection => {
  if (!isPhysicalElement(container)) {
    throw new TypeError(
      "React DOM Surface residence inspection requires a physical DOM container element.",
    )
  }
  const admittedDefinitionId = inspectAdmittedDefinition(container)
  const host = container.parentElement
  if (
    host === null ||
    !host.hasAttribute(ReactDomSurfaceResidenceHostAttribute)
  ) {
    return decodeReactDomSurfaceResidenceInspection({
      version: 1,
      attachment: "unhosted",
      hostDefinitionId: undefined,
      admittedDefinitionId,
    })
  }
  return decodeReactDomSurfaceResidenceInspection({
    version: 1,
    attachment: host.isConnected ? "hosted-connected" : "hosted-detached",
    hostDefinitionId:
      host.getAttribute(ReactDomSurfaceResidenceDefinitionAttribute) ??
      undefined,
    admittedDefinitionId,
  })
}

export type ReactDomSurfaceAttachment = SurfaceActivity["attachment"]

const ReactDomSurfaceResidenceTypeId: unique symbol = Symbol.for(
  "@outer/constellation/react-dom/SurfaceResidence",
)

/**
 * One Surface container plus the fact of where it currently lives. The
 * residence owns the container for its whole life; hosts move it between
 * React trees and report the resulting attachment, and
 * {@link admitResidentSurface} keeps the admitted activity in step with it.
 */
export interface ReactDomSurfaceResidence {
  readonly [ReactDomSurfaceResidenceTypeId]: typeof ReactDomSurfaceResidenceTypeId
  readonly container: Element
  /** The attachment most recently reported by a host. */
  readonly attachment: () => ReactDomSurfaceAttachment
  /**
   * Records the container's current attachment. Synchronous because hosts
   * report from a React commit; duplicates are ignored.
   */
  readonly report: (attachment: ReactDomSurfaceAttachment) => void
  /**
   * Subscribes eagerly, so every report after this Effect completes reaches
   * the returned stream in order. The subscription lives in the Scope.
   */
  readonly subscribe: Effect.Effect<
    Stream.Stream<ReactDomSurfaceAttachment>,
    never,
    Scope.Scope
  >
}

const isReactDomSurfaceResidence = (
  candidate: unknown,
): candidate is ReactDomSurfaceResidence =>
  Predicate.hasProperty(candidate, ReactDomSurfaceResidenceTypeId)

export const makeReactDomSurfaceResidence = (options?: {
  readonly document?: Document
}): Effect.Effect<ReactDomSurfaceResidence, never, Scope.Scope> =>
  Effect.gen(function* () {
    const owner =
      options?.document ??
      (typeof document === "undefined" ? undefined : document)
    if (owner === undefined) {
      return yield* Effect.die(
        "React DOM Surface residence requires a DOM document.",
      )
    }
    const container = owner.createElement("div")
    container.setAttribute("data-constellation-surface-residence", "")
    const changes = yield* PubSub.unbounded<ReactDomSurfaceAttachment>()
    yield* Effect.addFinalizer(() => PubSub.shutdown(changes))
    let current: ReactDomSurfaceAttachment = "detached"
    const residence: ReactDomSurfaceResidence = {
      [ReactDomSurfaceResidenceTypeId]: ReactDomSurfaceResidenceTypeId,
      container,
      attachment: () => current,
      report: (attachment: ReactDomSurfaceAttachment) => {
        if (attachment === current) return
        current = attachment
        PubSub.publishUnsafe(changes, attachment)
      },
      subscribe: PubSub.subscribe(changes).pipe(
        Effect.map(Stream.fromSubscription),
      ),
    }
    return Object.freeze(residence)
  })

/**
 * Gives one residence a place to live inside a React tree that this renderer
 * does not own, such as an application's bootstrap root. The container is
 * appended on commit and detached on unmount, and the residence is told
 * whether the container is now in a document. Detaching never releases the
 * admitted binding; that stays with the admission that created it.
 *
 * The host only labels the residence with the definition it expects. Whether
 * that definition is actually admitted inside the container is a separate
 * fact reported by {@link inspectReactDomSurfaceResidence}.
 */
export const ReactDomSurfaceResidenceHost = (props: {
  readonly residence: ReactDomSurfaceResidence
  readonly definitionId: SurfaceDefinitionId
  readonly testId?: string
}): ReactNode => {
  const hostRef = useReactRef<HTMLDivElement | null>(null)
  if (!isReactDomSurfaceResidence(props.residence)) {
    throw new TypeError(
      "React DOM Surface residence hosts require a genuine residence.",
    )
  }
  const container = props.residence.container
  const residence = props.residence
  // The ref callback must keep its identity across re-renders: React detaches
  // a changed callback with null before attaching the new one, which would
  // pull the container out of the host and report the residence detached on
  // every host re-render (an appearance change, say). A command receipt
  // updating inside that window is rejected by the kernel.
  const ref = useCallback(
    (host: HTMLDivElement | null) => {
      const reportAttachment = () => {
        residence.report(container.isConnected ? "attached" : "detached")
      }
      const previousHost = hostRef.current
      if (host === null) {
        if (previousHost !== null && container.parentElement === previousHost) {
          container.remove()
        }
        hostRef.current = null
        reportAttachment()
        return
      }
      if (
        host.firstElementChild !== null &&
        host.firstElementChild !== container
      ) {
        // React owns the host element and never appends into it, so a foreign
        // child can only come from outside tampering. This throws during the
        // owning root's commit and is not caught by any Surface boundary.
        throw new TypeError(
          "React DOM Surface residence hosts admit exactly one container.",
        )
      }
      hostRef.current = host
      if (container.parentElement !== host) {
        host.append(container)
      }
      reportAttachment()
    },
    [container, residence],
  )
  return createElement("div", {
    [ReactDomSurfaceResidenceHostAttribute]: "",
    [ReactDomSurfaceResidenceDefinitionAttribute]: props.definitionId,
    "data-testid": props.testId,
    ref,
  })
}

interface ElementAnnotations {
  readonly actions: Map<ActionDefinitionId, "enabled" | "disabled">
  readonly relationships: Map<string, Set<Element>>
}

interface PhysicalBindingState {
  phase: "mounted" | "released"
  root: Root | undefined
  mounts: number
  unmounts: number
  annotationCount: number
  containedDefects: number
  readonly annotations: Map<Element, ElementAnnotations>
}

interface SurfaceContainmentBoundaryProps {
  readonly children: ReactNode
}

interface SurfaceContainmentBoundaryState {
  readonly contained: boolean
}

interface SurfaceDefectBridge {
  readonly assertReleased: () => void
  readonly getSnapshot: () => Cause.Cause<never> | undefined
  readonly publish: (cause: Cause.Cause<never>) => boolean
  readonly subscribe: (listener: () => void) => () => void
}

const makeSurfaceDefectBridge = (): SurfaceDefectBridge => {
  let cause: Cause.Cause<never> | undefined
  let subscriptions = 0
  let unsubscriptions = 0
  const listeners = new Set<() => void>()
  return {
    assertReleased: () => {
      if (listeners.size !== 0 || subscriptions !== unsubscriptions) {
        throw new TypeError(
          "React DOM Surface defect listeners must unsubscribe symmetrically before binding release completes.",
        )
      }
    },
    getSnapshot: () => cause,
    publish: (next) => {
      if (cause !== undefined) return false
      cause = next
      for (const listener of listeners) listener()
      return true
    },
    subscribe: (listener) => {
      subscriptions += 1
      listeners.add(listener)
      let subscribed = true
      return () => {
        if (!subscribed) return
        subscribed = false
        if (listeners.delete(listener)) unsubscriptions += 1
      }
    },
  }
}

const SurfaceDefectSignal = ({
  bridge,
  children,
}: {
  readonly bridge: SurfaceDefectBridge
  readonly children?: ReactNode
}): ReactNode => {
  const cause = useSyncExternalStore(
    bridge.subscribe,
    bridge.getSnapshot,
    bridge.getSnapshot,
  )
  if (cause !== undefined) throw cause
  return children
}

/**
 * Renderer-native error boundary installed at every React DOM Surface root.
 * A render defect empties the Surface subtree instead of crashing the root;
 * the root's caught-error callback routes the occurrence to redacted
 * diagnostics without observing the thrown value here.
 */
class SurfaceContainmentBoundary extends Component<
  SurfaceContainmentBoundaryProps,
  SurfaceContainmentBoundaryState
> {
  static getDerivedStateFromError(): SurfaceContainmentBoundaryState {
    return { contained: true }
  }

  override state: SurfaceContainmentBoundaryState = { contained: false }

  override render(): ReactNode {
    return this.state.contained ? null : this.props.children
  }
}

/**
 * Root Suspense sentinel fallback. Suspense remains bounded to Surface-owned
 * boundaries, so the only way this fallback can commit is a render that threw
 * an unowned Promise past every product boundary. The commit-synchronous
 * layout effect reports that conformance violation to the binding.
 */
const UnownedSuspensionSignal = ({
  report,
}: {
  readonly report: () => void
}): ReactNode => {
  useLayoutEffect(() => {
    report()
  }, [report])
  return null
}

/**
 * Binding-private proof that the exact Surface tree reached React's layout
 * commit phase. The physical driver relies only on production React APIs and
 * never attempts to drain React's test scheduler or passive-effect queue.
 */
const SurfaceCommitSignal = ({
  children,
  report,
}: {
  readonly children: ReactNode
  readonly report: () => void
}): ReactNode => {
  useLayoutEffect(() => {
    report()
  }, [report])
  return children
}

const register = <Definition extends SurfaceDefinition>(input: {
  readonly definition: Definition
  readonly key: Omit<
    Schema.Codec.Encoded<typeof SurfaceRendererKeySchema>,
    "renderer"
  > & { readonly renderer: "react-dom" }
  readonly detachedResidence: Schema.Codec.Encoded<
    typeof SurfaceDetachedResidenceSchema
  >
  readonly executable: ReactDomSurfaceExecutable<Definition>
}): SurfaceRendererRegistration<Definition> => {
  const key = Schema.decodeUnknownSync(SurfaceRendererKeySchema)(input.key, {
    onExcessProperty: "error",
  })
  if (key.renderer !== "react-dom") {
    throw new TypeError(
      "React DOM Surface registration requires the react-dom renderer key.",
    )
  }
  if (typeof input.executable !== "function") {
    throw new TypeError(
      "React DOM Surface registration requires an executable component function.",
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
    // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- Admission pairs this registration with its own definition's decoded binding input, so the executable's input parameter only ever receives that definition's type.
    input.executable as ReactDomSurfaceExecutable,
  )
  return registration
}

const annotationsFor = (
  state: PhysicalBindingState,
  element: Element,
): ElementAnnotations => {
  const existing = state.annotations.get(element)
  if (existing !== undefined) return existing
  const created: ElementAnnotations = {
    actions: new Map(),
    relationships: new Map(),
  }
  state.annotations.set(element, created)
  return created
}

const WhitespaceRun = /\p{White_Space}+/gu

const isCheckboxInput = (element: Element): element is HTMLInputElement =>
  typeof HTMLInputElement !== "undefined" &&
  element instanceof HTMLInputElement &&
  element.type === "checkbox"

const physicalSemanticRoles: ReadonlyMap<string, SemanticRole> = new Map([
  ["application", "application"],
  ["region", "region"],
  ["group", "group"],
  ["heading", "heading"],
  ["list", "list"],
  ["listitem", "list-item"],
  ["status", "status"],
  ["alert", "alert"],
  ["text", "text"],
  ["button", "button"],
  ["checkbox", "checkbox"],
])

const headingLevels: ReadonlyMap<string, 1 | 2 | 3 | 4 | 5 | 6> = new Map([
  ["h1", 1],
  ["h2", 2],
  ["h3", 3],
  ["h4", 4],
  ["h5", 5],
  ["h6", 6],
])

const ariaLevels: ReadonlyMap<string, 1 | 2 | 3 | 4 | 5 | 6> = new Map([
  ["1", 1],
  ["2", 2],
  ["3", 3],
  ["4", 4],
  ["5", 5],
  ["6", 6],
])

const resolveSemanticRole = (element: Element): SemanticRole | undefined => {
  const physicalRole = getRole(element)
  return physicalRole === null
    ? undefined
    : physicalSemanticRoles.get(physicalRole)
}

const collapseSemanticText = (raw: string): string | null => {
  const collapsed = raw.replace(WhitespaceRun, " ").trim()
  return collapsed === "" ? null : collapsed
}

const semanticName = (element: Element): string | null =>
  collapseSemanticText(
    computeAccessibleName(element, {
      computedStyleSupportsPseudoElements: false,
    }),
  )

const semanticDescription = (element: Element): string | null =>
  collapseSemanticText(
    computeAccessibleDescription(element, {
      computedStyleSupportsPseudoElements: false,
    }),
  )

const ariaBoolean = (element: Element, attribute: string): boolean | null => {
  const value = element.getAttribute(attribute)
  return value === "true" ? true : value === "false" ? false : null
}

const ariaTristate = (
  element: Element,
  attribute: string,
): boolean | "mixed" | null => {
  const value = element.getAttribute(attribute)
  if (value === "mixed") return "mixed"
  return value === "true" ? true : value === "false" ? false : null
}

const semanticDisabled = (element: Element): boolean => isDisabled(element)

const semanticChecked = (element: Element): boolean | "mixed" => {
  if (isCheckboxInput(element)) {
    return element.indeterminate ? "mixed" : element.checked
  }
  const value = element.getAttribute("aria-checked")
  return value === "mixed" ? "mixed" : value === "true"
}

const semanticFocusable = (element: Element, disabled: boolean): boolean => {
  if (disabled) return false
  if (element.hasAttribute("tabindex")) return true
  const name = element.localName
  if (
    name === "button" ||
    name === "input" ||
    name === "select" ||
    name === "textarea"
  ) {
    return true
  }
  return name === "a" && element.hasAttribute("href")
}

const semanticLive = (
  element: Element,
  role: SemanticRole,
): "off" | "polite" | "assertive" => {
  const live = element.getAttribute("aria-live")
  if (live === "off" || live === "polite" || live === "assertive") return live
  if (role === "alert") return "assertive"
  if (role === "status") return "polite"
  return "off"
}

const semanticLevel = (element: Element): 1 | 2 | 3 | 4 | 5 | 6 => {
  const attribute = element.getAttribute("aria-level")
  if (attribute !== null) {
    const level = ariaLevels.get(attribute.trim())
    if (level !== undefined) return level
  }
  return headingLevels.get(element.localName) ?? 2
}

interface ObservedElement {
  readonly element: Element
  readonly role: SemanticRole
  readonly children: ReadonlyArray<ObservedElement>
}

interface MountedSemanticTree {
  readonly root: ObservedElement
  readonly structuralIds: ReadonlyMap<Element, string>
}

const collectObservedChildren = (element: Element): Array<ObservedElement> => {
  const collected: Array<ObservedElement> = []
  for (const child of Array.from(element.children)) {
    if (isInaccessible(child)) continue
    const role = resolveSemanticRole(child)
    if (role === undefined) {
      collected.push(...collectObservedChildren(child))
    } else {
      collected.push({
        element: child,
        role,
        children: collectObservedChildren(child),
      })
    }
  }
  return collected
}

const compareAscii = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0

const deriveMountedSemanticTree = (container: Element): MountedSemanticTree => {
  const root: ObservedElement = {
    element: container,
    role: "application",
    children: collectObservedChildren(container),
  }
  const structuralIds = new Map<Element, string>()
  const assignStructuralIds = (observed: ObservedElement, id: string): void => {
    structuralIds.set(observed.element, id)
    for (const [index, child] of observed.children.entries()) {
      assignStructuralIds(child, `${id}_${index}`)
    }
  }
  assignStructuralIds(root, "sn_0")
  return { root, structuralIds }
}

interface DerivedSemanticNode {
  readonly id: string
  readonly role: SemanticRole
  readonly name: string | null
  readonly state: {
    readonly disabled: boolean
    readonly busy: boolean
    readonly selected: boolean | null
    readonly expanded: boolean | null
    readonly checked: boolean | "mixed" | null
    readonly pressed: boolean | "mixed" | null
  }
  readonly accessibility: {
    readonly description: string | null
    readonly valueText: string | null
    readonly focusable: boolean
    readonly focused: boolean
    readonly live: "off" | "polite" | "assertive"
    readonly level: 1 | 2 | 3 | 4 | 5 | 6 | null
  }
  readonly relationships: ReadonlyArray<{
    readonly kind: string
    readonly target: string
  }>
  readonly actions: ReadonlyArray<{
    readonly id: string
    readonly availability: "enabled" | "disabled"
  }>
  readonly children: ReadonlyArray<DerivedSemanticNode>
}

const deriveSemanticObservation = (
  state: PhysicalBindingState,
  container: Element,
): SemanticObservation => {
  const mountedTree = deriveMountedSemanticTree(container)
  const structuralIds = mountedTree.structuralIds

  for (const annotated of state.annotations.keys()) {
    if (!structuralIds.has(annotated)) {
      throw new TypeError(
        "React DOM semantic observation admits annotations only on elements observed in the mounted accessibility tree.",
      )
    }
  }

  const encodeNode = (observed: ObservedElement): DerivedSemanticNode => {
    const { element, role } = observed
    const id = structuralIds.get(element)
    if (id === undefined) {
      throw new TypeError(
        "React DOM semantic observation requires a structural id for every observed element.",
      )
    }
    const disabled = semanticDisabled(element)
    const focusable = semanticFocusable(element, disabled)
    const focused = focusable && element.ownerDocument.activeElement === element
    const valueText = element.getAttribute("aria-valuetext")

    const annotations = state.annotations.get(element)
    const actions =
      annotations === undefined
        ? []
        : Array.from(annotations.actions.entries())
            .map(([actionId, availability]) => ({ id: actionId, availability }))
            .sort((left, right) => compareAscii(left.id, right.id))
    const relationships: Array<{ kind: string; target: string }> = []
    if (annotations !== undefined) {
      for (const [kind, targets] of annotations.relationships) {
        for (const target of targets) {
          const targetId = structuralIds.get(target)
          if (targetId === undefined) {
            throw new TypeError(
              "React DOM semantic observation admits only relationship targets observed in the mounted accessibility tree.",
            )
          }
          relationships.push({ kind, target: targetId })
        }
      }
      relationships.sort((left, right) =>
        left.kind === right.kind
          ? compareAscii(left.target, right.target)
          : compareAscii(left.kind, right.kind),
      )
    }

    return {
      id,
      role,
      name: semanticName(element),
      state: {
        disabled,
        busy: element.getAttribute("aria-busy") === "true",
        selected:
          role === "list-item" ? ariaBoolean(element, "aria-selected") : null,
        expanded:
          role === "button" ? ariaBoolean(element, "aria-expanded") : null,
        checked: role === "checkbox" ? semanticChecked(element) : null,
        pressed:
          role === "button" ? ariaTristate(element, "aria-pressed") : null,
      },
      accessibility: {
        description: semanticDescription(element),
        valueText: valueText === null ? null : collapseSemanticText(valueText),
        focusable,
        focused,
        live: semanticLive(element, role),
        level: role === "heading" ? semanticLevel(element) : null,
      },
      relationships,
      actions,
      children: observed.children.map(encodeNode),
    }
  }

  return decodeSemanticObservation({
    version: 1,
    root: encodeNode(mountedTree.root),
  })
}

interface MountedReactDomSurfaceBinding {
  readonly binding: ReactDomSurfaceBinding
  readonly assertAdmissionSettled: Effect.Effect<void>
}

interface ReactDomSurfaceAcquisition {
  readonly activateViewStates: Effect.Effect<void>
  readonly binding: ReactDomSurfaceBinding
}

type RunSurfaceBinding = <A, E, R>(
  effect: Effect.Effect<A, E, Scope.Scope | R>,
) => Effect.Effect<A, E, R>

const mountVerified = (options: {
  readonly instance: AdmittedSurfaceInstance
  readonly admitted: AdmittedSurfaceInstanceInspection
  readonly actionAccess: ApplicationActionAccess
  readonly productReadFamilyAccess: ApplicationProductReadFamilyAccess
  readonly resourceAccess: ApplicationResourceAccess
  readonly container: Element
  readonly strictMode?: boolean
  readonly deferCommandRegistrationCurrentness?: boolean
  readonly viewStatesPreacquired?: boolean
  readonly runBinding: RunSurfaceBinding
  readonly forkOwnedEffect?: (effect: Effect.Effect<void>) => Fiber.Fiber<void>
}): Effect.Effect<MountedReactDomSurfaceBinding> =>
  Effect.gen(function* () {
    const admitted = options.admitted
    const actionAccess = options.actionAccess
    const productReadFamilyAccess = options.productReadFamilyAccess
    const resourceAccess = options.resourceAccess
    if (admitted.registration.key.renderer !== "react-dom") {
      return yield* Effect.die(
        "React DOM Surface mounting requires a react-dom renderer registration.",
      )
    }
    const executable = executables.get(admitted.registration)
    if (executable === undefined) {
      return yield* Effect.die(
        "React DOM Surface mounting requires a registration created by this renderer subpath.",
      )
    }
    if (!isPhysicalElement(options.container)) {
      return yield* Effect.die(
        "React DOM Surface mounting requires a physical DOM container element.",
      )
    }
    const state: PhysicalBindingState = {
      phase: "mounted",
      root: undefined,
      mounts: 0,
      unmounts: 0,
      annotationCount: 0,
      containedDefects: 0,
      annotations: new Map(),
    }
    const releaseClaim = yield* Ref.make(false)
    const releaseGate = yield* Deferred.make<void>()
    const defectConsumer = yield* Ref.make(Option.none<Fiber.Fiber<void>>())
    const viewStateSettlementSupervisor = yield* Ref.make(
      Option.none<Fiber.Fiber<void>>(),
    )
    const retainedRecipientCauses = yield* Ref.make<
      ReadonlyArray<Cause.Cause<never>>
    >([])
    const pendingDefectOffers = new Set<Fiber.Fiber<void>>()

    let commitObserved = false
    let mountRenderComplete = false
    let unownedSuspensionAtMount = false
    let admissionDefect: Cause.Cause<never> | undefined
    const owner = admitted.owner
    const defects = yield* admitted.registry.defectRecipientFor(owner)
    const defectBridge = makeSurfaceDefectBridge()
    const boundaryHandledCauses = new WeakSet<object>()
    const recipientDeliveredCauses = new WeakSet<object>()
    const recipientContainedCauses = new WeakSet<object>()
    let resourceBinding: ReactResourceBinding | undefined
    let productReadFamilyBinding: ReactDomProductReadFamilyBinding | undefined
    let actionBinding: ReactDomActionBinding | undefined
    let commandRegistrationBinding:
      | ReactDomCommandRegistrationBinding
      | undefined
    let viewStateBinding: ReactDomViewStateBinding | undefined
    let forkOwnedEffect = options.forkOwnedEffect
    const forkOwned = (effect: Effect.Effect<void>): Fiber.Fiber<void> => {
      if (forkOwnedEffect === undefined) {
        throw new TypeError(
          "React DOM Surface callbacks require binding-owned Effect runtime custody.",
        )
      }
      return forkOwnedEffect(effect)
    }
    const reportContainedDefect = (
      origin: "render" | "unowned-suspension",
    ): void => {
      if (state.phase !== "mounted") return
      state.containedDefects += 1
      forkOwned(owner.containDefect(origin))
    }

    const reportDefect = (
      origin: "render" | "unowned-suspension",
      defect: unknown,
    ): void => {
      if (state.phase !== "mounted") return
      const cause = Cause.die(defect)
      if (!mountRenderComplete && admissionDefect === undefined) {
        admissionDefect = cause
      }
      boundaryHandledCauses.add(cause)
      pendingDefectOffers.add(forkOwned(defects.offer(cause)))
      reportContainedDefect(origin)
    }

    const isContainedCause = (defect: unknown): boolean =>
      Predicate.isObject(defect) && recipientContainedCauses.has(defect)

    const reportRenderDefect = (defect: unknown): void => {
      if (Predicate.isObject(defect) && recipientDeliveredCauses.has(defect)) {
        recipientContainedCauses.add(defect)
        reportContainedDefect("render")
        return
      }
      reportDefect("render", defect)
    }

    const containActionBindingDefect = (cause: Cause.Cause<never>): void => {
      console.error(
        "A control could not bind its Action, so its Surface was stopped while the other Surfaces keep running.",
        Cause.pretty(cause),
      )
      if (state.phase !== "mounted") return
      recipientContainedCauses.add(cause)
      recipientDeliveredCauses.add(cause)
      if (defectBridge.publish(cause)) return
      recipientDeliveredCauses.delete(cause)
      reportContainedDefect("render")
    }

    const reportUnownedSuspension = (): void => {
      if (!mountRenderComplete) {
        unownedSuspensionAtMount = true
        return
      }
      reportDefect(
        "unowned-suspension",
        new TypeError(
          "A React DOM Surface suspended outside an owned boundary after mounting.",
        ),
      )
    }

    const closeHookBindings: Effect.Effect<void> = Effect.gen(function* () {
      const commandRegistrationExit = yield* Effect.exit(
        commandRegistrationBinding?.close ?? Effect.void,
      )
      const viewStateExit = yield* Effect.exit(
        viewStateBinding?.close ?? Effect.void,
      )
      const actionExit = yield* Effect.exit(actionBinding?.close ?? Effect.void)
      const resourceExit = yield* Effect.exit(
        resourceBinding?.close ?? Effect.void,
      )
      const causes = [
        commandRegistrationExit,
        viewStateExit,
        actionExit,
        yield* Effect.exit(productReadFamilyBinding?.close ?? Effect.void),
        resourceExit,
      ].flatMap((bindingExit) =>
        Exit.isFailure(bindingExit) &&
        !Cause.hasInterruptsOnly(bindingExit.cause)
          ? [bindingExit.cause]
          : [],
      )
      const [first, ...rest] = causes
      if (first !== undefined) {
        yield* Effect.failCause(
          rest.reduce(
            (combined, cause) => Cause.combine(combined, cause),
            first,
          ),
        )
      }
    })

    const performRelease: Effect.Effect<void> = Effect.uninterruptible(
      Effect.gen(function* () {
        const winner = yield* Ref.modify(
          releaseClaim,
          (claimed) => [!claimed, true] as const,
        )
        if (!winner) return yield* Deferred.await(releaseGate)
        const exit = yield* Effect.exit(
          Effect.sync(() => {
            const root = state.root
            state.root = undefined
            state.phase = "released"
            state.annotations.clear()
            state.annotationCount = 0
            mountedInstances.delete(options.instance)
            if (root !== undefined) {
              state.unmounts += 1
              root.unmount()
            }
            defectBridge.assertReleased()
          }),
        )
        const hookBindingsExit = yield* Effect.exit(closeHookBindings)
        const supervisor = yield* Ref.getAndSet(
          viewStateSettlementSupervisor,
          Option.none(),
        )
        const supervisorExit = Option.isSome(supervisor)
          ? yield* Fiber.await(supervisor.value)
          : Exit.void
        const pendingOfferExits = yield* Effect.all(
          [...pendingDefectOffers].map(Fiber.await),
          { concurrency: "unbounded" },
        )
        pendingDefectOffers.clear()
        const consumer = yield* Ref.getAndSet(defectConsumer, Option.none())
        if (Option.isSome(consumer)) {
          yield* Fiber.interrupt(consumer.value)
        }
        const undeliveredCauses: Array<Cause.Cause<never>> = []
        undeliveredCauses.push(
          ...pendingOfferExits.flatMap((offerExit) =>
            Exit.isFailure(offerExit) &&
            !Cause.hasInterruptsOnly(offerExit.cause)
              ? [offerExit.cause]
              : [],
          ),
        )
        const deliveredCause = defectBridge.getSnapshot()
        if (
          deliveredCause !== undefined &&
          !recipientContainedCauses.has(deliveredCause)
        ) {
          undeliveredCauses.push(deliveredCause)
        }
        undeliveredCauses.push(
          ...(yield* Ref.getAndSet(retainedRecipientCauses, [])),
        )
        let pending = yield* defects.pending
        while (pending > 0) {
          const pendingCause = yield* defects.take
          if (!boundaryHandledCauses.has(pendingCause)) {
            undeliveredCauses.push(pendingCause)
          }
          pending = yield* defects.pending
        }
        const releaseExit = [
          ...undeliveredCauses,
          ...(Exit.isFailure(hookBindingsExit) ? [hookBindingsExit.cause] : []),
          ...(Exit.isFailure(supervisorExit) ? [supervisorExit.cause] : []),
        ].reduce(
          (combined, cause) =>
            Exit.isFailure(combined)
              ? Exit.failCause(Cause.combine(combined.cause, cause))
              : Exit.failCause(cause),
          exit,
        )
        yield* Deferred.done(releaseGate, releaseExit)
        return yield* Effect.suspend(() =>
          Exit.isFailure(releaseExit)
            ? Effect.failCause(releaseExit.cause)
            : Effect.void,
        )
      }),
    )

    yield* options.runBinding<void, never, never>(
      Effect.gen(function* () {
        forkOwnedEffect ??= yield* FiberSet.makeRuntime<never, void, never>()
        resourceBinding = yield* makeReactResourceBinding(
          resourceAccess,
          forkOwned,
        )
        productReadFamilyBinding = yield* makeReactDomProductReadFamilyBinding({
          access: productReadFamilyAccess,
          fork: forkOwned,
        })
        actionBinding = yield* makeReactDomActionBinding({
          access: actionAccess,
          instance: options.instance,
          fork: forkOwned,
          containDefect: containActionBindingDefect,
          resourceBinding,
        })
        commandRegistrationBinding =
          yield* makeReactDomCommandRegistrationBinding({
            access: actionAccess,
            deferCurrentnessUntilRegistration:
              options.deferCommandRegistrationCurrentness,
            instance: options.instance,
            fork: forkOwned,
          })
        viewStateBinding = yield* makeReactDomViewStateBinding({
          access: actionAccess,
          instance: options.instance,
          fork: forkOwned,
          resourceBinding,
        })
        if (
          admitted.definition.viewStates.length > 0 &&
          options.viewStatesPreacquired !== true
        ) {
          yield* acquireCurrentViewStateOwners({
            access: actionAccess,
            instance: options.instance,
            definitions: admitted.definition.viewStates,
          })
        }
        const activeViewStateBinding = viewStateBinding
        const superviseViewStateOwners = (): Effect.Effect<void> =>
          activeViewStateBinding.ownerSettlement.pipe(
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.void,
                onSome: (cause) =>
                  defects
                    .offer(cause)
                    .pipe(
                      Effect.andThen(Effect.suspend(superviseViewStateOwners)),
                    ),
              }),
            ),
          )
        const supervisor = yield* Effect.forkScoped(superviseViewStateOwners())
        yield* Ref.set(viewStateSettlementSupervisor, Option.some(supervisor))
        const presentation = createElement(
          ReactDomActionBindingProvider,
          { binding: actionBinding },
          createElement(
            ReactDomCommandRegistrationBindingProvider,
            { binding: commandRegistrationBinding },
            createElement(
              ReactDomViewStateBindingProvider,
              { binding: viewStateBinding },
              createElement(
                ReactDomProductReadFamilyBindingProvider,
                { binding: productReadFamilyBinding },
                createElement(
                  ReactResourceBindingProvider,
                  { binding: resourceBinding },
                  createElement(executable, admitted.bindingInput),
                ),
              ),
            ),
          ),
        )
        const contained = createElement(
          SurfaceContainmentBoundary,
          null,
          createElement(
            SurfaceDefectSignal,
            {
              bridge: defectBridge,
            },
            createElement(
              Suspense,
              {
                fallback: createElement(UnownedSuspensionSignal, {
                  report: reportUnownedSuspension,
                }),
              },
              presentation,
            ),
          ),
        )
        const committed = createElement(SurfaceCommitSignal, {
          children: contained,
          report: () => {
            commitObserved = true
          },
        })
        const tree =
          options.strictMode === true
            ? createElement(StrictMode, null, committed)
            : committed
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            if (mountedInstances.has(options.instance)) {
              throw new TypeError(
                "React DOM Surface mounting admits one live binding per admitted instance.",
              )
            }
            mountedInstances.add(options.instance)
            const root = createRoot(options.container, {
              onCaughtError: (error, info) => {
                if (!isContainedCause(error)) logRenderError(error, info)
                reportRenderDefect(error)
              },
              onUncaughtError: (error, info) => {
                if (!isContainedCause(error)) logRenderError(error, info)
                reportRenderDefect(error)
              },
              onRecoverableError: () => {},
            })
            state.root = root
            state.mounts += 1
            try {
              enterSynchronousRender()
              try {
                flushSync(() => {
                  root.render(tree)
                })
              } finally {
                exitSynchronousRender()
              }
              if (!commitObserved && admissionDefect === undefined) {
                throw new TypeError(
                  "React DOM Surface mounting requires the exact Surface tree to reach the layout commit phase synchronously.",
                )
              }
              if (unownedSuspensionAtMount) {
                const defect = new TypeError(
                  "React DOM Surface mounting rejects render trees that suspend outside a Surface-owned Suspense boundary.",
                )
                reportDefect("unowned-suspension", defect)
                throw defect
              }
            } catch (renderError) {
              state.root = undefined
              state.phase = "released"
              mountedInstances.delete(options.instance)
              root.unmount()
              throw renderError
            }
            mountRenderComplete = true
          }),
          () => performRelease,
        ).pipe(Effect.onError(() => closeHookBindings))
        const consumer = yield* Effect.forkScoped(
          Effect.forever(
            Effect.uninterruptibleMask((restore) =>
              restore(defects.take).pipe(
                Effect.flatMap((cause) => {
                  if (boundaryHandledCauses.has(cause)) return Effect.void
                  return Effect.sync(() => {
                    recipientDeliveredCauses.add(cause)
                    const published = defectBridge.publish(cause)
                    if (!published) recipientDeliveredCauses.delete(cause)
                    return published
                  }).pipe(
                    Effect.flatMap((published) => {
                      if (published) return Effect.void
                      return Ref.update(retainedRecipientCauses, (retained) => [
                        ...retained,
                        cause,
                      ])
                    }),
                  )
                }),
              ),
            ),
          ),
        )
        yield* Ref.set(defectConsumer, Option.some(consumer))
      }),
    )

    const annotate = (
      annotation: ReactDomSurfaceAnnotation,
    ): Effect.Effect<void> =>
      Effect.sync(() => {
        if (state.phase !== "mounted") {
          throw new TypeError(
            "React DOM Surface annotations require a mounted binding.",
          )
        }
        const element = annotation.element
        if (
          !isPhysicalElement(element) ||
          element === options.container ||
          !options.container.contains(element) ||
          !element.isConnected
        ) {
          throw new TypeError(
            "React DOM Surface annotations admit only elements mounted inside this binding's root.",
          )
        }
        const mountedTree = deriveMountedSemanticTree(options.container)
        if (!mountedTree.structuralIds.has(element)) {
          throw new TypeError(
            "React DOM Surface annotations admit only elements observed in the current mounted semantic tree.",
          )
        }
        const reference = annotation.reference
        if (reference.kind === "action") {
          const actionId = Schema.decodeUnknownSync(ActionDefinitionIdSchema)(
            reference.id,
            { onExcessProperty: "error" },
          )
          const declared = admitted.definition.actions.some(
            (descriptor) => descriptor.id === actionId,
          )
          if (!declared) {
            throw new TypeError(
              "React DOM Surface annotations admit only the definition's closed Action references.",
            )
          }
          const availability = Schema.decodeUnknownSync(
            AnnotationAvailabilitySchema,
          )(reference.availability, { onExcessProperty: "error" })
          const annotations = annotationsFor(state, element)
          if (annotations.actions.has(actionId)) {
            throw new TypeError(
              "React DOM Surface annotations admit one reference per Action definition on one element.",
            )
          }
          annotations.actions.set(actionId, availability)
          state.annotationCount += 1
          return
        }
        const kind = Schema.decodeUnknownSync(AnnotationRelationshipKindSchema)(
          reference.kind,
          { onExcessProperty: "error" },
        )
        const target = reference.target
        if (
          !isPhysicalElement(target) ||
          target === element ||
          target === options.container ||
          !options.container.contains(target) ||
          !target.isConnected
        ) {
          throw new TypeError(
            "React DOM Surface relationship annotations admit only distinct elements mounted inside the same binding.",
          )
        }
        if (!mountedTree.structuralIds.has(target)) {
          throw new TypeError(
            "React DOM Surface relationship annotations admit only targets observed in the current mounted semantic tree.",
          )
        }
        const annotations = annotationsFor(state, element)
        const targets = annotations.relationships.get(kind) ?? new Set()
        if (targets.has(target)) {
          throw new TypeError(
            "React DOM Surface annotations admit one relationship per kind and target pair on one element.",
          )
        }
        targets.add(target)
        annotations.relationships.set(kind, targets)
        state.annotationCount += 1
      })

    const observe: Effect.Effect<SemanticObservation> = Effect.sync(() => {
      if (state.phase !== "mounted" || state.root === undefined) {
        throw new TypeError(
          "React DOM semantic observation requires a mounted binding.",
        )
      }
      enterSynchronousRender()
      try {
        flushSync(() => {})
      } finally {
        exitSynchronousRender()
      }
      return deriveSemanticObservation(state, options.container)
    })

    const binding: ReactDomSurfaceBinding = {
      annotate,
      census: Effect.sync(() => ({
        phase: state.phase,
        mounts: state.mounts,
        unmounts: state.unmounts,
        annotationCount: state.annotationCount,
        containedDefects: state.containedDefects,
        rootHeld: state.root !== undefined,
      })),
      semantics: { observe },
      release: performRelease,
      awaitReleased: Deferred.await(releaseGate),
    }
    if (actionBinding !== undefined) {
      registerReactDomPhysicalActionBinding(binding, actionBinding)
    }
    if (commandRegistrationBinding !== undefined) {
      registerReactDomPhysicalCommandRegistrationBinding(
        binding,
        commandRegistrationBinding,
      )
    }
    if (viewStateBinding !== undefined) {
      registerReactDomPhysicalViewStateBinding(binding, viewStateBinding)
    }
    return {
      binding,
      assertAdmissionSettled: Effect.suspend(() =>
        admissionDefect === undefined
          ? Effect.void
          : Effect.failCause(admissionDefect),
      ),
    }
  })

const mount = (options: {
  readonly application: ConstellationApplication
  readonly instance: AdmittedSurfaceInstance
  readonly container: Element
  readonly strictMode?: boolean
}): Effect.Effect<ReactDomSurfaceBinding> =>
  Effect.gen(function* () {
    const admitted = Option.getOrUndefined(
      yield* inspectCurrentApplicationSurface(
        options.application,
        options.instance,
      ),
    )
    if (admitted === undefined) {
      return yield* Effect.die(
        "React DOM Surface mounting requires this application's current admitted Surface instance.",
      )
    }
    const actionAccess = Option.getOrUndefined(
      yield* inspectCurrentApplicationActionAccess(
        options.application,
        options.instance,
      ),
    )
    if (actionAccess === undefined) {
      return yield* Effect.die(
        "React DOM Surface mounting requires this generation's current Action access capability.",
      )
    }
    const resourceAccess = Option.getOrUndefined(
      yield* inspectCurrentApplicationResourceAccess(
        options.application,
        options.instance,
      ),
    )
    if (resourceAccess === undefined) {
      return yield* Effect.die(
        "React DOM Surface mounting requires this generation's current Resource access capability.",
      )
    }
    const productReadFamilyAccess = Option.getOrUndefined(
      yield* inspectApplicationProductReadFamilyAccess(
        options.application,
        options.instance,
      ),
    )
    if (productReadFamilyAccess === undefined) {
      return yield* Effect.die(
        "React DOM Surface mounting requires this generation's current Product read-family access capability.",
      )
    }
    const mounted = yield* mountVerified({
      instance: options.instance,
      admitted,
      actionAccess,
      productReadFamilyAccess,
      resourceAccess,
      container: options.container,
      strictMode: options.strictMode,
      runBinding: (effect) => admitted.owner.runBinding(effect),
      forkOwnedEffect: (effect) =>
        Effect.runSync(admitted.owner.forkTask(effect)),
    })
    return mounted.binding
  })

export const SurfaceRenderer = { register, mount }

const replayPhysicalDriverRelease = (
  releaseExit: Exit.Exit<void>,
): Effect.Effect<void> =>
  Exit.isFailure(releaseExit)
    ? Effect.failCause(releaseExit.cause)
    : Effect.void

interface ReactDomCommittedSurfaceBindingInspection {
  readonly port: ApplicationHostBindingPort
  readonly instance: AdmittedSurfaceInstance
  readonly binding: ReactDomSurfaceBinding
  readonly handle: ReactDomCommittedSurfaceBinding
}

const committedSurfaceBindings = new WeakMap<
  object,
  ReactDomCommittedSurfaceBindingInspection
>()

const replayOrderedBindingExits = (
  exits: ReadonlyArray<Exit.Exit<void | SurfaceResidence>>,
): Effect.Effect<void> => {
  let combined = Option.none<Cause.Cause<never>>()
  for (const exit of exits) {
    if (Exit.isSuccess(exit)) continue
    if (Option.isSome(combined) && Equal.equals(combined.value, exit.cause)) {
      continue
    }
    combined = Option.some(
      Option.isNone(combined)
        ? exit.cause
        : Cause.combine(combined.value, exit.cause),
    )
  }
  return Option.match(combined, {
    onNone: () => Effect.void,
    onSome: Effect.failCause,
  })
}

const issueCommittedSurfaceBinding = (options: {
  readonly port: ApplicationHostBindingPort
  readonly instance: AdmittedSurfaceInstance
  readonly binding: ReactDomSurfaceBinding
}): ReactDomCommittedSurfaceBinding => {
  const release = Effect.uninterruptible(
    Effect.gen(function* () {
      const bindingExit = yield* Effect.exit(options.binding.release)
      const surfaceExit = yield* Effect.exit(
        options.port.release(options.instance),
      )
      yield* replayOrderedBindingExits([bindingExit, surfaceExit])
    }),
  )
  const awaitReleased = Effect.uninterruptible(
    Effect.gen(function* () {
      const bindingExit = yield* Effect.exit(options.binding.awaitReleased)
      const surfaceExit = yield* Effect.exit(
        options.port.awaitReleased(options.instance),
      )
      yield* replayOrderedBindingExits([bindingExit, surfaceExit])
    }),
  )
  const handle: ReactDomCommittedSurfaceBinding = Object.freeze({
    [ReactDomCommittedSurfaceBindingTypeId]: true as const,
    annotate: options.binding.annotate,
    census: options.binding.census,
    semantics: options.binding.semantics,
    release,
    awaitReleased,
  })
  committedSurfaceBindings.set(handle, {
    ...options,
    handle,
  })
  aliasReactDomPhysicalViewStateBinding(options.binding, handle)
  return handle
}

export const admitAndMountSurface = <PartitionError, Requirements>(options: {
  readonly host: ConstellationHost<PartitionError, Requirements>
  readonly route: SurfaceRouteAdmission
  readonly previous?: ReactDomCommittedSurfaceBinding
  readonly container: Element
}): Effect.Effect<ReactDomCommittedSurfaceBinding, SurfaceAdmissionRejected> =>
  Effect.gen(function* () {
    const port = Option.getOrUndefined(
      inspectApplicationHostBindingPort(options.host),
    )
    if (port === undefined) {
      return yield* Effect.die(
        "React DOM admission requires a genuine Constellation Host.",
      )
    }
    const previous =
      options.previous === undefined
        ? undefined
        : committedSurfaceBindings.get(options.previous)
    if (
      options.previous !== undefined &&
      (previous === undefined || previous.port !== port)
    ) {
      return yield* Effect.die(
        "React DOM replacement requires this Host's genuine committed binding.",
      )
    }
    if (previous !== undefined) {
      const census = yield* previous.binding.census
      if (census.phase !== "mounted" || !census.rootHeld) {
        return yield* Effect.die(
          "React DOM replacement requires a live committed predecessor binding.",
        )
      }
    }
    if (!isPhysicalElement(options.container)) {
      return yield* Effect.die(
        "React DOM admission requires a physical DOM container element.",
      )
    }

    const admission = yield* port.admit<
      ReactDomSurfaceAcquisition,
      never,
      never
    >(
      options.route,
      previous?.instance,
      ({
        instance,
        inspection,
        actionAccess,
        productReadFamilyAccess,
        resourceAccess,
      }) =>
        Effect.gen(function* () {
          yield* acquireProvisionalViewStateOwners({
            access: actionAccess,
            instance,
            definitions: inspection.definition.viewStates,
          })
          const logicalRoot = yield* Effect.acquireRelease(
            Effect.sync(() => {
              const element =
                options.container.ownerDocument.createElement("div")
              element.setAttribute(ReactDomSurfaceLogicalRootAttribute, "")
              admittedLogicalRoots.set(element, inspection.definition.id)
              options.container.append(element)
              return element
            }),
            (element) =>
              Effect.sync(() => {
                admittedLogicalRoots.delete(element)
                element.remove()
              }),
          )
          const mounted = yield* mountVerified({
            instance,
            admitted: inspection,
            actionAccess,
            productReadFamilyAccess,
            resourceAccess,
            container: logicalRoot,
            strictMode: true,
            deferCommandRegistrationCurrentness: true,
            viewStatesPreacquired: true,
            runBinding: (effect) =>
              inspection.owner.runProvisionalBinding(effect),
          })
          yield* mounted.assertAdmissionSettled
          yield* sealProvisionalViewStateOwners({
            access: actionAccess,
            instance,
            definitions: inspection.definition.viewStates,
          })
          return Object.freeze({
            activateViewStates: activateCurrentViewStateOwners({
              access: actionAccess,
              instance,
              definitions: inspection.definition.viewStates,
            }),
            binding: mounted.binding,
          })
        }),
    )
    if (Option.isNone(admission.acquisition)) {
      if (previous === undefined || admission.instance !== previous.instance) {
        return yield* Effect.die(
          "React DOM same-identity admission lost its committed binding.",
        )
      }
      return previous.handle
    }
    const acquisition = admission.acquisition.value
    const handle = issueCommittedSurfaceBinding({
      port,
      instance: admission.instance,
      binding: acquisition.binding,
    })
    const activationExit = yield* Effect.exit(acquisition.activateViewStates)
    if (Exit.isFailure(activationExit)) {
      const releaseExit = yield* Effect.exit(handle.release)
      yield* replayOrderedBindingExits([activationExit, releaseExit])
    }
    return handle
  })

const isCommittedBindingLive = (
  handle: ReactDomCommittedSurfaceBinding,
): Effect.Effect<boolean> =>
  handle.census.pipe(
    Effect.map((census) => census.phase === "mounted" && census.rootHeld),
  )

/**
 * Admits a Surface into a residence and keeps its attachment honest. The
 * route's attachment axis is owned by the residence: admission declares the
 * attachment the residence currently reports, and a forked reconciler
 * re-admits the same identity whenever a host moves the container, so the
 * admitted activity never claims residence the DOM does not have. The
 * reconciler ends when the binding is released; releasing stays with the
 * returned binding and the partition, never with the residence.
 */
export const admitResidentSurface = <PartitionError, Requirements>(options: {
  readonly host: ConstellationHost<PartitionError, Requirements>
  readonly route: SurfaceRouteAdmission
  readonly residence: ReactDomSurfaceResidence
}): Effect.Effect<
  ReactDomCommittedSurfaceBinding,
  SurfaceAdmissionRejected,
  Scope.Scope
> =>
  Effect.gen(function* () {
    if (!isReactDomSurfaceResidence(options.residence)) {
      return yield* Effect.die(
        "React DOM resident admission requires a genuine residence.",
      )
    }
    const residence = options.residence
    const routeAt = (
      attachment: ReactDomSurfaceAttachment,
    ): SurfaceRouteAdmission => ({
      ...options.route,
      activity: { ...options.route.activity, attachment },
    })
    let applied = residence.attachment()
    const handle = yield* admitAndMountSurface({
      host: options.host,
      route: routeAt(applied),
      container: residence.container,
    })
    const reconcileOnce = Effect.gen(function* () {
      const next = residence.attachment()
      if (next === applied) return true
      if (!(yield* isCommittedBindingLive(handle))) return false
      const outcome = yield* Effect.exit(
        admitAndMountSurface({
          host: options.host,
          route: routeAt(next),
          previous: handle,
          container: residence.container,
        }),
      )
      if (Exit.isSuccess(outcome)) {
        if (outcome.value !== handle) {
          return yield* Effect.die(
            "React DOM resident reconciliation must reuse its committed binding.",
          )
        }
        applied = next
        return true
      }
      const rejection = Cause.findErrorOption(outcome.cause)
      if (
        Option.isSome(rejection) &&
        (rejection.value.reason === "previous-not-current" ||
          rejection.value.reason === "partition-not-current")
      ) {
        // The binding is on its way out; the partition owns that release.
        return false
      }
      return yield* Effect.failCause(outcome.cause)
    })
    // The subscription lives exactly as long as the reconciler, so a released
    // binding leaves no subscriber behind to accumulate later reports. The
    // reconciler subscribes before this admission returns, so a host that
    // commits right after admission cannot report into a gap.
    const subscribed = yield* Deferred.make<void>()
    const reconciler = yield* Effect.forkScoped(
      Effect.scoped(
        Effect.gen(function* () {
          const changes = yield* residence.subscribe
          yield* Deferred.succeed(subscribed, undefined)
          if (!(yield* reconcileOnce)) return
          yield* changes.pipe(
            Stream.mapEffect(() => reconcileOnce),
            Stream.takeWhile((live) => live),
            Stream.runDrain,
          )
        }),
      ),
    )
    yield* Deferred.await(subscribed)
    // Release ends reconciliation. The watcher is detached because awaiting
    // release is uninterruptible, and the Scope that owns the reconciler may
    // be the same one whose later finalizers perform that release.
    yield* Effect.forkDetach(
      Effect.exit(handle.awaitReleased).pipe(
        Effect.andThen(Fiber.interrupt(reconciler)),
      ),
    )
    return handle
  })

export const makePhysicalSurfaceDriver = (options: {
  readonly application: ConstellationApplication
  readonly strictMode?: boolean
}): SurfacePhysicalDriver => ({
  renderer: "react-dom",
  mount: (instance) =>
    Effect.gen(function* () {
      if (
        Option.isNone(
          yield* inspectCurrentApplicationSurface(
            options.application,
            instance,
          ),
        )
      ) {
        return yield* Effect.die(
          "The React DOM physical driver requires this application's current admitted Surface instance.",
        )
      }
      const container = yield* Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof document === "undefined") {
            throw new TypeError(
              "The React DOM physical driver requires a DOM document.",
            )
          }
          const host = document.createElement("div")
          document.body.append(host)
          return host
        }),
        (host) =>
          Effect.sync(() => {
            host.remove()
          }),
      )
      const releaseClaim = yield* Ref.make(false)
      const releaseGate = yield* Deferred.make<void>()
      const performRelease = (binding: ReactDomSurfaceBinding) =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            const winner = yield* Ref.modify(
              releaseClaim,
              (claimed) => [!claimed, true] as const,
            )
            if (!winner) return yield* Deferred.await(releaseGate)
            const bindingExit = yield* Effect.exit(binding.release)
            yield* Deferred.done(releaseGate, bindingExit)
            return yield* replayPhysicalDriverRelease(bindingExit)
          }),
        )
      const binding = yield* Effect.acquireRelease(
        mount({
          application: options.application,
          instance,
          container,
          ...(options.strictMode === undefined
            ? {}
            : { strictMode: options.strictMode }),
        }),
        performRelease,
      )
      return {
        release: performRelease(binding),
        awaitReleased: Deferred.await(releaseGate),
        census: binding.census,
        semantics: binding.semantics,
        text: Effect.sync(() => container.textContent ?? ""),
      } satisfies PhysicalSurfaceHandle
    }),
})

export const makeProbeApplicationPhysicalBinding = (
  options: {
    readonly strictMode?: boolean
  } = {},
): ProbeApplicationPhysicalBinding<"react-dom"> => {
  const cell: ProbeApplicationPresentationCell = { projection: undefined }
  const rendererKey = Schema.decodeUnknownSync(SurfaceRendererKeySchema)(
    {
      renderer: "react-dom",
      id: "constellation.probe.application",
    },
    { onExcessProperty: "error" },
  )
  if (rendererKey.renderer !== "react-dom") {
    throw new TypeError(
      "React DOM Probe physical bindings require a react-dom renderer key.",
    )
  }
  const registration = register({
    definition: ProbeSurface,
    key: { renderer: "react-dom", id: rendererKey.id },
    detachedResidence: "retention-allowed",
    executable: makeProbeApplicationExecutable(cell),
  })
  return issueProbeApplicationPhysicalBinding<"react-dom">({
    renderer: "react-dom",
    rendererKey: { renderer: "react-dom", id: rendererKey.id },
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
        strictMode: options.strictMode ?? true,
      }),
  })
}
