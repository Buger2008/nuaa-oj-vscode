export interface Sample {
  input: string;
  output: string;
}

/** HOJ file-pack sample. File contents and stdin are base64-encoded. */
export interface FilePackSample {
  sampleId: string;
  inputs: Record<string, string>;
  stdin?: string;
  expected?: Record<string, string>;
  outputs?: string[];
  compare?: Record<string, string>;
  useSampleOracle?: boolean;
}

export interface FilePackInfo {
  version?: string;
  samples: FilePackSample[];
  fileLimit?: number;
}

/** Decode base64 in both the VS Code extension host and the Web extension host. */
export function base64ToBytes(b64: string | undefined | null): Uint8Array {
  const s = String(b64 || '');
  const g: any = globalThis as any;
  try {
    if (g.Buffer) return Uint8Array.from(g.Buffer.from(s, 'base64'));
    if (typeof atob === 'function') {
      const bin = atob(s);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
  } catch {
    /* fall through */
  }
  return new Uint8Array();
}

export function base64ToText(b64: string | undefined | null): string {
  try {
    return new TextDecoder().decode(base64ToBytes(b64));
  } catch {
    return '';
  }
}

function previewBytes(bytes: Uint8Array): string {
  let text = '';
  try {
    text = new TextDecoder().decode(bytes);
  } catch {
    return `<${bytes.length} bytes>`;
  }
  // Keep binary/odd payloads readable and bounded in the statement and test result.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return `<${bytes.length} bytes>`;
  return text.length > 4000 ? text.slice(0, 4000) + '…' : text;
}

/** Format a map of {name: base64 | {base64,size}} for display in test results. */
export function formatBase64Files(files: Record<string, any> | undefined, title = ''): string {
  if (!files || !Object.keys(files).length) return title ? `${title}：无` : '无';
  return Object.keys(files)
    .map((name) => {
      const value = files[name];
      const b64 = typeof value === 'string' ? value : value?.base64;
      const bytes = base64ToBytes(b64);
      return `--- ${name} ---\n${previewBytes(bytes)}`;
    })
    .join('\n');
}

function fileListText(files: Record<string, string> | undefined, title: string): string {
  return formatBase64Files(files, title);
}

/** Convert a file-pack sample into the simple Sample shape used by the existing UI. */
export function filePackSampleToSample(sample: FilePackSample): Sample {
  const input = fileListText(sample.inputs, '输入文件');
  const expected = sample.expected && Object.keys(sample.expected).length
    ? fileListText(sample.expected, '预期输出文件')
    : '预期输出：无（只运行程序，不判定）';
  return { input, output: expected };
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => safeFromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeFromCodePoint(parseInt(d, 10)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function safeFromCodePoint(cp: number): string {
  try {
    return String.fromCodePoint(cp);
  } catch {
    return '';
  }
}

/** Convert HOJ's `examples` HTML fragment into plain text. */
export function htmlToText(html: string | undefined | null): string {
  if (!html) return '';
  let s = html;
  s = s.replace(/<\s*br\s*\/?\s*>/gi, '\n');
  s = s.replace(/<\s*\/\s*p\s*>/gi, '\n');
  s = s.replace(/<\s*pre[^>]*>/gi, '').replace(/<\s*\/\s*pre\s*>/gi, '');
  s = decodeEntities(s);
  s = s.replace(/<[^>]+>/g, ''); // strip remaining tags
  return s.replace(/\r\n/g, '\n');
}

/**
 * Parse the HOJ `examples` field, which looks like:
 *   <input>1 5</input><output>6</output><input>10 20</input><output>30</output>
 * into an ordered list of input/output pairs.
 */
export function parseSamples(examples: string | undefined | null): Sample[] {
  if (!examples) return [];
  const samples: Sample[] = [];
  const pairRe = /<input[^>]*>([\s\S]*?)<\/input>\s*<output[^>]*>([\s\S]*?)<\/output>/gi;
  let m: RegExpExecArray | null;
  while ((m = pairRe.exec(examples)) !== null) {
    samples.push({ input: htmlToText(m[1]), output: htmlToText(m[2]) });
  }
  if (samples.length === 0) {
    // Fallback: separate inputs and outputs independently.
    const inputs = [...examples.matchAll(/<input[^>]*>([\s\S]*?)<\/input>/gi)].map((x) => htmlToText(x[1]));
    const outputs = [...examples.matchAll(/<output[^>]*>([\s\S]*?)<\/output>/gi)].map((x) => htmlToText(x[1]));
    for (let i = 0; i < Math.min(inputs.length, outputs.length); i++) {
      samples.push({ input: inputs[i], output: outputs[i] });
    }
  }
  return samples;
}
