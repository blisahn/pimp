import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// pdf.js resolves these resources by name. Serve the same names in development
// and in the embedded app, without the viewer, scripting sandbox or Wasm.
function pdfAssets(): Plugin {
  const root = new URL("./node_modules/pdfjs-dist/", import.meta.url);
  const files = new Map<string, URL>();
  const add = (name: string, source = name) => files.set("pdfjs/" + name, new URL(source, root));
  add("LICENSE");
  add("pdf.worker.min.mjs", "legacy/build/pdf.worker.min.mjs");
  for (const directory of ["cmaps", "standard_fonts"]) {
    for (const name of readdirSync(new URL(directory, root))) {
      add(directory + "/" + name);
    }
  }
  for (const name of [
    "jbig2_nowasm_fallback.js", "openjpeg_nowasm_fallback.js",
    "LICENSE_JBIG2", "LICENSE_OPENJPEG", "LICENSE_PDFJS_JBIG2", "LICENSE_PDFJS_OPENJPEG",
  ]) {
    add("decoders/" + name, "wasm/" + name);
  }
  return {
    name: "pimp-pdf-assets",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = request.url?.split("?", 1)[0]?.slice(1);
        const file = path && files.get(path);
        if (!file) return next();
        response.setHeader("Content-Type", /\.m?js$/.test(path) ? "text/javascript" : "application/octet-stream");
        response.end(readFileSync(fileURLToPath(file)));
      });
    },
    generateBundle() {
      for (const [fileName, path] of files) {
        this.emitFile({ type: "asset", fileName, source: readFileSync(fileURLToPath(path)) });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), pdfAssets()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**", "**/core/**", "**/target/**"] },
  },
  test: { environment: "jsdom" },
});
