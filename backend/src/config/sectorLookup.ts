import sectorMappingData from './sector-mapping.json';

/**
 * NSE symbol -> sector. 58 large-cap NSE stocks (Nifty 50 plus a few popular names),
 * every symbol verified against the Yahoo Finance chart API (<SYMBOL>.NS).
 * Unmapped symbols fall into "Other".
 */
const sectorMapping: Record<string, string> = sectorMappingData;

// Lowercase sector name -> canonical spelling, so "it" / "banking" targets match "IT" / "Banking".
const canonicalSectorMap: Record<string, string> = {};
Object.values(sectorMapping).forEach((sector) => {
  canonicalSectorMap[sector.toLowerCase()] = sector;
});

// Common non-stock target categories
canonicalSectorMap['cash'] = 'Cash';
canonicalSectorMap['total_equity'] = 'TOTAL_EQUITY';
canonicalSectorMap['other'] = 'Other';

/** "tcs", "TCS.NS" and "TCS.BO" all map to the same sector as "TCS". */
export function getSectorForSymbol(symbol: string): string {
  if (!symbol) return 'Other';
  const normalizedSymbol = symbol.trim().toUpperCase().replace(/\.(NS|BO)$/, '');
  return sectorMapping[normalizedSymbol] || 'Other';
}

export function normalizeCategory(category: string): string {
  if (!category) return '';
  const trimmed = category.trim();
  return canonicalSectorMap[trimmed.toLowerCase()] ?? trimmed;
}

/** All mapped symbols (used by tests and docs). */
export const MAPPED_SYMBOLS: readonly string[] = Object.keys(sectorMapping);
/** All distinct sectors in the map. */
export const KNOWN_SECTORS: readonly string[] = [...new Set(Object.values(sectorMapping))];
