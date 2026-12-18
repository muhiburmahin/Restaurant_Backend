import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { formatBoundValue, formatCharBound } from './zod-helpers';

/**
 * Round-30B guard: static schema-bound messages must stay in the
 * decided format — money (*Cents) in dollars with commas and two
 * decimals ("priceCents must be at most $10,000.00"), other numeric
 * and character bounds with thousands commas at >= 1000
 * ("sortOrder must be at most 1,000,000"). Regenerating a
 * *.validation.ts or adding a DTO mirror with a raw bound
 * ("must be at most 1000000") fails here instead of shipping.
 */

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    if (!path.endsWith('.ts') || path.endsWith('.spec.ts')) return [];
    const isValidation = path.endsWith('.validation.ts');
    const isDto = path.endsWith('.dto.ts') || path.endsWith('/dto.ts') || path.includes('/dto/');
    return isValidation || isDto ? [path] : [];
  });
}

describe('bound message format (round 30B)', () => {
  it('formats money bounds in dollars with commas and two decimals', () => {
    expect(formatBoundValue('priceCents', 1_000_000)).toBe('$10,000.00');
    expect(formatBoundValue('tipCents', 100_000)).toBe('$1,000.00');
    expect(formatBoundValue('amountCents', 1)).toBe('$0.01');
    expect(formatBoundValue('deltaCents', -100_000)).toBe('$-1,000.00');
  });

  it('formats non-money and character bounds with thousands commas', () => {
    expect(formatBoundValue('sortOrder', 1_000_000)).toBe('1,000,000');
    expect(formatBoundValue('capacity', 1_000)).toBe('1,000');
    expect(formatBoundValue('seats', 50)).toBe('50');
    expect(formatCharBound(5_000)).toBe('5,000');
  });

  it('no validation/DTO source carries a raw unformatted bound message', () => {
    const offenders: string[] = [];
    // Raw >= 4-digit bound with no comma and no dollar sign.
    const rawBound = /must be at (?:most|least) -?[0-9]{4,}(?![0-9,])/;
    // Money bound stated in raw cents at any size.
    const rawCents = /[A-Za-z]+Cents must be at (?:most|least) -?[0-9]/;
    // Vague money mirrors that hide the bound entirely.
    const vagueCents =
      /[A-Za-z]+Cents (?:is too (?:large|small)|is unreasonably large|cannot be negative)/;
    for (const file of sourceFiles(join(__dirname, '..', '..'))) {
      const text = readFileSync(file, 'utf8');
      for (const pattern of [rawBound, rawCents, vagueCents]) {
        const match = pattern.exec(text);
        if (match) offenders.push(`${file}: ${match[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

/**
 * Round-31A extension: a bound decorator with NO explicit message
 * surfaces class-validator's raw default ("must not be greater than
 * 1000000"), bypassing the format above even though no raw literal
 * exists in source. Every @Min/@Max on a *Cents field (any size)
 * and every bound decorator >= 1000 must carry an explicit message.
 * Scans all of src (some DTO classes live in service files), not
 * just *.dto.ts. Bounds written as an unresolvable expression
 * (e.g. @ArrayMaxSize(STAFF_ROLE_NAMES.length)) are skipped: their
 * size cannot be judged statically; same-file numeric constants
 * (MAX_PAGE) are resolved. Round 32A added messages to the last
 * 20 service-embedded DTO bounds and deleted the allowlist: zero
 * exceptions remain, so do not re-add one — give the decorator a
 * formatted message instead.
 */

function allSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return allSourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

/** Index just past the ')' matching the '(' at open, quote-aware. */
function balancedEnd(text: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return i + 1;
  }
  return text.length;
}

/** Property name after a decorator stack, or null if not found. */
function fieldAfter(text: string, end: number): string | null {
  let rest = text.slice(end);
  for (;;) {
    rest = rest.replace(/^\s+/, '');
    const decorator = /^@[A-Za-z_][\w.]*/.exec(rest);
    if (!decorator) break;
    rest = rest.slice(decorator[0].length).replace(/^\s+/, '');
    if (rest.startsWith('(')) rest = rest.slice(balancedEnd(rest, 0));
  }
  const field =
    /^(?:public\s+|private\s+|protected\s+|readonly\s+)*([A-Za-z_$][\w$]*)\s*[!?]?\s*[:=;]/.exec(
      rest,
    );
  return field?.[1] ?? null;
}

describe('bare bound decorators (round 31A)', () => {
  it('every >= 1000 / money bound decorator carries an explicit message', () => {
    const root = join(__dirname, '..', '..');
    const offenders: string[] = [];
    const decoratorRe = /@(Min|Max|MinLength|MaxLength|Length|ArrayMinSize|ArrayMaxSize)\s*\(/g;
    for (const file of allSourceFiles(root)) {
      // Blank comments (offsets kept) so commented examples don't count.
      const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (comment) =>
        comment.replace(/[^\n]/g, ' '),
      );
      const constants = new Map<string, number>();
      for (const match of text.matchAll(
        /\bconst\s+([A-Z_][A-Z0-9_]*)\s*(?::[^=]+)?=\s*(-?[\d_]+)\s*;/g,
      )) {
        constants.set(match[1] ?? '', Number((match[2] ?? '').replace(/_/g, '')));
      }
      const relative = file.slice(root.length + 1).replace(/\\/g, '/');
      for (const match of text.matchAll(decoratorRe)) {
        const open = text.indexOf('(', match.index);
        const end = balancedEnd(text, open);
        const args = text.slice(open + 1, end - 1);
        if (/\bmessage\s*:/.test(args)) continue;
        const field = fieldAfter(text, end);
        if (!field) continue;
        const boundArgs =
          match[1] === 'Length' ? args.split(',').slice(0, 2) : [args.split(',')[0]];
        const bounds = boundArgs.map((arg) => {
          const token = (arg ?? '').trim();
          if (/^-?[\d_]+$/.test(token)) return Number(token.replace(/_/g, ''));
          return constants.get(token) ?? null;
        });
        if (bounds.some((bound) => bound === null)) continue;
        const money = (match[1] === 'Min' || match[1] === 'Max') && field.endsWith('Cents');
        const large = bounds.some((bound) => bound !== null && Math.abs(bound) >= 1000);
        if (!money && !large) continue;
        const line = text.slice(0, match.index).split('\n').length;
        const key = `${relative} @${match[1]}(${boundArgs
          .map((arg) => (arg ?? '').trim())
          .join(', ')}) ${field}`;
        offenders.push(`${key} (line ${line})`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
