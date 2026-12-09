import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { BlobAdapter, BlobObject } from "./blob-adapter.js";

/**
 * Tier 2: local disk attachments for Node 22 / Docker self-hosting.
 * Lives under `<dataDir>/uploads` ($0, no card, no cloud account).
 */
export class LocalFsBlobAdapter implements BlobAdapter {
  private readonly dataDir: string;
  private readonly metaDir: string;

  constructor(dataDir = "./data") {
    this.dataDir = join(dataDir, "uploads");
    this.metaDir = join(dataDir, "uploads-meta");
  }

  private filePath(key: string): string {
    return join(this.dataDir, key);
  }

  async put(key: string, data: ArrayBuffer, contentType: string): Promise<void> {
    const target = this.filePath(key);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, Buffer.from(data));
    await mkdir(this.metaDir, { recursive: true });
    await writeFile(join(this.metaDir, `${key}.json`), JSON.stringify({ contentType }), "utf8");
  }

  async get(key: string): Promise<BlobObject | null> {
    try {
      const buf = await readFile(this.filePath(key));
      const metaText = await readFile(join(this.metaDir, `${key}.json`), "utf8").catch(() => "{}");
      const meta = JSON.parse(metaText) as { contentType?: string };
      const copy = new Uint8Array(buf.byteLength);
      copy.set(buf);
      return {
        data: copy.buffer,
        contentType: meta.contentType ?? "application/octet-stream",
      };
    } catch {
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.filePath(key), { force: true });
    await rm(join(this.metaDir, `${key}.json`), { force: true });
  }
}
