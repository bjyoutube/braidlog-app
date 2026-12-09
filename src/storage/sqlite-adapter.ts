import { DatabaseSync } from "node:sqlite";
import type { SqlParam, StatementSpec, StorageAdapter } from "./adapter.js";
import { ensureCollabSchema } from "./schema.js";

/**
 * Node 22 built-in SQLite adapter (zero native compilation).
 * Works identically to Cloudflare D1 for local servers, VPS, and contract tests.
 */
export class NodeSqliteAdapter implements StorageAdapter {
  readonly db: DatabaseSync;

  constructor(filename = ":memory:", initSql?: string) {
    this.db = new DatabaseSync(filename);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    if (initSql) {
      this.db.exec(initSql);
    }
    // D1 gets `migrations/0003_collab_org.sql`; a Node SQLite file has no migration
    // bookkeeping, so the same additive columns are ensured idempotently here.
    ensureCollabSchema(this.db);
  }

  execRaw(sql: string) {
    this.db.exec(sql);
  }

  async query<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    const stmt = this.db.prepare(sql);
    return stmt.all(...params) as T[];
  }

  async first<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T | null> {
    const stmt = this.db.prepare(sql);
    const row = stmt.get(...params) as T | undefined;
    return row ?? null;
  }

  async execute(sql: string, params: SqlParam[] = []): Promise<{ changes: number }> {
    const stmt = this.db.prepare(sql);
    const res = stmt.run(...params);
    return { changes: Number(res.changes ?? 0) };
  }

  async batch(statements: StatementSpec[]): Promise<unknown[]> {
    const out: unknown[] = [];
    this.db.exec("BEGIN");
    try {
      for (const spec of statements) {
        const stmt = this.db.prepare(spec.sql);
        if (/^\s*select\b/i.test(spec.sql)) {
          out.push(stmt.all(...(spec.params ?? [])));
        } else {
          out.push(stmt.run(...(spec.params ?? [])));
        }
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return out;
  }

  close(): void {
    this.db.close();
  }
}
