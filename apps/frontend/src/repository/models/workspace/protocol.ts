import type {
  WorkspaceChange,
  WorkspaceData,
} from "../../../features/workspace/types";
import type { Operation } from "../../db/model";

export type WorkspaceOperations = {
  load: Operation<undefined, WorkspaceData>;
  save: Operation<WorkspaceChange, WorkspaceData>;
};
