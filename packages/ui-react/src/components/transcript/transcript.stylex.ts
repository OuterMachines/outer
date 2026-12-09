import * as stylex from "@stylexjs/stylex"

export const styles = stylex.create({
  transcript: { display: "flex", flexDirection: "column", gap: 20 },
  gap: (value: number) => ({ gap: value }),
})
