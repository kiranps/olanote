import type { ModelSchema } from "../db/model";
import {
  checkTree,
  copyPages,
  migrateLegacyPages,
  seedWorkspaceSchema,
} from "./workspace/schema";

const definitions = {
  workspace: {
    seed: seedWorkspaceSchema,
    validate: checkTree,
    migrations: [{ version: 3, apply: migrateLegacyPages }],
    copy: copyPages,
  },
} satisfies Record<string, ModelSchema>;

export const modelSchemas: readonly ModelSchema[] = Object.values(definitions);
