import { Menu, Popover } from "@mantine/core";
import { ChevronDown, LogIn, LogOut } from "lucide-react";
import type { SyncCredentials, SyncState } from "../lib/sqlite-sync";
import type { SaveState } from "../features/workspace/persistence";
import { SyncLoginForm } from "./SyncLoginForm";

type AccountMenuProps = {
  username: string;
  disabled: boolean;
  status: SyncState;
  saveState: SaveState;
  signInOpen: boolean;
  onSignInChange: (open: boolean) => void;
  onLogin: (credentials: SyncCredentials) => void;
  onLogout: () => void;
};

export function AccountMenu({
  username,
  disabled,
  status,
  saveState,
  signInOpen,
  onSignInChange,
  onLogin,
  onLogout,
}: AccountMenuProps) {
  if (status.state === "signed-out" || signInOpen) {
    return (
      <Popover
        opened={signInOpen}
        onChange={onSignInChange}
        position="bottom-end"
        width={312}
        offset={8}
        trapFocus
        returnFocus
        classNames={{ dropdown: "sync-panel" }}
      >
        <Popover.Target>
          <button
            className="account-login-trigger"
            type="button"
            aria-label="Sign in to workspace sync"
            disabled={disabled}
            onClick={() => onSignInChange(!signInOpen)}
          >
            <LogIn size={17} strokeWidth={1.8} aria-hidden="true" />
            <span>Sign in</span>
          </button>
        </Popover.Target>
        <Popover.Dropdown aria-label="Sign in to workspace sync">
          <div className="sync-panel-heading">
            <LogIn size={18} strokeWidth={1.8} aria-hidden="true" />
            <h2>Sign in to sync</h2>
          </div>
          <SyncLoginForm
            username={username}
            message={
              status.state === "signed-out"
                ? status.message ||
                  "Your session has expired. Please sign in again."
                : undefined
            }
            disabled={
              disabled || saveState !== "saved" || status.state === "syncing"
            }
            onLogin={onLogin}
          />
          <button
            type="button"
            className="sync-text-button"
            disabled={disabled || status.state === "syncing"}
            onClick={onLogout}
          >
            Log out
          </button>
        </Popover.Dropdown>
      </Popover>
    );
  }

  return (
    <Menu
      position="bottom-end"
      width={200}
      offset={8}
      classNames={{ dropdown: "account-menu" }}
    >
      <Menu.Target>
        <button
          className="account-trigger"
          type="button"
          aria-label={`Account menu for ${username}`}
          disabled={disabled}
        >
          <span className="account-avatar" aria-hidden="true">
            {username.charAt(0).toUpperCase()}
          </span>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label className="account-menu-name">{username}</Menu.Label>
        <Menu.Divider />
        <Menu.Item
          leftSection={<LogOut size={16} aria-hidden="true" />}
          onClick={onLogout}
        >
          Log out
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}
