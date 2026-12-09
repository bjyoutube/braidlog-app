import type { SqlParam, StatementSpec, StorageAdapter } from "./adapter.js";

/**
 * A third `StorageAdapter`: the same SQL runs on Turso/libsql (a hosted SQLite) instead of D1 or
 * a Node SQLite file. Nothing in `app.ts` changes — every route already speaks `query/first/
 * execute/batch`, so pointing the app at libsql is one constructor call.
 *
 * The adapter talks to the small client surface below rather than importing `@libsql/client`
 * eagerly: a Cloudflare Worker bundle must not pull a Node-native package, while a Node server
 * (or a test) resolves the real client through `createLibsqlAdapter()`. Anything that implements
 * this surface works — including the in-memory fake the contract suite uses.
 */
export type LibsqlValue = string | number | null | bigint | Uint8Array | ArrayBuffer;
export interface LibsqlStatement {
  sql: string;
  args?: LibsqlValue[];
}
export interface LibsqlColumn {
  name: string;
  decltype?: string | null;
}
export interface LibsqlResultSet {
  columns?: Array<LibsqlColumn | string>;
  /** `@libsql/client` returns an array of row objects; some drivers return arrays of values. */
  rows: Array<Record<string, unknown>> | unknown[][];
  rowsAffected: number;
  lastInsertRowid?: bigint | number;
}
export interface LibsqlClientLike {
  execute(stmt: LibsqlStatement | string): Promise<LibsqlResultSet>;
  batch(stmts: LibsqlStatement[] | string[], mode?: "write" | "read" | "deferred"): Promise<LibsqlResultSet[]>;
  close?: () => void;
}

function columnNames(columns: LibsqlResultSet["columns"]): string[] {
  return (columns ?? []).map((column) => (typeof column === "string" ? column : column.name));
}

function resultRows<T>(result: LibsqlResultSet): T[] {
  const rows = result.rows as unknown[];
  if (rows.length > 0 && Array.isArray(rows[0])) {
    const names = columnNames(result.columns);
    return (rows as unknown[][]).map((row) => {
      const out: Record<string, unknown> = {};
      names.forEach((name, i) => {
        out[name] = row[i];
      });
      return out as T;
    });
  }
  return rows as T[];
}

/** bigint rowids/values would break `JSON.stringify`; SQLite integers arrive as numbers here. */
export type LibsqlParam = SqlParam;

const isReadStatement = (sql: string) => /^\s*(select|with|pragma|explain)\b/i.test(sql);

export class LibsqlStorageAdapter implements StorageAdapter {
  constructor(
    private readonly client: LibsqlClientLike,
    private readonly closeWithClient = false,
  ) {}

  async query<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    const result = await this.client.execute({ sql, args: params as LibsqlValue[] });
    return resultRows<T>(result);
  }

  async first<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T | null> {
    const rows = await this.query<T>(sql, params);
    return rows[0] ?? null;
  }

  async execute(sql: string, params: SqlParam[] = []): Promise<{ changes: number }> {
    const result = await this.client.execute({ sql, args: params as LibsqlValue[] });
    return { changes: Number(result.rowsAffected ?? 0) };
  }

  /**
   * One libsql transaction. A read statement answers its rows and a write answers
   * `{ changes }`, exactly like the D1 and Node adapters, so a batched optimistic lock behaves
   * the same on all three.
   */
  async batch(statements: StatementSpec[]): Promise<unknown[]> {
    const results = await this.client.batch(
      statements.map((statement) => ({ sql: statement.sql, args: (statement.params ?? []) as LibsqlValue[] })),
      "write",
    );
    return results.map((result, i) => (isReadStatement(statements[i].sql) ? resultRows(result) : { changes: Number(result.rowsAffected ?? 0) }));
  }

  close(): void {
    if (this.closeWithClient) this.client.close?.();
  }
}

/**
 * Build an adapter for a Turso URL (`libsql://...`) or a local libsql file (`file:...`).
 * `client` is for tests and for a host that already owns a client; otherwise the real
 * `@libsql/client` is imported lazily so a Worker bundle never depends on it.
 */
export async function createLibsqlAdapter(opts: {
  url: string;
  authToken?: string;
  client?: LibsqlClientLike;
}): Promise<LibsqlStorageAdapter> {
  if (opts.client) return new LibsqlStorageAdapter(opts.client);
  let mod: unknown;
  try {
    mod = await import("@libsql/client");
  } catch {
    throw new Error(
      "libsql_storage_unavailable: install `@libsql/client` (npm i @libsql/client) or pass a client to createLibsqlAdapter()",
    );
  }
  const createClient = (mod as { createClient?: (config: { url: string; authToken?: string }) => LibsqlClientLike }).createClient;
  if (typeof createClient !== "function") {
    throw new Error("libsql_storage_unavailable: @libsql/client did not export createClient()");
  }
  const client = createClient({ url: opts.url, ...(opts.authToken ? { authToken: opts.authToken } : {}) });
  return new LibsqlStorageAdapter(client, true);
}

/**
 * Split a migration script into statements, keeping a `CREATE TRIGGER ... BEGIN ... END;` body
 * whole.
 *
 * Splitting on `;` cut `0002_fts5.sql` inside its triggers: the FTS rows then never followed an
 * insert (and the leftover fragments failed). Trigger bodies are the one place a semicolon is not
 * a statement end, so the splitter tracks `BEGIN`/`END` while a trigger is being defined.
 */
export function splitSqlScript(script: string): string[] {
  const out: string[] = [];
  let buffer = "";
  let inTrigger = false;
  for (const char of script) {
    buffer += char;
    if (!inTrigger) {
      if (/^\s*CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i.test(buffer) && /\bBEGIN\b/i.test(buffer)) {
        inTrigger = true;
        continue;
      }
      if (char === ";") {
        const statement = buffer.trim().replace(/;+$/, "").trim();
        if (statement) out.push(statement);
        buffer = "";
      }
      continue;
    }
    // Inside a trigger: only the semicolon that closes `END` ends the statement.
    if (char === ";" && /\bEND\s*;?$/i.test(buffer.trimEnd())) {
      const statement = buffer.trim().replace(/;+$/, "").trim();
      if (statement) out.push(statement);
      buffer = "";
      inTrigger = false;
    }
  }
  const last = buffer.trim().replace(/;+$/, "").trim();
  if (last) out.push(last);
  return out;
}

/**
 * Apply plain SQL (the `migrations/*.sql` files) to a brand-new libsql database. Multi-statement
 * scripts are split by `splitSqlScript` so a fresh Turso database gets the same schema as a D1
 * migration, triggers included.
 */
export async function applyLibsqlSchema(adapter: LibsqlStorageAdapter, ...scripts: string[]): Promise<void> {
  for (const script of scripts) {
    // Migration files are line comments plus DDL; strip the comments first so a leading header
    // comment never swallows the statement it documents.
    const cleaned = script
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n");
    for (const statement of splitSqlScript(cleaned)) {
      const sql = statement.replace(/;+$/, "").trim();
      if (sql) await adapter.execute(sql);
    }
  }
}
