import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import * as zlib from 'node:zlib';
import { obj, type Obj } from './source.js';

// This limits optional inspection, never the size of a native Codex upload.
const limit = 32 * 1024 * 1024;
export type NativeSkip = 'request_inspection_limit' | 'request_unreadable' | 'request_transform_failed';
type NativeBody =
  | { payload: Buffer; request: Obj }
  | { payload: Buffer | Readable; reason: NativeSkip };

export async function nativeBody(req: IncomingMessage): Promise<NativeBody> {
  if (Number(req.headers['content-length']) > limit) return { payload: req, reason: 'request_inspection_limit' };
  const encoding = (req.headers['content-encoding'] ?? 'identity').trim().toLowerCase();
  if (encoding !== 'identity' && encoding !== 'zstd') return { payload: req, reason: 'request_unreadable' };

  const chunks: Buffer[] = [];
  let bytes = 0;
  // Breaking a normal for-await loop destroys IncomingMessage (and its socket).
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    chunks.push(chunk);
    bytes += chunk.length;
    if (bytes > limit) {
      // Unknown length. Replay just the buffered prefix into the same upload,
      // then let upstream backpressure control the unread tail.
      const payload = Readable.from((async function* () {
        yield* chunks;
        chunks.length = 0;
        yield* req.iterator({ destroyOnReturn: false });
      })(), { objectMode: false });
      return { payload, reason: 'request_inspection_limit' };
    }
  }
  const payload = Buffer.concat(chunks, bytes);
  try {
    const decoded = encoding === 'zstd' ? zlib.zstdDecompressSync(payload, { maxOutputLength: limit }) : payload;
    const request = obj(JSON.parse(decoded.toString('utf8')));
    if (request) return { payload, request };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') return { payload, reason: 'request_inspection_limit' };
  }
  // Unknown codecs, malformed data and newer native formats belong to the host.
  return { payload, reason: 'request_unreadable' };
}
