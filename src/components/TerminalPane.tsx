import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';

export interface TerminalPaneHandle {
  write: (data: string) => void;
  writeln: (data: string) => void;
  clear: () => void;
  focus: () => void;
  getDimensions: () => { cols: number; rows: number };
}

interface TerminalPaneProps {
  isDark: boolean;
  isRunning: boolean;
  onInput: (data: string) => void;
  onResize: (cols: number, rows: number) => void;
}

const DARK_THEME = {
  background: '#0B0F17',
  foreground: '#E2E8F0',
  cursor: '#60A5FA',
  cursorAccent: '#0B0F17',
  selectionBackground: 'rgba(59, 130, 246, 0.28)',
  black: '#1E293B',
  red: '#F87171',
  green: '#4ADE80',
  yellow: '#FBBF24',
  blue: '#60A5FA',
  magenta: '#C084FC',
  cyan: '#22D3EE',
  white: '#F1F5F9',
  brightBlack: '#64748B',
  brightRed: '#FCA5A5',
  brightGreen: '#86EFAC',
  brightYellow: '#FDE68A',
  brightBlue: '#93C5FD',
  brightMagenta: '#D8B4FE',
  brightCyan: '#67E8F9',
  brightWhite: '#FFFFFF',
};

const LIGHT_THEME = {
  background: '#FFFFFF',
  foreground: '#0F172A',
  cursor: '#2563EB',
  cursorAccent: '#FFFFFF',
  selectionBackground: 'rgba(37, 99, 235, 0.18)',
  black: '#0F172A',
  red: '#DC2626',
  green: '#16A34A',
  yellow: '#D97706',
  blue: '#2563EB',
  magenta: '#9333EA',
  cyan: '#0891B2',
  white: '#475569',
  brightBlack: '#64748B',
  brightRed: '#EF4444',
  brightGreen: '#22C55E',
  brightYellow: '#F59E0B',
  brightBlue: '#3B82F6',
  brightMagenta: '#A855F7',
  brightCyan: '#06B6D4',
  brightWhite: '#0F172A',
};

export const TerminalPane = forwardRef<TerminalPaneHandle, TerminalPaneProps>(function TerminalPane(
  { isDark, isRunning, onInput, onResize },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);

  const isRunningRef = useRef(isRunning);
  isRunningRef.current = isRunning;

  const onInputRef = useRef(onInput);
  onInputRef.current = onInput;

  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;

  useImperativeHandle(ref, () => ({
    write(data: string) {
      termRef.current?.write(data);
    },
    writeln(data: string) {
      termRef.current?.writeln(data);
    },
    clear() {
      termRef.current?.clear();
      termRef.current?.reset();
    },
    focus() {
      termRef.current?.focus();
    },
    getDimensions() {
      return {
        cols: termRef.current?.cols ?? 80,
        rows: termRef.current?.rows ?? 24,
      };
    },
  }));

  useEffect(() => {
    if (!containerRef.current) return;

    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: 'block',
      fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
      fontSize: 13.5,
      lineHeight: 1.5,
      scrollback: 5000,
      convertEol: false,
      theme: isDark ? DARK_THEME : LIGHT_THEME,
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(containerRef.current);

    requestAnimationFrame(() => {
      try {
        fitAddon.fit();
        onResizeRef.current(term.cols, term.rows);
      } catch {
        // Ignore initial fit if hidden
      }
    });

    const dataDisposable = term.onData((data) => {
      if (isRunningRef.current) {
        onInputRef.current(data);
      }
    });

    const resizeObserver = new ResizeObserver(() => {
      try {
        fitAddon.fit();
        onResizeRef.current(term.cols, term.rows);
      } catch {
        // Ignore transient resize errors
      }
    });
    resizeObserver.observe(containerRef.current);

    term.writeln('\x1b[90mInteractive sandbox terminal ready. Press Run or Ctrl+Enter to execute.\x1b[0m');

    termRef.current = term;
    fitRef.current = fitAddon;

    return () => {
      resizeObserver.disconnect();
      dataDisposable.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = isDark ? DARK_THEME : LIGHT_THEME;
    }
  }, [isDark]);

  return (
    <div
      ref={containerRef}
      onClick={() => termRef.current?.focus()}
      className="h-full w-full overflow-hidden p-3 bg-white dark:bg-[#0B0F17] cursor-text"
      aria-label="Interactive terminal output"
    />
  );
});
