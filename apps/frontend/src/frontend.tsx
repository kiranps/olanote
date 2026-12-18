import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "./App";

const container = document.getElementById("root");
if (!container) throw new Error("Missing application root.");

type HotData = { root?: Root; queryClient?: QueryClient };
const queryClient = import.meta.hot
  ? // biome-ignore lint/suspicious/noAssignInExpressions: Bun requires direct HMR data property access.
    ((import.meta.hot.data as HotData).queryClient ??= new QueryClient())
  : new QueryClient();
const root = import.meta.hot
  ? // biome-ignore lint/suspicious/noAssignInExpressions: Bun requires direct HMR data property access.
    ((import.meta.hot.data as HotData).root ??= createRoot(container))
  : createRoot(container);

root.render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
