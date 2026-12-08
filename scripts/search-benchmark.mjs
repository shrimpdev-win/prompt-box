// From the repository root: node scripts/search-benchmark.mjs
// Compares the previous text matcher (6b63c36) with the current implementation.
// For the two variable filters the baseline additionally parses each template without a cache.
// Run without other test/build jobs for comparable times. This measures filter
// + recent sort only, not rendering, disk loading or the first JS module load.
// Results: qa-artifacts/search-performance.json (ignored runtime artifact).
import { mkdirSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { createServer } from 'vite';

async function loadModules() {
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    return await Promise.all([vite.ssrLoadModule('/src/lib/search.ts'), vite.ssrLoadModule('/src/lib/template.ts')]);
  } finally {
    await vite.close();
  }
}
const [improved, { parseVariables }] = await loadModules();
// Keep the original algorithm here so comparison remains reproducible after
// the optimized implementation lands, without requiring a git checkout.
const normalize = (text) => text.normalize('NFC').toLowerCase().replace(/\s+/g, '');
const consonants = /^[ㄱ-ㅎ]+$/;
const initials = ['ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
function toChoseong(text) {
  let out = '';
  for (const ch of text.normalize('NFC')) {
    const code = ch.codePointAt(0) ?? 0;
    out += code >= 0xac00 && code <= 0xd7a3 ? initials[Math.floor((code - 0xac00) / (21 * 28))] : ch;
  }
  return normalize(out);
}
const baseline = {
  createQueryMatcher(query) {
    const requiresVariables = query === 'var:true' || query.startsWith('var:true ');
    const text = requiresVariables ? query.slice('var:true'.length).trim() : query;
    return (prompt, category) => (!requiresVariables || parseVariables(prompt.template).length > 0)
      && baseline.matchesQuery(prompt, text, category);
  },
  matchesQuery(prompt, query, categoryName) {
    const q = normalize(query);
    if (!q) return true;
    const fields = [prompt.title, prompt.description, prompt.usageNote, prompt.template, ...prompt.tags];
    if (categoryName) fields.push(categoryName);
    if (fields.some((field) => normalize(field).includes(q))) return true;
    return consonants.test(q) && [prompt.title, ...prompt.tags].some((field) => toChoseong(field).includes(q));
  },
  // Sorting is unchanged; use the same comparator in both cases.
  sortPrompts: improved.sortPrompts,
};
const examples = [
  ['코드 리뷰 요청', '개발', 'React', 'Review the supplied pull request carefully. Check correctness, error handling, accessibility, concurrency and performance. Explain the highest priority risks with a concrete reproduction and suggest a small focused fix.'],
  ['회의록 요약 정리', '업무', '회의', 'Summarize these meeting notes. Identify decisions, open questions and assigned actions. Include owners and deadlines when available. Preserve the original meaning and clearly separate decisions from suggestions.'],
  ['고객 문의 답변', '고객 지원', '응대', 'Draft a considerate response to this customer question. Acknowledge the issue, give specific steps, and ask for missing information only when needed. Avoid promises that the supplied context cannot support.'],
  ['블로그 초안 작성', '마케팅', '콘텐츠', 'Create a useful article outline and introduction for the supplied audience. Use concrete examples, clear language and a logical structure. Explain tradeoffs and avoid unsupported statistics or invented quotations.'],
  ['영어 문장 번역', '언어', 'English', 'Translate the supplied document into natural English. Preserve meaning, product names, examples and formatting. Keep technical terms consistent throughout and explain ambiguous phrases only when necessary.'],
  ['자료 조사 질문', '연구', '분석', 'Prepare research questions for this topic. Define the audience and scope, identify assumptions, and propose measurable evaluation criteria. Distinguish known facts from hypotheses and list the evidence needed.'],
  ['까다로운 오류 분석', '문제 해결', 'TypeScript', 'Analyze this error report and identify likely causes. Prioritize reproducible diagnostics and small experiments. Describe how to verify each fix and avoid changing unrelated behavior. Note any missing details.'],
  ['주간 계획 만들기', '개인', '일정', 'Turn these goals into a realistic weekly plan. Consider existing commitments, dependencies and available time. Break large tasks into specific next actions and reserve room for review and unexpected work.'],
];
const categories = new Map(examples.map((e, i) => [`c${i}`, e[1]]));
const prompts = Array.from({ length: 20_000 }, (_, i) => {
  const [title, , tag, body] = examples[i % examples.length];
  const fields = i % 5 === 0 ? '날짜: {{@오늘}}' : '대상: {{주제}}\n참고 자료: {{자료}}';
  return {
    id: `p${i}`, title: `${title} ${i}`, description: `프로젝트 ${i % 25} 작업 도우미`,
    usageNote: '결과를 확인하고 필요한 부분을 조정하세요.', categoryId: `c${i % examples.length}`,
    tags: [tag, `team-${i % 12}`], template: `${body}\n${fields}\n참조 번호: ${i}`,
    variables: [], favorite: i % 7 === 0, useCount: i % 20, lastUsedAt: i % 4 ? i : null,
    createdAt: i, updatedAt: i,
  };
});
const queries = ['코', '코드', '코드리', '코드리뷰', 'ㅋ', 'ㅋㄷ', 'ㅋㄷㄹㅂ', 'React', 'review risks', '마케팅', '{{주제}}', '없는검색어',
  'var:true', 'var:true ㅋㄷㄹㅂ'];
function search(engine, data, query) {
  const matches = engine.createQueryMatcher(query);
  const result = data.filter((p) => matches(p, categories.get(p.categoryId)));
  return engine.sortPrompts(result, 'recent');
}
const matchCounts = {};
for (const query of queries) {
  const oldIds = search(baseline, prompts, query).map((p) => p.id);
  const newIds = search(improved, prompts, query).map((p) => p.id);
  if (JSON.stringify(oldIds) !== JSON.stringify(newIds)) throw new Error(`Mismatch: ${query}`);
  matchCounts[query] = newIds.length;
}
if (matchCounts['var:true'] !== 16000 || matchCounts['var:true ㅋㄷㄹㅂ'] !== 2000)
  throw new Error('Variable filter results do not match the benchmark corpus');
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const samples = { baseline: [], improved: [] };
const perQuery = Object.fromEntries(queries.map((q) => [q, { baseline: [], improved: [] }]));
for (let round = 0; round < 9; round++) {
  for (const [name, engine] of round % 2 ? [['improved', improved], ['baseline', baseline]] : [['baseline', baseline], ['improved', improved]]) {
    let total = 0;
    for (const query of queries) {
      const start = performance.now();
      search(engine, prompts, query);
      const ms = performance.now() - start;
      total += ms;
      perQuery[query][name].push(ms);
    }
    samples[name].push(total);
  }
}
const cold = { baseline: [], improved: [] };
for (let round = 0; round < 7; round++) {
  for (const [name, engine] of [['baseline', baseline], ['improved', improved]]) {
    const fresh = prompts.map((p) => ({ ...p, tags: [...p.tags] }));
    const start = performance.now();
    search(engine, fresh, '코');
    cold[name].push(performance.now() - start);
  }
}
const round = (n) => Number(n.toFixed(2));
const report = {
  node: process.version, platform: process.platform, prompts: prompts.length,
  corpusBytes: Buffer.byteLength(JSON.stringify(prompts)), rounds: 9, queries, matchCounts,
  scope: '20,000-prompt filter plus recent sort; same results for all queries; no DOM rendering',
  warmSequenceMedianMs: { baseline: round(median(samples.baseline)), improved: round(median(samples.improved)) },
  coldFirstQueryMedianMs: { baseline: round(median(cold.baseline)), improved: round(median(cold.improved)) },
  perQueryMedianMs: Object.fromEntries(Object.entries(perQuery).map(([query, times]) => [query, {
    baseline: round(median(times.baseline)), improved: round(median(times.improved)),
  }])),
};
console.log(JSON.stringify(report, null, 2));
mkdirSync('qa-artifacts', { recursive: true });
writeFileSync('qa-artifacts/search-performance.json', JSON.stringify(report, null, 2));
