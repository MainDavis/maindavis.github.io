import { defineConfig } from "astro/config";
import react from "@astrojs/react";
import tailwind from "@astrojs/tailwind";
import cloudflare from "@astrojs/cloudflare";
import keystatic from "@keystatic/astro";

// Keystatic (modo GitHub) necesita rutas SSR para /keystatic y su API.
// El resto del sitio sigue prerenderizado (output "hybrid"): solo las rutas
// de Keystatic se sirven bajo demanda en Cloudflare Pages.
export default defineConfig({
  site: "https://maindavis.com",
  base: "/",
  compressHTML: true,
  output: "hybrid",
  adapter: cloudflare(),
  integrations: [react(), tailwind(), keystatic()],
  vite: {
    ssr: {
      // Solo se usa en build (imágenes OG prerenderizadas); fuera del bundle SSR.
      external: ["@resvg/resvg-js"],
    },
  },
});
