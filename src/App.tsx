import { Menu } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AppShell, Drawer, MantineProvider } from "@mantine/core";
import "@mantine/core/styles.css";
import { PageEditor, type PageDocument } from "./PageEditor";
import {
  welcomePageId,
  type Page,
  type WorkspaceChange,
  type WorkspaceData,
} from "./workspace-data";
import { WorkspaceStorage, type StorageState } from "./workspace-storage";
import { PageNavigation } from "./PageNavigation";
import "./index.css";

const untitled = "Untitled";

function getPagePath(pages: Page[], id: string): Page[] {
  const byId = new Map(pages.map((page) => [page.id, page]));
  const path: Page[] = [];
  let page = byId.get(id);

  while (page) {
    path.push(page);
    page = page.parentId === null ? undefined : byId.get(page.parentId);
  }

  return path.reverse();
}

function PageTitle({
  title,
  focus,
  onRename,
}: {
  title: string;
  focus: boolean;
  onRename: (title: string) => void;
}) {
  const [draft, setDraft] = useState(title);
  const cancel = useRef(false);

  return (
    <input
      type="text"
      aria-label="Page title"
      className="page-title"
      // biome-ignore lint/a11y/noAutofocus: Focus follows an explicit new page action.
      autoFocus={focus}
      value={draft}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onFocus={(event) => {
        if (event.currentTarget.value === untitled)
          event.currentTarget.select();
      }}
      onBlur={() => {
        const nextTitle = cancel.current ? title : draft.trim() || untitled;
        cancel.current = false;
        setDraft(nextTitle);
        if (nextTitle !== title) onRename(nextTitle);
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          cancel.current = true;
          event.currentTarget.blur();
        }
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
    />
  );
}

function Workspace({
  initial,
  saveState,
  save,
  retry,
}: {
  initial: WorkspaceData;
  saveState: Extract<StorageState, { state: "ready" }>["save"];
  save: (change: WorkspaceChange) => void;
  retry: () => void;
}) {
  const [pages, setPages] = useState(initial.pages);
  const [documents, setDocuments] = useState(initial.documents);
  const firstPageId = initial.pages.find((page) => page.parentId === null)?.id;
  const [activeId, setActiveId] = useState(firstPageId);
  const [expandedItems, setExpandedItems] = useState([welcomePageId]);
  const [newPageId, setNewPageId] = useState<string>();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [showSaved, setShowSaved] = useState(false);
  const path = activeId ? getPagePath(pages, activeId) : [];
  const activePage = path.at(-1);

  useEffect(() => {
    if (saveState !== "saved") {
      setShowSaved(false);
      return;
    }
    setShowSaved(true);
    const timer = window.setTimeout(() => setShowSaved(false), 2000);
    return () => window.clearTimeout(timer);
  }, [saveState]);

  function revealParents(id: string, includePage = false) {
    const path = getPagePath(pages, id);
    const ancestors = includePage ? path : path.slice(0, -1);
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

  function renamePage(id: string, title: string) {
    if (newPageId === id) setNewPageId(undefined);
    setPages((current) =>
      current.map((page) => (page.id === id ? { ...page, title } : page)),
    );
    save({ type: "rename", id, title });
  }

  function editPage(id: string, document: PageDocument) {
    setDocuments((current) => ({ ...current, [id]: document }));
    save({ type: "edit", id, document });
  }

  function movePage(id: string, parentId: string | null, index?: number) {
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
    setPages([...pages.filter((page) => !movedIds.has(page.id)), ...siblings]);
    if (parentId) revealParents(parentId, true);
    save({ type: "move", id, parentId, siblingIds });
  }

  function deletePage(id: string) {
    const page = pages.find((page) => page.id === id);
    if (!page) return;
    const removed = new Set(
      pages
        .filter((page) =>
          getPagePath(pages, page.id).some((ancestor) => ancestor.id === id),
        )
        .map((page) => page.id),
    );
    const message =
      removed.size > 1
        ? `Delete “${page.title}” and its ${removed.size - 1} subpages permanently?`
        : `Delete “${page.title}” permanently?`;
    if (!window.confirm(message)) return;
    const remaining = pages.filter((page) => !removed.has(page.id));
    setPages(remaining);
    setDocuments((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([id]) => !removed.has(id)),
      ),
    );
    setExpandedItems((current) => current.filter((id) => !removed.has(id)));
    if (activeId && removed.has(activeId)) {
      setActiveId(
        page.parentId ?? remaining.find((page) => page.parentId === null)?.id,
      );
      setNewPageId(undefined);
    }
    save({ type: "delete", id });
  }

  const navigationProps = {
    pages,
    activeId,
    expandedItems,
    setExpandedItems,
    onSelect: selectPage,
    onCreate: createPage,
    onRename: renamePage,
    onMove: movePage,
    onDelete: deletePage,
  };

  return (
    <AppShell
      navbar={{ width: 272, breakpoint: "sm", collapsed: { mobile: true } }}
    >
      <AppShell.Navbar className="workspace-sidebar" visibleFrom="sm">
        <PageNavigation {...navigationProps} />
      </AppShell.Navbar>
      <Drawer
        title="Workspace navigation"
        opened={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        classNames={{
          content: "workspace-drawer",
          body: "workspace-drawer-body",
        }}
        size={300}
        returnFocus={newPageId === undefined}
      >
        <PageNavigation {...navigationProps} />
      </Drawer>
      <AppShell.Main className="workspace-main">
        <header className="workspace-bar">
          <button
            type="button"
            className="icon-button mobile-navigation-button"
            aria-label="Open workspace navigation"
            aria-expanded={drawerOpen}
            onClick={() => {
              setNewPageId(undefined);
              setDrawerOpen(true);
            }}
          >
            <Menu size={19} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <nav className="breadcrumbs" aria-label="Breadcrumb">
            <ol>
              {path.map((page) => (
                <li key={page.id}>
                  {page.id === activeId ? (
                    <span aria-current="page">{page.title}</span>
                  ) : (
                    <button type="button" onClick={() => selectPage(page.id)}>
                      {page.title}
                    </button>
                  )}
                </li>
              ))}
            </ol>
          </nav>
          <div className="storage-status">
            <span role="status">
              {saveState === "saving"
                ? "Saving…"
                : saveState === "failed"
                  ? "Changes could not be saved."
                  : showSaved
                    ? "Saved in this browser"
                    : ""}
            </span>
            {saveState === "failed" && (
              <button className="subpage-button" type="button" onClick={retry}>
                Retry save
              </button>
            )}
          </div>
        </header>
        <section className="document" aria-label="Current page">
          {activePage ? (
            <>
              <h1>
                <PageTitle
                  key={`${activePage.id}:${activePage.title}`}
                  title={activePage.title}
                  focus={newPageId === activeId}
                  onRename={(title) => renamePage(activePage.id, title)}
                />
              </h1>
              <PageEditor
                key={activeId}
                initialContent={documents[activePage.id]}
                onChange={(document) => editPage(activePage.id, document)}
              />
            </>
          ) : (
            <button
              type="button"
              className="subpage-button"
              onClick={() => createPage(null)}
            >
              Create a page
            </button>
          )}
        </section>
      </AppShell.Main>
    </AppShell>
  );
}

export function App() {
  const [storageState, setStorageState] = useState<StorageState>({
    state: "loading",
  });
  const storage = useRef<WorkspaceStorage>(undefined);

  useEffect(() => {
    const client = new WorkspaceStorage(setStorageState);
    storage.current = client;
    // Skip the discarded effect during React's development remount.
    queueMicrotask(() => {
      if (storage.current === client) client.retry();
    });
    return () => {
      storage.current = undefined;
      client.dispose();
    };
  }, []);

  const retry = () => storage.current?.retry();

  return (
    <MantineProvider forceColorScheme="light">
      {storageState.state === "ready" ? (
        <Workspace
          initial={storageState.workspace}
          saveState={storageState.save}
          save={(change) => storage.current?.save(change)}
          retry={retry}
        />
      ) : (
        <main className="document storage-startup">
          <h1>OlaNote</h1>
          {storageState.state === "loading" ? (
            <p role="status">Opening your workspace…</p>
          ) : (
            <>
              <p role="alert">
                Local storage is unavailable. Use a browser with OPFS support
                and close any other OlaNote tab, then try again.
              </p>
              <button className="subpage-button" type="button" onClick={retry}>
                Try again
              </button>
            </>
          )}
        </main>
      )}
    </MantineProvider>
  );
}
