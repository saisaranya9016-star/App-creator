import { AlertCircle, AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import type { CodeDiagnostic } from '../../shared/types.ts';

interface DiagnosticsPanelProps {
  diagnostics: CodeDiagnostic[];
  isChecking: boolean;
  onSelect: (line: number, column: number) => void;
}

export function DiagnosticsPanel({
  diagnostics,
  isChecking,
  onSelect,
}: DiagnosticsPanelProps) {
  if (diagnostics.length === 0) {
    return (
      <div className="flex items-center justify-between px-4 py-2.5 text-xs text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-[#0E131E] border-t border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <span>{isChecking ? 'Checking syntax...' : 'No syntax or compiler issues detected.'}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="max-h-40 overflow-y-auto border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0E131E]">
      <div className="divide-y divide-slate-200 dark:divide-slate-800/80">
        {diagnostics.map((d, idx) => {
          const isError = d.severity === 'error';
          const isWarning = d.severity === 'warning';
          return (
            <button
              key={`${d.line}-${d.column}-${idx}`}
              type="button"
              onClick={() => onSelect(d.line, d.column)}
              className="w-full text-left px-4 py-2 flex items-start gap-3 hover:bg-slate-100 dark:hover:bg-slate-800/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              <span className="mt-0.5 shrink-0 flex items-center gap-1.5 text-xs font-medium">
                {isError ? (
                  <>
                    <AlertCircle className="h-3.5 w-3.5 text-red-600 dark:text-red-400" />
                    <span className="text-red-700 dark:text-red-400">Error</span>
                  </>
                ) : isWarning ? (
                  <>
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                    <span className="text-amber-700 dark:text-amber-400">Warning</span>
                  </>
                ) : (
                  <>
                    <Info className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                    <span className="text-sky-700 dark:text-sky-400">Note</span>
                  </>
                )}
              </span>

              <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 shrink-0 mt-0.5">
                Ln {d.line}, Col {d.column}
              </span>

              <span className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed flex-1">
                {d.message}
                {d.code ? (
                  <span className="ml-2 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    {d.code}
                  </span>
                ) : null}
              </span>

              <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500 shrink-0 mt-0.5">
                {d.source}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
