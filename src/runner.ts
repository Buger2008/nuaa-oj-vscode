import { spawn } from 'child_process';
import * as fs from 'fs';
import { baseTempDir } from './tempDir';
import * as path from 'path';
import { FilePackInfo, FilePackSample, Sample, base64ToBytes } from './samples';

export type CaseStatus = 'AC' | 'WA' | 'PE' | 'RE' | 'TLE' | 'CE' | 'OK';

export interface CaseResult {
  index: number;
  input: string;
  expected: string;
  actual: string;
  stderr: string;
  status: CaseStatus;
  timeMs: number;
}

export interface RunResult {
  ok: boolean;
  language: string;
  skipped?: string;
  compileError?: string;
  cases: CaseResult[];
  totalTimeMs: number;
  cloud?: boolean;
}

export interface RunnerConfig {
  c: string;
  cArgs: string;
  cpp: string;
  cppArgs: string;
  java: string;
  javaRun: string;
  python: string;
  javascript: string;
  go: string;
  rust: string;
  php: string;
  ruby: string;
  timeLimitExtraMs: number;
}

interface ProcResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  timeMs: number;
  spawnError?: string;
}

function runProcess(
  command: string,
  args: string[],
  opts: { cwd: string; stdin?: string | Uint8Array; timeoutMs: number },
): Promise<ProcResult> {
  return new Promise((resolve) => {
    const start = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let child;
    const useProcessGroup = process.platform !== 'win32';
    try {
      child = spawn(command, args, { cwd: opts.cwd, windowsHide: true, detached: useProcessGroup });
    } catch (e: any) {
      resolve({ code: null, stdout: '', stderr: '', timedOut: false, timeMs: 0, spawnError: e?.message ?? String(e) });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        // Kill the whole process group on POSIX so compiler/runner children don't survive.
        if (useProcessGroup && child.pid) {
          try {
            process.kill(-child.pid, 'SIGKILL');
            return;
          } catch {
            /* fall through to single-process kill */
          }
        }
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }, Math.max(1000, opts.timeoutMs));

    child.stdout?.on('data', (d) => {
      stdout += d.toString();
      if (stdout.length > 5_000_000) stdout = stdout.slice(0, 5_000_000);
    });
    child.stderr?.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 1_000_000) stderr = stderr.slice(0, 1_000_000);
    });
    child.on('error', (err: any) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr, timedOut, timeMs: Date.now() - start, spawnError: err?.message ?? String(err) });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut, timeMs: Date.now() - start });
    });

    if (child.stdin) child.stdin.on('error', () => undefined);
    if (opts.stdin !== undefined && child.stdin) {
      child.stdin.write(opts.stdin);
      child.stdin.end();
    } else if (child.stdin) {
      child.stdin.end();
    }
  });
}

function normalize(s: string): string {
  return s
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n+$/g, '');
}

/**
 * Mirrors HOJ's default judge: compare after normalizing CRLF and trailing spaces on each
 * line / trailing blank lines. Line structure (newlines) matters; a difference that is only
 * whitespace becomes Presentation Error (PE), anything else is WA.
 */
function judgeStatus(expected: string, actual: string): 'AC' | 'PE' | 'WA' {
  const e = normalize(expected);
  const a = normalize(actual);
  if (e === a) return 'AC';
  const stripWs = (s: string) => s.replace(/\s+/g, '');
  if (stripWs(e) === stripWs(a)) return 'PE';
  return 'WA';
}

interface Plan {
  compile?: { command: string; args: (src: string, outDir: string) => string[] };
  run: (src: string, outDir: string) => { command: string; args: string[] };
}

// libc++ (clang) does not ship GNU's <bits/stdc++.h>. Provide a shim so that
// code written with `#include <bits/stdc++.h>` still compiles locally under clang.
let shimPromise: Promise<string | undefined> | undefined;
function ensureBitsShim(): Promise<string | undefined> {
  if (shimPromise) return shimPromise;
  shimPromise = (async () => {
    try {
      const dir = path.join(baseTempDir(), 'nuaa-oj-include');
      const bits = path.join(dir, 'bits');
      await fs.promises.mkdir(bits, { recursive: true });
      const headers = [
        'algorithm', 'array', 'bitset', 'cassert', 'cctype', 'cerrno', 'cfloat', 'chrono', 'cinttypes',
        'climits', 'cmath', 'complex', 'cstdarg', 'cstddef', 'cstdint', 'cstdio', 'cstdlib', 'cstring',
        'ctime', 'deque', 'functional', 'iomanip', 'ios', 'iostream', 'istream', 'iterator', 'limits',
        'list', 'map', 'memory', 'numeric', 'ostream', 'queue', 'random', 'set', 'sstream', 'stack',
        'string', 'tuple', 'type_traits', 'unordered_map', 'unordered_set', 'utility', 'vector',
      ];
      const content = headers.map((h) => `#include <${h}>`).join('\n') + '\n';
      await fs.promises.writeFile(path.join(bits, 'stdc++.h'), content, 'utf8');
      return dir;
    } catch {
      return undefined;
    }
  })();
  return shimPromise;
}

function shellSplit(s: string): string[] {
  return (s || '').match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map((x) => x.replace(/^["']|["']$/g, '')) ?? [];
}

function isMsvcCl(compiler: string): boolean {
  return /(^|[\\/])cl(\.exe)?$/i.test(compiler) || compiler.trim().toLowerCase() === 'cl';
}

/**
 * Compiler standard/optimization flags that mirror the OJ's own per-language compileCommand, so
 * local testing uses the SAME C/C++ standard as the selected submission language
 * (C++ = c++14, C++ 17 = c++17, C++ 20 = c++20, and "With O2" adds -O2).
 */
function langStdFlags(language: string, compiler: string, isWindows: boolean): { flags: string[]; addLm: boolean } {
  const l = (language || '').toLowerCase();
  const cl = isMsvcCl(compiler);
  const o2 = /with o2/.test(l);
  let std: string | undefined;
  let isC = false;
  if (l === 'c' || l === 'c with o2') {
    std = 'c11';
    isC = true;
  } else if (l.startsWith('c++') || l === 'cpp') {
    std = /20/.test(l) ? 'c++20' : /17/.test(l) ? 'c++17' : 'c++14';
  }
  const flags: string[] = [];
  if (o2) flags.push(cl ? '/O2' : '-O2');
  if (std) flags.push(cl ? `/std:${std}` : `-std=${std}`);
  return { flags, addLm: isC && !cl };
}

export function buildPlan(
  language: string,
  sourcePath: string,
  isWindows: boolean,
  cfg: RunnerConfig,
  extraInclude?: string,
): Plan {
  const ext = path.extname(sourcePath).toLowerCase();
  const base = path.basename(sourcePath, ext);
  const exeSuffix = isWindows ? '.exe' : '';
  const inc = extraInclude ? ['-I', extraInclude] : [];

  if (language === 'C' || language === 'C With O2' || ext === '.c') {
    const outName = base + exeSuffix;
    const { flags, addLm } = langStdFlags(language, cfg.c, isWindows);
    return {
      compile: {
        command: cfg.c,
        args: (src, outDir) => [...flags, ...shellSplit(cfg.cArgs), ...inc, src, '-o', path.join(outDir, outName), ...(addLm ? ['-lm'] : [])],
      },
      run: (_src, outDir) => ({ command: path.join(outDir, outName), args: [] }),
    };
  }
  if (/^C\+\+/i.test(language) || ['.cpp', '.cc', '.cxx'].includes(ext)) {
    const outName = base + exeSuffix;
    const { flags } = langStdFlags(language, cfg.cpp, isWindows);
    return {
      compile: {
        command: cfg.cpp,
        args: (src, outDir) => [...flags, ...shellSplit(cfg.cppArgs), ...inc, src, '-o', path.join(outDir, outName)],
      },
      run: (_src, outDir) => ({ command: path.join(outDir, outName), args: [] }),
    };
  }
  if (language === 'Java' || ext === '.java') {
    const cls = base;
    return {
      compile: { command: cfg.java, args: (src, outDir) => ['-encoding', 'UTF-8', '-d', outDir, src] },
      run: (_src, outDir) => ({ command: cfg.javaRun, args: ['-Dfile.encoding=UTF-8', '-cp', outDir, cls] }),
    };
  }
  if (/^(Python|PyPy)/i.test(language) || ext === '.py') {
    return { run: (src) => ({ command: cfg.python, args: ['-u', src] }) };
  }
  if (language === 'Golang' || ext === '.go') {
    return { run: (src) => ({ command: cfg.go, args: ['run', src] }) };
  }
  if (/^JavaScript/i.test(language) || ext === '.js') {
    return { run: (src) => ({ command: cfg.javascript, args: [src] }) };
  }
  if (language === 'Rust' || ext === '.rs') {
    const outName = base + exeSuffix;
    return {
      compile: { command: cfg.rust, args: (src, outDir) => ['-O', src, '-o', path.join(outDir, outName)] },
      run: (_src, outDir) => ({ command: path.join(outDir, outName), args: [] }),
    };
  }
  if (language === 'PHP' || ext === '.php') {
    return { run: (src) => ({ command: cfg.php, args: ['-d', 'error_reporting=0', src] }) };
  }
  if (language === 'Ruby' || ext === '.rb') {
    return { run: (src) => ({ command: cfg.ruby, args: [src] }) };
  }
  return { run: (src) => ({ command: '', args: [src] }) };
}

export function isLocallyRunnable(language: string, sourcePath: string): boolean {
  const ext = path.extname(sourcePath).toLowerCase();
  return (
    /^(C|C\+\+|Java|Python|PyPy|Golang|JavaScript|Rust|PHP|Ruby)/i.test(language) ||
    ['.c', '.cpp', '.cc', '.cxx', '.java', '.py', '.go', '.js', '.rs', '.php', '.rb'].includes(ext)
  );
}

function packSafePath(name: string): string {
  const parts = String(name || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((p) => p && p !== '.' && p !== '..');
  return parts.length ? path.join(...parts) : 'input.txt';
}

function packText(bytes: Uint8Array): string {
  try {
    return new TextDecoder().decode(bytes);
  } catch {
    return '';
  }
}

function packPreview(bytes: Uint8Array): string {
  const text = packText(bytes);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return `<${bytes.length} bytes>`;
  return text.length > 4000 ? text.slice(0, 4000) + '…' : text;
}

function formatPackFiles(files: Record<string, Uint8Array>): string {
  const names = Object.keys(files);
  if (!names.length) return '无';
  return names.map((name) => `--- ${name} ---\n${packPreview(files[name])}`).join('\n');
}

function comparePackFile(expectedB64: string | undefined, actual: Uint8Array, mode: string | undefined): CaseStatus {
  if (expectedB64 === undefined) return 'OK';
  const expected = base64ToBytes(expectedB64);
  if (mode === 'bytes') {
    if (expected.length !== actual.length) return 'WA';
    for (let i = 0; i < expected.length; i++) if (expected[i] !== actual[i]) return 'WA';
    return 'AC';
  }
  const e = packText(expected).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const a = packText(actual).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (e === a) return 'AC';
  if (e.replace(/\s+/g, '') === a.replace(/\s+/g, '')) return 'PE';
  return 'WA';
}

async function runFilePackSample(
  sample: FilePackSample,
  index: number,
  sampleDir: string,
  plan: Plan,
  sourcePath: string,
  outDir: string,
  timeLimitMs: number,
  extraMs: number,
  onProgress?: (msg: string) => void,
  total = 0,
): Promise<CaseResult> {
  onProgress?.(`运行文件包样例 ${index}/${total} …`);
  await fs.promises.mkdir(sampleDir, { recursive: true });
  const inputBytes: Record<string, Uint8Array> = {};
  for (const [name, b64] of Object.entries(sample.inputs || {})) {
    const bytes = base64ToBytes(b64);
    const target = path.join(sampleDir, packSafePath(name));
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.writeFile(target, bytes);
    inputBytes[name] = bytes;
  }

  const outputs = (sample.outputs && sample.outputs.length ? sample.outputs : Object.keys(sample.expected || {})).filter(Boolean);
  for (const name of outputs) {
    try {
      await fs.promises.rm(path.join(sampleDir, packSafePath(name)), { force: true });
    } catch {
      /* ignore */
    }
  }

  const { command, args } = plan.run(sourcePath, outDir);
  const stdin = sample.stdin ? base64ToBytes(sample.stdin) : undefined;
  const r = await runProcess(command, args, { cwd: sampleDir, stdin, timeoutMs: timeLimitMs + extraMs });

  const actualFiles: Record<string, Uint8Array> = {};
  // File-pack samples may expect the program's stdout/stderr as virtual files,
  // even though they are not listed in `outputs` (which only names on-disk files).
  if (r.stdout || sample.expected?.['$stdout'] !== undefined) {
    actualFiles['$stdout'] = new TextEncoder().encode(r.stdout);
  }
  if (sample.expected?.['$stderr'] !== undefined) {
    actualFiles['$stderr'] = new TextEncoder().encode(r.stderr);
  }
  for (const name of outputs) {
    try {
      actualFiles[name] = await fs.promises.readFile(path.join(sampleDir, packSafePath(name)));
    } catch {
      actualFiles[name] = new Uint8Array();
    }
  }
  const expectedFiles: Record<string, Uint8Array> = {};
  for (const [name, b64] of Object.entries(sample.expected || {})) expectedFiles[name] = base64ToBytes(b64);
  const compareNames = [...new Set([...outputs, ...Object.keys(sample.expected || {})])];

  let status: CaseStatus;
  if (r.spawnError) status = 'RE';
  else if (r.timedOut) status = 'TLE';
  else if (r.code !== 0) status = 'RE';
  else {
    const statuses = compareNames.map((name) => comparePackFile(sample.expected?.[name], actualFiles[name] || new Uint8Array(), sample.compare?.[name]));
    if (statuses.some((s) => s === 'WA')) status = 'WA';
    else if (statuses.some((s) => s === 'PE')) status = 'PE';
    else if (!compareNames.length || !sample.expected || !Object.keys(sample.expected).length) status = 'OK';
    else status = 'AC';
  }

  const stdinText = sample.stdin ? packPreview(base64ToBytes(sample.stdin)) : '';
  const inputText = [stdinText ? `--- stdin ---\n${stdinText}` : '', formatPackFiles(inputBytes)].filter(Boolean).join('\n');
  return {
    index,
    input: inputText || '（无输入文件）',
    expected: formatPackFiles(expectedFiles),
    actual: formatPackFiles(actualFiles),
    stderr: r.spawnError ? `${r.spawnError}\n${r.stderr}` : r.stderr,
    status,
    timeMs: r.timeMs,
  };
}

export async function runSamples(
  sourcePath: string,
  language: string,
  samples: Sample[],
  timeLimitMs: number,
  cfg: RunnerConfig,
  onProgress?: (msg: string) => void,
  fileIO?: { readFileName: string; writeFileName: string },
  filePack?: FilePackInfo,
): Promise<RunResult> {
  const isWindows = process.platform === 'win32';
  const srcExt = path.extname(sourcePath).toLowerCase();
  const isC = language === 'C' || language === 'C With O2' || srcExt === '.c';
  const compilerName = isC ? cfg.c : cfg.cpp;
  let extraInclude: string | undefined;
  // Only libc++ toolchains (MSVC/clang on Windows, Apple clang on macOS) lack GNU's
  // <bits/stdc++.h>. On Linux, clang normally uses libstdc++ and already has the real
  // header — adding our shim there would shadow it and may drop declarations.
  if (/clang/i.test(compilerName) && (isWindows || process.platform === 'darwin')) {
    extraInclude = await ensureBitsShim();
  }
  const plan = buildPlan(language, sourcePath, isWindows, cfg, extraInclude);
  const workRoot = await fs.promises.mkdtemp(path.join(baseTempDir(), 'nuaa-oj-'));
  const outDir = path.join(workRoot, 'bin');
  await fs.promises.mkdir(outDir, { recursive: true });
  const extra = cfg.timeLimitExtraMs;
  const totalStart = Date.now();

  const runCmd = plan.run('', '');
  if (!runCmd || !runCmd.command) {
    await fs.promises.rm(workRoot, { recursive: true, force: true }).catch(() => undefined);
    return { ok: false, language, cases: [], totalTimeMs: 0, skipped: `不支持的语言：${language}` };
  }

  try {
    if (plan.compile) {
      onProgress?.('正在编译…');
      const args = plan.compile.args(sourcePath, outDir);
      const comp = await runProcess(plan.compile.command, args, { cwd: outDir, timeoutMs: 30000 });
      if (comp.spawnError) {
        return {
          ok: false,
          language,
          cases: [],
          totalTimeMs: Date.now() - totalStart,
          skipped: `无法启动编译器「${plan.compile.command}」：${comp.spawnError}。请检查设置 nuaaOj.compiler.*（例如安装 g++ 并加入 PATH）。`,
        };
      }
      if (comp.timedOut || comp.code !== 0) {
        return {
          ok: false,
          language,
          cases: [],
          totalTimeMs: Date.now() - totalStart,
          compileError: (comp.stderr || comp.stdout || '编译失败').trim(),
        };
      }
    }

    const cases: CaseResult[] = [];
    if (filePack && filePack.samples.length) {
      for (let i = 0; i < filePack.samples.length; i++) {
        const sampleDir = path.join(workRoot, `case-${i + 1}`);
        cases.push(
          await runFilePackSample(
            filePack.samples[i],
            i + 1,
            sampleDir,
            plan,
            sourcePath,
            outDir,
            timeLimitMs,
            extra,
            onProgress,
            filePack.samples.length,
          ),
        );
      }
      return { ok: cases.every((c) => c.status === 'AC' || c.status === 'OK'), language, cases, totalTimeMs: Date.now() - totalStart };
    }
    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i];
      onProgress?.(`运行样例 ${i + 1}/${samples.length} …`);
      const { command, args } = plan.run(sourcePath, outDir);
      if (fileIO && fileIO.readFileName) {
        try { fs.writeFileSync(path.join(outDir, fileIO.readFileName), sample.input); } catch { /* ignore */ }
        try { fs.rmSync(path.join(outDir, fileIO.writeFileName), { force: true }); } catch { /* ignore */ }
      }
      const r = await runProcess(command, args, {
        cwd: outDir,
        stdin: fileIO ? undefined : sample.input,
        timeoutMs: timeLimitMs + extra,
      });
      let actual = r.stdout;
      if (fileIO && fileIO.writeFileName) {
        try { actual = fs.readFileSync(path.join(outDir, fileIO.writeFileName), 'utf8'); } catch { actual = ''; }
      }
      let status: CaseStatus;
      if (r.spawnError) status = 'RE';
      else if (r.timedOut) status = 'TLE';
      else if (r.code !== 0) status = 'RE';
      else status = judgeStatus(sample.output, actual);
      cases.push({
        index: i + 1,
        input: sample.input,
        expected: sample.output,
        actual,
        stderr: r.spawnError ? `${r.spawnError}\n${r.stderr}` : r.stderr,
        status,
        timeMs: r.timeMs,
      });
    }
    return { ok: cases.every((c) => c.status === 'AC'), language, cases, totalTimeMs: Date.now() - totalStart };
  } finally {
    fs.promises.rm(workRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

