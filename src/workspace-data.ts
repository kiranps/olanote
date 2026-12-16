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
  | { type: "rename"; id: string; title: string }
  | { type: "edit"; id: string; document: PageDocument };

export type WorkspaceRequest = { type: "load" } | WorkspaceChange;

export type WorkspaceResponse =
  | { type: "loaded"; workspace: WorkspaceData }
  | { type: "saved" }
  | { type: "error"; message: string };
