import React, { useState, useEffect } from 'react';
import { Target, Plus, Trash2, Save, Loader2, AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react';
import { TargetAllocation, TargetDriftItem } from '../types';
import { KNOWN_SECTORS } from '../constants/sectors';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

interface TargetAllocationFormProps {
  targets: TargetAllocation[];
  targetDrift: TargetDriftItem[];
  onSaveTargets: (targets: Array<{ category: string; targetPercent: number }>) => Promise<{ saved: boolean; refreshed: boolean } | void>;
  isSubmitting: boolean;
  onRefreshAnalysis?: () => void;
}

export const TargetAllocationForm: React.FC<TargetAllocationFormProps> = ({
  targets,
  targetDrift,
  onSaveTargets,
  isSubmitting,
  onRefreshAnalysis,
}) => {
  const [rows, setRows] = useState<Array<{ category: string; targetPercent: string }>>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [warningMsg, setWarningMsg] = useState<string | null>(null);

  useEffect(() => {
    if (targets && targets.length > 0) {
      setRows(targets.map((t) => ({ category: t.category, targetPercent: t.targetPercent.toString() })));
    } else {
      // Default initial presets if empty
      setRows([
        { category: 'IT', targetPercent: '30' },
        { category: 'Banking', targetPercent: '40' },
        { category: 'Energy', targetPercent: '30' },
      ]);
    }
  }, [targets]);

  const handleRowChange = (index: number, field: 'category' | 'targetPercent', value: string) => {
    // Immutable update: copy the row instead of mutating the object React already holds.
    setRows((prev) => prev.map((r, i) => (i === index ? { ...r, [field]: value } : r)));
  };

  const handleAddRow = () => {
    setRows([...rows, { category: '', targetPercent: '0' }]);
  };

  const handleRemoveRow = (index: number) => {
    setRows(rows.filter((_, i) => i !== index));
  };

  // Rounded so 33.33 + 33.33 + 33.34 is exactly 100, not 99.99999999999999.
  const totalPercent = round2(rows.reduce((sum, r) => sum + (parseFloat(r.targetPercent) || 0), 0));
  const isOverAllocated = totalPercent > 100;

  const normalizedCategories = rows.map((r) => r.category.trim().toLowerCase()).filter(Boolean);
  const duplicateCategories = new Set(normalizedCategories.filter((c, i) => normalizedCategories.indexOf(c) !== i));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setWarningMsg(null);

    if (rows.length === 0) {
      setErrorMsg('Please add at least one target allocation category.');
      return;
    }

    const payload: Array<{ category: string; targetPercent: number }> = [];
    for (const r of rows) {
      const cleanCat = r.category.trim();
      const val = parseFloat(r.targetPercent);

      if (!cleanCat) {
        setErrorMsg('Category name cannot be empty.');
        return;
      }
      if (isNaN(val) || val < 0 || val > 100) {
        setErrorMsg(`Target percentage for "${cleanCat}" must be between 0% and 100%.`);
        return;
      }
      payload.push({ category: cleanCat, targetPercent: val });
    }

    if (duplicateCategories.size > 0) {
      setErrorMsg('Each sector can only appear once.');
      return;
    }
    if (isOverAllocated) {
      setErrorMsg(`Targets add up to ${totalPercent}%. Reduce them to 100% or less.`);
      return;
    }

    try {
      const result = await onSaveTargets(payload);
      if (result && result.refreshed === false) {
        setWarningMsg('Target allocations saved, but portfolio analysis could not be refreshed.');
      } else {
        setSuccessMsg('Target allocations updated successfully!');
        setTimeout(() => setSuccessMsg(null), 4000);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update target allocation.');
    }
  };

  // Map drift items for quick lookup
  const driftMap = new Map<string, TargetDriftItem>();
  targetDrift.forEach((d) => driftMap.set(d.category.toLowerCase(), d));

  return (
    <div className="bg-slate-900 border border-slate-800/80 rounded-xl p-5 shadow-sm space-y-4">
      <div className="flex items-center justify-between border-b border-slate-800/60 pb-3">
        <div className="flex items-center space-x-2.5 min-w-0">
          <div className="p-2 rounded-lg bg-blue-950/80 text-blue-400 border border-blue-800/60 shrink-0">
            <Target className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-100 truncate">Target Allocation & Drift</h2>
            <p className="text-xs text-slate-400 truncate">Set desired sector targets and monitor drift</p>
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="p-3 rounded-lg bg-rose-950/90 border border-rose-800/80 text-rose-300 text-xs flex items-center gap-2 animate-fadeIn">
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {warningMsg && (
        <div className="p-3 rounded-lg bg-amber-950/90 border border-amber-800/80 text-amber-200 text-xs flex items-center justify-between gap-2 animate-fadeIn">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            <span className="min-w-0 break-words">{warningMsg}</span>
          </div>
          {onRefreshAnalysis && (
            <button
              type="button"
              onClick={onRefreshAnalysis}
              className="inline-flex items-center gap-1 px-2.5 py-1 bg-amber-900 hover:bg-amber-800 text-amber-100 text-[11px] font-semibold rounded-md transition-colors shrink-0"
            >
              <RefreshCw className="w-3 h-3" />
              Retry
            </button>
          )}
        </div>
      )}

      {successMsg && (
        <div className="p-3 rounded-lg bg-emerald-950/90 border border-emerald-800/80 text-emerald-300 text-xs flex items-center gap-2 animate-fadeIn">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-3">
        <div className="space-y-2.5">
          {rows.map((row, index) => {
            const driftData = driftMap.get(row.category.trim().toLowerCase());
            const actualPct = driftData ? driftData.actualPercent : 0;
            const driftPct = driftData ? driftData.driftPercent : 0;

            const isDuplicate = duplicateCategories.has(row.category.trim().toLowerCase());

            // Two-line layout: the form lives in a narrow side column, so the sector name
            // gets the full first line instead of sharing it with the drift stats (audit #11).
            return (
              <div key={index} className="bg-slate-950/70 p-3 rounded-lg border border-slate-800/60 space-y-2">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    list="known-sectors"
                    placeholder="Sector, e.g. IT or Banking"
                    aria-label={`Sector ${index + 1}`}
                    value={row.category}
                    onChange={(e) => handleRowChange(index, 'category', e.target.value)}
                    disabled={isSubmitting}
                    className={`min-w-0 flex-1 px-3 py-2 bg-slate-900 border rounded-lg text-xs text-white placeholder-slate-500 focus:outline-none font-semibold min-h-[38px] ${
                      isDuplicate ? 'border-rose-600 focus:border-rose-500' : 'border-slate-800/80 focus:border-blue-500'
                    }`}
                    required
                  />
                  <div className="relative w-24 shrink-0">
                    <input
                      type="number"
                      step="any"
                      min="0"
                      max="100"
                      aria-label={`Target percent for sector ${index + 1}`}
                      value={row.targetPercent}
                      onChange={(e) => handleRowChange(index, 'targetPercent', e.target.value)}
                      disabled={isSubmitting}
                      className="w-full px-3 py-2 pr-7 bg-slate-900 border border-slate-800/80 rounded-lg text-xs font-mono text-white text-right focus:outline-none focus:border-blue-500 min-h-[38px]"
                      required
                    />
                    <span className="absolute right-2.5 top-2.5 text-xs text-slate-500 font-mono">%</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemoveRow(index)}
                    disabled={isSubmitting || rows.length <= 1}
                    className="p-2 text-slate-400 hover:text-rose-400 disabled:opacity-30 rounded-lg hover:bg-slate-900 transition-colors min-h-[38px] min-w-[38px] flex items-center justify-center shrink-0"
                    title="Remove target"
                    aria-label={`Remove sector ${index + 1}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex items-center justify-between text-[11px] font-mono px-1">
                  {isDuplicate ? (
                    <span className="text-rose-400 font-sans">Duplicate sector</span>
                  ) : driftData ? (
                    <>
                      <span className="text-slate-400">Actual {actualPct.toFixed(1)}%</span>
                      <span
                        className={`font-semibold ${driftPct > 0 ? 'text-amber-400' : driftPct < 0 ? 'text-blue-400' : 'text-emerald-400'}`}
                        title="Drift = actual % − target %"
                      >
                        Drift {driftPct > 0 ? `+${driftPct.toFixed(1)}` : driftPct.toFixed(1)} pts
                      </span>
                    </>
                  ) : (
                    <span className="text-slate-500 italic font-sans">Save to see drift</span>
                  )}
                </div>
              </div>
            );
          })}
          <datalist id="known-sectors">
            {KNOWN_SECTORS.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </div>

        {/* Total Sum Bar & Validation */}
        <div className="flex flex-wrap items-center justify-between bg-slate-950/60 p-3 rounded-lg border border-slate-800/60 text-xs gap-2">
          <button
            type="button"
            onClick={handleAddRow}
            disabled={isSubmitting}
            className="inline-flex items-center gap-1.5 text-xs text-emerald-400 hover:text-emerald-300 font-semibold focus:outline-none min-h-[32px]"
          >
            <Plus className="w-3.5 h-3.5" />
            <span className="whitespace-nowrap">Add sector</span>
          </button>

          <div className="flex items-center justify-end gap-2 font-mono whitespace-nowrap">
            <span className="text-slate-400">Total:</span>
            <span
              className={`font-bold ${
                isOverAllocated ? 'text-rose-400' : totalPercent === 100 ? 'text-emerald-400' : 'text-amber-400'
              }`}
            >
              {totalPercent}%
            </span>
            {isOverAllocated ? (
              <span className="text-[10px] text-rose-300 bg-rose-950/80 px-1.5 py-0.5 rounded border border-rose-800/80">
                Over 100%
              </span>
            ) : (
              totalPercent < 100 && (
                <span
                  className="text-[10px] text-amber-400 bg-amber-950/80 px-1.5 py-0.5 rounded border border-amber-800/80"
                  title="The rest is treated as unallocated"
                >
                  {round2(100 - totalPercent)}% unallocated
                </span>
              )
            )}
          </div>
        </div>

        {isOverAllocated && (
          <p className="text-[11px] text-rose-300" role="alert">
            Targets can add up to at most 100%. Lower one or more sectors to save.
          </p>
        )}

        <button
          type="submit"
          disabled={isSubmitting || isOverAllocated || duplicateCategories.size > 0}
          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white font-semibold text-xs rounded-lg transition-all shadow-md shadow-blue-950/60 disabled:opacity-50 min-h-[40px]"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin text-white" />
              <span>Updating Targets...</span>
            </>
          ) : (
            <>
              <Save className="w-4 h-4" />
              <span>Save Target Allocations</span>
            </>
          )}
        </button>
      </form>
    </div>
  );
};

