import { csvSafeCell } from '../../common/utils/security.util';
import { PublicContentService } from '../public-content/public-content.service';
import { resolveRange } from '../reports/date-range';
import { buildCsv } from './exports.service';

/**
 * Round 20A: CSV/export residuals.
 * - Every CSV download starts with a UTF-8 BOM so Excel on Windows
 *   detects UTF-8 instead of mojibake-ing unicode guest names.
 * - csvSafeCell also neutralises leading | and % (formula starters in
 *   some spreadsheet apps, per CSV-injection checklists).
 * - A range preset supplied together with from/to wins (documented,
 *   behaviour unchanged); previous period is equal-duration.
 */
describe('round20a csvSafeCell pipe/percent', () => {
  it('neutralises leading | and %, incl. after space/tab/CR', () => {
    expect(csvSafeCell('|2+5')).toBe("'|2+5");
    expect(csvSafeCell('%2+5')).toBe("'%2+5");
    expect(csvSafeCell('  |cmd')).toBe("'  |cmd");
    expect(csvSafeCell('\t%cmd')).toBe("'\t%cmd");
    expect(csvSafeCell('\r|cmd')).toBe('"\'\r|cmd"');
  });

  it('leaves | and % alone when not leading', () => {
    expect(csvSafeCell('10% off')).toBe('10% off');
    expect(csvSafeCell('50%')).toBe('50%');
    expect(csvSafeCell('a|b')).toBe('a|b');
    expect(csvSafeCell('Ann %')).toBe('Ann %');
  });
});

describe('round20a CSV UTF-8 BOM', () => {
  it('buildCsv starts with exactly one BOM, then the header row', () => {
    const csv = buildCsv(['name', 'note'], [['মুহিবুর', 'café — £5']]);
    expect(csv.startsWith('\uFEFFname,note\r\n')).toBe(true);
    expect(csv.indexOf('\uFEFF', 1)).toBe(-1);
    expect(csv).toContain('মুহিবুর,café — £5');
    // The BOM is the 3-byte UTF-8 signature Excel-on-Windows keys on.
    expect([...Buffer.from(csv, 'utf8').subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  });

  it('formula neutralisation is still first-cell safe after the BOM', () => {
    // Even a formula-shaped first header cell is apostrophe-prefixed
    // immediately after the BOM Excel strips, so it stays text.
    const csv = buildCsv(['=HYPERLINK("x")', 'note'], [['|evil', '%evil']]);
    expect(csv.startsWith("\uFEFF\"'=HYPERLINK")).toBe(true);
    expect(csv).toContain("'|evil,'%evil");
  });

  it('newsletter export uses the same BOM + canonical cell safety', async () => {
    const rows = [{
      id: 'sub1', email: 'a@example.com', name: '\r=2+5 মুহিবুর',
      source: '|footer', consentAt: new Date('2026-12-01T00:00:00Z'),
    }];
    const prisma = {
      newsletterSubscriber: { findMany: jest.fn(async () => rows) },
      auditLog: { create: jest.fn(async () => ({})) },
    };
    const service = new PublicContentService(prisma as never);
    const csv = await service.adminNewsletterExport('admin1');
    expect(csv.startsWith('\uFEFFemail,name,source,consentAt\r\n')).toBe(true);
    expect(csv).toContain("\"'\r=2+5 মুহিবুর\"");
    expect(csv).toContain("'|footer");
  });
});

describe('round20a range preset precedence (documented behaviour)', () => {
  it('preset wins over from/to; previous period is equal-duration', () => {
    const range = resolveRange({
      preset: '7d', from: '2020-01-01', to: '2020-01-02',
      now: new Date('2026-12-18T12:00:00Z'), timeZone: 'UTC',
    });
    expect(range.preset).toBe('7d');
    expect(range.localFrom).toBe('2026-12-12');
    expect(range.localToExclusive).toBe('2026-12-19');
    expect(range.previous.to).toEqual(range.from);
    expect(range.previous.to.getTime() - range.previous.from.getTime())
      .toBe(range.to.getTime() - range.from.getTime());
  });
});
