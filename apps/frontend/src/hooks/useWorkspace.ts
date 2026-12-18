import { useLayoutEffect, useRef, useState } from "react";
import type { PageDocument } from "../editor-schema";
import {
  getFirstRootPageId,
  getPagePath,
  getPageSubtreeIds,
  movePageInTree,
} from "../repository/models/workspace/page-tree";
import {
  welcomePageId,
  type WorkspaceChange,
  type WorkspaceData,
} from "../repository/models/workspace/workspace-data";

const untitled = "Untitled";

type UseWorkspaceOptions = {
  initial: WorkspaceData;
  revision: number;
  save: (change: WorkspaceChange) => void;
};

export function useWorkspace({ initial, revision, save }: UseWorkspaceOptions) {
  const [pages, setPages] = useState(initial.pages);
  const [documents, setDocuments] = useState(initial.documents);
  const documentsRef = useRef(initial.documents);
  const appliedRevision = useRef(revision);
  const [editorRevision, setEditorRevision] = useState(0);
  const [activeId, setActiveId] = useState(() =>
    getFirstRootPageId(initial.pages),
  );
  const [expandedItems, setExpandedItems] = useState([welcomePageId]);
  const [newPageId, setNewPageId] = useState<string>();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const path = activeId ? getPagePath(pages, activeId) : [];
  const activePage = path.at(-1);

  useLayoutEffect(() => {
    if (appliedRevision.current === revision) return;
    appliedRevision.current = revision;
    if (
      activeId &&
      JSON.stringify(documentsRef.current[activeId]) !==
        JSON.stringify(initial.documents[activeId])
    ) {
      setEditorRevision((current) => current + 1);
    }
    documentsRef.current = initial.documents;
    setPages(initial.pages);
    setDocuments(initial.documents);
    setActiveId((current) =>
      initial.pages.some((page) => page.id === current)
        ? current
        : getFirstRootPageId(initial.pages),
    );
  }, [activeId, initial, revision]);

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
    const page = { id, parentId, title: untitled };
    setPages((current) => [...current, page]);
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
    setPages((current) =>
      current.map((page) => (page.id === id ? { ...page, title } : page)),
    );
    save({ type: "rename", id, title, previous });
  }

  function editPage(id: string, document: PageDocument) {
    const previous = documentsRef.current[id];
    documentsRef.current = { ...documentsRef.current, [id]: document };
    setDocuments(documentsRef.current);
    save({ type: "edit", id, document, previous });
  }

  function movePage(id: string, parentId: string | null, index?: number) {
    const moved = movePageInTree(pages, id, parentId, index);
    if (!moved) return;
    setPages(moved.pages);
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
    const remaining = pages.filter((page) => !removed.has(page.id));
    setPages(remaining);
    documentsRef.current = Object.fromEntries(
      Object.entries(documentsRef.current).filter(([id]) => !removed.has(id)),
    );
    setDocuments(documentsRef.current);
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

  function closeDrawer() {
    setDrawerOpen(false);
  }

  return {
    pages,
    documents,
    activeId,
    activePage,
    path,
    expandedItems,
    setExpandedItems,
    newPageId,
    drawerOpen,
    editorRevision,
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
