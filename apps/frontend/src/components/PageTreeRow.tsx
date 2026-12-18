import type { ItemInstance } from "@headless-tree/core";
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";

const iconStroke = 1.75;

type PageTreeRowProps = {
  item: ItemInstance<string>;
  title: string;
  hasChildren: boolean;
  selected: boolean;
  indent: number;
  onCreate: (parentId: string) => void;
  onDelete: (id: string) => void;
};

export function PageTreeRow({
  item,
  title,
  hasChildren,
  selected,
  indent,
  onCreate,
  onDelete,
}: PageTreeRowProps) {
  const id = item.getId();
  const props = item.getProps();

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Headless Tree handles keyboard activation on the container.
    <div
      {...props}
      role="treeitem"
      tabIndex={item.isFocused() ? 0 : -1}
      className="page-row"
      aria-selected={selected}
      aria-expanded={hasChildren ? item.isExpanded() : undefined}
      data-selected={selected || undefined}
      data-drop-target={item.isUnorderedDragTarget() || undefined}
      style={{
        paddingInlineStart: Math.min(item.getItemMeta().level, 7) * indent,
      }}
      onClick={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest("button, input")
        )
          return;
        item.setFocused();
        item.primaryAction();
      }}
    >
      <span className="page-leading" data-parent={hasChildren || undefined}>
        {hasChildren && (
          <button
            className="page-disclosure"
            type="button"
            aria-label={`${item.isExpanded() ? "Collapse" : "Expand"} ${title}`}
            onClick={() =>
              item.isExpanded() ? item.collapse() : item.expand()
            }
          >
            {item.isExpanded() ? (
              <ChevronDown size={15} strokeWidth={2} aria-hidden="true" />
            ) : (
              <ChevronRight size={15} strokeWidth={2} aria-hidden="true" />
            )}
          </button>
        )}
        <FileText
          className="page-symbol"
          size={15}
          strokeWidth={iconStroke}
          aria-hidden="true"
        />
      </span>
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
              title="Rename"
              onClick={() => {
                item.setFocused();
                item.startRenaming();
              }}
            >
              <Pencil size={14} strokeWidth={iconStroke} aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={`Add subpage to ${title}`}
              title="Add subpage"
              onClick={() => onCreate(id)}
            >
              <Plus size={15} strokeWidth={iconStroke} aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={`Delete ${title}`}
              title="Delete"
              onClick={() => onDelete(id)}
            >
              <Trash2 size={14} strokeWidth={iconStroke} aria-hidden="true" />
            </button>
          </div>
        </>
      )}
    </div>
  );
}
