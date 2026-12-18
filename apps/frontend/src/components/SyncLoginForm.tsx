import type { SyncCredentials } from "../lib/sqlite-sync";

type SyncLoginFormProps = {
  message?: string;
  onLogin: (credentials: SyncCredentials) => void;
};

export function SyncLoginForm({ message, onLogin }: SyncLoginFormProps) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        onLogin({
          username: String(data.get("username")),
          password: String(data.get("password")),
        });
        form.reset();
      }}
    >
      {message && <p role="alert">{message}</p>}
      <label>
        Username
        <input name="username" autoComplete="username" required />
      </label>
      <label>
        Password
        <input
          name="password"
          type="password"
          autoComplete="current-password"
          required
        />
      </label>
      <button type="submit" className="subpage-button">
        Sign in
      </button>
    </form>
  );
}
