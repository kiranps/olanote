import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "./App";

const container = document.getElementById("root")!;
type HotData = { root?: Root };
const root = import.meta.hot
  ? // biome-ignore lint/suspicious/noAssignInExpressions: Bun HMR requires direct access to this property.
    ((import.meta.hot.data as HotData).root ??= createRoot(container))
  : createRoot(container);

root.render(
  <StrictMode>
    <App />
  </StrictMode>,
);
