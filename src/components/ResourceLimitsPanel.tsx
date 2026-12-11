import { RotateCcw } from 'lucide-react';
import type { LanguageId, ResourceLimits } from '../../shared/types.ts';
import { DEFAULT_LIMITS } from '../presets.ts';

interface ResourceLimitsPanelProps {
  limits: ResourceLimits;
  cliArgs: string;
  runtimeVersions: Partial<Record<LanguageId, string>>;
  activeLanguage: LanguageId;
  onChangeLimits: (next: ResourceLimits) => void;
  onChangeCliArgs: (next: string) => void;
}

const PRESET_PROFILES: { label: string; limits: ResourceLimits }[] = [
  {
    label: 'Strict',
    limits: {
      cpuSeconds: 2,
      wallSeconds: 5,
      memoryMb: 64,
      fileSizeMb: 1,
      maxOutputKb: 128,
    },
  },
  {
    label: 'Standard',
    limits: DEFAULT_LIMITS,
  },
  {
    label: 'Extended',
    limits: {
      cpuSeconds: 15,
      wallSeconds: 30,
      memoryMb: 512,
      fileSizeMb: 8,
      maxOutputKb: 1024,
    },
  },
];

export function ResourceLimitsPanel({
  limits,
  cliArgs,
  runtimeVersions,
  activeLanguage,
  onChangeLimits,
  onChangeCliArgs,
}: ResourceLimitsPanelProps) {
  const updateField = <K extends keyof ResourceLimits>(key: K, value: number) => {
    onChangeLimits({ ...limits, [key]: value });
  };

  return (
    <div className="h-full overflow-y-auto p-5 bg-white dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100">
      <div className="max-w-xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Sandbox Resource Limits
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Kernel-enforced quotas applied to every execution inside an isolated temporary directory.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              onChangeLimits(DEFAULT_LIMITS);
              onChangeCliArgs('');
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset Defaults
          </button>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
            Quota Profile
          </div>
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            {PRESET_PROFILES.map((p) => {
              const active =
                p.limits.cpuSeconds === limits.cpuSeconds &&
                p.limits.memoryMb === limits.memoryMb &&
                p.limits.wallSeconds === limits.wallSeconds;
              return (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => onChangeLimits(p.limits)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="block space-y-2 p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#111622]">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-200">CPU Time Limit</span>
              <span className="font-mono tabular-nums font-semibold text-blue-600 dark:text-blue-400">
                {limits.cpuSeconds}s
              </span>
            </div>
            <input
              type="range"
              min={1}
              max={30}
              step={1}
              value={limits.cpuSeconds}
              onChange={(e) => updateField('cpuSeconds', Number(e.target.value))}
              className="w-full accent-blue-600 dark:accent-blue-500 cursor-pointer"
            />
            <span className="block text-[11px] text-slate-500 dark:text-slate-400">
              Enforced via RLIMIT_CPU (SIGXCPU)
            </span>
          </label>

          <label className="block space-y-2 p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#111622]">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-200">Wall Timeout</span>
              <span className="font-mono tabular-nums font-semibold text-blue-600 dark:text-blue-400">
                {limits.wallSeconds}s
              </span>
            </div>
            <input
              type="range"
              min={2}
              max={60}
              step={1}
              value={limits.wallSeconds}
              onChange={(e) => updateField('wallSeconds', Number(e.target.value))}
              className="w-full accent-blue-600 dark:accent-blue-500 cursor-pointer"
            />
            <span className="block text-[11px] text-slate-500 dark:text-slate-400">
              Includes interactive stdin wait time
            </span>
          </label>

          <label className="block space-y-2 p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#111622]">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-200">Memory Ceiling</span>
              <span className="font-mono tabular-nums font-semibold text-blue-600 dark:text-blue-400">
                {limits.memoryMb} MB
              </span>
            </div>
            <input
              type="range"
              min={32}
              max={512}
              step={32}
              value={limits.memoryMb}
              onChange={(e) => updateField('memoryMb', Number(e.target.value))}
              className="w-full accent-blue-600 dark:accent-blue-500 cursor-pointer"
            />
            <span className="block text-[11px] text-slate-500 dark:text-slate-400">
              Address space / heap cap per process
            </span>
          </label>

          <label className="block space-y-2 p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#111622]">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-200">Output Stream Cap</span>
              <span className="font-mono tabular-nums font-semibold text-blue-600 dark:text-blue-400">
                {limits.maxOutputKb} KB
              </span>
            </div>
            <input
              type="range"
              min={64}
              max={1024}
              step={64}
              value={limits.maxOutputKb}
              onChange={(e) => updateField('maxOutputKb', Number(e.target.value))}
              className="w-full accent-blue-600 dark:accent-blue-500 cursor-pointer"
            />
            <span className="block text-[11px] text-slate-500 dark:text-slate-400">
              Prevents infinite stdout floods
            </span>
          </label>
        </div>

        <div className="space-y-2">
          <label
            htmlFor="cli-args-input"
            className="block text-xs font-medium text-slate-700 dark:text-slate-300"
          >
            Command-Line Arguments (argv)
          </label>
          <input
            id="cli-args-input"
            type="text"
            value={cliArgs}
            onChange={(e) => onChangeCliArgs(e.target.value)}
            placeholder="e.g. --verbose 42 input.txt"
            className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111622] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          />
        </div>

        <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
          <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
            Sandbox Isolation & Active Toolchain
          </div>
          <div className="text-xs text-slate-600 dark:text-slate-400 space-y-1 font-mono">
            <div>
              Active runtime:{' '}
              <span className="text-slate-900 dark:text-slate-200">
                {runtimeVersions[activeLanguage] ?? 'Checking...'}
              </span>
            </div>
            <div>
              Process isolation: ephemeral directory · stripped environment · RLIMIT_CORE=0 · RLIMIT_NOFILE=64 · RLIMIT_FSIZE={limits.fileSizeMb}MB
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
