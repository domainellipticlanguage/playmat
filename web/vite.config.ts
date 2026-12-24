import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Use one UTC build number for the running app and the deployed version check.
const version = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '.');

// Dev: everything is same-origin; vite proxies the room API and the realtime
// WebSocket to local-server on :8787. This means a single localhost.run (or
// LAN) tunnel of the vite port carries the whole app, phone-testable.
export default defineConfig({
  define: { 'import.meta.env.VITE_BUILD_VERSION': JSON.stringify(version) },
  plugins: [react(), {
    name: 'playmat-version',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ version }) });
    },
  }],
  server: {
    host: true,
    // localhost.run tunnels get a fresh *.lhr.life subdomain each session;
    // the leading dot is vite's "this domain and every subdomain" wildcard.
    allowedHosts: ['.lhr.life'],
    proxy: {
      '/api': { target: 'http://localhost:8787', changeOrigin: true },
      '/event': { target: 'http://localhost:8787', ws: true, changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
