import type { MetadataRoute } from "next";
import { UTIL_COUNT } from "@/lib/toolIndex";

export const dynamic = "force-static";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Formaty - Format, Convert, Compare & Utils",
    short_name: "Formaty",
    description:
      `Free local-first developer tools: JSON, XML, YAML, TOML, CSV formatting and conversion, diff, query, type generation, and ${UTIL_COUNT} developer utils.`,
    id: "/",
    start_url: "/",
    display: "standalone",
    background_color: "#0A0B0C",
    theme_color: "#0A0B0C",
    lang: "en",
    categories: ["developer tools", "productivity", "utilities"],
    icons: [
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "maskable",
      },
      {
        src: "/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
