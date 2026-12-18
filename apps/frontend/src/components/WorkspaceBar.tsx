import { Menu } from "lucide-react";
import type { ReactNode } from "react";
import type { Page } from "../repository/models/workspace/workspace-data";
import type { SaveState } from "../repository/models/workspace/workspace-storage";
import { Breadcrumbs } from "./Breadcrumbs";

type WorkspaceBarProps = {
  path: Page[];
  activeId?: string;
  saveState: SaveState;
  showSaved: boolean;
  navigationOpen: boolean;
  syncControls: ReactNode;
  onSelect: (id: string) => void;
  onOpenNavigation: () => void;
  onRetrySave: () => void;
};

export function WorkspaceBar({
  path,
  activeId,
  saveState,
  showSaved,
  navigationOpen,
  syncControls,
  onSelect,
  onOpenNavigation,
  onRetrySave,
}: WorkspaceBarProps) {
  return (
    <header className="workspace-bar">
      <button
        type="button"
        className="icon-button mobile-navigation-button"
        aria-label="Open workspace navigation"
        aria-expanded={navigationOpen}
        onClick={onOpenNavigation}
      >
        <Menu size={19} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <Breadcrumbs path={path} activeId={activeId} onSelect={onSelect} />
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
          <button
            className="subpage-button"
            type="button"
            onClick={onRetrySave}
          >
            Retry save
          </button>
        )}
      </div>
      {syncControls}
    </header>
  );
}
