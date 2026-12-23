import { Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import type { Credentials } from "../features/auth/session";
import { AppBrand } from "./AppBrand";

type LoginPageProps = {
  error?: string;
  notice?: string;
  onLogin: (credentials: Credentials, remember: boolean) => void;
};

export function LoginPage({ error, notice, onLogin }: LoginPageProps) {
  const [visible, setVisible] = useState(false);
  const [remember, setRemember] = useState(false);

  return (
    <main className="login-page">
      <div className="login-content">
        <AppBrand />
        <form
          className="login-form"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            onLogin(
              {
                username: String(data.get("username")),
                password: String(data.get("password")),
              },
              remember,
            );
          }}
        >
          {notice && (
            <p className="login-notice" role="status">
              {notice}
            </p>
          )}
          {error && (
            <p className="login-error" role="alert">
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
            />
            <button
              type="button"
              className="login-password-toggle"
              aria-label={visible ? "Hide password" : "Show password"}
              aria-pressed={visible}
              onClick={() => setVisible(!visible)}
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
              type="checkbox"
              name="remember"
              checked={remember}
              onChange={(event) => setRemember(event.currentTarget.checked)}
            />
            <span>Remember me</span>
          </label>
          <button type="submit" className="login-submit">
            Sign in
          </button>
        </form>
      </div>
    </main>
  );
}
