import { reactRouter } from "@react-router/dev/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { fileURLToPath } from "node:url";
import netlifyReactRouter from "@netlify/vite-plugin-react-router";
import { defineConfig, type UserConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

// Related: https://github.com/remix-run/remix/issues/2835#issuecomment-1144102176
// Replace the HOST env var with SHOPIFY_APP_URL so that it doesn't break the Vite server.
// The CLI will eventually stop passing in HOST,
// so we can remove this workaround after the next major release.
if (
  process.env.HOST &&
  (!process.env.SHOPIFY_APP_URL ||
    process.env.SHOPIFY_APP_URL === process.env.HOST)
) {
  process.env.SHOPIFY_APP_URL = process.env.HOST;
  delete process.env.HOST;
}

const host = new URL(process.env.SHOPIFY_APP_URL || "http://localhost")
  .hostname;
const cloudflareBuild = process.env.CLOUDFLARE_BUILD === "1";
const projectFile = (path: string) => fileURLToPath(new URL(path, import.meta.url));

let hmrConfig;
if (host === "localhost") {
  hmrConfig = {
    protocol: "ws",
    host: "localhost",
    port: 64999,
    clientPort: 64999,
  };
} else {
  hmrConfig = {
    protocol: "wss",
    host: host,
    port: parseInt(process.env.FRONTEND_PORT!) || 8002,
    clientPort: 443,
  };
}

export default defineConfig({
  server: {
    allowedHosts: [host],
    cors: {
      preflightContinue: true,
    },
    port: Number(process.env.PORT || 3000),
    hmr: hmrConfig,
    fs: {
      // See https://vitejs.dev/config/server-options.html#server-fs-allow for more information
      allow: ["app", "node_modules"],
    },
  },
  plugins: [
    cloudflareBuild && cloudflare({ viteEnvironment: { name: "ssr" } }),
    reactRouter(),
    tsconfigPaths(),
    !cloudflareBuild && process.env.NETLIFY === "true" && netlifyReactRouter(),
  ],
  resolve: cloudflareBuild ? {
    alias: [
      { find: /^(?:\.\.\/|\.\/)+db\.server$/, replacement: projectFile("./workers/database.ts") },
      { find: /^(?:\.\.\/|\.\/)+session-storage\.server$/, replacement: projectFile("./workers/session-storage.ts") },
      { find: /(?:^|\/)app\/entry\.server\.tsx$/, replacement: projectFile("./workers/entry.server.tsx") },
      { find: /^@prisma\/client$/, replacement: projectFile("./node_modules/.prisma/cloudflare/wasm.js") },
      { find: /^#wasm-compiler-loader$/, replacement: projectFile("./node_modules/.prisma/cloudflare/wasm-worker-loader.mjs") },
    ],
  } : undefined,
  build: {
    assetsInlineLimit: 0,
  },
  optimizeDeps: {
    include: ["@shopify/app-bridge-react"],
  },
}) satisfies UserConfig;
