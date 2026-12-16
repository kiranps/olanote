import type { PageDocument } from "./PageEditor";

export type Page = {
  id: string;
  parentId: string | null;
  title: string;
};

export type WorkspaceData = {
  pages: Page[];
  documents: Record<string, PageDocument>;
};

export const welcomePageId = "welcome";

export const initialPages: (Page & { document: PageDocument })[] = [
  {
    id: welcomePageId,
    parentId: null,
    title: "Welcome",
    document: [
      {
        type: "paragraph",
        content: "Write a note here or create a page for something new.",
      },
      {
        type: "paragraph",
        content: "Type / to add a heading, list, or checklist.",
      },
    ],
  },
  {
    id: "getting-started",
    parentId: welcomePageId,
    title: "Getting started",
    document: [
      { type: "checkListItem", content: "Create a page or subpage" },
      {
        type: "checkListItem",
        content: "Select some text to format it or add a link",
      },
    ],
  },
];

export type WorkspaceChange =
  | { type: "create"; page: Page }
  | { type: "delete"; id: string }
  | { type: "move"; id: string; parentId: string | null; siblingIds: string[] }
  | { type: "rename"; id: string; title: string; previous: string }
  | {
      type: "edit";
      id: string;
      document: PageDocument;
      previous?: PageDocument;
    };

export type SyncState =
  | { state: "checking" }
  | { state: "signed-out"; message?: string }
  | { state: "syncing" }
  | { state: "synced" }
  | { state: "failed"; message: string; retryAt: number };

export type SyncConflict = { id: number; detail: string };

export type WorkspaceRequest =
  | { type: "load" }
  | { type: "login"; credentials: { username: string; password: string } }
  | { type: "sync"; force?: boolean }
  | { type: "dismiss-conflict"; id: number }
  | WorkspaceChange;

export type WorkspaceResponse =
  | {
      type: "loaded" | "saved";
      workspace: WorkspaceData;
      conflicts: SyncConflict[];
    }
  | {
      type: "sync-status";
      status: SyncState;
      workspace?: WorkspaceData;
      conflicts: SyncConflict[];
      pending: boolean;
    }
  | { type: "conflicts"; conflicts: SyncConflict[] }
  | { type: "error"; message: string };
