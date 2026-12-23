# Data layer

SQLocal manages the browser's SQLite database, Drizzle ORM defines and queries
the schema, and Drizzle Kit generates SQL migrations.

```text
data/
├── models/
│   └── workspace.ts
├── repositories/
│   └── workspace.repo.ts
└── db/
    ├── index.ts
    └── migrations/
```

## Workspace schema

The `pages` table stores the workspace tree and BlockNote documents.

| Column | Type | Purpose |
| --- | --- | --- |
| `id` | text | Primary key |
| `parent_id` | text, nullable | Parent page ID, or null for a root page |
| `title` | text | Page title |
| `document` | JSON array | BlockNote document |
| `sort_order` | integer | Page ordering |

## Database lifecycle

`openDatabase()` opens `olanote.sqlite3` in the browser's Origin Private File
System (OPFS), enables foreign keys, and applies pending migrations in a
transaction. The first migration seeds the Welcome and Getting started pages.

`WorkspaceRepository` provides `load()` and `save(change)`. Workspace changes
are saved transactionally. The browser retains the database across reloads
within the same origin and profile.

## Migrations

1. Update `models/workspace.ts`.
2. Run `bun run db:generate` from `apps/frontend`.
3. Review the generated SQL and metadata in `db/migrations/`.

Pending migrations run automatically when the workspace opens.

Run `bun test` from `apps/frontend` to check repository operations and the
workspace save queue.
