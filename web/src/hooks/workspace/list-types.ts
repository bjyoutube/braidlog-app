/**
 * The shapes the list surfaces come back with, as far as the cache needs to know them,
 * plus the one text matcher the list uses while a search is still being typed.
 */
import { tagsOf } from "../../lib/note-utils";
import type { ActivityRow, FolderRow, MemoSummary } from "../../types";

interface ListPageBody {
  items: MemoSummary[];
  total?: number;
  next_cursor?: string | null;
}
interface FolderListBody {
  items?: FolderRow[];
  paths?: string[];
}
interface TagListBody {
  items?: Array<{ tag: string; count: number }>;
}
interface ActivityListBody {
  items?: ActivityRow[];
}

function matchesListText(item: MemoSummary, needle: string): boolean {
  const q = needle.toLowerCase();
  return (
    (item.title ?? "").toLowerCase().includes(q) ||
    (item.summary_l0 ?? "").toLowerCase().includes(q) ||
    tagsOf(item).some((tag) => tag.toLowerCase().includes(q))
  );
}
export type { ListPageBody, FolderListBody, TagListBody, ActivityListBody };
export { matchesListText };
