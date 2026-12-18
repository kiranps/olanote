import { useEffect, useState, type ReactNode } from "react";
import { AppShell, Drawer } from "@mantine/core";
import { useWorkspace } from "../hooks/useWorkspace";
import type {
  WorkspaceChange,
  WorkspaceData,
} from "../repository/models/workspace/workspace-data";
import type { SaveState } from "../repository/models/workspace/workspace-storage";
import { PageEditor } from "./PageEditor";
import { PageNavigation } from "./PageNavigation";
import { PageTitle } from "./PageTitle";
import { WorkspaceBar } from "./WorkspaceBar";

type WorkspaceProps = {
  initial: WorkspaceData;
  revision: number;
  syncControls: ReactNode;
  saveState: SaveState;
  save: (change: WorkspaceChange) => void;
  retry: () => void;
};

export function Workspace({
  initial,
  revision,
  syncControls,
  saveState,
  save,
  retry,
}: WorkspaceProps) {
  const workspace = useWorkspace({ initial, revision, save });
  const activePage = workspace.activePage;
  const [showSaved, setShowSaved] = useState(false);

  useEffect(() => {
    if (saveState !== "saved") {
      setShowSaved(false);
      return;
    }
    setShowSaved(true);
    const timer = window.setTimeout(() => setShowSaved(false), 2000);
    return () => window.clearTimeout(timer);
  }, [saveState]);

  const navigationProps = {
    pages: workspace.pages,
    activeId: workspace.activeId,
    expandedItems: workspace.expandedItems,
    setExpandedItems: workspace.setExpandedItems,
    onSelect: workspace.selectPage,
    onCreate: workspace.createPage,
    onRename: workspace.renamePage,
    onMove: workspace.movePage,
    onDelete: workspace.deletePage,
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
        opened={workspace.drawerOpen}
        onClose={workspace.closeDrawer}
        classNames={{
          content: "workspace-drawer",
          body: "workspace-drawer-body",
        }}
        size={300}
        returnFocus={workspace.newPageId === undefined}
      >
        <PageNavigation {...navigationProps} />
      </Drawer>
      <AppShell.Main className="workspace-main">
        <WorkspaceBar
          path={workspace.path}
          activeId={workspace.activeId}
          saveState={saveState}
          showSaved={showSaved}
          navigationOpen={workspace.drawerOpen}
          syncControls={syncControls}
          onSelect={workspace.selectPage}
          onOpenNavigation={workspace.openDrawer}
          onRetrySave={retry}
        />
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
                key={`${workspace.activeId}:${workspace.editorRevision}`}
                initialContent={workspace.documents[activePage.id]}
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
      </AppShell.Main>
    </AppShell>
  );
}
