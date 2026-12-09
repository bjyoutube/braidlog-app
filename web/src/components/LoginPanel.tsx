/**
 * The door a person uses: a username and a password, nothing else.
 *
 * Agent tokens never appear here — they are minted from the admin panel for machines, and a
 * Bearer token still works on the API/MCP side exactly as before. This panel owns its own form
 * state and the sign-in call; the workspace only hears about the token it got back.
 */

import { useState } from "react";
import { createTranslator } from "../i18n";

export function LoginPanel({
  t,
  onSignedIn,
}: {
  t: ReturnType<typeof createTranslator>;
  onSignedIn: (token: string) => void;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event?: { preventDefault: () => void }) => {
    event?.preventDefault();
    if (busy) return;
    if (!username.trim() || !password) {
      setError(t("login.empty"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      if (res.status === 429) {
        setError(t("login.throttled"));
        return;
      }
      if (res.status === 401) {
        setError(t("login.failed"));
        return;
      }
      if (res.status === 403) {
        setError(t("error.forbidden"));
        return;
      }
      if (res.status >= 500) {
        // A server that is down is not a wrong password: say which one it is.
        setError(t("error.unavailable"));
        return;
      }
      if (!res.ok) {
        setError(t("login.failed"));
        return;
      }
      const data = (await res.json()) as { token?: string };
      if (!data?.token) {
        setError(t("login.failed"));
        return;
      }
      onSignedIn(data.token);
    } catch {
      setError(t("login.failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="flex min-h-dvh w-full flex-col items-center justify-center gap-3 p-5"
      style={{ backgroundColor: "var(--bg)", color: "var(--fg)" }}
    >
      <form
        onSubmit={(e) => void submit(e)}
        className="stitch-card w-full max-w-[340px] p-6"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
      >
        <div className="mb-5 flex flex-col items-center gap-2 text-center">
          <img src="/logo.png" alt="" width={44} height={44} className="size-11 rounded-xl" />
          <h1 className="text-lg font-bold tracking-wide">{t("app.title")}</h1>
          <p className="text-[12px] leading-relaxed" style={{ color: "var(--muted)" }}>
            {t("login.subtitle")}
          </p>
        </div>

        <label htmlFor="login-username" className="mb-1 block text-[12px] font-semibold" style={{ color: "var(--muted)" }}>
          {t("login.username")}
        </label>
        <input
          id="login-username"
          value={username}
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          inputMode="text"
          onChange={(e) => setUsername(e.target.value)}
          placeholder={t("login.username")}
          className="h-11 w-full rounded-lg border px-3 text-sm outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]"
          style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)", color: "var(--fg)" }}
        />

        <label htmlFor="login-password" className="mb-1 mt-3 block text-[12px] font-semibold" style={{ color: "var(--muted)" }}>
          {t("login.password")}
        </label>
        <input
          id="login-password"
          type="password"
          value={password}
          autoComplete="current-password"
          onChange={(e) => setPassword(e.target.value)}
          placeholder={t("login.password")}
          className="h-11 w-full rounded-lg border px-3 text-sm outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]"
          style={{ borderColor: "var(--border)", backgroundColor: "var(--bg)", color: "var(--fg)" }}
        />

        {error && (
          <p role="alert" className="mt-3 text-[12px] leading-relaxed" style={{ color: "var(--error-text)" }}>
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={busy}
          className="stitch-btn mt-4 h-11 w-full justify-center text-sm font-semibold"
          style={{ backgroundColor: "var(--accent)", color: "#fff", opacity: busy ? 0.7 : 1 }}
        >
          {busy ? t("login.busy") : t("login.submit")}
        </button>

        <p className="mt-4 text-center text-[12px] leading-relaxed" style={{ color: "var(--muted)" }}>
          {t("login.help")}
        </p>
      </form>
    </div>
  );
}
