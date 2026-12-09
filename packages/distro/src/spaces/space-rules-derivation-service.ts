import { Context, type Effect } from "effect"

export class SpaceRulesDerivation extends Context.Service<
  SpaceRulesDerivation,
  { readonly derive: (spaceId: string) => Effect.Effect<boolean> }
>()("@outer/distro/SpaceRulesDerivation") {}
