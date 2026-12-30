import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig(async ({ command, mode }) => {
  const codexModeRequested =
    process.env.VITE_FIREBUDGET_NATIVE_MODE === "mock"
    || process.env.VITE_FIREBUDGET_SERVICE_MODE === "codex-test";

  if (command === "build" && mode === "production" && codexModeRequested) {
    throw new Error("Refusing to build production assets with Codex native/test mode enabled.");
  }

  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    clearScreen: false,
    server: {
      port: 1420,
      strictPort: true,
      host: host || false,
      hmr: host
        ? {
            protocol: "ws",
            host,
            port: 1421,
          }
        : undefined,
      watch: {
        ignored: ["**/src-tauri/**"],
      },
    },
  };
});
