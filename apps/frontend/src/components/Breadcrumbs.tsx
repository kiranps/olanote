import type { Page } from "../repository/models/workspace/workspace-data";

type BreadcrumbsProps = {
  path: Page[];
  activeId?: string;
  onSelect: (id: string) => void;
};

export function Breadcrumbs({ path, activeId, onSelect }: BreadcrumbsProps) {
  return (
    <nav className="breadcrumbs" aria-label="Breadcrumb">
      <ol>
        {path.map((page) => (
          <li key={page.id}>
            {page.id === activeId ? (
              <span aria-current="page">{page.title}</span>
            ) : (
              <button type="button" onClick={() => onSelect(page.id)}>
                {page.title}
              </button>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
