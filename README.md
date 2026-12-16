# bun-react-tailwind-template

Run the following commands from `apps/frontend`.

To install dependencies:

```bash
bun install
```

To start a development server:

```bash
bun dev
```

To run for production:

```bash
bun start
```

To type check:

```bash
bun check
```

Run `bun run lint` to lint the code, `bun run format` to apply formatting, and `bun run format:check` to check formatting.

## Workspace storage

OlaNote saves pages and BlockNote content to SQLite WASM in the browser's Origin Private File System (OPFS). Open the app in a browser with OPFS support on `localhost` or an HTTPS origin. The workspace belongs to that origin and browser profile. Clearing its site data removes the workspace.

Open one OlaNote tab per origin and profile. If a second tab cannot open the workspace, close the first tab and select **Try again**.

This project was created using `bun init` in bun v1.4.5. [Bun](https://bun.com) is a fast all-in-one JavaScript runtime.
