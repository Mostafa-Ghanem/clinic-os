import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"
import { contentSecurityPolicy } from "./csp.ts"

export default defineConfig({
  plugins: [tailwindcss(), contentSecurityPolicy()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/v1": "http://127.0.0.1:3000",
      "/health": "http://127.0.0.1:3000",
    },
  },
})
