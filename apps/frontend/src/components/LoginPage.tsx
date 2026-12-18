import { Eye, EyeOff, LoaderCircle } from "lucide-react";
import { useState } from "react";
import type { SyncCredentials } from "../lib/sqlite-sync";
import { AppBrand } from "./AppBrand";

type LoginPageProps = {
  busy: boolean;
  error?: string;
  notice?: string;
  onLogin: (credentials: SyncCredentials) => void;
};

export function LoginPage({ busy, error, notice, onLogin }: LoginPageProps) {
  const [visible, setVisible] = useState(false);

  return (
    <main className="login-page">
      <div className="login-content">
        <AppBrand />
        <form
          className="login-form"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            onLogin({
              username: String(data.get("username")),
              password: String(data.get("password")),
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
          <input
            id="login-username"
            className="login-input"
            name="username"
            autoComplete="username"
            placeholder="Username"
            aria-label="Username"
            required
            disabled={busy}
          />
          <div className="login-password">
            <input
              id="login-password"
              className="login-input login-password-input"
              name="password"
              type={visible ? "text" : "password"}
              autoComplete="current-password"
              placeholder="Password"
              aria-label="Password"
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
