// Bootstrap token resolution for the Node server, kept out of node.ts so it can be tested
// without starting a listener.
//
// A token is a credential, so it never reaches a log line. Startup output ends up in terminals,
// CI transcripts and support threads, and none of those are a secret store: the ephemeral token
// only has to exist for this process, and an operator who wants a token they can read sets
// BOOTSTRAP_TOKEN themselves.
import { randomBytes } from "node:crypto";

export type BootstrapTokenInput = {
  /** Raw `BOOTSTRAP_TOKEN`, unset/empty meaning "generate one". */
  token?: string;
  /** A read-only demo forbids every write, so it needs no write token at all. */
  readOnlyDemo: boolean;
  /** Where the notice goes; a spy in tests, `console.warn` in production. */
  warn?: (message: string) => void;
};

/**
 * Returns the admin token to register, and logs its absence — never its value. With
 * `readOnlyDemo` no token is generated, matching the previous behaviour of an unwritable demo.
 */
export function resolveBootstrapToken({ token, readOnlyDemo, warn = console.warn }: BootstrapTokenInput): string | undefined {
  const provided = token?.trim();
  if (provided) return provided;
  if (readOnlyDemo) return undefined;
  const generated = `sn2_${randomBytes(18).toString("hex")}`;
  // The value stays out of the message on purpose: this is a redaction, not a formatting choice.
  warn(
    "BOOTSTRAP_TOKEN not set; generated an ephemeral admin token for this process only " +
      "(the value is not logged). Set BOOTSTRAP_TOKEN to use a token you know.",
  );
  return generated;
}
