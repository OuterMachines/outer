import { Effect } from "effect"
import { useEffect, useState } from "react"

export function useAvatarPreview(initial: string) {
  const [avatar, setAvatar] = useState(initial)
  useEffect(
    () => () => {
      if (avatar.startsWith("blob:"))
        Effect.runSync(Effect.sync(() => URL.revokeObjectURL(avatar)))
    },
    [avatar],
  )
  const select = (file: File) =>
    Effect.runSync(Effect.sync(() => setAvatar(URL.createObjectURL(file))))
  return { avatar, select }
}
