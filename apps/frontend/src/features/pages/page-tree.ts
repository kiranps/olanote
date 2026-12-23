import type { Page } from "./types";

export const pageTreeRootId = "pages-root";

export type PageMove = {
  pages: Page[];
  siblingIds: string[];
};

export type PageTreeData = {
  byId: Map<string, Page>;
  children: Map<string, string[]>;
};

export function getPagePath(pages: Page[], id: string): Page[] {
  const byId = new Map(pages.map((page) => [page.id, page]));
  const path: Page[] = [];
  let page = byId.get(id);

  while (page) {
    path.push(page);
    page = page.parentId === null ? undefined : byId.get(page.parentId);
  }

  return path.reverse();
}

export function getFirstRootPageId(pages: Page[]) {
  return pages.find((page) => page.parentId === null)?.id;
}

export function getPageSubtreeIds(pages: Page[], id: string) {
  return new Set(
    pages
      .filter((page) =>
        getPagePath(pages, page.id).some((ancestor) => ancestor.id === id),
      )
      .map((page) => page.id),
  );
}

export function movePageInTree(
  pages: Page[],
  id: string,
  parentId: string | null,
  index?: number,
): PageMove | undefined {
  const page = pages.find((page) => page.id === id);
  if (
    !page ||
    (parentId &&
      getPagePath(pages, parentId).some((ancestor) => ancestor.id === id))
  )
    return;
  const siblings = pages.filter(
    (page) => page.parentId === parentId && page.id !== id,
  );
  siblings.splice(index ?? siblings.length, 0, { ...page, parentId });
  const siblingIds = siblings.map((page) => page.id);
  const movedIds = new Set(siblingIds);
  return {
    pages: [
      ...pages.filter((page) => !movedIds.has(page.id)),
      ...siblings.map((page, index) => ({ ...page, sortOrder: index + 1 })),
    ],
    siblingIds,
  };
}

export function buildPageTree(pages: Page[]): PageTreeData {
  const byId = new Map(pages.map((page) => [page.id, page]));
  const children = new Map<string, string[]>();
  for (const page of pages) {
    const parent = page.parentId ?? pageTreeRootId;
    const siblings = children.get(parent) ?? [];
    siblings.push(page.id);
    children.set(parent, siblings);
  }
  return { byId, children };
}
