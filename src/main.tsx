import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { applyAccent, applyLanguage, applyTheme, readSettings } from "./lib/settings";
import "./index.css";

const settings = readSettings();
applyTheme(settings.theme);
applyAccent(settings.accent);
applyLanguage(settings.language);
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
