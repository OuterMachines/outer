export function titleFromIdentifier(input: string): string {
  const words = input
    .replaceAll(/[-_.:]+/g, " ")
    .split(" ")
    .map((part) => part.trim())
    .filter(Boolean)
  if (words.length === 0) return input
  return words
    .map((word) => `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`)
    .join(" ")
}
