# OlaNote

Run the following commands from `apps/frontend`.

To install dependencies:

```bash
bun install
```

To start a development server:

```bash
bun dev
```

To build and preview the production bundle locally:

```bash
bun run build
bun run preview
```

Stop the development server before starting preview. Both use port 3000. Deploy the generated `apps/frontend/dist/` directory through a production web server.

To type check:

```bash
bun run typecheck
```

Run `bun run lint` to lint the code, `bun run format` to apply formatting, and `bun run format:check` to check formatting.

## Workspace storage

OlaNote saves pages and BlockNote content locally in the browser using SQLocal
and Drizzle ORM. Open the app on localhost or an HTTPS origin with OPFS support.

See the [data layer README](apps/frontend/src/data/README.md) for the schema,
database initialization, and migrations.

## Tests

Run `bun test` from `apps/frontend`.

Use Bun 1.4.5 for dependency management and tests, and Node.js 24 LTS for Vite.

The separate [credential broker](apps/credential-broker/README.md) has its own
setup and test instructions.
