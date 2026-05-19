import starlight from "@astrojs/starlight";
// @ts-check
import { defineConfig } from "astro/config";
import { remarkMermaid } from "./src/lib/remark-mermaid.mjs";

export default defineConfig({
  markdown: {
    // Rewrites fenced ```mermaid blocks into <pre class="mermaid"> nodes.
    // The actual SVG render runs client-side via
    // src/components/MermaidInit.astro — keeps the docs build dependency-
    // free (no Playwright like rehype-mermaid would pull in).
    remarkPlugins: [remarkMermaid],
  },
  integrations: [
    starlight({
      title: "devhub",
      description:
        "Kubernetes developer self-service platform — Go operator + tRPC API + Next.js UI",
      social: [
        {
          icon: "github",
          label: "GitHub",
          href: "https://github.com/srkn0/devhub",
        },
      ],
      components: {
        Head: "./src/components/Head.astro",
      },
      sidebar: [
        { label: "🏠 Overview", slug: "index" },
        {
          label: "🏗 Architecture",
          autogenerate: { directory: "architecture" },
        },
        {
          label: "📂 Codebase",
          autogenerate: { directory: "codebase" },
        },
        {
          label: "🛠 Developing",
          autogenerate: { directory: "developing" },
        },
        { label: "🚀 Deploying", slug: "deploying" },
      ],
    }),
  ],
});
