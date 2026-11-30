import { getSectorForSymbol, normalizeCategory, MAPPED_SYMBOLS, KNOWN_SECTORS } from '../../src/config/sectorLookup.js';

describe('sectorLookup', () => {
  it('maps ~50+ NSE symbols across many sectors', () => {
    expect(MAPPED_SYMBOLS.length).toBeGreaterThanOrEqual(50);
    expect(KNOWN_SECTORS.length).toBeGreaterThanOrEqual(15);
  });

  it('uses the correct NSE ticker for Hindustan Unilever (audit #8: was the typo "HUNVR")', () => {
    expect(getSectorForSymbol('HINDUNILVR')).toBe('FMCG');
    expect(MAPPED_SYMBOLS).not.toContain('HUNVR');
  });

  it('drops symbols that no longer trade on Yahoo and maps their successors (audit #8)', () => {
    for (const dead of ['LTIM', 'TATAMOTORS', 'ZOMATO']) expect(MAPPED_SYMBOLS).not.toContain(dead);
    expect(getSectorForSymbol('TMPV')).toBe('Automobile'); // Tata Motors passenger vehicles after the demerger
    expect(getSectorForSymbol('ETERNAL')).toBe('Consumer Services'); // formerly Zomato
  });

  it('only contains symbols that pass the API symbol validator', () => {
    for (const s of MAPPED_SYMBOLS) expect(s).toMatch(/^[A-Z0-9&.-]{1,20}$/);
  });

  it.each([
    ['tcs', 'IT'],
    [' HDFCBANK ', 'Banking'],
    ['TCS.NS', 'IT'],
    ['RELIANCE.BO', 'Energy'],
    ['M&M', 'Automobile'],
    ['BAJAJ-AUTO', 'Automobile'],
    ['UNLISTEDCO', 'Other'],
    ['', 'Other']
  ])('getSectorForSymbol(%j) -> %s', (symbol, sector) => {
    expect(getSectorForSymbol(symbol)).toBe(sector);
  });

  it.each([
    ['it', 'IT'],
    ['  banking ', 'Banking'],
    ['financial services', 'Financial Services'],
    ['CASH', 'Cash'],
    ['other', 'Other'],
    ['Crypto', 'Crypto'],
    ['', '']
  ])('normalizeCategory(%j) -> %j', (input, out) => {
    expect(normalizeCategory(input)).toBe(out);
  });
});
