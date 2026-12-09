/// <reference types="vite/client" />

declare module "*?worker&url" {
  const workerUrl: string
  export default workerUrl
}

declare module "*.otf" {
  const src: string
  export default src
}

declare module "*.aac" {
  const src: string
  export default src
}

declare module "*.svg" {
  const src: string
  export default src
}
