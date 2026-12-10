// Capped request-body readers: the only place a request body is buffered.
import { MULTIPART_OVERHEAD_BYTES } from "../constants.js";
/** The minimum a JSON body reader needs from a Hono context. */
type JsonBodyContext = {
  req: {
    header: (name: string) => string | undefined;
    text: () => Promise<string>;
    raw?: { body?: unknown };
  };
};

/**
 * Read a request body without ever buffering more than `maxBytes`.
 *
 * A declared `Content-Length` is checked first. When a request is chunked there is no length to
 * check, so the stream itself is counted chunk by chunk and cancelled the moment it crosses the
 * cap (audit D-3 / #4): a 1 GiB body therefore costs a few kilobytes, not a Worker's whole memory.
 * The decoded length is re-checked afterwards because `Content-Length` can lie.
 */
async function readTextWithLimit(
  c: JsonBodyContext,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; tooLarge: true }> {
  const declaredRaw = c.req.header("content-length");
  if (declaredRaw !== undefined && declaredRaw !== "") {
    const declared = Number(declaredRaw);
    if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, tooLarge: true };
  }
  const body = c.req.raw?.body as ReadableStream<Uint8Array> | null | undefined;
  if (declaredRaw === undefined && body) {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return { ok: false, tooLarge: true };
        }
        chunks.push(value);
      }
    } catch {
      throw new Error("body_read_failed");
    }
    const buf = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      buf.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, text: new TextDecoder().decode(buf) };
  }
  const raw = await c.req.text();
  if (new TextEncoder().encode(raw).byteLength > maxBytes) return { ok: false, tooLarge: true };
  return { ok: true, text: raw };
}

/**
 * Read a JSON body with the same 1 MiB ceiling `POST /ingest` enforces. The capped reader above
 * keeps a chunked body from being buffered whole before the size is known.
 */
async function readJsonBody(
  c: JsonBodyContext,
  maxBytes: number,
): Promise<{ tooLarge: boolean; value: unknown }> {
  const read = await readTextWithLimit(c, maxBytes).catch(() => null);
  if (!read) return { tooLarge: false, value: null };
  if (!read.ok) return { tooLarge: true, value: null };
  try {
    return { tooLarge: false, value: JSON.parse(read.text) };
  } catch {
    return { tooLarge: false, value: null };
  }
}

type UploadContext = {
  req: {
    header: (name: string) => string | undefined;
    raw: Request;
    formData: () => Promise<FormData>;
  };
};

/**
 * Read a multipart upload while counting bytes as they arrive (audit M6). A chunked request
 * carries no `Content-Length`, so `c.req.formData()` would buffer the whole body — including
 * 500 MB of it — before the 10 MB check could run. This wrapper aborts the stream as soon as
 * the cap is crossed, so the memory cost stays bounded.
 */
async function readFormDataCapped(
  c: UploadContext,
  maxBytes: number,
): Promise<{ form: FormData | null; tooLarge: boolean; invalid: boolean }> {
  const cap = maxBytes + MULTIPART_OVERHEAD_BYTES;
  const source = c.req.raw?.body;
  if (!source) {
    try {
      return { form: await c.req.formData(), tooLarge: false, invalid: false };
    } catch {
      return { form: null, tooLarge: false, invalid: true };
    }
  }
  let total = 0;
  let overflow = false;
  const reader = source.getReader();
  const counted = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      total += value.byteLength;
      if (total > cap) {
        overflow = true;
        await reader.cancel().catch(() => undefined);
        controller.error(new Error("payload_too_large"));
        return;
      }
      controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  const headers = new Headers();
  const contentType = c.req.header("content-type");
  if (contentType) headers.set("content-type", contentType);
  try {
    const replay = new Request("http://localhost/upload", {
      method: "POST",
      headers,
      body: counted,
      duplex: "half",
    } as RequestInit);
    return { form: await replay.formData(), tooLarge: false, invalid: false };
  } catch {
    return { form: null, tooLarge: overflow, invalid: !overflow };
  }
}

export { readTextWithLimit, readJsonBody, readFormDataCapped };
export type { JsonBodyContext, UploadContext };
