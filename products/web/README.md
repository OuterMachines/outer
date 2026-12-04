# `@outer/web`

Vite browser host for the shared Constellation application in `packages/client`.
It supplies gateway bootstrap, authentication, browser services, and local state.
Presentation components and themes come from `packages/ui-react`.

## Workspace commands

| Command | Purpose |
| --- | --- |
| `bun run --filter=@outer/web dev` | Start the Vite development server. |
| `bun run --filter=@outer/web build` | Build the production web bundle. |
| `bun run --filter=@outer/web start` | Preview the built bundle locally. |
| `bunx --bun turbo run typecheck --filter=@outer/web` | Typecheck through Turbo. |

## Key files

- `src/main.tsx` mounts the shared client.
- `src/client-host-session.ts` composes the browser application services.
- `src/client-live-gateway-session.ts` connects to the gateway.
- `src/client-renderer-host.ts` provides the browser renderer host.
- `src/client-window-environment.ts` supplies browser window state.

## Related packages

- `packages/client` owns the shared application.
- `packages/ui-react` owns React presentation components and styling.
- `packages/sdk` provides gateway clients used by the host.
