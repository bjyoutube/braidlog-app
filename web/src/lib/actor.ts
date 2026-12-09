export type ActorKind = "human" | "agent";

/**
 * C3: whose voice a note or comment is.
 *
 * The server classifies `last_actor`/`author` into `actor_kind` (`human` | `agent`) and the
 * client trusts that field whenever it is present. The fallback rule below only exists for an
 * old response, so the client keeps the same generic owner words and lets a deployment add its
 * own people at build time with `VITE_HUMAN_ACTORS` (comma-separated) — no personal handle is
 * baked into the source.
 */
const DEFAULT_HUMAN_ACTORS = ["human", "owner", "admin", "user", "web", "ui"];

const viteEnv = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;

const HUMAN_ACTORS = new Set([
  ...DEFAULT_HUMAN_ACTORS,
  ...String(viteEnv?.VITE_HUMAN_ACTORS ?? "")
    .split(",")
    .map((id) => id.trim().toLowerCase())
    .filter(Boolean),
]);

export function actorKind(actor: string | null | undefined, serverKind?: string | null): ActorKind {
  if (serverKind === "human" || serverKind === "agent") return serverKind;
  const id = String(actor ?? "").trim().toLowerCase();
  if (!id) return "human";
  if (HUMAN_ACTORS.has(id)) return "human";
  if (/^(human|user|owner)[-_:. ]/.test(id)) return "human";
  return "agent";
}

/** `🤖 muse` for an agent, `👤 owner` for a person — one badge used by every surface. */
export function actorLabel(actor: string | null | undefined, _kind?: ActorKind): string {
  const name = String(actor ?? "").trim() || "?";
  const kind = actorKind(actor, _kind);
  return `${kind === "agent" ? "🤖" : "👤"} ${name}`;
}
