/**
 * The door a person uses: a username and a password, nothing else.
 *
 * Agent tokens never appear here — they are minted from the admin panel for machines, and a
 * Bearer token still works on the API/MCP side exactly as before. This panel owns its own form
 * state and the sign-in call; the workspace only hears about the token it got back.
 *
 * Below the form sits the first-run path: an owner who has just deployed a fresh workspace has no
 * human account yet, and nothing to sign in *with*. Handing them a CLI and a curl line is how a
 * self-hosted instance ends up half-configured, so the same screen can mint the first account from
 * the deployment's `BOOTSTRAP_TOKEN` and sign that person in on the spot.
 */

import { useState, type CSSProperties } from "react";
import { createTranslator } from "../i18n";

/**
 * Mirrors `USERNAME_RE` and `PASSWORD_MIN_LENGTH` / `PASSWORD_MAX_LENGTH` in
 * `src/lib/human-auth.ts`. The server stays the authority; these only spare a round trip.
 * Both rules are deliberately loose: one character is a full username and a full password.
 */
const USERNAME_RE = /^[\p{L}\p{N}._@+-]{1,64}$/u;
const PASSWORD_MIN_LENGTH = 1;
const PASSWORD_MAX_LENGTH = 200;

/** The API answers errors as `ERR|code`; the code is what tells two 400s apart. */
function errorCode(body: string): string {
  return /^ERR\|([a-z_]+)/.exec(body.trim())?.[1] ?? "";
}

async function readBody(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return "";
  }
}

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

  // First-account creation (owner-only, bearer token = the deployment's BOOTSTRAP_TOKEN).
  const [setupOpen, setSetupOpen] = useState(false);
  const [bootstrapToken, setBootstrapToken] = useState("");
  const [newUsername, setNewUsername] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [setupBusy, setSetupBusy] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);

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

  /** Turn the account route's answer into the one sentence the person can act on. */
  const setupErrorFor = async (res: Response): Promise<string> => {
    const code = errorCode(await readBody(res));
    // 401 here is "this is not the deployment's bootstrap token" — a wrong password on an
    // existing account reads differently, and the two must not be confused.
    if (res.status === 401) return t("setup.tokenRejected");
    if (res.status === 403) {
      if (code === "demo_read_only") return t("demo.readOnly");
      if (code === "admin_required" || code === "forbidden_read_only_token") return t("setup.notAdmin");
      return t("error.forbidden");
    }
    if (res.status === 400) {
      if (code === "invalid_username") return t("setup.usernameInvalid");
      if (code === "password_too_short") return t("setup.passwordTooShort");
      if (code === "password_too_long") return t("setup.passwordTooLong");
      return t("setup.failed");
    }
    if (res.status === 429) return t("login.throttled");
    if (res.status >= 500) return t("error.unavailable");
    return t("setup.failed");
  };

  const createAccount = async (event?: { preventDefault: () => void }) => {
    event?.preventDefault();
    if (setupBusy) return;
    const token = bootstrapToken.trim();
    const name = newUsername.trim();
    if (!token) {
      setSetupError(t("setup.tokenRequired"));
      return;
    }
    if (!name) {
      setSetupError(t("setup.usernameRequired"));
      return;
    }
    if (!USERNAME_RE.test(name)) {
      setSetupError(t("setup.usernameInvalid"));
      return;
    }
    if (newPassword.length < PASSWORD_MIN_LENGTH) {
      setSetupError(t("setup.passwordTooShort"));
      return;
    }
    if (newPassword.length > PASSWORD_MAX_LENGTH) {
      setSetupError(t("setup.passwordTooLong"));
      return;
    }
    setSetupBusy(true);
    setSetupError(null);
    try {
      const created = await fetch("/api/v1/auth/users", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ username: name, password: newPassword, role: "admin" }),
      });
      if (!created.ok) {
        setSetupError(await setupErrorFor(created));
        return;
      }
      // The account exists: walk through the same front door everyone else uses, so the person
      // ends up holding the ordinary session token rather than the bootstrap secret.
      const login = await fetch("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: name, password: newPassword }),
      });
      if (!login.ok) {
        // Said plainly: the account was made, only the automatic sign-in failed. Retrying the
        // creation would hit the (now existing) account and rewrite its password, so the honest
        // next move is the ordinary form above.
        setSetupError(login.status === 429 ? t("login.throttled") : t("setup.loginFailed"));
        setUsername(name);
        setPassword("");
        return;
      }
      const data = (await login.json()) as { token?: string };
      if (!data?.token) {
        setSetupError(t("setup.loginFailed"));
        setUsername(name);
        setPassword("");
        return;
      }
      onSignedIn(data.token);
    } catch {
      setSetupError(t("setup.failed"));
    } finally {
      setSetupBusy(false);
    }
  };

  const fieldClass =
    "h-11 w-full rounded-lg border px-3 text-sm outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]";
  const fieldStyle = { borderColor: "var(--border)", backgroundColor: "var(--bg)", color: "var(--fg)" };
  // Korean prose breaks at spaces, not inside a word; a long token still wraps where it must.
  const proseStyle: CSSProperties = { color: "var(--muted)", wordBreak: "keep-all", overflowWrap: "anywhere" };
  const proseErrorStyle: CSSProperties = { color: "var(--error-text)", wordBreak: "keep-all", overflowWrap: "anywhere" };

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
          className={fieldClass}
          style={fieldStyle}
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
          className={fieldClass}
          style={fieldStyle}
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

      {/* First-run path — folded away so the everyday form stays one door, not two. */}
      <div className="w-full max-w-[340px]">
        <button
          type="button"
          id="first-account-toggle"
          onClick={() => {
            setSetupOpen((open) => !open);
            setSetupError(null);
          }}
          aria-expanded={setupOpen}
          aria-controls="first-account-form"
          className="flex w-full items-center justify-center gap-1.5 rounded-lg py-2 text-[12px] font-semibold"
          style={{ color: "var(--muted)" }}
        >
          <svg
            width="10"
            height="10"
            viewBox="0 0 10 10"
            aria-hidden="true"
            style={{ transform: setupOpen ? "rotate(90deg)" : "none", transition: "transform 150ms ease" }}
          >
            <path
              d="M3 1.5 7 5 3 8.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          {t("setup.toggle")}
        </button>

        {setupOpen && (
          <form
            id="first-account-form"
            onSubmit={(e) => void createAccount(e)}
            aria-labelledby="first-account-toggle"
            className="stitch-card mt-1 w-full p-4"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
          >
            <p className="mb-3 text-[12px] leading-relaxed" style={proseStyle}>
              {t("setup.hint")}
            </p>

            <label htmlFor="setup-token" className="mb-1 block text-[12px] font-semibold" style={{ color: "var(--muted)" }}>
              {t("setup.tokenLabel")}
            </label>
            <input
              id="setup-token"
              type="password"
              value={bootstrapToken}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              onChange={(e) => setBootstrapToken(e.target.value)}
              placeholder="BOOTSTRAP_TOKEN"
              className={fieldClass}
              style={fieldStyle}
            />

            <label htmlFor="setup-username" className="mb-1 mt-3 block text-[12px] font-semibold" style={{ color: "var(--muted)" }}>
              {t("setup.usernameLabel")}
            </label>
            <input
              id="setup-username"
              value={newUsername}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              inputMode="text"
              aria-describedby="setup-username-hint"
              onChange={(e) => setNewUsername(e.target.value)}
              placeholder="owner"
              className={fieldClass}
              style={fieldStyle}
            />
            <p id="setup-username-hint" className="mt-1 text-[11px] leading-relaxed" style={proseStyle}>
              {t("setup.usernameHint")}
            </p>

            <label htmlFor="setup-password" className="mb-1 mt-3 block text-[12px] font-semibold" style={{ color: "var(--muted)" }}>
              {t("setup.passwordLabel")}
            </label>
            <input
              id="setup-password"
              type="password"
              value={newPassword}
              autoComplete="new-password"
              aria-describedby="setup-password-hint"
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={t("setup.passwordLabel")}
              className={fieldClass}
              style={fieldStyle}
            />
            <p id="setup-password-hint" className="mt-1 text-[11px] leading-relaxed" style={proseStyle}>
              {t("setup.passwordHint")}
            </p>

            {setupError && (
              <p role="alert" className="mt-3 text-[12px] leading-relaxed" style={proseErrorStyle}>
                {setupError}
              </p>
            )}

            <button
              type="submit"
              disabled={setupBusy}
              className="stitch-btn mt-4 h-11 w-full justify-center text-sm font-semibold"
              style={{
                backgroundColor: "var(--surface-2)",
                border: "1px solid var(--border)",
                color: "var(--fg)",
                opacity: setupBusy ? 0.7 : 1,
              }}
            >
              {setupBusy ? t("setup.busy") : t("setup.submit")}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
