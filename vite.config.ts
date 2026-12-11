import { defineConfig, loadEnv, type PluginOption, type UserConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { nitro } from "nitro/vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const isDev = mode === "development";
  // Use node-server in local Vite dev so Nitro doesn't force Cloudflare edge bundling/polyfills
  // on every cold SSR module-runner fetch (which caused 60s fetchModule timeouts on Windows).
  const nitroPreset = process.env.NITRO_PRESET || (isDev ? "node-server" : "cloudflare-module");

  const plugins: PluginOption[] = [];

  plugins.push(
    tailwindcss(),
    tanstackStart({
      importProtection: {
        behavior: "error",
        client: {
          files: ["**/server/**"],
          specifiers: ["server-only"],
        },
      },
      server: { entry: "server" },
    }),
    react(),
  );

  plugins.push(
    nitro({
      defaultPreset: nitroPreset,
    }),
  );

  // Inject VITE_* env vars as import.meta.env.* at build time.
  const loadedEnv = loadEnv(mode, process.cwd(), "VITE_");
  const envDefine: Record<string, string> = {};
  for (const [key, value] of Object.entries(loadedEnv)) {
    envDefine[`import.meta.env.${key}`] = JSON.stringify(value);
  }

  const config: UserConfig = {
    define: envDefine,
    css: {
      transformer: "lightningcss",
    },
    resolve: {
      alias: { "@": `${process.cwd()}/src` },
      tsconfigPaths: true,
      dedupe: [
        "react",
        "react-dom",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
        "@tanstack/react-query",
        "@tanstack/query-core",
      ],
    },
    optimizeDeps: {
      include: [
        "react",
        "react-dom",
        "react-dom/client",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
        "@tanstack/react-query",
        "@tanstack/react-router",
        "lucide-react",
        "date-fns",
        "xlsx",
        "sonner",
        "tailwind-merge",
        "clsx",
      ],
    },
    build: {
      chunkSizeWarningLimit: 600,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes("node_modules")) return;
            if (id.includes("node_modules/xlsx")) {
              return "vendor-xlsx";
            }
            if (id.includes("node_modules/jspdf") || id.includes("node_modules/html2canvas")) {
              return "vendor-pdf";
            }
            if (id.includes("node_modules/recharts")) {
              return "vendor-recharts";
            }
            if (id.includes("node_modules/@supabase")) {
              return "vendor-supabase";
            }
            if (
              id.includes("node_modules/react/") ||
              id.includes("node_modules/react-dom/") ||
              id.includes("node_modules/scheduler/")
            ) {
              return "vendor-react";
            }
            if (
              id.includes("node_modules/@radix-ui") ||
              id.includes("node_modules/cmdk") ||
              id.includes("node_modules/vaul")
            ) {
              return "vendor-ui";
            }
            if (id.includes("node_modules/lucide-react")) {
              return "vendor-icons";
            }
            if (
              id.includes("node_modules/@tanstack/react-router") ||
              id.includes("node_modules/@tanstack/router-core") ||
              id.includes("node_modules/@tanstack/react-start") ||
              id.includes("node_modules/@tanstack/react-query") ||
              id.includes("node_modules/@tanstack/query-core") ||
              id.includes("node_modules/@tanstack/react-table") ||
              id.includes("node_modules/@tanstack/table-core")
            ) {
              return "vendor-tanstack";
            }
            if (
              id.includes("node_modules/zod") ||
              id.includes("node_modules/react-hook-form") ||
              id.includes("node_modules/@hookform/resolvers")
            ) {
              return "vendor-forms";
            }
            if (
              id.includes("node_modules/date-fns") ||
              id.includes("node_modules/nepali-date-converter")
            ) {
              return "vendor-date";
            }
          },
        },
      },
    },
    plugins,
    server: {
      host: "::",
      port: 8080,
      watch: {
        ignored: [
          "**/node_modules_old/**",
          "**/node_modules/**",
          "**/.git/**",
          "**/backups/**",
          "**/.output/**",
          "**/test-results/**",
          "**/playwright-report/**",
          "**/samples/**",
          "**/supabase/**",
          "**/docs/**",
          "**/scripts/**",
        ],
      },
    },
  };

  if (isDev) {
    config.environments = {
      ...(config.environments || {}),
      client: {
        ...(config.environments?.client || {}),
        define: {
          ...(config.environments?.client?.define || {}),
          "process.env.NODE_ENV": JSON.stringify("development"),
        },
      },
    };
  }

  return config;
});
