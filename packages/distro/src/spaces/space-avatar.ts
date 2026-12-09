import { Effect, Result } from "effect"
import * as Base64 from "effect/encoding/Base64"

const SPACE_AVATAR_SIDE = 256
const SPACE_AVATAR_WEBP_QUALITY = 85
const INLINE_IMAGE = /^data:image\/[a-z0-9.+-]+;base64,/iu

export function fittedSpaceAvatar(avatar: string) {
  return Effect.gen(function* () {
    if (!INLINE_IMAGE.test(avatar)) return avatar
    const bytes = Result.getOrUndefined(
      Base64.decode(avatar.slice(avatar.indexOf(",") + 1)),
    )
    if (bytes === undefined) return avatar
    const size = yield* Effect.tryPromise(() => new Bun.Image(bytes).metadata())
    if (size.width <= SPACE_AVATAR_SIDE && size.height <= SPACE_AVATAR_SIDE)
      return avatar
    return yield* Effect.tryPromise(() =>
      new Bun.Image(bytes)
        .resize(SPACE_AVATAR_SIDE, SPACE_AVATAR_SIDE, {
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: SPACE_AVATAR_WEBP_QUALITY })
        .dataurl(),
    )
  }).pipe(Effect.orElseSucceed(() => avatar))
}

const SCREEN_AVATAR_MAX_CHARACTERS = 96_000

export function spaceAvatarForScreen(avatar: string | null | undefined) {
  return Effect.gen(function* () {
    if (avatar === null || avatar === undefined || !INLINE_IMAGE.test(avatar))
      return undefined
    if (avatar.length <= SCREEN_AVATAR_MAX_CHARACTERS) return avatar
    const bytes = Result.getOrUndefined(
      Base64.decode(avatar.slice(avatar.indexOf(",") + 1)),
    )
    if (bytes === undefined) return undefined
    const fitted = yield* Effect.tryPromise(() =>
      new Bun.Image(bytes)
        .resize(SPACE_AVATAR_SIDE, SPACE_AVATAR_SIDE, {
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: SPACE_AVATAR_WEBP_QUALITY })
        .dataurl(),
    )
    return fitted.length <= SCREEN_AVATAR_MAX_CHARACTERS ? fitted : undefined
  }).pipe(Effect.orElseSucceed(() => undefined))
}
