# Page data layer

SQLocal manages browser SQLite, Drizzle ORM defines and queries the schema, and
Drizzle Kit generates migrations.

```text
data/
├── models/page.ts
├── repositories/page.repo.ts
└── db/migrations/
```

Each Page contains its ID, parent ID, title, BlockNote document, and sort order.
PageRepository provides list, get, create, update, move, and subtree delete
operations. Page saves run transactionally.

The database opens at `/olanote.sqlite3` in OPFS. Its migration creates the
pages table and seeds Welcome and Getting started. The user may remove the
current database before adopting this initial page schema.

Update `models/page.ts` and run `bun run db:generate` from `apps/frontend`.
Pending generated SQL migrations are applied when the page repository opens.
