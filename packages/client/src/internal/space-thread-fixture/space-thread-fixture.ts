import { OUTER_LOGO_URL } from "@outer/ui-react"
import {
  makeSpaceThreadFixtureLayer as makeSharedSpaceThreadFixtureLayer,
  SPACE_THREAD_FIXTURE_TRANSCRIPTS as sharedTranscripts,
} from "#internal/space-thread-fixture-core"

export {
  SpaceThreadFixtureId,
  SPACE_THREAD_FIXTURE_VIEWER,
} from "#internal/space-thread-fixture-core"

const SPACE_THREAD_FIXTURE_TRANSCRIPTS = sharedTranscripts.map(
  (transcript) => ({
    ...transcript,
    space:
      transcript.space.slug === "outer"
        ? { ...transcript.space, avatar: OUTER_LOGO_URL }
        : transcript.space,
    messages: transcript.messages.map((message) => ({
      ...message,
      sender:
        message.sender.id === "outer" && message.sender.avatar === undefined
          ? { ...message.sender, avatar: OUTER_LOGO_URL }
          : message.sender,
    })),
  }),
)

export const makeSpaceThreadFixtureLayer = (
  transcripts?: Parameters<typeof makeSharedSpaceThreadFixtureLayer>[0],
  options?: Parameters<typeof makeSharedSpaceThreadFixtureLayer>[1],
) =>
  makeSharedSpaceThreadFixtureLayer(
    transcripts ?? SPACE_THREAD_FIXTURE_TRANSCRIPTS,
    options,
  )
