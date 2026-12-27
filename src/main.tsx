import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { applyTheme, readSettings } from "./lib/settings";
import "./index.css";

applyTheme(readSettings().theme);
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
