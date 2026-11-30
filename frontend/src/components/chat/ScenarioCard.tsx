import React from 'react';
import { FlaskConical, AlertTriangle } from 'lucide-react';
import { ScenarioResult } from '../../types';
import { formatCurrency } from '../../utils/formatters';
import { getSectorColor } from '../../utils/sectorColors';

const FLAG_STYLES: Record<string, string> = {
  high: 'bg-rose-950/80 text-rose-300 border-rose-800/80',
  moderate: 'bg-amber-950/80 text-amber-300 border-amber-800/80',
  low: 'bg-emerald-950/80 text-emerald-300 border-emerald-800/80',
};

/**
 * The "total image" of a hypothetical portfolio, shown under the assistant's answer.
 * Every number comes from the backend analysis engine, not from the model's text.
 */
export const ScenarioCard: React.FC<{ scenario: ScenarioResult }> = ({ scenario }) => {
  const { analysis } = scenario;
  const sectors = Object.entries(analysis.sectorBreakdown).sort((a, b) => b[1] - a[1]);
  const drift = [...analysis.targetDrift].sort((a, b) => Math.abs(b.driftPercent) - Math.abs(a.driftPercent)).slice(0, 4);
  const flag = analysis.concentration.flag;
  const missing = [...scenario.unknownSymbols, ...scenario.unavailableSymbols];

  return (
    <div className="mt-2 rounded-xl border border-indigo-800/60 bg-slate-950/80 p-3 space-y-3 text-xs" aria-label="What-if portfolio">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-semibold text-indigo-300">
          <FlaskConical className="w-3.5 h-3.5" />
          {scenario.mode === 'add_to_current' ? 'What-if: added to your portfolio' : 'What-if: new portfolio'}
        </span>
        <span className="text-[10px] text-slate-500">Not saved</span>
      </div>

      <div className="grid grid-cols-3 gap-2 font-mono">
        <div>
          <div className="text-[10px] uppercase text-slate-500 font-sans">Value</div>
          <div className="text-white font-semibold">{formatCurrency(analysis.totalValue)}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase text-slate-500 font-sans">New money</div>
          <div className="text-slate-200">{formatCurrency(scenario.newInvestment)}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase text-slate-500 font-sans">Leftover</div>
          <div className="text-slate-200">{formatCurrency(scenario.leftoverCash)}</div>
        </div>
      </div>

      {sectors.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-800">
            {sectors.map(([sector, pct], i) => (
              <div key={sector} className={getSectorColor(sector, i)} style={{ width: `${pct}%` }} title={`${sector}: ${pct}%`} />
            ))}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {sectors.map(([sector, pct], i) => (
              <span key={sector} className="inline-flex items-center gap-1 text-slate-300">
                <span className={`h-2 w-2 rounded-full ${getSectorColor(sector, i)}`} />
                {sector} <span className="font-mono text-slate-400">{pct.toFixed(1)}%</span>
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="flex items-center justify-between">
        <span className="text-slate-400">Concentration</span>
        <span className="flex items-center gap-2 font-mono">
          <span className="text-slate-300">top-3 {analysis.concentration.top3Percent.toFixed(1)}%</span>
          <span className={`rounded border px-1.5 py-0.5 font-sans text-[10px] font-semibold uppercase ${FLAG_STYLES[flag]}`}>{flag}</span>
        </span>
      </div>

      {scenario.positions.length > 0 && (
        <div className="space-y-1 border-t border-slate-800/80 pt-2 font-mono">
          {scenario.positions.map((p) => (
            <div key={p.symbol} className="flex justify-between gap-2 text-slate-300">
              <span>
                <span className="text-emerald-300">{p.symbol}</span> × {p.shares}
              </span>
              <span className="text-slate-400">{formatCurrency(p.cost)}</span>
            </div>
          ))}
        </div>
      )}

      {drift.length > 0 && (
        <div className="border-t border-slate-800/80 pt-2">
          <div className="mb-1 text-[10px] uppercase text-slate-500">
            Drift vs {scenario.targetsSource === 'scenario' ? 'these' : 'your saved'} targets
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 font-mono">
            {drift.map((d) => (
              <div key={d.category} className="flex justify-between">
                <span className="truncate font-sans text-slate-400">{d.category}</span>
                <span className={d.driftPercent > 0 ? 'text-amber-400' : d.driftPercent < 0 ? 'text-blue-400' : 'text-emerald-400'}>
                  {d.driftPercent > 0 ? '+' : ''}
                  {d.driftPercent.toFixed(1)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {(missing.length > 0 || scenario.notes.length > 0) && (
        <div className="flex items-start gap-1.5 border-t border-slate-800/80 pt-2 text-amber-300/90">
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
          <span>{scenario.notes.join(' ')}</span>
        </div>
      )}
    </div>
  );
};
