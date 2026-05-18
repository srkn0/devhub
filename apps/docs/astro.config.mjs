import starlight from "@astrojs/starlight";
// @ts-check
import { defineConfig } from "astro/config";

export default defineConfig({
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
      sidebar: [
        { label: "Overview", slug: "index" },
        {
          label: "Architecture",
          autogenerate: { directory: "architecture" },
        },
        {
          label: "Codebase",
          autogenerate: { directory: "codebase" },
        },
        {
          label: "Developing",
          autogenerate: { directory: "developing" },
        },
        { label: "Deploying", slug: "deploying" },
      ],
    }),
  ],
});
