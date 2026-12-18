import { MantineProvider } from "@mantine/core";
import "@mantine/core/styles.css";
import { StorageStartup } from "./components/StorageStartup";
import { SyncControls } from "./components/SyncControls";
import { Workspace } from "./components/Workspace";
import { useWorkspaceStorage } from "./hooks/useWorkspaceStorage";
import "./index.css";

export function App() {
  const { storageState, retry, save, login, retrySync, dismissConflict } =
    useWorkspaceStorage();

  return (
    <MantineProvider forceColorScheme="light">
      {storageState.state === "ready" ? (
        <Workspace
          initial={storageState.workspace}
          saveState={storageState.save}
          revision={storageState.revision}
          syncControls={
            <SyncControls
              status={storageState.sync}
              conflicts={storageState.conflicts}
              login={login}
              retry={retrySync}
              dismiss={dismissConflict}
            />
          }
          save={save}
          retry={retry}
        />
      ) : (
        <StorageStartup state={storageState.state} onRetry={retry} />
      )}
    </MantineProvider>
  );
}
