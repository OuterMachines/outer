import type {
  ComputerStoragePart,
  ComputerStorageReport,
  ComputerStorageSection,
} from "@outer/gate/contracts/computer-setup"
import type { Layer } from "effect"

import {
  type ComputerStorageResult,
  type OuterClientComputerStorage,
  makeComputerStorageLayer,
} from "#computer-storage-data"

const GB = 1_000_000_000
const MB = 1_000_000

const section = (
  value: Omit<ComputerStorageSection, "bytes">,
): ComputerStorageSection => ({
  ...value,
  bytes: value.parts.reduce(
    (sum: number, entry: ComputerStoragePart) => sum + entry.bytes,
    0,
  ),
})

const report = (input: {
  readonly computerId: string
  readonly name: string
  readonly thisComputer: boolean
  readonly sections: ReadonlyArray<ComputerStorageSection>
}): ComputerStorageReport => ({
  ...input,
  measuredAt: new Date(Date.now() - 3 * 60_000).toISOString(),
  totalBytes: input.sections.reduce((sum, entry) => sum + entry.bytes, 0),
})

const THIS_MAC = report({
  computerId: "this-mac",
  name: "MacBook Pro",
  thisComputer: true,
  sections: [
    section({
      id: "tasks",
      label: "Tasks",
      summary:
        "14 Tasks keep files on this computer: their folders, agent sessions and the copies they edit.",
      parts: [
        {
          label: "Rebuild the release pipeline",
          detail: "Outer Dev",
          bytes: 4.21 * GB,
        },
        {
          label: "Port the storage walker",
          detail: "Outer Dev",
          bytes: 2.84 * GB,
        },
        { label: "Draft the Q4 plan", detail: "Company", bytes: 612 * MB },
        {
          label: "Clean up old VM images",
          detail: "Outer Dev",
          bytes: 455 * MB,
        },
        { label: "Weekly inbox digest", detail: "Main", bytes: 188 * MB },
        {
          label: "Fix the Safari sign-in stall",
          detail: "Outer Dev",
          bytes: 141 * MB,
        },
        { label: "Sort tax receipts", detail: "Home", bytes: 96 * MB },
        { label: "Summarize the HN thread", detail: "Main", bytes: 44 * MB },
        { label: "6 other Tasks", bytes: 63 * MB },
        { label: "Shared by a Space's Tasks", bytes: 1.37 * GB },
      ],
    }),
    section({
      id: "spaces",
      label: "Spaces",
      summary: "Files of 4 Spaces, and your conversations and history.",
      parts: [
        { label: "Conversations and history", bytes: 1.12 * GB },
        { label: "Outer Dev", bytes: 2.36 * GB },
        { label: "Company", bytes: 318 * MB },
        { label: "Home", bytes: 74 * MB },
        { label: "Main", bytes: 12 * MB },
        { label: "Files shared across Spaces", bytes: 205 * MB },
      ],
    }),
    section({
      id: "runtime",
      label: "Outer and its runtime",
      summary:
        "VM images and runtime packs, the Outer program, plugins and agents' sign-ins.",
      parts: [
        { label: "VM images and runtime packs", bytes: 9.48 * GB },
        { label: "Plugins", bytes: 1.02 * GB },
        { label: "The Outer program", bytes: 238 * MB },
        { label: "Agents' sign-ins and settings", bytes: 166 * MB },
      ],
    }),
    section({
      id: "caches",
      label: "Caches and logs",
      summary: "Logs, diagnostics and anything else Outer keeps here.",
      parts: [
        { label: "Logs", bytes: 64 * MB },
        { label: "Everything else", bytes: 31 * MB },
        { label: "Diagnostics", bytes: 2 * MB },
      ],
    }),
  ],
})

const STUDIO = report({
  computerId: "studio",
  name: "Studio",
  thisComputer: false,
  sections: [
    section({
      id: "tasks",
      label: "Tasks",
      summary:
        "3 Tasks keep files on this computer: their folders, agent sessions and the copies they edit.",
      parts: [
        {
          label: "Render the launch video",
          detail: "Company",
          bytes: 18.4 * GB,
        },
        {
          label: "Train the voice model",
          detail: "Outer Dev",
          bytes: 6.2 * GB,
        },
        { label: "Transcribe the interviews", detail: "Main", bytes: 410 * MB },
      ],
    }),
    section({
      id: "spaces",
      label: "Spaces",
      summary: "Files of 2 Spaces, and your conversations and history.",
      parts: [
        { label: "Company", bytes: 4.6 * GB },
        { label: "Conversations and history", bytes: 980 * MB },
        { label: "Outer Dev", bytes: 640 * MB },
      ],
    }),
    section({
      id: "runtime",
      label: "Outer and its runtime",
      summary:
        "VM images and runtime packs, the Outer program, plugins and agents' sign-ins.",
      parts: [
        { label: "VM images and runtime packs", bytes: 8.9 * GB },
        { label: "Plugins", bytes: 740 * MB },
        { label: "The Outer program", bytes: 236 * MB },
        { label: "Agents' sign-ins and settings", bytes: 58 * MB },
      ],
    }),
    section({
      id: "caches",
      label: "Caches and logs",
      summary: "Logs, diagnostics and anything else Outer keeps here.",
      parts: [{ label: "Logs", bytes: 38 * MB }],
    }),
  ],
})

const answers = new Map<string, ComputerStorageResult>([
  ["this-mac", { kind: "measured", report: THIS_MAC }],
  ["studio", { kind: "measured", report: STUDIO }],
  [
    "cloud-runner",
    {
      kind: "refused",
      message:
        "Update Outer on Cloud Runner: it speaks peer protocol 29 and this computer speaks peer protocol 30, so the two exchange nothing until then.",
    },
  ],
  [
    "research-gpu",
    {
      kind: "refused",
      message: "This computer could not reach Research GPU.",
    },
  ],
])

const measured = (result: ComputerStorageResult): ComputerStorageResult =>
  result.kind === "measured"
    ? {
        kind: "measured",
        report: { ...result.report, measuredAt: new Date().toISOString() },
      }
    : result

export const makeComputerStorageFixtureLayer =
  (): Layer.Layer<OuterClientComputerStorage> =>
    makeComputerStorageLayer(
      ({ computerId, refresh }) =>
        new Promise((resolve) => {
          const answer = answers.get(computerId) ?? {
            kind: "refused",
            message: "That computer is not one of your computers.",
          }
          setTimeout(
            () => resolve(refresh ? measured(answer) : answer),
            refresh ? 900 : 250,
          )
        }),
    )
