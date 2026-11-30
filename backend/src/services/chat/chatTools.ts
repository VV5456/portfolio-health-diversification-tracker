import { getSectorForSymbol, MAPPED_SYMBOLS } from '../../config/sectorLookup.js';
import { ToolCall, ToolDefinition } from '../llm/llmProvider.js';
import { buildScenario, MAX_SCENARIO_POSITIONS, ScenarioDeps, ScenarioInputError, ScenarioResult } from './scenario.js';

/**
 * The functions the chatbot may ask us to run. The model only REQUESTS a call;
 * our code validates the arguments and executes it. Both tools are read-only.
 */
export const CHAT_TOOLS: ToolDefinition[] = [
  {
    name: 'analyze_portfolio_scenario',
    description: 'Value, sectors, concentration, drift and leftover cash of a hypothetical portfolio at live NSE prices. Read-only.',
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['new', 'add_to_current'], description: 'add_to_current = on top of saved portfolio' },
        positions: {
          type: 'array',
          maxItems: MAX_SCENARIO_POSITIONS,
          description: 'Each: symbol plus EITHER shares OR amountInr',
          items: {
            type: 'object',
            properties: {
              symbol: { type: 'string', description: 'NSE ticker' },
              shares: { type: 'number' },
              amountInr: { type: 'number' }
            },
            required: ['symbol']
          }
        },
        targets: {
          type: 'array',
          description: 'Optional sector targets (sum ≤100); default = saved targets',
          items: {
            type: 'object',
            properties: { category: { type: 'string' }, targetPercent: { type: 'number' } },
            required: ['category', 'targetPercent']
          }
        }
      },
      required: ['mode', 'positions']
    }
  },
  {
    name: 'lookup_stock',
    description: 'Whether an NSE symbol exists, its sector and current price.',
    parameters: {
      type: 'object',
      properties: { symbol: { type: 'string' } },
      required: ['symbol']
    }
  }
];

export interface ToolExecution {
  /** JSON string sent back to the model as the tool result. */
  content: string;
  /** Set when a scenario was computed, so the UI can render it. */
  scenario?: ScenarioResult;
  ok: boolean;
}

/** What the model sees from a scenario: compact, no internal fields. */
export function compactScenario(s: ScenarioResult) {
  return {
    mode: s.mode,
    newPositions: s.positions.map((p) => ({ symbol: p.symbol, sector: p.sector, shares: p.shares, price: p.price, cost: p.cost })),
    newInvestment: s.newInvestment,
    leftoverCash: s.leftoverCash,
    unknownSymbols: s.unknownSymbols,
    unavailableSymbols: s.unavailableSymbols,
    notes: s.notes,
    targetsSource: s.targetsSource,
    resultingPortfolio: {
      totalValue: s.analysis.totalValue,
      totalInvested: s.analysis.totalInvested,
      gainLossPercent: s.analysis.gainLossPercent,
      holdings: s.analysis.holdings.map((h) => ({
        symbol: h.stockSymbol,
        sector: h.sector,
        shares: h.quantity,
        value: h.currentValue,
        weight: h.weightPercent
      })),
      sectors: s.analysis.sectorBreakdown,
      concentration: {
        top1: s.analysis.concentration.top1Percent,
        top1Symbol: s.analysis.concentration.top1Symbol,
        top3: s.analysis.concentration.top3Percent,
        flag: s.analysis.concentration.flag
      },
      drift: s.analysis.targetDrift.map((d) => ({ sector: d.category, target: d.targetPercent, actual: d.actualPercent, drift: d.driftPercent }))
    }
  };
}

const fail = (error: string): ToolExecution => ({ content: JSON.stringify({ error }), ok: false });

export async function executeChatTool(call: ToolCall, deps: ScenarioDeps): Promise<ToolExecution> {
  let args: any;
  try {
    args = call.arguments ? JSON.parse(call.arguments) : {};
  } catch {
    return fail('Arguments were not valid JSON.');
  }

  try {
    switch (call.name) {
      case 'analyze_portfolio_scenario': {
        const scenario = await buildScenario(
          { mode: args?.mode, positions: args?.positions, targets: args?.targets },
          deps
        );
        return { content: JSON.stringify(compactScenario(scenario)), scenario, ok: true };
      }
      case 'lookup_stock': {
        const symbol = String(args?.symbol ?? '').trim().toUpperCase().replace(/\.(NS|BO)$/, '');
        if (!/^[A-Z0-9&.-]{1,20}$/.test(symbol)) return fail(`"${args?.symbol}" is not a valid NSE symbol.`);
        const l = await deps.marketData.lookupSymbol(symbol);
        const sector = getSectorForSymbol(symbol);
        const base = { symbol, sector, sectorMapped: MAPPED_SYMBOLS.includes(symbol) };
        if (l.status === 'found') return { content: JSON.stringify({ ...base, exists: true, price: l.price }), ok: true };
        if (l.status === 'not_found') return { content: JSON.stringify({ symbol, exists: false }), ok: true };
        return fail(`Could not fetch a price for ${symbol} right now (market data unavailable).`);
      }
      default:
        return fail(`Unknown tool "${call.name}".`);
    }
  } catch (err) {
    if (err instanceof ScenarioInputError) return fail(err.message);
    console.error(`[chat] tool ${call.name} failed:`, err);
    return fail('The tool failed unexpectedly.');
  }
}
