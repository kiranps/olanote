import {
  dragAndDropFeature,
  hotkeysCoreFeature,
  keyboardDragAndDropFeature,
  renamingFeature,
  syncDataLoaderFeature,
} from "@headless-tree/core";
import { useTree } from "@headless-tree/react";
import { type Dispatch, type SetStateAction, useEffect, useMemo } from "react";
import { Plus } from "lucide-react";
import {
  buildPageTree,
  pageTreeRootId as root,
} from "../repository/models/workspace/page-tree";
import type { Page } from "../repository/models/workspace/workspace-data";
import { PageTreeRow } from "./PageTreeRow";

const indent = 14;
const iconStroke = 1.75;

type PageNavigationProps = {
  pages: Page[];
  activeId?: string;
  expandedItems: string[];
  setExpandedItems: Dispatch<SetStateAction<string[]>>;
  onSelect: (id: string) => void;
  onCreate: (parentId: string | null) => void;
  onRename: (id: string, title: string) => void;
  onMove: (id: string, parentId: string | null, index?: number) => void;
  onDelete: (id: string) => void;
};

export function PageNavigation({
  pages,
  activeId,
  expandedItems,
  setExpandedItems,
  onSelect,
  onCreate,
  onRename,
  onMove,
  onDelete,
}: PageNavigationProps) {
  const data = useMemo(() => buildPageTree(pages), [pages]);

  const tree = useTree({
    rootItemId: root,
    state: { expandedItems },
    setExpandedItems,
    dataLoader: {
      getItem: (id) => data.byId.get(id)?.title ?? "Pages",
      getChildren: (id) => data.children.get(id) ?? [],
    },
    getItemName: (item) => item.getItemData(),
    isItemFolder: () => true,
    onPrimaryAction: (item) => onSelect(item.getId()),
    onRename: (item, value) => {
      const title = value.trim() || "Untitled";
      if (title !== item.getItemName()) onRename(item.getId(), title);
    },
    canReorder: true,
    indent,
    onDrop: ([item], target) => {
      if (!item) return;
      const parent = target.item.getId();
      onMove(
        item.getId(),
        parent === root ? null : parent,
        "insertionIndex" in target ? target.insertionIndex : undefined,
      );
    },
    features: [
      syncDataLoaderFeature,
      hotkeysCoreFeature,
      dragAndDropFeature,
      keyboardDragAndDropFeature,
      renamingFeature,
    ],
  });

  useEffect(() => {
    tree.rebuildTree();
    const focused = tree.getState().focusedItem;
    if (focused && !data.byId.has(focused)) tree.getItems()[0]?.setFocused();
  }, [tree, data]);

  const dropLine = tree.getDragLineStyle();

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
          title="New page"
          onClick={() => onCreate(null)}
        >
          <Plus size={16} strokeWidth={iconStroke} aria-hidden="true" />
        </button>
      </div>
      <div className="page-navigation-scroll">
        <div {...tree.getContainerProps("Pages")} className="workspace-tree">
          {tree.getItems().map((item) => {
            const id = item.getId();
            return (
              <PageTreeRow
                key={id}
                item={item}
                title={item.getItemName()}
                hasChildren={Boolean(data.children.get(id)?.length)}
                selected={activeId === id}
                indent={indent}
                onCreate={onCreate}
                onDelete={onDelete}
              />
            );
          })}
          {dropLine && <div className="page-drop-line" style={dropLine} />}
        </div>
      </div>
    </nav>
  );
}
