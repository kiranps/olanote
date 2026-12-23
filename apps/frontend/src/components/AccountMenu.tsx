import { Menu } from "@mantine/core";
import { ChevronDown, LogOut } from "lucide-react";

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
