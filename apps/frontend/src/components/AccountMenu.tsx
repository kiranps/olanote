import { ChevronDown, LogOut } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

type AccountMenuProps = {
  username: string;
  disabled: boolean;
  onLogout: () => void;
};

export function AccountMenu({
  username,
  disabled,
  onLogout,
}: AccountMenuProps) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    function handleOutside(event: Event) {
      if (!menuRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("pointerdown", handleOutside);
    document.addEventListener("focusin", handleOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("pointerdown", handleOutside);
      document.removeEventListener("focusin", handleOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [open]);

  return (
    <div ref={menuRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        className="account-trigger"
        type="button"
        aria-label={`Account menu for ${username}`}
        aria-expanded={open && !disabled}
        aria-controls={menuId}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="account-avatar" aria-hidden="true">
          {username.charAt(0).toUpperCase()}
        </span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <div
        id={menuId}
        hidden={!open || disabled}
        className="absolute right-0 top-full z-50 mt-2 w-[200px] rounded-lg border border-[var(--line)] bg-[var(--canvas)] p-1 text-[var(--ink)] shadow-[var(--surface-shadow)]"
      >
        <p className="truncate border-b border-[var(--line)] px-3 py-2 text-xs text-[var(--muted)]">
          {username}
        </p>
        <button
          type="button"
          className="mt-1 flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-[var(--hover)]"
          onClick={() => {
            setOpen(false);
            onLogout();
          }}
        >
          <LogOut size={16} aria-hidden="true" />
          Log out
        </button>
      </div>
    </div>
  );
}
