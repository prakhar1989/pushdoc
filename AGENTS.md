# Agent Guidelines

- Frontend uses **Solid 2** (`solid-js@^2`, `@solidjs/web@^2`) and **`@ui-sdk/solid`**.
  - Before editing Solid 2 UI code, review `packages/web/node_modules/solid-js/CHEATSHEET.md`.
  - Before using `@ui-sdk/solid`, read `packages/web/node_modules/@ui-sdk/solid/docs/llms.txt`.
- Backend runs on **Cloudflare Workers + D1 + R2** with **Hono** and **Better Auth** (native D1 adapter).
- Run `pnpm typecheck && pnpm test && pnpm build` before committing.
