import type { JournalEntry } from "#outer/journal/entry"

export function personWroteEntry(
  entry: Pick<JournalEntry, "author">,
  personId: string,
) {
  return (
    entry.author.kind === "person" &&
    entry.author.person.contextIdentityId === personId
  )
}
