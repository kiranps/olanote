import type {
  WorkspaceChange,
  WorkspaceData,
} from "../../../features/workspace/types";
import type { DatabaseSession } from "../../db/client";
import type { WorkspaceModel } from "./model";

export class WorkspaceClient {
  constructor(
    private readonly model: WorkspaceModel,
    private readonly database: DatabaseSession,
  ) {}

  async load(): Promise<WorkspaceData> {
    await this.database.ready();
    return this.database.read(() => this.model.load());
  }

  async save(change: WorkspaceChange): Promise<WorkspaceData> {
    await this.database.ready();
    return this.database.write(() => this.model.save(change));
  }
}

export function persistWorkspaceChange({
  client,
  change,
}: {
  client: Pick<WorkspaceClient, "save">;
  change: WorkspaceChange;
}) {
  return client.save(change);
}
