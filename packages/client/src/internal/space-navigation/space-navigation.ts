import { Context, type Effect } from "effect"

/**
 * Opens a Space's thread as the current route. The application binds this to
 * its router-owned navigation catalog and merges it into every partition, so
 * an Action (a keymap-driven Space switch, say) can route without a React
 * tree in the loop.
 */
export interface OuterClientSpaceNavigationService {
  readonly openSpace: (
    space: string,
    options?: { readonly replace: boolean },
  ) => Effect.Effect<void>
}

export class OuterClientSpaceNavigation extends Context.Service<
  OuterClientSpaceNavigation,
  OuterClientSpaceNavigationService
>()("@outer/client/internal/OuterClientSpaceNavigation") {}
