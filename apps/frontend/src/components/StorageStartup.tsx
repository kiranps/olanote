type StorageStartupProps = {
  state: "loading" | "unavailable";
  onRetry: () => void;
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
    <main className="document storage-startup">
      <h1>OlaNote</h1>
      {state === "loading" ? (
        <p role="status">Opening your workspace…</p>
      ) : (
        <>
          <p role="alert">
            {message ||
              "Local storage is unavailable. Use a browser with OPFS support and close any other OlaNote tab, then try again."}
          </p>
          <button className="subpage-button" type="button" onClick={onRetry}>
            Try again
          </button>
        </>
      )}
      {onLogout && (
        <button className="subpage-button" type="button" onClick={onLogout}>
          Log out
        </button>
      )}
    </main>
  );
}
