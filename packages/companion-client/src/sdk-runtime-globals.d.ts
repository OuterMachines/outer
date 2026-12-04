export {}

declare global {
  type BodyInit = NonNullable<RequestInit["body"]>
  type RequestInfo = string | URL | Request
  type VoidFunction = () => void

  var location: { readonly origin: string } | undefined
}
