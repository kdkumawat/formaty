import type { Metadata } from "next";
import { Footer, PageHero } from "@/components/landing";
import { ToolSearch } from "@/components/landing/ToolSearch";
import { getCanonicalUrl, SITE_URL } from "@/lib/seo";
import { TOOL_COUNT, TOOL_INDEX, UTIL_COUNT } from "@/lib/toolIndex";

export const metadata: Metadata = {
  title: "All Developer Tools",
  description:
    `Every Formaty developer tool in one place: compare lists and CSV, format JSON/XML/YAML/TOML/CSV, generate SQL and types, convert between formats, query with JSONPath, import cURL, and ${UTIL_COUNT} developer utils. All free and local-first.`,
  alternates: { canonical: "/tools" },
  openGraph: {
    title: "All Developer Tools | Formaty",
    description:
      `Compare lists, format and convert structured data, generate SQL and types, query JSON, import cURL, and use ${UTIL_COUNT} developer utils - all free and running locally in your browser.`,
    url: `${SITE_URL}/tools`,
    siteName: "Formaty",
    type: "website",
    images: [{ url: `${SITE_URL}/og.png`, width: 1200, height: 630, alt: "All Formaty developer tools" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "All Developer Tools | Formaty",
    description:
      `Compare lists, format and convert structured data, generate SQL and types, query JSON, import cURL, and use ${UTIL_COUNT} developer utils - free and local-first.`,
    images: [`${SITE_URL}/og.png`],
  },
};

export default function ToolsPage() {
  const canonical = getCanonicalUrl("/tools");
  return (
    <div className="min-h-screen bg-[var(--workspace-background)] text-[var(--workspace-text)]">
      <PageHero
        crumbs={[{ label: "Formaty", href: "/" }, { label: "Tools" }]}
        title="All developer tools"
        intro={`${TOOL_COUNT} tools to compare, format, convert, query, and generate from structured data - all free, all running locally in your browser.`}
        small
      />
      <main id="main">
        <ToolSearch groups={TOOL_INDEX} />
      </main>
      <Footer />

      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({ "@context": "https://schema.org", "@type": "CollectionPage", name: "Formaty Developer Tools", url: canonical, description: "All Formaty developer tools: compare lists and CSV, format and convert JSON/XML/YAML/TOML/CSV, generate SQL and types, query JSON, import cURL, and developer utils." }) }} />
    </div>
  );
}
