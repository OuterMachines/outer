import type {
  LeadObject,
  LeadOwner,
  LeadWrite,
} from "@outer/gate/contracts/lead"
import { Context, type Effect } from "effect"

export type RefusedHeadWrite = {
  readonly owner: LeadOwner
  readonly key: string
  readonly sent: LeadWrite
  readonly current: LeadObject | undefined
}

export type RefusedHeadWriteSettled =
  | { readonly kind: "settled" }
  | { readonly kind: "waits"; readonly why: string }

export type DroppedHeadWrite = {
  readonly owner: LeadOwner
  readonly key: string
  readonly writeId: string
  readonly why: string
}

export type RefusedHeadWriteHandler = {
  readonly owns: (key: string) => boolean
  readonly settle: (
    refused: RefusedHeadWrite,
  ) => Effect.Effect<RefusedHeadWriteSettled>
  readonly drop: (dropped: DroppedHeadWrite) => Effect.Effect<void>
}

export const RefusedHeadWrites = Context.Reference<
  ReadonlyArray<RefusedHeadWriteHandler>
>("@outer/distro/RefusedHeadWrites", { defaultValue: () => [] })
