import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// No dev server proxy: /inbox and /i/:owner are both page paths and API paths,
// and only the server can tell them apart (by Accept). Develop with
// `bun run watch` here and the server serving web/dist (Task 6).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: { target: "es2022", outDir: "dist", emptyOutDir: true },
});
