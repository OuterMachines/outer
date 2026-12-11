import type { OuterIdentityColorId } from "#internal/identity-palette"

export const FIXTURE_SPACE_COLORS = new Map<string, OuterIdentityColorId>([
  ["outer", "charcoal"],
  ["design", "amber"],
  ["research", "violet"],
  ["planning", "coral"],
  ["personal", "teal"],
  ["team", "sky"],
])

export const CLIENT_FIXTURE_SPACES = [
  {
    id: "outer",
    label: "Main",
    description: "Checking the latest changes…",
    signal: { kind: "running", label: "Running" },
  },
  {
    id: "design",
    label: "Design",
    description: "The updated mock is ready",
    signal: { kind: "unread", label: "Unread messages" },
  },
  {
    id: "research",
    label: "Research",
    description: "Which option should we use?",
    signal: { kind: "attention", label: "Interaction requested" },
  },
  {
    id: "planning",
    label: "Planning",
    description: "Couldn’t finish the last step",
    signal: { kind: "error", label: "Error" },
  },
  {
    id: "personal",
    label: "Personal",
    description: "Let’s pick this up tomorrow",
  },
  {
    id: "notes",
    label: "Notes",
    description: "Sounds good, thanks",
    timestamp: "Yesterday",
  },
  {
    id: "team",
    label: "Team",
    description: "I’ll have the screenshots ready by tomorrow.",
  },
] as const
