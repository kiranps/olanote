import type { WorkspaceChange } from "./workspace-data";

export function appendChange(
  queue: WorkspaceChange[],
  change: WorkspaceChange,
  protectingFirst: boolean,
) {
  const last = queue.at(-1);
  // Keep the base of the first edit when replacing an unsent document.
  if (
    queue.length > (protectingFirst ? 1 : 0) &&
    last?.type === "edit" &&
    change.type === "edit" &&
    last.id === change.id
  ) {
    queue[queue.length - 1] = {
      ...change,
      previous: last.previous,
    };
  } else {
    queue.push(change);
  }
}
