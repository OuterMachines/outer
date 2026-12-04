import * as stylex from "@stylexjs/stylex"

export const styles = stylex.create({
  tile: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: 20,
    height: 20,
    borderRadius: 5,
    backgroundImage:
      "linear-gradient(rgb(255 255 255 / 24%), rgb(255 255 255 / 0%) 70%)",
    boxShadow:
      "inset 0 0 0 0.5px rgb(0 0 0 / 18%), inset 0 1px 0 rgb(255 255 255 / 22%)",
    color: "#ffffff",
  },
  tint: (color: string) => ({ backgroundColor: color }),
})
