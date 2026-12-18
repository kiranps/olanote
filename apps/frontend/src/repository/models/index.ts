import type { DatabaseContext, ModelRegistry } from "../db/model";
import { createWorkspaceModel } from "./workspace/workspace-model";

export function createModels(context: DatabaseContext): ModelRegistry {
  return {
    workspace: createWorkspaceModel(context),
  };
}
