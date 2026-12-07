import type { Config } from "@react-router/dev/config";
import { vercelPreset } from "@vercel/react-router/vite";
export default {
  ssr: true,
  ...(process.env.CLOUDFLARE_BUILD === "1"
    ? { buildDirectory: "build/cloudflare", future: { v8_viteEnvironmentApi: true as const } }
    : { presets: process.env.VERCEL ? [vercelPreset()] : [] }),
} satisfies Config;
