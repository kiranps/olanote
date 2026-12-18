import { AppBrand } from "./AppBrand";

type StorageStartupProps = {
  state: "loading" | "unavailable";
  onRetry?: () => void;
  message?: string;
  onLogout?: () => void;
};

export function StorageStartup({
  state,
  onRetry,
  message,
  onLogout,
}: StorageStartupProps) {
  return (
    <main className="startup-page">
      <div className="startup-content">
        <AppBrand />
        {state === "loading" ? (
          <div
            className="startup-progress"
            role="progressbar"
            aria-label="Opening your workspace"
          >
            <div className="startup-progress-indicator" />
          </div>
        ) : (
          <>
            <p className="startup-error" role="alert">
              {message ||
                "Local storage is unavailable. Use a browser with OPFS support and close any other OlaNote tab, then try again."}
            </p>
            <div className="startup-actions">
              {onRetry && (
                <button
                  className="subpage-button"
                  type="button"
                  onClick={onRetry}
                >
                  Try again
                </button>
              )}
              {onLogout && (
                <button
                  className="subpage-button"
                  type="button"
                  onClick={onLogout}
                >
                  Log out
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </main>
  );
}
