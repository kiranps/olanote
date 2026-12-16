import {
  dragAndDropFeature,
  hotkeysCoreFeature,
  keyboardDragAndDropFeature,
  renamingFeature,
  syncDataLoaderFeature,
} from "@headless-tree/core";
import { useTree } from "@headless-tree/react";
import { type Dispatch, type SetStateAction, useEffect, useMemo } from "react";
import { ArrowDown, ArrowUp, Plus, Edit, X } from "lucide-react";
import type { Page } from "./workspace-data";

const root = "workspace-root";
const indent = 14;

type Props = {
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
}: Props) {
  const data = useMemo(() => {
    const byId = new Map(pages.map((page) => [page.id, page]));
    const children = new Map<string, string[]>();
    for (const page of pages) {
      const parent = page.parentId ?? root;
      const siblings = children.get(parent) ?? [];
      siblings.push(page.id);
      children.set(parent, siblings);
    }
    return { byId, children };
  }, [pages]);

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
          onClick={() => onCreate(null)}
        >
          <Plus />
        </button>
      </div>
      <div className="page-navigation-scroll">
        <div {...tree.getContainerProps("Pages")} className="workspace-tree">
          {tree.getItems().map((item) => {
            const id = item.getId();
            const title = item.getItemName();
            const hasChildren = Boolean(data.children.get(id)?.length);
            const props = item.getProps();
            return (
              // biome-ignore lint/a11y/useKeyWithClickEvents: Headless Tree handles keyboard activation on the container.
              <div
                {...props}
                role="treeitem"
                tabIndex={item.isFocused() ? 0 : -1}
                key={id}
                className="page-row"
                aria-selected={activeId === id}
                aria-expanded={hasChildren ? item.isExpanded() : undefined}
                data-selected={activeId === id || undefined}
                data-drop-target={item.isUnorderedDragTarget() || undefined}
                style={{
                  paddingInlineStart:
                    Math.min(item.getItemMeta().level, 7) * indent,
                }}
                onClick={(event) => {
                  if (
                    event.target instanceof HTMLElement &&
                    event.target.closest("button, input")
                  )
                    return;
                  item.setFocused();
                  item.primaryAction();
                }}
              >
                {hasChildren ? (
                  <button
                    className="page-disclosure"
                    type="button"
                    aria-label={`${item.isExpanded() ? "Collapse" : "Expand"} ${title}`}
                    onClick={() =>
                      item.isExpanded() ? item.collapse() : item.expand()
                    }
                  >
                    <span aria-hidden="true">
                      {item.isExpanded() ? <ArrowDown /> : <ArrowUp />}
                    </span>
                  </button>
                ) : (
                  <span className="page-disclosure" aria-hidden="true" />
                )}
                <span className="page-symbol" aria-hidden="true" />
                {item.isRenaming() ? (
                  <input
                    {...item.getRenameInputProps()}
                    className="page-rename"
                    aria-label={`Rename ${title}`}
                  />
                ) : (
                  <>
                    <span className="page-name" title={title}>
                      {title}
                    </span>
                    <div className="page-actions">
                      <button
                        type="button"
                        aria-label={`Rename ${title}`}
                        onClick={() => {
                          item.setFocused();
                          item.startRenaming();
                        }}
                      >
                        <Edit />
                      </button>
                      <button
                        type="button"
                        aria-label={`Add subpage to ${title}`}
                        onClick={() => onCreate(id)}
                      >
                        +
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${title}`}
                        onClick={() => onDelete(id)}
                      >
                        <X />
                      </button>
                    </div>
                  </>
                )}
              </div>
            );
          })}
          {dropLine && <div className="page-drop-line" style={dropLine} />}
        </div>
      </div>
    </nav>
  );
}
