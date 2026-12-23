import { AppShell, Drawer } from "@mantine/core";
import type { ReactNode } from "react";
import type { Page, PageChange } from "../features/pages/types";
import { usePages } from "../hooks/usePages";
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
      </AppShell.Main>
    </AppShell>
  );
}
