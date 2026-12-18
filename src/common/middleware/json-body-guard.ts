import { HttpStatus } from '@nestjs/common';
import { AppError, ErrorCodes } from '../errors/app-error';

/**
 * Round-11 JSON body guard, wired as the body-parser `verify` hook in
 * main.ts so it runs on the exact raw bytes BEFORE JSON.parse:
 *
 * - Duplicate object keys are rejected. JSON.parse silently keeps the
 *   last value, so `{"amount":1,"amount":999}` would otherwise mean
 *   different things to this API, an audit log/WAF reading the first
 *   value, and the idempotency hash. Unicode-escaped aliases
 *   (`"a"` vs `"\u0061"`) count as duplicates, matching JSON.parse
 *   key equality.
 * - Nesting deeper than MAX_JSON_DEPTH is rejected here, before any
 *   recursive consumer (class-transformer, Zod, JSON.stringify in
 *   logging/audit/cache) can be stack-overflowed by a small body.
 *
 * This is a scanner, not a second parser: malformed JSON is left for
 * body-parser/JSON.parse to reject with the canonical 400. Only the
 * two conditions above throw from here.
 */
export const MAX_JSON_DEPTH = 32;

function reject(message: string): never {
  throw new AppError(
    ErrorCodes.VALIDATION_ERROR,
    message,
    HttpStatus.BAD_REQUEST,
    [{ field: 'body', messages: [message] }],
  );
}

class Scanner {
  private pos = 0;

  constructor(private readonly text: string) {}

  scan(): void {
    this.skipWhitespace();
    if (this.pos < this.text.length) this.value(0);
  }

  private skipWhitespace(): void {
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos];
      if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') break;
      this.pos += 1;
    }
  }

  private value(depth: number): void {
    if (depth > MAX_JSON_DEPTH) {
      reject(`Request body is nested too deeply (max ${MAX_JSON_DEPTH} levels).`);
    }
    this.skipWhitespace();
    const ch = this.text[this.pos];
    if (ch === '{') this.object(depth);
    else if (ch === '[') this.array(depth);
    else if (ch === '"') this.string();
    else this.literal();
  }

  private object(depth: number): void {
    this.pos += 1; // {
    const keys = new Set<string>();
    this.skipWhitespace();
    if (this.text[this.pos] === '}') {
      this.pos += 1;
      return;
    }
    for (;;) {
      this.skipWhitespace();
      if (this.text[this.pos] !== '"') return; // malformed: JSON.parse reports it
      const key = this.string();
      if (keys.has(key)) {
        reject('Request body contains a duplicate JSON key.');
      }
      keys.add(key);
      this.skipWhitespace();
      if (this.text[this.pos] !== ':') return;
      this.pos += 1;
      this.value(depth + 1);
      this.skipWhitespace();
      if (this.text[this.pos] === ',') {
        this.pos += 1;
        continue;
      }
      if (this.text[this.pos] === '}') this.pos += 1;
      return;
    }
  }

  private array(depth: number): void {
    this.pos += 1; // [
    this.skipWhitespace();
    if (this.text[this.pos] === ']') {
      this.pos += 1;
      return;
    }
    for (;;) {
      this.value(depth + 1);
      this.skipWhitespace();
      if (this.text[this.pos] === ',') {
        this.pos += 1;
        continue;
      }
      if (this.text[this.pos] === ']') this.pos += 1;
      return;
    }
  }

  /** Consume a JSON string, returning its decoded value. */
  private string(): string {
    this.pos += 1; // opening quote
    let out = '';
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos]!;
      this.pos += 1;
      if (ch === '"') return out;
      if (ch !== '\\') {
        out += ch;
        continue;
      }
      const esc = this.text[this.pos];
      this.pos += 1;
      switch (esc) {
        case '"': out += '"'; break;
        case '\\': out += '\\'; break;
        case '/': out += '/'; break;
        case 'b': out += '\b'; break;
        case 'f': out += '\f'; break;
        case 'n': out += '\n'; break;
        case 'r': out += '\r'; break;
        case 't': out += '\t'; break;
        case 'u': {
          const hex = this.text.slice(this.pos, this.pos + 4);
          this.pos += 4;
          out += String.fromCharCode(Number.parseInt(hex, 16) || 0);
          break;
        }
        default:
          // Invalid escape: JSON.parse will reject; keep scanning.
          out += esc ?? '';
      }
    }
    return out;
  }

  /** Numbers / true / false / null: consume up to the next delimiter. */
  private literal(): void {
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos]!;
      if (ch === ',' || ch === '}' || ch === ']' || ch === ' ' ||
          ch === '\t' || ch === '\n' || ch === '\r') {
        return;
      }
      this.pos += 1;
    }
  }
}

/**
 * Decode the raw body the way body-parser will before JSON.parse.
 * Round 19C: body-parser accepts any utf-* charset (iconv decodes
 * UTF-16/32 for the parser), but the guard scanned the bytes as
 * UTF-8 — NUL-interleaved UTF-16 text sailed past the duplicate-key
 * and depth checks, then parsed normally. Detect BOM / NUL patterns
 * and decode accordingly so the scanner sees the real text.
 */
function decodeJsonBody(buf: Buffer): string {
  if (buf.length >= 4) {
    // UTF-32 BOMs (LE FF FE 00 00 must be checked before UTF-16LE).
    if (buf[0] === 0xff && buf[1] === 0xfe && buf[2] === 0 && buf[3] === 0) {
      return decodeUtf32(buf.subarray(4), true);
    }
    if (buf[0] === 0 && buf[1] === 0 && buf[2] === 0xfe && buf[3] === 0xff) {
      return decodeUtf32(buf.subarray(4), false);
    }
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString('utf16le');
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return swap16(buf.subarray(2)).toString('utf16le');
  }
  if (
    buf.length >= 3 &&
    buf[0] === 0xef &&
    buf[1] === 0xbb &&
    buf[2] === 0xbf
  ) {
    return buf.subarray(3).toString('utf8');
  }
  // No BOM: JSON text starts with whitespace / { / [ / " / digit /
  // t / f / n — a NUL in the second byte means UTF-16LE, in the
  // first means UTF-16BE (body-parser's iconv would decode per the
  // declared charset; either way the scanner must see real text).
  if (buf.length >= 2 && buf[0] !== 0 && buf[1] === 0) {
    return buf.toString('utf16le');
  }
  if (buf.length >= 2 && buf[0] === 0 && buf[1] !== 0) {
    return swap16(buf).toString('utf16le');
  }
  return buf.toString('utf8');
}

function swap16(buf: Buffer): Buffer {
  const out = Buffer.alloc(buf.length - (buf.length % 2));
  for (let i = 0; i + 1 < buf.length; i += 2) {
    out[i] = buf[i + 1]!;
    out[i + 1] = buf[i]!;
  }
  return out;
}

function decodeUtf32(buf: Buffer, littleEndian: boolean): string {
  let out = '';
  for (let i = 0; i + 3 < buf.length; i += 4) {
    const codePoint = littleEndian
      ? buf.readUInt32LE(i)
      : buf.readUInt32BE(i);
    out +=
      codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : '\uFFFD';
  }
  return out;
}

export function assertSafeJsonBody(buf: Buffer): void {
  if (buf.length === 0) return;
  new Scanner(decodeJsonBody(buf)).scan();
}

/** body-parser `verify` hook signature (see main.ts useBodyParser). */
export function verifyJsonBody(
  _req: unknown,
  _res: unknown,
  buf: Buffer,
): void {
  assertSafeJsonBody(buf);
}

/**
 * Round-16 fuzz DEFECT: Nest's `rawBody: true` silently OVERWRITES
 * any `verify` option passed to useBodyParser with its own raw-body
 * capture (getBodyParserOptions in @nestjs/platform-express), so the
 * duplicate-key/depth guard above never ran in production — a
 * duplicate-key body was accepted with last-value-wins. The app now
 * boots with `rawBody: false` and these composed hooks do both jobs:
 * capture req.rawBody (Stripe webhook signature bytes, exactly as
 * Nest's hook did) and run the guard on the same bytes.
 */
export function verifyJsonBodyWithRawBody(
  req: { rawBody?: Buffer },
  _res: unknown,
  buf: Buffer,
): void {
  if (Buffer.isBuffer(buf)) req.rawBody = buf;
  assertSafeJsonBody(buf);
}

/** Raw-body capture for the urlencoded parser (parity with Nest). */
export function captureRawBody(
  req: { rawBody?: Buffer },
  _res: unknown,
  buf: Buffer,
): void {
  if (Buffer.isBuffer(buf)) req.rawBody = buf;
}
