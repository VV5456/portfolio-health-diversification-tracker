/** One colour per sector, shared by the dashboard and the chat's scenario card. */
const SECTOR_COLORS: Record<string, string> = {
  IT: 'bg-emerald-500',
  Banking: 'bg-blue-500',
  'Financial Services': 'bg-sky-500',
  Insurance: 'bg-sky-700',
  Energy: 'bg-amber-500',
  FMCG: 'bg-orange-400',
  Automobile: 'bg-purple-500',
  Pharmaceuticals: 'bg-rose-500',
  Healthcare: 'bg-pink-500',
  Metals: 'bg-cyan-500',
  Infrastructure: 'bg-orange-700',
  Cement: 'bg-stone-400',
  'Consumer Durables': 'bg-indigo-500',
  'Consumer Services': 'bg-violet-500',
  Chemicals: 'bg-lime-500',
  Telecom: 'bg-fuchsia-500',
  Retail: 'bg-yellow-500',
  Defence: 'bg-green-700',
  Aviation: 'bg-blue-300',
  Other: 'bg-slate-500',
  Unassigned: 'bg-slate-500'
};

const FALLBACK = ['bg-emerald-500', 'bg-blue-500', 'bg-amber-500', 'bg-purple-500', 'bg-rose-500', 'bg-teal-500'];

export const getSectorColor = (sector: string, index = 0): string => SECTOR_COLORS[sector] ?? FALLBACK[index % FALLBACK.length];
