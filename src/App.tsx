import { useMemo, useRef, useState } from "react";
import {
  AppShell,
  Drawer,
  MantineProvider,
  Tree,
  useTree,
  type TreeNodeData,
} from "@mantine/core";
import "@mantine/core/styles.css";
import { PageEditor, type PageDocument } from "./PageEditor";
import "./index.css";

type Page = {
  id: string;
  parentId: string | null;
  title: string;
};

const firstPageId = "welcome";
const untitled = "Untitled";

const initialPages: Page[] = [
  { id: firstPageId, parentId: null, title: "Welcome" },
  { id: "getting-started", parentId: firstPageId, title: "Getting started" },
];

const initialDocuments: Record<string, PageDocument> = {
  [firstPageId]: [
    {
      type: "paragraph",
      content: "Write a note here or create a page for something new.",
    },
    {
      type: "paragraph",
      content: "Type / to add a heading, list, or checklist.",
    },
  ],
  "getting-started": [
    { type: "checkListItem", content: "Create a page or subpage" },
    {
      type: "checkListItem",
      content: "Select some text to format it or add a link",
    },
  ],
};

function makePageTree(pages: Page[]): TreeNodeData[] {
  const roots: TreeNodeData[] = [];
  const nodes = new Map<string, TreeNodeData & { children: TreeNodeData[] }>(
    pages.map((page) => [
      page.id,
      { value: page.id, label: page.title, children: [] },
    ]),
  );

  for (const page of pages) {
    const node = nodes.get(page.id)!;
    const siblings: TreeNodeData[] =
      page.parentId === null ? roots : nodes.get(page.parentId)!.children;
    siblings.push(node);
  }

  return roots;
}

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

type PageNavigationProps = {
  data: TreeNodeData[];
  tree: ReturnType<typeof useTree>;
  onSelect: (id: string) => void;
  onCreate: () => void;
};

function PageNavigation({
  data,
  tree,
  onSelect,
  onCreate,
}: PageNavigationProps) {
  return (
    <nav className="page-navigation" aria-label="Workspace">
      <div className="workspace-name">
        <span className="workspace-mark" aria-hidden="true">
          O
        </span>
        <span>OlaNote</span>
      </div>
      <div className="page-navigation-heading">
        <span>Pages</span>
        <button
          className="icon-button"
          type="button"
          aria-label="New page"
          onClick={onCreate}
        >
          +
        </button>
      </div>
      <div className="page-navigation-scroll">
        <Tree
          aria-label="Pages"
          data={data}
          tree={tree}
          levelOffset={16}
          expandOnClick={false}
          expandOnSpace={false}
          allowRangeSelection={false}
          onKeyDownCapture={(event) => {
            const target = event.target as HTMLElement;
            if (target.getAttribute("role") !== "treeitem") return;
            if (event.key !== "Enter" && event.key !== " ") return;
            const id = target.dataset.value;
            if (!id) return;
            event.preventDefault();
            onSelect(id);
          }}
          renderNode={({ node, hasChildren, expanded, elementProps }) => (
            <div
              {...elementProps}
              className={`${elementProps.className} page-row`}
              onClick={(event) => {
                elementProps.onClick(event);
                onSelect(node.value);
              }}
            >
              {hasChildren ? (
                <button
                  type="button"
                  tabIndex={-1}
                  className="page-disclosure"
                  aria-label={`${expanded ? "Collapse" : "Expand"} ${node.label}`}
                  aria-expanded={expanded}
                  onClick={(event) => {
                    event.stopPropagation();
                    tree.toggleExpanded(node.value);
                  }}
                >
                  <span aria-hidden="true">{expanded ? "⌄" : "›"}</span>
                </button>
              ) : (
                <span className="page-disclosure" aria-hidden="true" />
              )}
              <span className="page-symbol" aria-hidden="true" />
              <span className="page-name">{node.label}</span>
            </div>
          )}
        />
      </div>
      <p className="session-note">Changes reset on reload.</p>
    </nav>
  );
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

function Workspace() {
  const [pages, setPages] = useState(initialPages);
  const [documents, setDocuments] = useState(initialDocuments);
  const [activeId, setActiveId] = useState(firstPageId);
  const [newPageId, setNewPageId] = useState<string>();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const tree = useTree({
    initialExpandedState: { [firstPageId]: true },
    initialSelectedState: [firstPageId],
  });
  const pageTree = useMemo(() => makePageTree(pages), [pages]);
  const path = getPagePath(pages, activeId);
  const activePage = path.at(-1)!;

  function selectPage(id: string) {
    for (const page of getPagePath(pages, id).slice(0, -1))
      tree.expand(page.id);
    tree.select(id);
    setActiveId(id);
    setNewPageId(undefined);
    setDrawerOpen(false);
  }

  function createPage(parentId: string | null) {
    const id = crypto.randomUUID();
    if (parentId !== null) {
      for (const page of getPagePath(pages, parentId)) tree.expand(page.id);
    }
    setPages((current) => [...current, { id, parentId, title: untitled }]);
    tree.select(id);
    setActiveId(id);
    setNewPageId(id);
    setDrawerOpen(false);
  }

  function renamePage(id: string, title: string) {
    setPages((current) =>
      current.map((page) => (page.id === id ? { ...page, title } : page)),
    );
  }

  const navigationProps = {
    data: pageTree,
    tree,
    onSelect: selectPage,
    onCreate: () => createPage(null),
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
            <span aria-hidden="true">☰</span>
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
          <button
            className="subpage-button"
            type="button"
            onClick={() => createPage(activeId)}
          >
            <span aria-hidden="true">+</span> New subpage
          </button>
        </header>
        <section className="document" aria-label="Current page">
          <h1>
            <PageTitle
              key={activeId}
              title={activePage.title}
              focus={newPageId === activeId}
              onRename={(title) => renamePage(activeId, title)}
            />
          </h1>
          <PageEditor
            key={activeId}
            initialContent={documents[activeId]}
            onChange={(document) =>
              setDocuments((current) => ({ ...current, [activeId]: document }))
            }
          />
        </section>
      </AppShell.Main>
    </AppShell>
  );
}

export function App() {
  return (
    <MantineProvider forceColorScheme="light">
      <Workspace />
    </MantineProvider>
  );
}
