import type { DatabaseResult } from "../../db/worker-protocol";
import type {
  WorkspaceChange,
  WorkspaceData,
} from "../../../features/workspace/types";
import type { SyncClient } from "../../db/client";
import type { WorkspaceModel } from "./model";

export class WorkspaceClient {
  constructor(
    private readonly model: WorkspaceModel,
    private readonly sync: SyncClient,
  ) {}

  async load(): Promise<DatabaseResult<WorkspaceData>> {
    await this.sync.ready();
    const data = await this.sync.read(() => this.model.load());
    return { data, sync: await this.sync.metadata() };
  }

  async save(change: WorkspaceChange): Promise<DatabaseResult<WorkspaceData>> {
    await this.sync.ready();
    const data = await this.model.save(change);
    return { data, sync: await this.sync.metadata() };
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
