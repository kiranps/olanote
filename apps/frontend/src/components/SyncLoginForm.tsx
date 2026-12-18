import { Eye, EyeOff } from "lucide-react";
import { useId, useState } from "react";
import type { SyncCredentials } from "../lib/sqlite-sync";

type SyncLoginFormProps = {
  message?: string;
  username: string;
  disabled: boolean;
  onLogin: (credentials: SyncCredentials) => void;
};

export function SyncLoginForm({
  message,
  username,
  disabled,
  onLogin,
}: SyncLoginFormProps) {
  const [visible, setVisible] = useState(false);
  const passwordId = useId();
  return (
    <form
      className="sync-login-form"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        onLogin({
          username: String(data.get("username")),
          password: String(data.get("password")),
        });
        const password = form.elements.namedItem("password");
        if (password instanceof HTMLInputElement) password.value = "";
      }}
    >
      {message && (
        <p role="alert" className="sync-error">
          {message}
        </p>
      )}
      <label>
        Username
        <input
          name="username"
          autoComplete="username"
          value={username}
          readOnly
          required
          disabled={disabled}
        />
      </label>
      <div className="sync-login-password-field">
        <label htmlFor={passwordId}>Password</label>
        <div className="login-password">
          <input
            id={passwordId}
            name="password"
            className="sync-password-input"
            type={visible ? "text" : "password"}
            autoComplete="current-password"
            required
            disabled={disabled}
          />
          <button
            type="button"
            className="login-password-toggle"
            aria-label={visible ? "Hide password" : "Show password"}
            aria-pressed={visible}
            onClick={() => setVisible(!visible)}
            disabled={disabled}
          >
            {visible ? (
              <EyeOff size={17} aria-hidden="true" />
            ) : (
              <Eye size={17} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
      <button
        type="submit"
        className="sync-action sync-primary"
        disabled={disabled}
      >
        {disabled ? "Please wait…" : "Sign in"}
      </button>
    </form>
  );
}
