import type { Page } from "../../data/models/page";
import type { PageDocument } from "../../editor-schema";

export type { Page } from "../../data/models/page";

export type PageChange =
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

export const welcomePageId = "welcome";

export const initialPages: Page[] = [
  {
    id: welcomePageId,
    parentId: null,
    title: "Welcome",
    sortOrder: 1,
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
    sortOrder: 2,
    document: [
      { type: "checkListItem", content: "Create a page or subpage" },
      {
        type: "checkListItem",
        content: "Select some text to format it or add a link",
      },
    ],
  },
];
