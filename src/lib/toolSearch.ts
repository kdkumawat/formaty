import type { ToolGroup } from "./toolIndex";

const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}#]+/u).filter(Boolean);

/** The tools in which every word of `query` starts some word, still in their groups. An empty query keeps all. */
export function searchTools(groups: ToolGroup[], query: string): ToolGroup[] {
  const terms = words(query);
  if (terms.length === 0) return groups;
  return groups
    .map((g) => ({
      ...g,
      items: g.items.filter((it) => {
        const text = words(`${it.title} ${it.desc} ${it.keywords} ${g.title}`);
        return terms.every((t) => text.some((w) => w.startsWith(t)));
      }),
    }))
    .filter((g) => g.items.length > 0);
}
