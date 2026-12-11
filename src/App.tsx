import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  CornerDownLeft,
  Eraser,
  Moon,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Square,
  Sun,
  Terminal as TerminalIcon,
} from 'lucide-react';
import type {
  CheckResponse,
  CodeDiagnostic,
  CompilerStandard,
  LanguageId,
  OptimizationLevel,
  ResourceLimits,
  RunStats,
  WsClientMessage,
  WsServerMessage,
} from '../shared/types.ts';
import { CodeEditor, type CodeEditorHandle } from './components/CodeEditor.tsx';
import { DiagnosticsPanel } from './components/DiagnosticsPanel.tsx';
import { ResourceLimitsPanel } from './components/ResourceLimitsPanel.tsx';
import { TerminalPane, type TerminalPaneHandle } from './components/TerminalPane.tsx';
import { DEFAULT_LIMITS, LANGUAGES, PRESETS } from './presets.ts';

const STORAGE_THEME_KEY = 'cbench.theme';
const STORAGE_CODE_KEY = 'cbench.code.v1';
const STORAGE_LIMITS_KEY = 'cbench.limits.v1';

function getInitialCodeMap(): Record<LanguageId, string> {
  const defaults: Record<LanguageId, string> = {
    c: PRESETS.find((p) => p.id === 'c-interactive-io')?.code ?? '',
    cpp: PRESETS.find((p) => p.id === 'cpp-starter')?.code ?? '',
    python: PRESETS.find((p) => p.id === 'python-starter')?.code ?? '',
    javascript: PRESETS.find((p) => p.id === 'js-starter')?.code ?? '',
    typescript: PRESETS.find((p) => p.id === 'ts-starter')?.code ?? '',
    bash: PRESETS.find((p) => p.id === 'bash-starter')?.code ?? '',
  };
  try {
    const raw = localStorage.getItem(STORAGE_CODE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<LanguageId, string>>;
      return { ...defaults, ...parsed };
    }
  } catch {
    // Ignore invalid stored JSON
  }
  return defaults;
}

function getInitialLimits(): ResourceLimits {
  try {
    const raw = localStorage.getItem(STORAGE_LIMITS_KEY);
    if (raw) {
      return { ...DEFAULT_LIMITS, ...(JSON.parse(raw) as Partial<ResourceLimits>) };
    }
  } catch {
    // Ignore invalid stored JSON
  }
  return DEFAULT_LIMITS;
}

function formatMemoryKb(kb: number): string {
  if (kb <= 0) return '0 KB';
  if (kb >= 1024) return `${(kb / 1024).toFixed(1)} MB`;
  return `${kb} KB`;
}

function parseCliArgs(input: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) args.push(current);
  return args;
}

export default function App() {
  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      const stored = localStorage.getItem(STORAGE_THEME_KEY);
      if (stored === 'light') return false;
      if (stored === 'dark') return true;
    } catch {
      // Ignore storage errors
    }
    return true;
  });

  const [language, setLanguage] = useState<LanguageId>('c');
  const [standard, setStandard] = useState<CompilerStandard>('c11');
  const [optimization, setOptimization] = useState<OptimizationLevel>('-O0');
  const [codeByLang, setCodeByLang] = useState<Record<LanguageId, string>>(getInitialCodeMap);
  const [limits, setLimits] = useState<ResourceLimits>(getInitialLimits);
  const [cliArgs, setCliArgs] = useState<string>('');
  const [selectedPresetId, setSelectedPresetId] = useState<string>('c-interactive-io');

  const [diagnostics, setDiagnostics] = useState<CodeDiagnostic[]>([]);
  const [isCheckingSyntax, setIsCheckingSyntax] = useState<boolean>(false);
  const [phase, setPhase] = useState<'idle' | 'compiling' | 'running'>('idle');
  const [lastStats, setLastStats] = useState<RunStats | null>(null);
  const [rightTab, setRightTab] = useState<'terminal' | 'limits'>('terminal');
  const [stdinLine, setStdinLine] = useState<string>('');
  const [runtimeVersions, setRuntimeVersions] = useState<Partial<Record<LanguageId, string>>>({});

  // Split pane width percentage on desktop
  const [splitPct, setSplitPct] = useState<number>(52);
  const draggingRef = useRef<boolean>(false);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);

  const editorRef = useRef<CodeEditorHandle | null>(null);
  const terminalRef = useRef<TerminalPaneHandle | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const termDimsRef = useRef<{ cols: number; rows: number }>({ cols: 80, rows: 24 });

  const activeCode = codeByLang[language];
  const activeLangMeta = useMemo(
    () => LANGUAGES.find((l) => l.id === language) ?? LANGUAGES[0],
    [language],
  );

  const errorCount = useMemo(
    () => diagnostics.filter((d) => d.severity === 'error').length,
    [diagnostics],
  );
  const warningCount = useMemo(
    () => diagnostics.filter((d) => d.severity === 'warning').length,
    [diagnostics],
  );

  // Sync dark class on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    try {
      localStorage.setItem(STORAGE_THEME_KEY, isDark ? 'dark' : 'light');
    } catch {
      // Ignore
    }
  }, [isDark]);

  // Persist code and limits
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_CODE_KEY, JSON.stringify(codeByLang));
    } catch {
      // Ignore
    }
  }, [codeByLang]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_LIMITS_KEY, JSON.stringify(limits));
    } catch {
      // Ignore
    }
  }, [limits]);

  // Fetch real installed compiler & runtime versions
  useEffect(() => {
    fetch('/api/health')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { versions?: Record<LanguageId, string> } | null) => {
        if (data?.versions) {
          setRuntimeVersions(data.versions);
        }
      })
      .catch(() => {
        // Ignore transient startup failure
      });
  }, []);

  const sendWs = useCallback((msg: WsClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }, []);

  // WebSocket lifecycle with auto-reconnect
  useEffect(() => {
    let unmounted = false;

    const connect = () => {
      if (unmounted) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data as string) as WsServerMessage;
          if (msg.type === 'status') {
            setPhase(msg.phase);
          } else if (msg.type === 'diagnostics') {
            setDiagnostics(msg.diagnostics);
          } else if (msg.type === 'output') {
            terminalRef.current?.write(msg.data);
          } else if (msg.type === 'exit') {
            setLastStats(msg.stats);
            setPhase('idle');
            const s = msg.stats;
            let exitSummary = `\r\n\x1b[90m── `;
            if (s.timedOut) {
              exitSummary += `\x1b[33mTerminated: wall timeout exceeded (${s.wallTimeMs} ms)\x1b[90m`;
            } else if (s.outputLimitExceeded) {
              exitSummary += `\x1b[33mTerminated: output cap exceeded\x1b[90m`;
            } else if (s.signal) {
              exitSummary += `\x1b[31mTerminated by signal ${s.signal}\x1b[90m`;
            } else if (s.exitCode === 0) {
              exitSummary += `\x1b[32mExited with code 0\x1b[90m`;
            } else {
              exitSummary += `\x1b[31mExited with code ${s.exitCode ?? '?'}\x1b[90m`;
            }
            exitSummary += ` (wall ${s.wallTimeMs} ms, cpu ${s.cpuTimeMs} ms, rss ${formatMemoryKb(s.peakMemoryKb)}) ──\x1b[0m\r\n`;
            terminalRef.current?.write(exitSummary);
          } else if (msg.type === 'error') {
            setPhase('idle');
            terminalRef.current?.writeln(`\r\n\x1b[1;31mSandbox error:\x1b[0m ${msg.message}`);
          }
        } catch {
          // Ignore malformed WS frame
        }
      };

      ws.onclose = () => {
        if (!unmounted) {
          setPhase('idle');
          reconnectTimerRef.current = window.setTimeout(connect, 1200);
        }
      };
    };

    connect();

    return () => {
      unmounted = true;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, []);

  // Debounced live syntax check
  const runSyntaxCheck = useCallback(
    async (
      targetLang: LanguageId,
      targetCode: string,
      targetStd: CompilerStandard,
      targetOpt: OptimizationLevel,
      signal?: AbortSignal,
    ) => {
      setIsCheckingSyntax(true);
      try {
        const res = await fetch('/api/check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            language: targetLang,
            code: targetCode,
            standard: targetStd,
            optimization: targetOpt,
          }),
          signal,
        });
        if (!res.ok) return;
        const data = (await res.json()) as CheckResponse;
        setDiagnostics(data.diagnostics);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
      } finally {
        setIsCheckingSyntax(false);
      }
    },
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void runSyntaxCheck(language, activeCode, standard, optimization, controller.signal);
    }, 450);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [language, activeCode, standard, optimization, runSyntaxCheck]);

  const handleLanguageChange = (nextLang: LanguageId) => {
    setLanguage(nextLang);
    const meta = LANGUAGES.find((l) => l.id === nextLang);
    setStandard(meta?.defaultStandard ?? 'default');
    setDiagnostics([]);
    const matchingPreset = PRESETS.find((p) => p.language === nextLang);
    if (matchingPreset) {
      setSelectedPresetId(matchingPreset.id);
    }
  };

  const handlePresetSelect = (presetId: string) => {
    const preset = PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setSelectedPresetId(preset.id);
    setLanguage(preset.language);
    if (preset.standard) setStandard(preset.standard);
    if (preset.optimization) setOptimization(preset.optimization);
    setCodeByLang((prev) => ({ ...prev, [preset.language]: preset.code }));
    setDiagnostics([]);
  };

  const handleRun = useCallback(() => {
    setRightTab('terminal');
    setLastStats(null);
    terminalRef.current?.clear();
    const flagSummary =
      language === 'c' || language === 'cpp' ? ` (${standard} ${optimization})` : '';
    terminalRef.current?.writeln(
      `\x1b[90m── Running ${activeLangMeta.filename}${flagSummary} ──\x1b[0m`,
    );

    const sent = sendWs({
      type: 'run',
      payload: {
        language,
        code: activeCode,
        standard,
        optimization,
        args: parseCliArgs(cliArgs),
        limits,
        cols: termDimsRef.current.cols,
        rows: termDimsRef.current.rows,
      },
    });

    if (!sent) {
      terminalRef.current?.writeln(
        '\x1b[31mWebSocket not connected. Retrying connection shortly...\x1b[0m',
      );
      return;
    }

    setTimeout(() => {
      terminalRef.current?.focus();
    }, 40);
  }, [activeCode, activeLangMeta.filename, cliArgs, language, limits, optimization, sendWs, standard]);

  const handleStop = useCallback(() => {
    sendWs({ type: 'stop' });
    setPhase('idle');
    terminalRef.current?.writeln('\r\n\x1b[33m── Execution stopped by user ──\x1b[0m');
  }, [sendWs]);

  const handleSendStdinLine = (e: React.FormEvent) => {
    e.preventDefault();
    if (phase !== 'running') return;
    sendWs({ type: 'stdin', data: stdinLine + '\n' });
    setStdinLine('');
  };

  const handleResetSnippet = () => {
    const fallback = PRESETS.find((p) => p.id === selectedPresetId && p.language === language)
      ?? PRESETS.find((p) => p.language === language);
    if (fallback) {
      setCodeByLang((prev) => ({ ...prev, [language]: fallback.code }));
    }
  };

  // Drag-to-resize split panes on desktop
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRef.current || !splitContainerRef.current) return;
      const rect = splitContainerRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      setSplitPct(Math.max(28, Math.min(72, pct)));
    };
    const onUp = () => {
      draggingRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const isBusy = phase === 'compiling' || phase === 'running';

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-slate-50 text-slate-900 dark:bg-[#0B0F17] dark:text-slate-100">
      {/* Top Bar */}
      <header className="h-14 shrink-0 px-4 lg:px-5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111622] flex items-center justify-between gap-4">
        {/* Zone 1: Brand wordmark */}
        <div className="flex items-center gap-2.5 shrink-0">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0"
            aria-hidden="true"
          >
            <rect
              x="2.5"
              y="3.5"
              width="19"
              height="17"
              rx="3"
              stroke="currentColor"
              strokeWidth="1.75"
            />
            <path
              d="M7 9.5L10.5 12L7 14.5M12.5 14.5H16.5"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span className="text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0">
            CBench
          </span>
        </div>

        {/* Zone 2: Language, compiler options, and preset snippets */}
        <div className="flex items-center gap-2 overflow-x-auto py-1">
          <label className="sr-only" htmlFor="language-select">
            Programming language
          </label>
          <select
            id="language-select"
            value={language}
            onChange={(e) => handleLanguageChange(e.target.value as LanguageId)}
            className="h-8 px-2.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 whitespace-nowrap shrink-0"
          >
            {LANGUAGES.map((lang) => (
              <option key={lang.id} value={lang.id}>
                {lang.label}
              </option>
            ))}
          </select>

          {activeLangMeta.standards && (
            <>
              <label className="sr-only" htmlFor="standard-select">
                Language standard
              </label>
              <select
                id="standard-select"
                value={standard}
                onChange={(e) => setStandard(e.target.value as CompilerStandard)}
                className="h-8 px-2.5 text-xs font-mono rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-800 dark:text-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 whitespace-nowrap shrink-0"
              >
                {activeLangMeta.standards.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </select>

              <label className="sr-only" htmlFor="opt-select">
                Optimization level
              </label>
              <select
                id="opt-select"
                value={optimization}
                onChange={(e) => setOptimization(e.target.value as OptimizationLevel)}
                className="h-8 px-2 text-xs font-mono rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-800 dark:text-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 whitespace-nowrap shrink-0"
              >
                <option value="-O0">-O0</option>
                <option value="-O1">-O1</option>
                <option value="-O2">-O2</option>
              </select>
            </>
          )}

          <label className="sr-only" htmlFor="preset-select">
            Code examples
          </label>
          <select
            id="preset-select"
            value={selectedPresetId}
            onChange={(e) => handlePresetSelect(e.target.value)}
            className="hidden sm:block h-8 max-w-[230px] px-2.5 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-700 dark:text-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 truncate shrink-0"
          >
            {PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.label}
              </option>
            ))}
          </select>
        </div>

        {/* Zone 3: Theme toggle & Run/Stop CTA */}
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setIsDark((d) => !d)}
            aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            className="h-8 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            <span className="hidden md:inline">{isDark ? 'Light' : 'Dark'}</span>
          </button>

          {isBusy ? (
            <button
              type="button"
              onClick={handleStop}
              className="h-8 px-4 inline-flex items-center gap-1.5 text-xs font-semibold rounded-md bg-red-600 hover:bg-red-700 text-white transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              Stop
            </button>
          ) : (
            <button
              type="button"
              onClick={handleRun}
              className="h-8 px-4 inline-flex items-center gap-1.5 text-xs font-semibold rounded-md bg-blue-600 hover:bg-blue-700 text-white transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              Run
            </button>
          )}
        </div>
      </header>

      {/* Main Split Workspace */}
      <main
        ref={splitContainerRef}
        className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden"
      >
        {/* Left Pane: Code Editor & Live Diagnostics */}
        <section
          style={{ ['--split-width' as string]: `${splitPct}%` }}
          className="flex flex-col min-h-0 h-1/2 lg:h-full lg:w-[var(--split-width)] border-b lg:border-b-0 border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111622]"
        >
          {/* Editor Sub-header */}
          <div className="h-10 shrink-0 px-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0E131E] flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <span className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
                {activeLangMeta.filename}
              </span>
              <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                ·
              </span>
              <div className="flex items-center gap-2 text-xs whitespace-nowrap truncate">
                {errorCount > 0 ? (
                  <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 font-medium tabular-nums">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    {errorCount} {errorCount === 1 ? 'error' : 'errors'}
                  </span>
                ) : null}
                {warningCount > 0 ? (
                  <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-medium tabular-nums">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    {warningCount} {warningCount === 1 ? 'warning' : 'warnings'}
                  </span>
                ) : null}
                {errorCount === 0 && warningCount === 0 ? (
                  <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    {isCheckingSyntax ? 'Checking...' : 'Syntax OK'}
                  </span>
                ) : null}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void runSyntaxCheck(language, activeCode, standard, optimization)}
                className="px-2.5 py-1 text-xs font-medium rounded text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                Check Syntax
              </button>
              <button
                type="button"
                onClick={handleResetSnippet}
                title="Reset snippet to template"
                className="p-1.5 rounded text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors shrink-0"
                aria-label="Reset code to template"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* CodeMirror 6 Editor */}
          <div className="flex-1 min-h-0">
            <CodeEditor
              ref={editorRef}
              value={activeCode}
              language={language}
              isDark={isDark}
              diagnostics={diagnostics}
              onChange={(next) =>
                setCodeByLang((prev) => ({
                  ...prev,
                  [language]: next,
                }))
              }
              onRunShortcut={() => {
                if (!isBusy) handleRun();
              }}
            />
          </div>

          {/* Inline Diagnostics Drawer */}
          <DiagnosticsPanel
            diagnostics={diagnostics}
            isChecking={isCheckingSyntax}
            onSelect={(line, col) => editorRef.current?.jumpTo(line, col)}
          />
        </section>

        {/* Draggable Desktop Split Divider */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize editor and terminal panes"
          onMouseDown={() => {
            draggingRef.current = true;
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
          }}
          className="hidden lg:flex w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-slate-100 dark:bg-[#0E131E] border-x border-slate-200 dark:border-slate-800 hover:bg-blue-500/20 dark:hover:bg-blue-500/20 transition-colors"
        >
          <div className="w-0.5 h-8 rounded-full bg-slate-300 dark:bg-slate-700" />
        </div>

        {/* Right Pane: Interactive Web Terminal & Sandbox Limits */}
        <section className="flex flex-col flex-1 min-h-0 h-1/2 lg:h-full bg-white dark:bg-[#0B0F17]">
          {/* Terminal / Limits Sub-header */}
          <div className="h-10 shrink-0 px-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0E131E] flex items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-0.5 rounded-md bg-slate-200/70 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setRightTab('terminal')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  rightTab === 'terminal'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <TerminalIcon className="h-3.5 w-3.5" />
                Terminal
              </button>
              <button
                type="button"
                onClick={() => setRightTab('limits')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  rightTab === 'limits'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                Resource Limits
              </button>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {rightTab === 'terminal' && (
                <>
                  <button
                    type="button"
                    disabled={phase !== 'running'}
                    onClick={() => sendWs({ type: 'signal', signal: 'SIGINT' })}
                    title="Send Ctrl+C (SIGINT) to running process"
                    className="px-2 py-1 text-xs font-mono rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 disabled:pointer-events-none transition-colors whitespace-nowrap shrink-0"
                  >
                    Ctrl+C
                  </button>
                  <button
                    type="button"
                    disabled={phase !== 'running'}
                    onClick={() => sendWs({ type: 'stdin', data: '\x04' })}
                    title="Send EOF (Ctrl+D) to running process"
                    className="px-2 py-1 text-xs font-mono rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 disabled:pointer-events-none transition-colors whitespace-nowrap shrink-0"
                  >
                    Ctrl+D
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      terminalRef.current?.clear();
                      setLastStats(null);
                    }}
                    title="Clear terminal output"
                    className="p-1.5 rounded text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors shrink-0"
                    aria-label="Clear terminal"
                  >
                    <Eraser className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Execution Telemetry Strip (real measured stats from last run or active phase) */}
          <div className="px-4 py-1.5 border-b border-slate-200 dark:border-slate-800/80 bg-white dark:bg-[#0E131E]/60 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            <div className="flex items-center gap-2">
              <span className="font-sans font-medium text-slate-700 dark:text-slate-300">
                {phase === 'compiling'
                  ? 'Compiling in sandbox...'
                  : phase === 'running'
                    ? 'Running (interactive stdin active)'
                    : 'Idle'}
              </span>
              {runtimeVersions[language] ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="truncate max-w-[200px]">{runtimeVersions[language]}</span>
                </>
              ) : null}
            </div>

            {lastStats ? (
              <div className="flex flex-wrap items-center gap-2">
                {lastStats.compileTimeMs !== undefined ? (
                  <>
                    <span>Compile {lastStats.compileTimeMs} ms</span>
                    <span aria-hidden="true">·</span>
                  </>
                ) : null}
                <span>Wall {lastStats.wallTimeMs} ms</span>
                <span aria-hidden="true">·</span>
                <span>CPU {lastStats.cpuTimeMs} ms</span>
                <span aria-hidden="true">·</span>
                <span>Peak RSS {formatMemoryKb(lastStats.peakMemoryKb)}</span>
                <span aria-hidden="true">·</span>
                <span
                  className={
                    lastStats.exitCode === 0 && !lastStats.signal && !lastStats.timedOut
                      ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                      : 'text-red-600 dark:text-red-400 font-semibold'
                  }
                >
                  {lastStats.signal
                    ? `Signal ${lastStats.signal}`
                    : `Exit ${lastStats.exitCode ?? '?'}`}
                </span>
              </div>
            ) : (
              <div>
                Limits: {limits.cpuSeconds}s CPU · {limits.memoryMb} MB RAM · {limits.wallSeconds}s wall
              </div>
            )}
          </div>

          {/* Active Right Tab Content */}
          <div className="flex-1 min-h-0 relative">
            <div className={rightTab === 'terminal' ? 'h-full w-full' : 'hidden'}>
              <TerminalPane
                ref={terminalRef}
                isDark={isDark}
                isRunning={phase === 'running'}
                onInput={(data) => sendWs({ type: 'stdin', data })}
                onResize={(cols, rows) => {
                  termDimsRef.current = { cols, rows };
                  if (phase === 'running') {
                    sendWs({ type: 'resize', cols, rows });
                  }
                }}
              />
            </div>

            {rightTab === 'limits' && (
              <ResourceLimitsPanel
                limits={limits}
                cliArgs={cliArgs}
                runtimeVersions={runtimeVersions}
                activeLanguage={language}
                onChangeLimits={setLimits}
                onChangeCliArgs={setCliArgs}
              />
            )}
          </div>

          {/* Interactive Stdin Line Input Bar */}
          {rightTab === 'terminal' && (
            <form
              onSubmit={handleSendStdinLine}
              className="shrink-0 px-3 py-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0E131E] flex items-center gap-2"
            >
              <span className="font-mono text-xs text-slate-400 dark:text-slate-500 select-none shrink-0">
                stdin &gt;
              </span>
              <input
                type="text"
                value={stdinLine}
                onChange={(e) => setStdinLine(e.target.value)}
                disabled={phase !== 'running'}
                placeholder={
                  phase === 'running'
                    ? 'Type directly in terminal above, or enter a line here and press Enter...'
                    : 'Run a program to send interactive stdin'
                }
                className="flex-1 min-w-0 bg-transparent text-xs font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-600 focus:outline-none disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={phase !== 'running'}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 disabled:pointer-events-none transition-colors whitespace-nowrap shrink-0"
              >
                <CornerDownLeft className="h-3 w-3" />
                Send
              </button>
            </form>
          )}
        </section>
      </main>
    </div>
  );
}
