import { Menu } from "lucide-react";
import type { ReactNode } from "react";
import type { Page } from "../features/workspace/types";
import { Breadcrumbs } from "./Breadcrumbs";

type WorkspaceBarProps = {
  path: Page[];
  activeId?: string;
  navigationOpen: boolean;
  syncControls: ReactNode;
  accountControls: ReactNode;
  onSelect: (id: string) => void;
  onOpenNavigation: () => void;
};

export function WorkspaceBar({
  path,
  activeId,
  navigationOpen,
  syncControls,
  accountControls,
  onSelect,
  onOpenNavigation,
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
      {syncControls}
      {accountControls}
    </header>
  );
}
