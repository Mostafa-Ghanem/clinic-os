import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"
import { contentSecurityPolicy } from "./csp.ts"

// A second local copy (a preview beside the usual servers) sets both ports.
const webPort = Number(process.env.CLINIC_WEB_PORT ?? 5173)
const api = `http://127.0.0.1:${process.env.CLINIC_API_PORT ?? 3000}`

export default defineConfig({
  plugins: [tailwindcss(), contentSecurityPolicy()],
  server: {
    host: "127.0.0.1",
    port: webPort,
    strictPort: true,
    proxy: {
      "/v1": api,
      "/health": api,
    },
  },
})
