# Repository Guidelines

## Project Structure

The frontend application lives in `apps/frontend/`.

- `apps/frontend/src/index.ts` runs the Bun server, defines the API routes, and serves `src/index.html` for unmatched routes.
- `apps/frontend/src/frontend.tsx` mounts React. `apps/frontend/src/App.tsx` renders the page and `apps/frontend/src/APITester.tsx` provides a form for trying the API.
- `apps/frontend/src/index.css` imports Tailwind CSS and holds shared styles. SVG assets live alongside the UI in `apps/frontend/src/`.
- `apps/frontend/build.ts` bundles the HTML entry points and their assets into `apps/frontend/dist/`. `apps/frontend/bunfig.toml` configures the Tailwind plugin for the dev server.

## Build and Development

Run these commands from `apps/frontend/` with Bun 1.4.5, the version recorded in the README.

- `bun install` installs dependencies from `bun.lock`.
- `bun dev` starts the server with hot reloading. Open the URL printed in the terminal.
- `bun start` starts the server in production mode.
- `bun run build` rebuilds the minified browser bundle in `dist/`.
- `bun run typecheck` checks the project against `tsconfig.json`.

## Coding Style

Use strict TypeScript and TSX for React components. Match the existing two-space indentation, double quotes, and trailing commas. Use PascalCase for component names and filenames, such as `APITester.tsx`, and camelCase for functions and variables. Use Tailwind utilities in JSX and keep shared styles in `src/index.css`. Run `bun run lint` and `bun run format:check` to check code with Biome. Run `bun run format` to apply formatting.

## Testing

For new automated tests, use `bun:test`, name files `*.test.ts` or `*.test.tsx`, and run `bun test`. This checkout has no test suite or configured coverage threshold. For API changes, use the browser form to verify GET and PUT requests to `/api/hello` and a GET request to `/api/hello/Ada`. Check the returned JSON.

## Commits and Pull Requests

Git history is unavailable in this checkout. Use a short, imperative commit subject. In the pull request, summarize the change, list the checks you ran, link any related issue, and include screenshots for visible UI changes. Delegate Git commit work and commit message generation to the committer subagent.
