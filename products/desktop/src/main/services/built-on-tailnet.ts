import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { app } from "electron"
import { Schema } from "effect"
import {
  defaultReleaseServerAddress,
  LOCAL_RELEASE_ROOT_FOLDER,
  RELEASE_SERVER_MARKETPLACE_PATH,
  TAILNET_IPV4_PATTERN,
} from "@/shared/local-update-feed"

const BuiltOnMetadataSchema = Schema.Struct({
  outerBuiltOnTailnetAddress: Schema.optional(Schema.String),
})
const decodeBuiltOnMetadata = Schema.decodeUnknownSync(
  Schema.fromJsonString(BuiltOnMetadataSchema),
)

const readBuiltOnTailnetAddress = () => {
  try {
    const address = decodeBuiltOnMetadata(
      fs.readFileSync(path.join(app.getAppPath(), "package.json"), "utf8"),
    ).outerBuiltOnTailnetAddress?.trim()
    return address !== undefined && TAILNET_IPV4_PATTERN.test(address)
      ? address
      : undefined
  } catch {
    return undefined
  }
}

let builtOn: { readonly address: string | undefined } | undefined
export const builtOnTailnetAddress = () =>
  (builtOn ??= { address: readBuiltOnTailnetAddress() }).address

const localReleaseRoot = () => {
  const configured = process.env.OUTER_LOCAL_RELEASE_ROOT?.trim()
  if (configured) return path.resolve(configured)
  const dataHome = process.env.XDG_DATA_HOME?.trim()
  return path.join(
    dataHome && path.isAbsolute(dataHome)
      ? dataHome
      : path.join(os.homedir(), ".local", "share"),
    LOCAL_RELEASE_ROOT_FOLDER,
  )
}

export const desktopDefaultReleaseServerAddress = () =>
  defaultReleaseServerAddress({
    builtOnTailnetAddress: builtOnTailnetAddress(),
    holdsReleaseFeed: fs.existsSync(
      path.join(localReleaseRoot(), RELEASE_SERVER_MARKETPLACE_PATH),
    ),
  })
