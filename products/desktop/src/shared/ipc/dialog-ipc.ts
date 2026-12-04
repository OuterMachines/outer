import type { FileFilter } from "electron"

export const DialogIpc = {
  open: "dialog:open",
  save: "dialog:save",
  saveFile: "dialog:save-file",
  downloadFile: "dialog:download-file",
} as const

export type DialogOpenOpts = {
  title?: string
  multiple?: boolean
  directory?: boolean
  defaultPath?: string
  filters?: FileFilter[]
}

export type DialogSaveOpts = {
  title?: string
  defaultPath?: string
  filters?: FileFilter[]
}

export type DialogSaveFileOpts = DialogSaveOpts & {
  data: ArrayBuffer
}

export type DialogDownloadFileOpts = {
  filename: string
  data: ArrayBuffer
}
