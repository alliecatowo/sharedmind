import { BrokerError } from './contracts';
import { decrypt, encrypt } from './crypto';
import type { BrokerEnv } from './db';

const format = 'bge-small-en-ea104da-cls-passages-q8-v1';
const dimensions = 384;
const maxPassages = 8;
const maxPassageBytes = 480;
const minimumSemanticSimilarity = 0.55;
const ignored = new Set(
  'a an and are as at be by did do does for from how i in is it me my of on our the to was we were what which who why with would'.split(
    ' ',
  ),
);

export type SearchDocument = {
  id: string;
  title: string;
  text: string;
  url: string;
  kind: 'memory' | 'brief' | 'decision' | 'task' | 'note';
  authorHandle: string | null;
  editorHandle?: string | null;
  version: string | number;
  cacheVersion: string;
  cached: string | null;
};

function words(text: string) {
  return (
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

function lexicalScore(doc: SearchDocument, terms: string[]) {
  if (!terms.length) return 0;
  const title = new Set(doc.kind === 'memory' ? words(doc.title) : []);
  const body = new Set(words(doc.text));
  const coverage = terms.filter((term) => title.has(term) || body.has(term)).length / terms.length;
  return coverage * 0.8 + (terms.filter((term) => title.has(term)).length / terms.length) * 0.2;
}

function excerpt(text: string, terms: string[], passageStart = 0) {
  const length = 360;
  if (text.length <= length) return text;
  const lower = text.toLowerCase();
  const offsets = terms.map((term) => lower.indexOf(term)).filter((index) => index >= 0);
  const target = offsets.length ? Math.max(0, Math.min(...offsets) - 80) : Math.max(0, passageStart);
  let start = Math.min(target, text.length - length);
  if (/[\uDC00-\uDFFF]/u.test(text[start]!)) start--;
  let end = start + length;
  if (/[\uD800-\uDBFF]/u.test(text[end - 1]!)) end--;
  return text.slice(start, end);
}

type Passage = { text: string; offset: number };
function passages(doc: SearchDocument): Passage[] {
  // Partition all characters, preferring whitespace near the token boundary.
  const prefix = doc.kind === 'memory' ? doc.title + '\n' : '';
  const text = prefix + doc.text;
  const parts: Passage[] = [];
  let start = 0;
  while (start < text.length) {
    let end = start;
    let boundary = start;
    let bytes = 0;
    while (end < text.length) {
      const point = text.codePointAt(end)!;
      const width = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
      if (bytes + width > maxPassageBytes) break;
      bytes += width;
      end += point > 0xffff ? 2 : 1;
      if (bytes >= maxPassageBytes - 48 && /\s/u.test(text[end - 1]!)) boundary = end;
    }
    if (end < text.length && boundary > start) end = boundary;
    parts.push({ text: text.slice(start, end), offset: Math.max(0, start - prefix.length) });
    start = end;
  }
  if (parts.length < 3) return parts;
  // Fill the encrypted cache progressively across the document. The first
  // request covers the beginning, end and middle of a long project entry.
  const last = parts.length - 1;
  const ordered = [parts[0]!, parts[last]!];
  const gaps: [number, number][] = [[0, last]];
  for (const [left, right] of gaps) {
    if (right - left < 2) continue;
    const middle = Math.floor((left + right) / 2);
    ordered.push(parts[middle]!);
    gaps.push([left, middle], [middle, right]);
  }
  return ordered;
}

function unit(vector: ArrayLike<number>) {
  if (vector.length !== dimensions) throw new Error('Unexpected embedding dimensions.');
  let sum = 0;
  for (let i = 0; i < vector.length; i++) sum += vector[i]! ** 2;
  if (!Number.isFinite(sum) || sum <= 0) throw new Error('Invalid embedding.');
  const norm = Math.sqrt(sum);
  return Float32Array.from(vector, (value) => value / norm);
}

function cacheKey(doc: SearchDocument) {
  return ['embedding', format, doc.kind, doc.id, doc.cacheVersion].join(':');
}

async function readVectors(env: BrokerEnv, doc: SearchDocument, count: number) {
  if (!doc.cached?.startsWith(format + ':')) return [];
  const raw = await decrypt(env.CONTENT_KEY, cacheKey(doc), doc.cached.slice(format.length + 1));
  const bytes = Int8Array.from(Buffer.from(raw, 'base64'));
  const filled = bytes.length / dimensions;
  if (!Number.isInteger(filled) || filled > count) return [];
  return Array.from({ length: filled }, (_, i) => unit(bytes.subarray(i * dimensions, (i + 1) * dimensions)));
}

async function encryptVectors(env: BrokerEnv, doc: SearchDocument, vectors: Float32Array[]) {
  const bytes = new Int8Array(vectors.length * dimensions);
  vectors.forEach((row, i) => {
    for (let j = 0; j < dimensions; j++) bytes[i * dimensions + j] = Math.round(row[j]! * 127);
  });
  return (
    format +
    ':' +
    (await encrypt(env.CONTENT_KEY, cacheKey(doc), Buffer.from(bytes.buffer).toString('base64')))
  );
}

export const semanticFallbackReasons = [
  'timed_out', 'temporarily_unavailable', 'rate_limited', 'unavailable',
] as const;
type SemanticFallback = (typeof semanticFallbackReasons)[number];
type Match = { similarity: number; offset: number };
type Inference = {
  matches: Map<string, Match>;
  partial: number;
  fallback?: SemanticFallback;
  updates: { doc: SearchDocument; ciphertext: string }[];
};

async function semanticScores(
  env: BrokerEnv,
  account: string,
  query: string,
  docs: SearchDocument[],
  checkCurrent: () => Promise<void>,
): Promise<Inference> {
  const empty = (fallback?: SemanticFallback): Inference => ({
    matches: new Map(), partial: 0, updates: [], fallback,
  });
  if (!docs.length || !env.SEARCH_EMBEDDINGS) return empty();
  let deadline: AbortSignal | undefined;
  try {
    if (env.SEARCH_LIMITER && !(await env.SEARCH_LIMITER.limit({ key: account })).success)
      return empty('rate_limited');
    const inputs = ['Represent this sentence for searching relevant passages: ' + query];
    const sources = [];
    for (const doc of docs) {
      const parts = passages(doc);
      const vectors = await readVectors(env, doc, parts.length);
      const start = inputs.length;
      const missing = parts.slice(vectors.length, vectors.length + 1 + maxPassages - start);
      inputs.push(...missing.map((part) => part.text));
      if (vectors.length || missing.length) sources.push({ doc, parts, vectors, start, end: inputs.length });
    }
    await checkCurrent();
    deadline = AbortSignal.timeout(18_000);
    const request = new Request('https://embedding.internal/embed', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: inputs }),
      signal: deadline,
      redirect: 'manual',
    });
    const response = await env.SEARCH_EMBEDDINGS.getByName('context-search').fetch(request);
    if (!response.ok) {
      if (response.status === 429) return empty('rate_limited');
      if ([502, 503, 504].includes(response.status)) return empty('temporarily_unavailable');
      return empty('unavailable');
    }
    const reply = (await response.json()) as { data?: number[][] };
    deadline = undefined;
    if (!Array.isArray(reply.data) || reply.data.length !== inputs.length) return empty('unavailable');
    const result = reply.data.map(unit);
    const queryVector = result[0]!;
    const output = empty();
    for (const { doc, parts, vectors, start, end } of sources) {
      const rows = [...vectors, ...result.slice(start, end)];
      if (end > start) output.updates.push({ doc, ciphertext: await encryptVectors(env, doc, rows) });
      if (rows.length < parts.length) output.partial++;
      let best: Match = { similarity: -1, offset: 0 };
      rows.forEach((row, index) => {
        let similarity = 0;
        for (let i = 0; i < dimensions; i++) similarity += row[i]! * queryVector[i]!;
        if (similarity > best.similarity) best = { similarity, offset: parts[index]!.offset };
      });
      output.matches.set(doc.id, best);
    }
    return output;
  } catch (error) {
    if (error instanceof BrokerError) throw error;
    // Provider errors can include input text. Keep them out of logs and
    // retain whole-document keyword retrieval when inference is unavailable.
    return empty(deadline?.aborted ? 'timed_out' : 'unavailable');
  }
}

export async function rankDocuments(
  env: BrokerEnv,
  account: string,
  query: string,
  limit: number,
  docs: SearchDocument[],
  checkCurrent: () => Promise<void>,
) {
  const terms = [...new Set(words(query).filter((word) => !ignored.has(word)))];
  const lexical = new Map(docs.map((doc) => [doc.id, lexicalScore(doc, terms)]));
  const ordered = [...docs].sort((a, b) => lexical.get(b.id)! - lexical.get(a.id)!);
  const { matches, updates, partial, fallback } = await semanticScores(
    env, account, query, ordered, checkCurrent,
  );
  const ranked = ordered
    .flatMap((doc) => {
      const keyword = lexical.get(doc.id)!;
      const match = matches.get(doc.id);
      const similarity = match?.similarity ?? 0;
      if (!keyword && similarity < minimumSemanticSimilarity) return [];
      return [
        { doc, offset: match?.offset, score: keyword * 0.4 + (Math.max(0, similarity - 0.42) / 0.58) * 0.6 },
      ];
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  return {
    updates,
    response: {
      method: matches.size ? ('hybrid' as const) : ('keyword' as const),
      searchedCount: docs.length,
      semanticCount: matches.size,
      ...(fallback ? { semanticFallback: fallback } : {}),
      ...(partial ? { partialSemanticCount: partial } : {}),
      results: ranked.map(({ doc, offset }) => ({
        id: doc.id,
        title: doc.title,
        text: excerpt(doc.text, terms, offset),
        kind: doc.kind,
        url: doc.url,
        version: doc.version,
        authorHandle: doc.authorHandle,
        ...(doc.editorHandle !== undefined ? { editorHandle: doc.editorHandle } : {}),
      })),
    },
  };
}
