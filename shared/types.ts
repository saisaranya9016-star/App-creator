export type LanguageId = 'c' | 'cpp' | 'python' | 'javascript' | 'typescript' | 'bash';

export type DiagnosticSeverity = 'error' | 'warning' | 'info';

export interface CodeDiagnostic {
  line: number; // 1-based
  column: number; // 1-based
  endLine?: number;
  endColumn?: number;
  severity: DiagnosticSeverity;
  message: string;
  code?: string; // e.g. -Wunused-variable or SyntaxError
  source: string; // e.g. gcc, g++, python, node, esbuild
}

export interface ResourceLimits {
  cpuSeconds: number; // 1..30
  wallSeconds: number; // 2..60
  memoryMb: number; // 32..512
  fileSizeMb: number; // 1..16
  maxOutputKb: number; // 64..1024
}

export interface RunStats {
  exitCode: number | null;
  signal: string | null;
  wallTimeMs: number;
  cpuTimeMs: number;
  peakMemoryKb: number;
  compileTimeMs?: number;
  timedOut?: boolean;
  outputLimitExceeded?: boolean;
}

export type CompilerStandard =
  | 'c99'
  | 'c11'
  | 'c17'
  | 'c++14'
  | 'c++17'
  | 'c++20'
  | 'default';

export type OptimizationLevel = '-O0' | '-O1' | '-O2';

export interface RunOptions {
  language: LanguageId;
  code: string;
  standard?: CompilerStandard;
  optimization?: OptimizationLevel;
  args?: string[];
  limits: ResourceLimits;
  cols?: number;
  rows?: number;
}

export interface CheckRequest {
  language: LanguageId;
  code: string;
  standard?: CompilerStandard;
  optimization?: OptimizationLevel;
}

export interface CheckResponse {
  diagnostics: CodeDiagnostic[];
  compilerVersion?: string;
  durationMs: number;
}

export type WsClientMessage =
  | { type: 'run'; payload: RunOptions }
  | { type: 'stdin'; data: string }
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'signal'; signal: 'SIGINT' | 'SIGTERM' | 'SIGKILL' }
  | { type: 'stop' };

export type WsServerMessage =
  | { type: 'status'; phase: 'compiling' | 'running' | 'idle'; message?: string }
  | { type: 'diagnostics'; diagnostics: CodeDiagnostic[]; compileTimeMs: number; success: boolean }
  | { type: 'output'; data: string }
  | { type: 'exit'; stats: RunStats }
  | { type: 'error'; message: string };
