/**
 * `npm run seed`              load the demo portfolio (5 holdings, 4 sectors, targets that differ)
 * `npm run seed -- --aws`     restore the data exported from the old AWS deployment
 *                             (scripts/seed/aws-export.json)
 *
 * Replaces the default user's holdings and targets. Safe to run repeatedly.
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadEnv, getConfig } from '../config/env.js';
import { connectMongo, disconnectMongo } from '../db/mongo.js';
import { DEFAULT_USER_ID } from '../config/constants.js';
import { HoldingsRepository } from '../repositories/holdingsRepository.js';
import { TargetsRepository } from '../repositories/targetsRepository.js';
import { MarketDataService } from '../services/marketDataService.js';
import { DEMO_PORTFOLIO, SeedData, seedDatabase } from './seedData.js';

function loadAwsExport(): SeedData {
  const file = path.resolve(__dirname, '../../../scripts/seed/aws-export.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
  return {
    holdings: raw.holdings.map((h: any) => ({
      stockSymbol: h.stockSymbol,
      quantity: h.quantity,
      avgBuyPrice: h.avgBuyPrice,
      lastKnownPrice: h.lastKnownPrice
    })),
    targets: raw.targets.map((t: any) => ({ category: t.category, targetPercent: t.targetPercent }))
  };
}

async function main() {
  loadEnv();
  const config = getConfig();
  const useAws = process.argv.includes('--aws');
  const data = useAws ? loadAwsExport() : DEMO_PORTFOLIO;

  await connectMongo(config.mongoUri);
  try {
    const result = await seedDatabase(
      DEFAULT_USER_ID,
      data,
      { holdingsRepo: new HoldingsRepository(), targetsRepo: new TargetsRepository() },
      new MarketDataService({ baseUrl: config.marketDataBaseUrl })
    );
    console.log(`[seed] ${useAws ? 'AWS export' : 'demo portfolio'} loaded into ${config.mongoUri.replace(/\/\/[^@]*@/, '//***@')}`);
    console.table(
      result.holdings.map((h) => ({
        symbol: h.stockSymbol,
        sector: h.sector,
        qty: h.quantity,
        avgBuy: h.avgBuyPrice,
        lastKnownPrice: h.lastKnownPrice ?? '(none)'
      }))
    );
    console.table(result.targets.map((t) => ({ category: t.category, targetPercent: t.targetPercent })));
    if (result.unpriced.length) {
      console.warn(`[seed] could not fetch live prices for: ${result.unpriced.join(', ')}`);
    }
  } finally {
    await disconnectMongo();
  }
}

main().catch((err) => {
  console.error('[seed] failed:', err);
  process.exit(1);
});
