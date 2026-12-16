export type SpaceSelectionQuote = {
  readonly id: string
  readonly messageId: string
  readonly sender: string
  readonly text: string
  readonly kind?: "quote" | "comment"
  readonly groupTitle?: string
  readonly file?: string
}

export const formatSelectionQuotes = (
  quotes: ReadonlyArray<SpaceSelectionQuote>,
  body: string,
) =>
  [
    ...quotes.map((quote) => {
      const quotedBody = quote.text
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n")
      if (quote.file !== undefined)
        return `Quoting ${quote.file}:\n${quotedBody}`
      if (quote.kind !== "comment") return quotedBody
      const source =
        quote.groupTitle === undefined
          ? quote.sender
          : `${quote.groupTitle} · ${quote.sender}`
      return `> ${source}\n${quotedBody}`
    }),
    ...(body.length === 0 ? [] : [body]),
  ].join("\n\n")
