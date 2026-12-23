import { X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Page, PageChange } from "../features/pages/types";
import { getPageSubtreeIds } from "../features/pages/page-tree";
import { usePages } from "../hooks/usePages";
import { DeletePageDialog } from "./DeletePageDialog";
import { PageEditor } from "./PageEditor";
import { PageNavigation } from "./PageNavigation";
import { PageTitle } from "./PageTitle";
import { WorkspaceBar } from "./WorkspaceBar";

type WorkspaceProps = {
  initial: Page[];
  accountControls: ReactNode;
  notice?: ReactNode;
  save: (change: PageChange) => void;
};

export function Workspace({
  initial,
  accountControls,
  notice,
  save,
}: WorkspaceProps) {
  const workspace = usePages({ initial, save });
  const activePage = workspace.activePage;
  const [pendingDeleteId, setPendingDeleteId] = useState<string>();
  const pendingDelete = pendingDeleteId
    ? workspace.pages.find((page) => page.id === pendingDeleteId)
    : undefined;
  const navigationProps = {
    pages: workspace.pages,
    activeId: workspace.activeId,
    expandedItems: workspace.expandedItems,
    setExpandedItems: workspace.setExpandedItems,
    onSelect: workspace.selectPage,
    onCreate: workspace.createPage,
    onRename: workspace.renamePage,
    onMove: workspace.movePage,
    onDelete: (id: string) => {
      closeNavigation();
      setPendingDeleteId(id);
    },
  };

  const drawerRef = useRef<HTMLDialogElement>(null);
  const { drawerOpen, closeDrawer } = workspace;

  useEffect(() => {
    const drawer = drawerRef.current;
    if (!drawer || !drawerOpen) return;
    drawer.showModal();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const desktop = window.matchMedia("(min-width: 48rem)");
    function handleResize() {
      if (desktop.matches) closeDrawer();
    }
    desktop.addEventListener("change", handleResize);
    handleResize();
    return () => {
      desktop.removeEventListener("change", handleResize);
      drawer.close();
      document.body.style.overflow = previousOverflow;
    };
  }, [drawerOpen, closeDrawer]);

  function closeNavigation() {
    drawerRef.current?.close();
    closeDrawer();
  }

  return (
    <div className="min-h-dvh md:pl-[272px]">
      <aside className="fixed inset-y-0 left-0 hidden w-[272px] border-r border-[var(--line)] bg-[var(--sidebar)] md:block">
        <PageNavigation {...navigationProps} />
      </aside>
      <dialog
        ref={drawerRef}
        aria-label="Workspace navigation"
        className="fixed inset-y-0 left-0 m-0 h-dvh max-h-none w-[300px] max-w-full border-0 bg-[var(--sidebar)] text-[var(--ink)] backdrop:bg-black/35"
        onCancel={(event) => {
          event.preventDefault();
          closeNavigation();
        }}
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) closeNavigation();
        }}
      >
        <div className="flex h-full min-h-0 flex-col">
          <header className="flex shrink-0 items-center justify-between px-4 py-3 text-sm font-semibold">
            <span>Workspace navigation</span>
            <button
              type="button"
              className="icon-button"
              aria-label="Close workspace navigation"
              onClick={closeNavigation}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </header>
          <div className="min-h-0 flex-1">
            {drawerOpen && (
              <PageNavigation
                {...navigationProps}
                onSelect={(id) => {
                  closeNavigation();
                  workspace.selectPage(id);
                }}
                onCreate={(parentId) => {
                  closeNavigation();
                  workspace.createPage(parentId);
                }}
              />
            )}
          </div>
        </div>
      </dialog>
      {pendingDelete && (
        <DeletePageDialog
          title={pendingDelete.title}
          subpageCount={
            getPageSubtreeIds(workspace.pages, pendingDelete.id).size - 1
          }
          onCancel={() => setPendingDeleteId(undefined)}
          onConfirm={() => {
            workspace.deletePage(pendingDelete.id);
            setPendingDeleteId(undefined);
          }}
        />
      )}
      <main className="min-w-0">
        <WorkspaceBar
          path={workspace.path}
          activeId={workspace.activeId}
          navigationOpen={workspace.drawerOpen}
          accountControls={accountControls}
          onSelect={workspace.selectPage}
          onOpenNavigation={workspace.openDrawer}
        />
        {notice}
        <section className="document" aria-label="Current page">
          {activePage ? (
            <>
              <h1>
                <PageTitle
                  key={activePage.id}
                  title={activePage.title}
                  focus={workspace.newPageId === workspace.activeId}
                  onRename={(title, previous) =>
                    workspace.renamePage(activePage.id, title, previous)
                  }
                />
              </h1>
              <PageEditor
                key={workspace.activeId}
                initialContent={
                  activePage.document.length ? activePage.document : undefined
                }
                onChange={(document) =>
                  workspace.editPage(activePage.id, document)
                }
              />
            </>
          ) : (
            <button
              type="button"
              className="subpage-button"
              onClick={() => workspace.createPage(null)}
            >
              Create a page
            </button>
          )}
        </section>
      </main>
    </div>
  );
}
