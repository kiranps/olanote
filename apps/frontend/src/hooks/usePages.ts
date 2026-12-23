import { useCallback, useRef, useState } from "react";
import type { PageDocument } from "../editor-schema";
import {
  getFirstRootPageId,
  getPagePath,
  getPageSubtreeIds,
  movePageInTree,
} from "../features/pages/page-tree";
import {
  type Page,
  type PageChange,
  welcomePageId,
} from "../features/pages/types";

const untitled = "Untitled";

type UsePagesOptions = {
  initial: Page[];
  save: (change: PageChange) => void;
};

export function usePages({ initial, save }: UsePagesOptions) {
  const [pages, setPages] = useState(initial);
  const pagesRef = useRef(initial);
  function updatePages(next: Page[]) {
    pagesRef.current = next;
    setPages(next);
  }
  const [activeId, setActiveId] = useState(() => getFirstRootPageId(initial));
  const [expandedItems, setExpandedItems] = useState([welcomePageId]);
  const [newPageId, setNewPageId] = useState<string>();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const path = activeId ? getPagePath(pages, activeId) : [];
  const activePage = path.at(-1);

  function revealParents(id: string, includePage = false) {
    const pagePath = getPagePath(pages, id);
    const ancestors = includePage ? pagePath : pagePath.slice(0, -1);
    setExpandedItems((current) => [
      ...new Set([...current, ...ancestors.map((page) => page.id)]),
    ]);
  }

  function selectPage(id: string) {
    revealParents(id);
    setActiveId(id);
    setNewPageId(undefined);
    setDrawerOpen(false);
  }

  function createPage(parentId: string | null) {
    const id = crypto.randomUUID();
    if (parentId !== null) revealParents(parentId, true);
    const page: Page = {
      id,
      parentId,
      title: untitled,
      document: [],
      sortOrder:
        Math.max(0, ...pagesRef.current.map((page) => page.sortOrder)) + 1,
    };
    updatePages([...pagesRef.current, page]);
    save({ type: "create", page });
    setActiveId(id);
    setNewPageId(id);
    setDrawerOpen(false);
  }

  function renamePage(
    id: string,
    title: string,
    previous = pages.find((page) => page.id === id)?.title,
  ) {
    if (previous === undefined) return;
    if (newPageId === id) setNewPageId(undefined);
    updatePages(
      pagesRef.current.map((page) =>
        page.id === id ? { ...page, title } : page,
      ),
    );
    save({ type: "rename", id, title, previous });
  }

  function editPage(id: string, document: PageDocument) {
    const previous = pagesRef.current.find((page) => page.id === id)?.document;
    if (!previous) return;
    updatePages(
      pagesRef.current.map((page) =>
        page.id === id ? { ...page, document } : page,
      ),
    );
    save({ type: "edit", id, document, previous });
  }

  function movePage(id: string, parentId: string | null, index?: number) {
    const moved = movePageInTree(pagesRef.current, id, parentId, index);
    if (!moved) return;
    updatePages(moved.pages);
    if (parentId) revealParents(parentId, true);
    save({ type: "move", id, parentId, siblingIds: moved.siblingIds });
  }

  function deletePage(id: string) {
    const page = pages.find((page) => page.id === id);
    if (!page) return;
    const removed = getPageSubtreeIds(pages, id);
    const message =
      removed.size > 1
        ? `Delete “${page.title}” and its ${removed.size - 1} subpages permanently?`
        : `Delete “${page.title}” permanently?`;
    if (!window.confirm(message)) return;
    const remaining = pagesRef.current.filter((page) => !removed.has(page.id));
    updatePages(remaining);
    setExpandedItems((current) => current.filter((id) => !removed.has(id)));
    if (activeId && removed.has(activeId)) {
      setActiveId(page.parentId ?? getFirstRootPageId(remaining));
      setNewPageId(undefined);
    }
    save({ type: "delete", id });
  }

  function openDrawer() {
    setNewPageId(undefined);
    setDrawerOpen(true);
  }

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
  }, []);

  return {
    pages,
    activeId,
    activePage,
    path,
    expandedItems,
    setExpandedItems,
    newPageId,
    drawerOpen,
    selectPage,
    createPage,
    renamePage,
    editPage,
    movePage,
    deletePage,
    openDrawer,
    closeDrawer,
  };
}
