import type { SyncCredentials } from "../lib/sqlite-sync";

type SyncLoginFormProps = {
  message?: string;
  disabled: boolean;
  onLogin: (credentials: SyncCredentials) => void;
};

export function SyncLoginForm({
  message,
  disabled,
  onLogin,
}: SyncLoginFormProps) {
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
          required
          disabled={disabled}
        />
      </label>
      <label>
        Password
        <input
          name="password"
          type="password"
          autoComplete="current-password"
          required
          disabled={disabled}
        />
      </label>
      <button
        type="submit"
        className="sync-action sync-primary"
        disabled={disabled}
      >
        Sign in
      </button>
    </form>
  );
}
