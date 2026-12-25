import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    host: true,          // LAN demos: other devices reach http://<laptop-ip>:5173
    allowedHosts: true,  // tunnel demos: ngrok/cloudflare hostnames aren't blocked
    proxy: {
      "/api" : "http://127.0.0.1:8000",
      "/media" : "http://127.0.0.1:8000",
      "/ws" : { target : "ws://127.0.0.1:8000", ws: true},
    },
  },
});
