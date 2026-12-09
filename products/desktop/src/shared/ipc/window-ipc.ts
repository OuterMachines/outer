import type { OpenAppRouteInput } from "@/shared/desktop-window"

export const WindowIpc = {
  close: "window:close",
  isFocused: "window:isFocused",
  focus: "window:focus",
  openExternal: "window:openExternal",
  openPath: "window:openPath",
  openRoute: "window:openRoute",
} as const

export type OpenPathRequest = {
  path: string
  openWith?: string
}

export type { OpenAppRouteInput }
