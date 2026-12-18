import { Eye, EyeOff, LoaderCircle } from "lucide-react";
import { useState } from "react";
import type { SyncCredentials } from "../lib/sqlite-sync";

type LoginPageProps = {
  busy: boolean;
  error?: string;
  notice?: string;
  onLogin: (credentials: SyncCredentials & { remember: boolean }) => void;
};

export function LoginPage({ busy, error, notice, onLogin }: LoginPageProps) {
  const [visible, setVisible] = useState(false);

  return (
    <main className="login-page">
      <div className="login-content">
        <div className="login-brand">
          <span className="workspace-mark login-mark" aria-hidden="true">
            O
          </span>
          <h1>OlaNote</h1>
        </div>
        <form
          className="login-form"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            onLogin({
              username: String(data.get("username")),
              password: String(data.get("password")),
              remember: data.get("remember") === "on",
            });
          }}
        >
          {notice && (
            <p className="login-notice" role="status">
              {notice}
            </p>
          )}
          {error && (
            <p className="sync-error" role="alert">
              {error}
            </p>
          )}
          <label className="login-label" htmlFor="login-username">
            Login
          </label>
          <input
            id="login-username"
            className="login-input login-username"
            name="username"
            autoComplete="username"
            placeholder="Username"
            required
            disabled={busy}
          />
          <label className="login-label" htmlFor="login-password">
            Password
          </label>
          <div className="login-password">
            <input
              id="login-password"
              className="login-input login-password-input"
              name="password"
              type={visible ? "text" : "password"}
              autoComplete="current-password"
              placeholder="Password"
              required
              disabled={busy}
            />
            <button
              type="button"
              className="login-password-toggle"
              aria-label={visible ? "Hide password" : "Show password"}
              aria-pressed={visible}
              onClick={() => setVisible(!visible)}
              disabled={busy}
            >
              {visible ? (
                <EyeOff size={18} aria-hidden="true" />
              ) : (
                <Eye size={18} aria-hidden="true" />
              )}
            </button>
          </div>
          <label className="login-remember">
            <input
              className="login-checkbox"
              type="checkbox"
              name="remember"
              disabled={busy}
            />
            Remember me
          </label>
          <button type="submit" className="login-submit" disabled={busy}>
            {busy && (
              <LoaderCircle
                size={17}
                className="login-spinner"
                aria-hidden="true"
              />
            )}
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </div>
    </main>
  );
}
