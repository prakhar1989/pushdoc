# Agent Guidelines

- Frontend uses **Solid 2** (`solid-js@^2`, `@solidjs/web@^2`) and **`@ui-sdk/solid`**.
  - Before editing Solid 2 UI code, review `packages/web/node_modules/solid-js/CHEATSHEET.md`.
  - Before using `@ui-sdk/solid`, read `packages/web/node_modules/@ui-sdk/solid/docs/llms.txt`.
- Backend runs on **Cloudflare Workers + D1 + R2** with **Hono** and **Better Auth** (native D1 adapter).
- Run `pnpm typecheck && pnpm test && pnpm build` before committing.

## UI Verification & Design Workflow

- **Before/After Screenshots**: For UI changes, capture **before** and **after** screenshots against the local dev server (`pnpm dev`) using Playwright (`playwright` + Google Chrome) at the relevant viewports (e.g. `390×844` for mobile, `1280×800` for desktop — using local D1 or mocked `/api/auth/me` & `/api/artifacts` responses when testing authenticated views), and show the screenshots directly to the user as proof before committing.
- **Dogfood Pushdoc**: When proposing new UI designs, mockups, or architecture notes, publish interactive HTML prototypes or Markdown docs on **Pushdoc** (via the `pushdoc` CLI if configured) and share the unlisted link so we build with our own product.
