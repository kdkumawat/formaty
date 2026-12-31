"use client";

import { useMemo, useState } from "react";
import { MagnifyingGlassIcon } from "@heroicons/react/16/solid";
import type { ToolGroup } from "@/lib/toolIndex";
import { searchTools } from "@/lib/toolSearch";
import { GroupedRows } from "./PageParts";
import { WRAP } from "./ui";

/** The tool list with a search box above it. Without JavaScript the whole list still shows. */
export function ToolSearch({ groups }: { groups: ToolGroup[] }) {
  const [query, setQuery] = useState("");
  const found = useMemo(() => searchTools(groups, query), [groups, query]);
  const count = found.reduce((n, g) => n + g.items.length, 0);
  return (
    <>
      <div className={`${WRAP} flex flex-wrap items-center gap-x-4 gap-y-2`}>
        <label className="relative block w-full max-w-[440px]">
          <span className="sr-only">Search tools</span>
          <MagnifyingGlassIcon aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--workspace-text-muted)]" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tools, e.g. yaml or duplicates"
            autoComplete="off"
            spellCheck={false}
            className="h-11 w-full rounded-lg border border-[var(--input)] bg-[var(--workspace-panel)] pl-10 pr-3 text-[16px] text-[var(--workspace-text)] outline-none placeholder:text-[var(--workspace-text-muted)] focus-visible:ring-2 focus-visible:ring-[var(--focus)]"
          />
        </label>
        <p role="status" className="text-[14px] tabular-nums text-[var(--workspace-text-muted)]">
          {count} {count === 1 ? "tool" : "tools"}
        </p>
      </div>
      {count > 0 ? (
        <GroupedRows groups={found} />
      ) : (
        <p className={`${WRAP} py-[clamp(40px,6vw,80px)] text-[16px] text-[var(--workspace-text)]`}>
          No tool matches “{query.trim()}”. Try a format such as JSON or CSV, or a task such as compare.
        </p>
      )}
    </>
  );
}
