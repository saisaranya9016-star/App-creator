import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  CheckRequest,
  CheckResponse,
  CodeDiagnostic,
  CompilerStandard,
  LanguageId,
  OptimizationLevel,
  ResourceLimits,
  RunOptions,
  RunStats,
} from '../shared/types.ts';

const SANDBOX_ROOT = path.resolve(os.tmpdir(), 'cbench-sandbox');
const PTY_RUNNER_PATH = path.resolve(process.cwd(), 'server', 'pty_runner.py');
const MAX_CODE_BYTES = 100 * 1024; // 100 KB

const ALLOWED_C_STANDARDS = new Set<string>(['c99', 'c11', 'c17']);
const ALLOWED_CPP_STANDARDS = new Set<string>(['c++14', 'c++17', 'c++20']);
const ALLOWED_OPT = new Set<string>(['-O0', '-O1', '-O2']);

function ensureSandboxRoot(): void {
  if (!fs.existsSync(SANDBOX_ROOT)) {
    fs.mkdirSync(SANDBOX_ROOT, { recursive: true, mode: 0o700 });
  }
}

function createSandboxDir(): string {
  ensureSandboxRoot();
  const id = crypto.randomUUID();
  const dir = path.resolve(SANDBOX_ROOT, id);
  if (!dir.startsWith(SANDBOX_ROOT + path.sep)) {
    throw new Error('Invalid sandbox path');
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function cleanupSandboxDir(dir: string): void {
  try {
    const resolved = path.resolve(dir);
    if (resolved.startsWith(SANDBOX_ROOT + path.sep)) {
      fs.rmSync(resolved, { recursive: true, force: true });
    }
  } catch {
    // Best-effort cleanup
  }
}

function getSourceFilename(language: LanguageId): string {
  switch (language) {
    case 'c':
      return 'main.c';
    case 'cpp':
      return 'main.cpp';
    case 'python':
      return 'main.py';
    case 'javascript':
      return 'main.mjs';
    case 'typescript':
      return 'main.ts';
    case 'bash':
      return 'main.sh';
  }
}

function sanitizeLimits(limits?: Partial<ResourceLimits>): ResourceLimits {
  const clamp = (val: unknown, min: number, max: number, fallback: number): number => {
    const n = typeof val === 'number' && Number.isFinite(val) ? Math.round(val) : fallback;
    return Math.max(min, Math.min(max, n));
  };
  return {
    cpuSeconds: clamp(limits?.cpuSeconds, 1, 30, 5),
    wallSeconds: clamp(limits?.wallSeconds, 2, 60, 15),
    memoryMb: clamp(limits?.memoryMb, 32, 512, 256),
    fileSizeMb: clamp(limits?.fileSizeMb, 1, 16, 2),
    maxOutputKb: clamp(limits?.maxOutputKb, 64, 1024, 512),
  };
}

function sanitizeCompilerFlags(
  language: LanguageId,
  standard?: CompilerStandard,
  optimization?: OptimizationLevel,
): { stdFlag: string[]; optFlag: string } {
  const optFlag = optimization && ALLOWED_OPT.has(optimization) ? optimization : '-O0';
  if (language === 'c') {
    const std = standard && ALLOWED_C_STANDARDS.has(standard) ? standard : 'c11';
    return { stdFlag: [`-std=${std}`], optFlag };
  }
  if (language === 'cpp') {
    const std = standard && ALLOWED_CPP_STANDARDS.has(standard) ? standard : 'c++17';
    return { stdFlag: [`-std=${std}`], optFlag };
  }
  return { stdFlag: [], optFlag: '-O0' };
}

function sanitizeArgs(args?: string[]): string[] {
  if (!Array.isArray(args)) return [];
  return args
    .filter((a): a is string => typeof a === 'string' && a.length > 0 && a.length <= 256)
    .slice(0, 16);
}

interface GccJsonLocation {
  caret?: { line?: number; column?: number; file?: string };
  finish?: { line?: number; column?: number; file?: string };
}

interface GccJsonDiagnostic {
  kind?: string;
  message?: string;
  option?: string;
  locations?: GccJsonLocation[];
}

function parseGccJsonDiagnostics(stderr: string, sourceFile: string, compiler: string): CodeDiagnostic[] {
  const diagnostics: CodeDiagnostic[] = [];
  const start = stderr.indexOf('[');
  const end = stderr.lastIndexOf(']');

  if (start !== -1 && end > start) {
    const jsonCandidate = stderr.slice(start, end + 1);
    try {
      const parsed = JSON.parse(jsonCandidate) as GccJsonDiagnostic[];
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const kind = (item.kind ?? 'error').toLowerCase();
          const severity =
            kind === 'warning' ? 'warning' : kind === 'note' ? 'info' : 'error';
          const loc = item.locations?.[0];
          const caret = loc?.caret;
          const finish = loc?.finish;
          // Only attach location if it belongs to our source file or has no file
          const isUserFile = !caret?.file || path.basename(caret.file) === path.basename(sourceFile);
          diagnostics.push({
            line: isUserFile && caret?.line ? Math.max(1, caret.line) : 1,
            column: isUserFile && caret?.column ? Math.max(1, caret.column) : 1,
            endLine: isUserFile && finish?.line ? Math.max(1, finish.line) : undefined,
            endColumn: isUserFile && finish?.column ? Math.max(1, finish.column + 1) : undefined,
            severity,
            message: item.message ?? 'Compilation issue',
            code: item.option,
            source: compiler,
          });
        }
        return diagnostics;
      }
    } catch {
      // Fall through to text parser
    }
  }

  // Fallback for linker errors or non-JSON text
  const lines = stderr.split(/\r?\n/).filter((l) => l.trim().length > 0);
  for (const line of lines) {
    const match = line.match(/^(?:.*?):(\d+):(\d+):\s*(error|fatal error|warning|note):\s*(.+)$/i);
    if (match) {
      const sevRaw = match[3].toLowerCase();
      diagnostics.push({
        line: Math.max(1, Number(match[1])),
        column: Math.max(1, Number(match[2])),
        severity: sevRaw === 'warning' ? 'warning' : sevRaw === 'note' ? 'info' : 'error',
        message: match[4].trim(),
        source: compiler,
      });
    } else if (/undefined reference to|ld returned/i.test(line)) {
      diagnostics.push({
        line: 1,
        column: 1,
        severity: 'error',
        message: line.trim(),
        source: 'ld',
      });
    }
  }
  return diagnostics;
}

function parseNodeSyntaxError(stderr: string, engine: string): CodeDiagnostic[] {
  const lines = stderr.split(/\r?\n/);
  let lineNum = 1;
  let colNum = 1;
  let message = '';

  for (let i = 0; i < lines.length; i++) {
    const lineMatch = lines[i].match(/^.*:(\d+)$/);
    if (lineMatch && i + 2 < lines.length) {
      lineNum = Math.max(1, Number(lineMatch[1]));
      const caretLine = lines[i + 2];
      const caretIdx = caretLine.indexOf('^');
      if (caretIdx !== -1) {
        colNum = caretIdx + 1;
      }
    }
    const errMatch = lines[i].match(/^(SyntaxError|TypeError|ReferenceError):\s*(.+)$/);
    if (errMatch) {
      message = errMatch[2].trim();
      return [
        {
          line: lineNum,
          column: colNum,
          severity: 'error',
          message,
          code: errMatch[1],
          source: engine,
        },
      ];
    }
  }
  return [];
}

function parseBashSyntaxError(stderr: string): CodeDiagnostic[] {
  const diagnostics: CodeDiagnostic[] = [];
  for (const line of stderr.split(/\r?\n/)) {
    const m = line.match(/line\s+(\d+):\s*(.+)$/i);
    if (m) {
      diagnostics.push({
        line: Math.max(1, Number(m[1])),
        column: 1,
        severity: 'error',
        message: m[2].trim(),
        source: 'bash',
      });
    }
  }
  return diagnostics;
}

function runCommandCapture(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs = 8000,
): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      shell: false,
      env: {
        PATH: '/usr/local/bin:/usr/bin:/bin',
        HOME: cwd,
        TMPDIR: cwd,
        LANG: 'C.UTF-8',
        LC_ALL: 'C.UTF-8',
      },
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const maxBuf = 256 * 1024;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < maxBuf) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < maxBuf) stderr += chunk.toString('utf8');
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: err.message, timedOut });
    });
  });
}

export async function checkSyntax(req: CheckRequest): Promise<CheckResponse> {
  const started = Date.now();
  if (typeof req.code !== 'string' || Buffer.byteLength(req.code, 'utf8') > MAX_CODE_BYTES) {
    return {
      diagnostics: [
        {
          line: 1,
          column: 1,
          severity: 'error',
          message: 'Source code exceeds the 100 KB sandbox limit.',
          source: 'sandbox',
        },
      ],
      durationMs: Date.now() - started,
    };
  }

  const sandboxDir = createSandboxDir();
  const filename = getSourceFilename(req.language);
  const filePath = path.resolve(sandboxDir, filename);

  try {
    fs.writeFileSync(filePath, req.code, 'utf8');

    if (req.language === 'c' || req.language === 'cpp') {
      const compiler = req.language === 'c' ? 'gcc' : 'g++';
      const { stdFlag } = sanitizeCompilerFlags(req.language, req.standard, req.optimization);
      const res = await runCommandCapture(
        'prlimit',
        [
          '--cpu=5',
          '--as=536870912',
          '--fsize=2097152',
          compiler,
          ...stdFlag,
          '-fsyntax-only',
          '-Wall',
          '-Wextra',
          '-fdiagnostics-format=json',
          filePath,
        ],
        sandboxDir,
        6000,
      );
      const diagnostics = parseGccJsonDiagnostics(res.stderr, filePath, compiler);
      return { diagnostics, durationMs: Date.now() - started };
    }

    if (req.language === 'python') {
      const pyScript = [
        'import ast, json, sys',
        'src = open(sys.argv[1], "r", encoding="utf-8").read()',
        'try:',
        '    ast.parse(src, filename=sys.argv[1])',
        '    print("[]")',
        'except SyntaxError as e:',
        '    print(json.dumps([{"line": e.lineno or 1, "column": e.offset or 1, "endLine": getattr(e, "end_lineno", None), "endColumn": getattr(e, "end_offset", None), "severity": "error", "message": e.msg, "code": type(e).__name__, "source": "python3"}]))',
      ].join('\n');
      const res = await runCommandCapture('python3', ['-c', pyScript, filePath], sandboxDir, 4000);
      let diagnostics: CodeDiagnostic[] = [];
      try {
        diagnostics = JSON.parse(res.stdout.trim()) as CodeDiagnostic[];
      } catch {
        diagnostics = [];
      }
      return { diagnostics, durationMs: Date.now() - started };
    }

    if (req.language === 'javascript') {
      const res = await runCommandCapture('node', ['--check', filePath], sandboxDir, 4000);
      const diagnostics = res.code !== 0 ? parseNodeSyntaxError(res.stderr, 'node') : [];
      return { diagnostics, durationMs: Date.now() - started };
    }

    if (req.language === 'typescript') {
      const res = await runCommandCapture(
        'node',
        ['--experimental-strip-types', '--check', filePath],
        sandboxDir,
        4000,
      );
      const diagnostics = res.code !== 0 ? parseNodeSyntaxError(res.stderr, 'node-ts') : [];
      return { diagnostics, durationMs: Date.now() - started };
    }

    if (req.language === 'bash') {
      const res = await runCommandCapture('bash', ['-n', filePath], sandboxDir, 4000);
      const diagnostics = res.code !== 0 ? parseBashSyntaxError(res.stderr) : [];
      return { diagnostics, durationMs: Date.now() - started };
    }

    return { diagnostics: [], durationMs: Date.now() - started };
  } finally {
    cleanupSandboxDir(sandboxDir);
  }
}

export interface ActiveExecution {
  sendStdin: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  sendSignal: (signal: 'SIGINT' | 'SIGTERM' | 'SIGKILL') => void;
  stop: () => void;
}

export interface ExecutionCallbacks {
  onStatus: (phase: 'compiling' | 'running' | 'idle', message?: string) => void;
  onDiagnostics: (diagnostics: CodeDiagnostic[], compileTimeMs: number, success: boolean) => void;
  onOutput: (data: string) => void;
  onExit: (stats: RunStats) => void;
  onError: (message: string) => void;
}

function formatDiagnosticLine(d: CodeDiagnostic): string {
  const color =
    d.severity === 'error'
      ? '\x1b[1;31merror\x1b[0m'
      : d.severity === 'warning'
        ? '\x1b[1;33mwarning\x1b[0m'
        : '\x1b[1;36mnote\x1b[0m';
  const codeTag = d.code ? ` \x1b[90m[${d.code}]\x1b[0m` : '';
  return `\x1b[1mmain:${d.line}:${d.column}:\x1b[0m ${color}: ${d.message}${codeTag}\r\n`;
}

export async function startExecution(
  options: RunOptions,
  callbacks: ExecutionCallbacks,
): Promise<ActiveExecution> {
  if (typeof options.code !== 'string' || Buffer.byteLength(options.code, 'utf8') > MAX_CODE_BYTES) {
    callbacks.onError('Source code exceeds the 100 KB sandbox limit.');
    return {
      sendStdin: () => {},
      resize: () => {},
      sendSignal: () => {},
      stop: () => {},
    };
  }

  const limits = sanitizeLimits(options.limits);
  const args = sanitizeArgs(options.args);
  const sandboxDir = createSandboxDir();
  const filename = getSourceFilename(options.language);
  const filePath = path.resolve(sandboxDir, filename);

  let stopped = false;
  let childProc: ChildProcess | null = null;
  let compileTimeMs = 0;

  const cleanup = () => {
    cleanupSandboxDir(sandboxDir);
  };

  try {
    fs.writeFileSync(filePath, options.code, 'utf8');

    let execCmd: string[] = [];
    let isNode = false;

    if (options.language === 'c' || options.language === 'cpp') {
      const compiler = options.language === 'c' ? 'gcc' : 'g++';
      const { stdFlag, optFlag } = sanitizeCompilerFlags(
        options.language,
        options.standard,
        options.optimization,
      );
      const binaryPath = path.resolve(sandboxDir, 'program');
      const compileStart = Date.now();
      callbacks.onStatus('compiling', `Compiling with ${compiler} ${stdFlag[0]} ${optFlag}...`);

      const compileArgs = [
        '--cpu=10',
        '--as=536870912',
        '--fsize=16777216',
        compiler,
        ...stdFlag,
        optFlag,
        '-Wall',
        '-Wextra',
        '-fdiagnostics-format=json',
        filePath,
        '-o',
        binaryPath,
        ...(options.language === 'c' ? ['-lm'] : []),
      ];

      const compRes = await runCommandCapture('prlimit', compileArgs, sandboxDir, 10000);
      compileTimeMs = Date.now() - compileStart;

      if (stopped) {
        cleanup();
        return {
          sendStdin: () => {},
          resize: () => {},
          sendSignal: () => {},
          stop: () => {},
        };
      }

      const diagnostics = parseGccJsonDiagnostics(compRes.stderr, filePath, compiler);
      const hasErrors = compRes.code !== 0 || compRes.timedOut;

      callbacks.onDiagnostics(diagnostics, compileTimeMs, !hasErrors);

      for (const diag of diagnostics) {
        callbacks.onOutput(formatDiagnosticLine(diag));
      }

      if (hasErrors) {
        if (compRes.timedOut) {
          callbacks.onOutput('\x1b[1;31mCompilation timed out after 10s.\x1b[0m\r\n');
        } else if (diagnostics.length === 0 && compRes.stderr.trim()) {
          callbacks.onOutput(compRes.stderr.replace(/\n/g, '\r\n') + '\r\n');
        }
        callbacks.onExit({
          exitCode: compRes.code ?? 1,
          signal: null,
          wallTimeMs: 0,
          cpuTimeMs: 0,
          peakMemoryKb: 0,
          compileTimeMs,
        });
        cleanup();
        return {
          sendStdin: () => {},
          resize: () => {},
          sendSignal: () => {},
          stop: () => {},
        };
      }

      execCmd = [binaryPath, ...args];
    } else if (options.language === 'python') {
      execCmd = ['python3', '-u', filePath, ...args];
    } else if (options.language === 'javascript') {
      isNode = true;
      execCmd = ['node', `--max-old-space-size=${limits.memoryMb}`, filePath, ...args];
    } else if (options.language === 'typescript') {
      isNode = true;
      execCmd = [
        'node',
        '--experimental-strip-types',
        `--max-old-space-size=${limits.memoryMb}`,
        filePath,
        ...args,
      ];
    } else if (options.language === 'bash') {
      execCmd = ['bash', '--noprofile', '--norc', filePath, ...args];
    } else {
      callbacks.onError(`Unsupported language: ${String(options.language)}`);
      cleanup();
      return {
        sendStdin: () => {},
        resize: () => {},
        sendSignal: () => {},
        stop: () => {},
      };
    }

    callbacks.onStatus('running', 'Process running in sandbox');

    const runnerConfig = JSON.stringify({
      cmd: execCmd,
      cwd: sandboxDir,
      cpu_limit_sec: limits.cpuSeconds,
      wall_timeout_sec: limits.wallSeconds,
      mem_limit_mb: limits.memoryMb,
      fsize_limit_mb: limits.fileSizeMb,
      max_output_kb: limits.maxOutputKb,
      is_node: isNode,
      cols: options.cols ?? 80,
      rows: options.rows ?? 24,
    });

    childProc = spawn('python3', ['-u', PTY_RUNNER_PATH, runnerConfig], {
      cwd: sandboxDir,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        PATH: '/usr/local/bin:/usr/bin:/bin',
        LANG: 'C.UTF-8',
      },
    });

    let lineBuffer = '';
    let finished = false;

    childProc.stdout?.on('data', (chunk: Buffer) => {
      lineBuffer += chunk.toString('utf8');
      let nlIdx: number;
      while ((nlIdx = lineBuffer.indexOf('\n')) !== -1) {
        const line = lineBuffer.slice(0, nlIdx).trim();
        lineBuffer = lineBuffer.slice(nlIdx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line) as {
            type: string;
            data?: string;
            message?: string;
            stats?: RunStats;
          };
          if (msg.type === 'output' && typeof msg.data === 'string') {
            callbacks.onOutput(msg.data);
          } else if (msg.type === 'exit' && msg.stats) {
            finished = true;
            callbacks.onExit({
              ...msg.stats,
              compileTimeMs: compileTimeMs > 0 ? compileTimeMs : undefined,
            });
          } else if (msg.type === 'error' && msg.message) {
            callbacks.onError(msg.message);
          }
        } catch {
          // Ignore malformed control frame
        }
      }
    });

    childProc.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      if (text.trim()) {
        callbacks.onOutput(text.replace(/\n/g, '\r\n'));
      }
    });

    childProc.on('close', (code) => {
      if (!finished) {
        finished = true;
        callbacks.onExit({
          exitCode: code,
          signal: null,
          wallTimeMs: 0,
          cpuTimeMs: 0,
          peakMemoryKb: 0,
          compileTimeMs: compileTimeMs > 0 ? compileTimeMs : undefined,
        });
      }
      cleanup();
    });

    childProc.on('error', (err) => {
      if (!finished) {
        finished = true;
        callbacks.onError(`Runner failed: ${err.message}`);
      }
      cleanup();
    });

    const writeControl = (obj: unknown) => {
      if (childProc && childProc.stdin && !childProc.stdin.destroyed) {
        try {
          childProc.stdin.write(JSON.stringify(obj) + '\n');
        } catch {
          // Ignore broken pipe
        }
      }
    };

    return {
      sendStdin: (data: string) => writeControl({ type: 'stdin', data }),
      resize: (cols: number, rows: number) => writeControl({ type: 'resize', cols, rows }),
      sendSignal: (signal: 'SIGINT' | 'SIGTERM' | 'SIGKILL') =>
        writeControl({ type: 'signal', signal }),
      stop: () => {
        stopped = true;
        writeControl({ type: 'signal', signal: 'SIGKILL' });
        setTimeout(() => {
          if (childProc && !childProc.killed) {
            childProc.kill('SIGKILL');
          }
        }, 250);
      },
    };
  } catch (err) {
    cleanup();
    callbacks.onError(err instanceof Error ? err.message : 'Execution setup failed');
    return {
      sendStdin: () => {},
      resize: () => {},
      sendSignal: () => {},
      stop: () => {},
    };
  }
}

export async function getRuntimeVersions(): Promise<Record<LanguageId, string>> {
  const probe = async (cmd: string, args: string[], parse: (s: string) => string) => {
    try {
      const r = await runCommandCapture(cmd, args, os.tmpdir(), 2000);
      const out = (r.stdout || r.stderr).trim();
      return parse(out);
    } catch {
      return 'unavailable';
    }
  };

  const [cVer, cppVer, pyVer, nodeVer, bashVer] = await Promise.all([
    probe('gcc', ['--version'], (s) => s.split('\n')[0]?.replace(/^gcc\s+\([^)]+\)\s+/i, 'GCC ') ?? 'GCC'),
    probe('g++', ['--version'], (s) => s.split('\n')[0]?.replace(/^g\+\+\s+\([^)]+\)\s+/i, 'G++ ') ?? 'G++'),
    probe('python3', ['--version'], (s) => s.split('\n')[0] ?? 'Python 3'),
    probe('node', ['--version'], (s) => `Node ${s.split('\n')[0] ?? ''}`),
    probe('bash', ['--version'], (s) => {
      const m = s.match(/version\s+([\d.]+)/i);
      return m ? `Bash ${m[1]}` : 'Bash';
    }),
  ]);

  return {
    c: cVer,
    cpp: cppVer,
    python: pyVer,
    javascript: nodeVer,
    typescript: nodeVer,
    bash: bashVer,
  };
}
