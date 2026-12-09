export const OUTER_IDENTITY_PALETTE = [
  { id: "rose", label: "Rose", value: "#e64b9e" },
  { id: "coral", label: "Coral", value: "#fe5b52" },
  { id: "amber", label: "Amber", value: "#f9a341" },
  { id: "yellow", label: "Yellow", value: "#ffd63d" },
  { id: "lime", label: "Lime", value: "#a8dc4a" },
  { id: "moss", label: "Moss", value: "#00813f" },
  { id: "teal", label: "Teal", value: "#35c7b5" },
  { id: "sky", label: "Sky", value: "#55c2fb" },
  { id: "indigo", label: "Lavender", value: "#a594f5" },
  { id: "violet", label: "Violet", value: "#8246c4" },
  { id: "slate", label: "Slate", value: "#9aadc2" },
  { id: "white", label: "Off-white", value: "#f0eee9" },
  { id: "grey", label: "Grey", value: "#606874" },
  { id: "charcoal", label: "Charcoal", value: "#292b2f" },
] as const

export type OuterIdentityColorId = (typeof OUTER_IDENTITY_PALETTE)[number]["id"]

export const OUTER_DEFAULT_IDENTITY_COLOR_ID: OuterIdentityColorId = "sky"
