// Attachment upload, download and deletion.
import { MAX_UPLOAD_BYTES, SAFE_KEY, INLINE_MIME, MULTIPART_OVERHEAD_BYTES } from "../constants.js";
import { readFormDataCapped } from "../http/body.js";
import { embedsFileKey, safeFilename, mimeFromKey } from "../http/keys.js";
import type { AppContext } from "../context.js";
import type { ApiPrefix, App } from "../types.js";

export function registerFileRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
  const { deps, authenticate } = ctx;

    // 3b. Attachments: upload (write token) & serve (public, immutable keys)
    app.post(`${prefix}/files`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      if (!deps.blob) return c.text("ERR|blob_not_configured", 501);
      const declaredRaw = c.req.header("content-length");
      const declared = Number(declaredRaw ?? "0");
      if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES + MULTIPART_OVERHEAD_BYTES) {
        return c.text("ERR|payload_too_large", 413);
      }
      let form: FormData;
      if (declaredRaw === undefined) {
        // Chunked upload: no declared size, so count the stream instead of buffering it all.
        const read = await readFormDataCapped(c, MAX_UPLOAD_BYTES);
        if (read.tooLarge) return c.text("ERR|payload_too_large", 413);
        if (!read.form) return c.text("ERR|invalid_multipart", 400);
        form = read.form;
      } else {
        try {
          form = await c.req.formData();
        } catch {
          return c.text("ERR|invalid_multipart", 400);
        }
      }
      const file = form.get("file") as unknown as File | string | null;
      if (!file || typeof file === "string") return c.text("ERR|missing_file", 400);
      if (file.size === 0) return c.text("ERR|empty_file", 400);
      if (file.size > MAX_UPLOAD_BYTES) return c.text("ERR|payload_too_large", 413);
      const filename = safeFilename(file.name || "file");
      const key = `${crypto.randomUUID()}-${filename}`;
      // A multipart part often arrives as `application/octet-stream` even for a `.pdf`;
      // trust the extension we preserved over that placeholder so the file is served right.
      const guessed = mimeFromKey(filename);
      const declaredType =
        file.type && file.type.length < 200 && file.type !== "application/octet-stream" ? file.type : "";
      const contentType = declaredType || guessed;
      await deps.blob.put(key, await file.arrayBuffer(), contentType);
      return c.json(
        {
          ok: true,
          key,
          url: `${prefix}/files/${key}`,
          filename: file.name,
          content_type: contentType,
          size: file.size,
        },
        201,
      );
    });

    app.get(`${prefix}/files/:key`, async (c) => {
      const key = c.req.param("key") ?? "";
      if (!SAFE_KEY.test(key) || key.includes("..")) return c.text("ERR|invalid_key", 400);
      if (!deps.blob) return c.text("ERR|blob_not_configured", 501);
      const obj = await deps.blob.get(key);
      if (!obj) return c.text("ERR|file_not_found", 404);
      const inline = INLINE_MIME.has(obj.contentType);
      const nameOnly = key.length > 37 ? key.slice(37) : key;
      return c.body(obj.data, 200, {
        "Content-Type": inline ? obj.contentType : "application/octet-stream",
        "Content-Length": String(obj.data.byteLength),
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${nameOnly.replace(/"/g, "")}"`,
      });
    });

    // 3c. Attachment delete (admin only; the demo is read-only).
    app.delete(`${prefix}/files/:key`, async (c) => {
      const authErr = await authenticate(c, true);
      if (authErr) return authErr;
      const auth = c.get("auth");
      if (auth.role !== "admin") return c.text("ERR|admin_required", 403);
      const key = c.req.param("key") ?? "";
      if (!SAFE_KEY.test(key) || key.includes("..")) return c.text("ERR|invalid_key", 400);
      if (!deps.blob) return c.text("ERR|blob_not_configured", 501);
      const obj = await deps.blob.get(key);
      if (!obj) return c.text("ERR|file_not_found", 404);
      // A live note that still embeds this file would render a broken image after the
      // delete. Refuse unless the caller insists with `?force=true`.
      if (c.req.query("force") !== "true") {
        const candidates = await deps.storage.query<{ content: string }>(
          "SELECT content FROM memos WHERE status != 'trashed' AND instr(content, ?) > 0",
          [key],
        );
        // #6: only an exact `/files/<key>` reference counts (not `/files/<key>.bak`).
        if (candidates.some((row) => embedsFileKey(row.content, key))) {
          return c.text("ERR|file_in_use", 409);
        }
      }
      await deps.blob.delete(key);
      return c.json({ ok: true, key, deleted: 1 });
    });

}
