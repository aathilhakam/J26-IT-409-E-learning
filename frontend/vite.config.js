import { defineConfig } from "vite";

export default defineConfig({
  server: {
    proxy: {
      // Keep the browser Host so Spring sees same-origin session and CSRF requests.
      "/api": { target: "http://localhost:8080", changeOrigin: false },
    },
  },
});
