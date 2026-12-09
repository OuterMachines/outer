import type { ProcessorThreadPrompt } from "@outer/processor"
import type {
  SandboxThreadPromptControl,
  SandboxRunInput as SharedSandboxRunInput,
  SandboxRunOutput as SharedSandboxRunOutput,
  SandboxStreamEvent as SharedSandboxStreamEvent,
} from "@outer/services/sandbox"

export type ThreadPromptContext = Omit<SandboxThreadPromptControl, "format"> & {
  format?: ProcessorThreadPrompt["format"]
}
export type SandboxRunInput = SharedSandboxRunInput
export type SandboxRunOutput = SharedSandboxRunOutput

export type SandboxStreamEvent = SharedSandboxStreamEvent
