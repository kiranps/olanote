import type { DatabaseContext, ModelHandlers, ModelSchema } from "../db/model";
import { WorkspaceModel } from "./workspace/model";
import type { WorkspaceOperations } from "./workspace/protocol";
import {
  checkTree,
  copyPages,
  migrateLegacyPages,
  seedWorkspaceSchema,
} from "./workspace/schema";

export type ModelContracts = { workspace: WorkspaceOperations };

const definitions = {
  workspace: {
    schema: {
      seed: seedWorkspaceSchema,
      validate: checkTree,
      migrations: [{ version: 3, apply: migrateLegacyPages }],
      copy: copyPages,
    },
    create(context: DatabaseContext) {
      const workspace = new WorkspaceModel(context);
      return {
        load: () => workspace.read(),
        save: (change: WorkspaceOperations["save"]["payload"]) =>
          workspace.save(change),
      };
    },
  },
} satisfies {
  [Name in keyof ModelContracts]: {
    schema: ModelSchema;
    create(context: DatabaseContext): ModelHandlers<ModelContracts[Name]>;
  };
};

type ModelRegistry = {
  [Name in keyof typeof definitions]: ReturnType<
    (typeof definitions)[Name]["create"]
  >;
};

export const modelSchemas: readonly ModelSchema[] = Object.values(
  definitions,
).map((definition) => definition.schema);

export function createModels(context: DatabaseContext): ModelRegistry {
  return Object.fromEntries(
    Object.entries(definitions).map(([name, definition]) => [
      name,
      definition.create(context),
    ]),
  ) as ModelRegistry;
}
