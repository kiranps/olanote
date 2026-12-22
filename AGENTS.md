# Repository Guidelines

## Project Structure

The frontend application lives in `apps/frontend/`.

- `apps/frontend/vite.config.ts` configures Vite, the local storage proxy, and cross-origin isolation. `apps/frontend/index.html` is the HTML entry point.
- `apps/frontend/src/frontend.tsx` mounts React. `apps/frontend/src/App.tsx` renders the page.
- `apps/frontend/src/index.css` imports Tailwind CSS and holds shared styles. SVG assets live alongside the UI in `apps/frontend/src/`.
- Vite bundles the frontend, SQLite WASM, and workers into `apps/frontend/dist/`.

## Build and Development

Run these commands from `apps/frontend/` with Bun 1.4.5 and Node.js 24 LTS.

- `bun install` installs dependencies from `bun.lock`.
- `bun dev` starts the server with hot reloading. Open the URL printed in the terminal.
- `bun run preview` serves the production build locally on port 3000. Production serves `dist/` through a reverse proxy.
- `bun run build` rebuilds the minified browser bundle in `dist/`.
- `bun run typecheck` checks the project against `tsconfig.json`.

## Coding Style

Use strict TypeScript and TSX for React components. Match the existing two-space indentation, double quotes, and trailing commas. Use PascalCase for component names and filenames, such as `APITester.tsx`, and camelCase for functions and variables. Use Tailwind utilities in JSX and keep shared styles in `src/index.css`. Run `bun run lint` and `bun run format:check` to check code with Biome. Run `bun run format` to apply formatting.

## Testing

For new automated tests, use `bun:test`, name files `*.test.ts` or `*.test.tsx`, and run `bun test`. Run the existing SQLite and sync tests. For broker or frontend storage proxy changes, verify login, refresh, logout, and workspace synchronization in the browser.

## Commits and Pull Requests

Git history is unavailable in this checkout. Use a short, imperative commit subject. In the pull request, summarize the change, list the checks you ran, link any related issue, and include screenshots for visible UI changes. Delegate Git commit work and commit message generation to the committer subagent.
