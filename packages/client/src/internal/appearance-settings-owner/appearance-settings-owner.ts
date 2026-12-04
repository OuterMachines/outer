import type { UserThemeProfileId } from "@outer/design-contract"
import type { PreparedOuterReactTheme } from "@outer/ui-react"
import { Context, Effect, Scope, Stream } from "effect"

import type {
  OuterClientAppearanceCompareAndSet,
  OuterClientAppearanceCompareAndSetResult,
  OuterClientAppearanceDocumentV1,
  OuterClientLocalStateFailure,
} from "#local-state-host"
import type { OuterAppearanceSettingsDraftFollowEnvelope } from "#internal/appearance-settings-contract"

export interface OuterClientAppearanceSettingsCurrent {
  readonly version: 1
  readonly generation: number
  readonly document: OuterClientAppearanceDocumentV1
}

export class OuterClientAppearanceSettingsUnavailable extends Error {
  readonly _tag = "OuterClientAppearanceSettingsUnavailable"
}

const OuterClientAppearancePreviewLeaseTypeId: unique symbol = Symbol(
  "@outer/client/internal/OuterClientAppearancePreviewLease",
)

export class OuterClientAppearancePreviewLease {
  readonly [OuterClientAppearancePreviewLeaseTypeId] =
    OuterClientAppearancePreviewLeaseTypeId
}

export interface OuterClientAppearanceSettingsOwnerService {
  readonly current: Effect.Effect<
    OuterClientAppearanceSettingsCurrent,
    OuterClientAppearanceSettingsUnavailable
  >
  readonly followDraft: Effect.Effect<
    Stream.Stream<OuterAppearanceSettingsDraftFollowEnvelope>
  >
  readonly acquirePreviewLease: (
    document: OuterClientAppearanceDocumentV1,
  ) => Effect.Effect<
    OuterClientAppearancePreviewLease,
    OuterClientAppearanceSettingsUnavailable,
    Scope.Scope
  >
  readonly resolvePreviewLease: (
    lease: OuterClientAppearancePreviewLease,
  ) => Effect.Effect<
    {
      readonly theme: PreparedOuterReactTheme
      readonly appearance: "light" | "dark"
    },
    OuterClientAppearanceSettingsUnavailable
  >
  readonly allocateThemeProfileId: Effect.Effect<
    UserThemeProfileId,
    OuterClientLocalStateFailure
  >
  readonly compareAndSetAppearance: (
    input: OuterClientAppearanceCompareAndSet,
  ) => Effect.Effect<
    OuterClientAppearanceCompareAndSetResult,
    OuterClientLocalStateFailure
  >
}

export class OuterClientAppearanceSettingsOwner extends Context.Service<
  OuterClientAppearanceSettingsOwner,
  OuterClientAppearanceSettingsOwnerService
>()("@outer/client/internal/OuterClientAppearanceSettingsOwner") {}
