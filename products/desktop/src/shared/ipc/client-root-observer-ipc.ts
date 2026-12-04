import { TaskSnapshotSchema } from "@outer/gate/contracts/task-commands"
import { TaskRefSchema } from "@outer/gate/contracts/task-refs"
import { Schema } from "effect"

const TransportSequenceSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)

export const DesktopClientRootObserverInstallInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  rootRef: TaskRefSchema,
})

export const DesktopClientRootObserverInstallReceiptSchema = Schema.Struct({
  version: Schema.Literal(1),
  rootRef: TaskRefSchema,
  sequence: Schema.Literal(1),
  initial: TaskSnapshotSchema,
})

export const DesktopClientRootObserverSignalSchema = Schema.Struct({
  version: Schema.Literal(1),
  rootRef: TaskRefSchema,
  sequence: TransportSequenceSchema,
  value: Schema.Union([
    Schema.Struct({
      _tag: Schema.Literals(["replay", "live"]),
      snapshot: TaskSnapshotSchema,
    }),
    Schema.Struct({ _tag: Schema.Literal("drain") }),
    Schema.Struct({ _tag: Schema.Literal("reconnecting") }),
    Schema.Struct({
      _tag: Schema.Literal("terminal"),
      reason: Schema.Literals([
        "source-failed",
        "source-completed",
        "transport-failed",
      ]),
      redacted: Schema.Literal(true),
    }),
  ]),
})

export const DesktopClientRootObserverAcknowledgeInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  rootRef: TaskRefSchema,
  sequence: TransportSequenceSchema,
})

export const DesktopClientRootObserverUninstallInputSchema =
  DesktopClientRootObserverInstallInputSchema

export const DesktopClientRootObserverUninstallReceiptSchema = Schema.Struct({
  version: Schema.Literal(1),
  uninstalled: Schema.Literal(true),
  terminalAcknowledged: Schema.Boolean,
})

export type DesktopClientRootObserverInstallInput = Schema.Schema.Type<
  typeof DesktopClientRootObserverInstallInputSchema
>
export type DesktopClientRootObserverInstallReceipt = Schema.Schema.Type<
  typeof DesktopClientRootObserverInstallReceiptSchema
>
export type DesktopClientRootObserverAcknowledgeInput = Schema.Schema.Type<
  typeof DesktopClientRootObserverAcknowledgeInputSchema
>
export type DesktopClientRootObserverUninstallInput = Schema.Schema.Type<
  typeof DesktopClientRootObserverUninstallInputSchema
>

export const ClientRootObserverIpc = Object.freeze({
  install: "outer:client-root-observer:install",
  signal: "outer:client-root-observer:signal",
  acknowledge: "outer:client-root-observer:acknowledge",
  uninstall: "outer:client-root-observer:uninstall",
})
