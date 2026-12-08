import { useEffect, useMemo, useRef, useState } from 'react';
import { formatRelativeTime } from '../../lib/format';
import { t, useLocale } from '../../lib/i18n';
import { samePromptContent } from '../../lib/promptContent';
import type { Prompt, PromptRevision, VariableSpec } from '../../lib/types';
import { Button, Dialog, InfoBar } from '../../ui';
import { getState, selectCategories, useActions, useAppState } from '../store';
import { VARIABLE_KIND_OPTIONS } from '../prompts/editorModel';
import './RevisionHistoryDialog.css';

const restoreConflict = '다른 창에서 프롬프트가 수정되어 복원하지 못했어요. 최신 내용을 확인한 뒤 다시 시도해 주세요.';

const fields = {
  title: '제목', description: '한 줄 설명', usageNote: '언제 쓰나요', categoryId: '카테고리',
  tags: '태그', template: '템플릿', variables: '변수',
} as const;
type Field = keyof typeof fields;

function variableSignature(variables: VariableSpec[]) {
  return variables.map(({ name, kind, options, defaultValue, description, rememberLastInput }) =>
    JSON.stringify({ name, kind, options, defaultValue, description, rememberLastInput: rememberLastInput !== false })
  ).join('\n');
}

function changedFields(prompt: Prompt, revision: PromptRevision) {
  return (Object.keys(fields) as Field[]).filter(key => {
    if (key === 'variables') return variableSignature(prompt.variables) !== variableSignature(revision.variables);
    if (key === 'tags') return JSON.stringify(prompt.tags) !== JSON.stringify(revision.tags);
    return prompt[key] !== revision[key];
  });
}

type Mark = ' ' | '-' | '+';

function uniquePositions(lines: string[], start: number, end: number) {
  const positions = new Map<string, number>();
  for (let i = start; i < end; i++) positions.set(lines[i], positions.has(lines[i]) ? -1 : i);
  return positions;
}

// Keep the longest chain of unique matches whose positions increase in both documents.
function orderedAnchors(a: string[], fromA: number, endA: number, b: string[], fromB: number, endB: number) {
  const left = uniquePositions(a, fromA, endA);
  const right = uniquePositions(b, fromB, endB);
  type Anchor = { a: number; b: number; previous?: Anchor };
  const tails: Anchor[] = [];
  for (const [line, i] of left) {
    const j = right.get(line);
    if (i < 0 || j === undefined || j < 0) continue;
    let low = 0, high = tails.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (tails[mid].b < j) low = mid + 1;
      else high = mid;
    }
    tails[low] = { a: i, b: j, previous: tails[low - 1] };
  }
  const anchors: Anchor[] = [];
  let anchor: Anchor | undefined = tails[tails.length - 1];
  while (anchor) {
    anchors.push(anchor);
    anchor = anchor.previous;
  }
  return anchors.reverse();
}

function lineDiff(current: string, previous: string) {
  const split = (text: string) => text ? text.split(/\r\n|\n|\r/) : [];
  const a = split(current), b = split(previous);
  const chunks: { mark: Mark; lines: string[] }[] = [];
  function append(mark: Mark, line: string) {
    let chunk = chunks[chunks.length - 1];
    if (!chunk || chunk.mark !== mark) {
      chunk = { mark, lines: [] };
      chunks.push(chunk);
    }
    chunk.lines.push(mark + ' ' + line);
  }

  function compareSmall(startA: number, endA: number, startB: number, endB: number) {
    const stride = endB - startB + 1;
    const lengths = new Uint32Array((endA - startA + 1) * stride);
    const at = (x: number, y: number) => (x - startA) * stride + y - startB;
    for (let x = endA - 1; x >= startA; x--) {
      for (let y = endB - 1; y >= startB; y--) {
        const k = at(x, y);
        lengths[k] = a[x] === b[y] ? 1 + lengths[k + stride + 1] : Math.max(lengths[k + stride], lengths[k + 1]);
      }
    }
    let i = startA, j = startB;
    while (i < endA && j < endB) {
      if (a[i] === b[j]) {
        append(' ', a[i++]);
        j++;
      } else if (lengths[at(i + 1, j)] >= lengths[at(i, j + 1)]) {
        append('-', a[i++]);
      } else {
        append('+', b[j++]);
      }
    }
    while (i < endA) append('-', a[i++]);
    while (j < endB) append('+', b[j++]);
  }

  function compareRange(i: number, endA: number, j: number, endB: number, partition: boolean) {
    const suffixEnd = endA;
    while (i < endA && j < endB && a[i] === b[j]) {
      append(' ', a[i++]);
      j++;
    }
    while (i < endA && j < endB && a[endA - 1] === b[endB - 1]) {
      endA--;
      endB--;
    }
    if (i < endA && j < endB && (endA - i + 1) * (endB - j + 1) <= 500_000) {
      compareSmall(i, endA, j, endB);
    } else if (partition && i < endA && j < endB) {
      for (const anchor of orderedAnchors(a, i, endA, b, j, endB)) {
        if (i < anchor.a || j < anchor.b) compareRange(i, anchor.a, j, anchor.b, false);
        append(' ', a[anchor.a]);
        i = anchor.a + 1;
        j = anchor.b + 1;
      }
      compareRange(i, endA, j, endB, false);
    } else {
      while (i < endA) append('-', a[i++]);
      while (j < endB) append('+', b[j++]);
    }
    for (let k = endA; k < suffixEnd; k++) append(' ', a[k]);
  }
  compareRange(0, a.length, 0, b.length, true);
  return chunks;
}

interface Props { prompt: Prompt; onClose(): void }

function contextLines(lines: string[], before: boolean, after: boolean) {
  const leading = before ? 2 : 0;
  const trailing = after ? 2 : 0;
  if (lines.length <= leading + trailing) return lines;
  return [...lines.slice(0, leading), '…', ...(trailing ? lines.slice(-trailing) : [])];
}

function Comparison({ prompt, revision }: { prompt: Prompt; revision: PromptRevision }) {
  const categories = useAppState(selectCategories);
  const diff = useMemo(() => lineDiff(prompt.template, revision.template), [prompt.template, revision.template]);
  const [changesOnly, setChangesOnly] = useState(false);
  const changed = changedFields(prompt, revision);
  const missingCategory = !categories.some(category => category.id === revision.categoryId);
  function display(item: Prompt | PromptRevision, key: Field) {
    if (key === 'categoryId') return categories.find(category => category.id === item.categoryId)?.name ?? item.categoryId;
    if (key === 'tags') return item.tags.map(tag => '#' + tag).join(' ');
    if (key === 'variables') return item.variables.map(variable => [
      '{{' + variable.name + '}}',
      VARIABLE_KIND_OPTIONS.find(option => option.value === variable.kind)?.label,
      variable.options.length && t("선택지") + ' ' + variable.options.join(', '),
      variable.defaultValue && t("기본값") + ' ' + variable.defaultValue,
      variable.description && t("입력 힌트") + ' ' + variable.description,
      t("마지막 입력 기억") + (variable.rememberLastInput === false ? ' ☐' : ' ☑'),
    ].filter(Boolean).join(' · ')).join('\n');
    return item[key];
  }
  return <section className="pb-history__comparison" tabIndex={0} role="region" aria-label={t("버전 비교")}>
    <div className="pb-history__heading">
      <h3>{t("현재 버전과 비교")}</h3>
      {changed.includes('template') && <Button size="sm" onClick={() => setChangesOnly(value => !value)}>
        {changesOnly ? t("전체 줄 보기") : t("변경된 줄만 보기")}
      </Button>}
    </div>
    {!changed.length && <p>{t("변경 없음")}</p>}
    <dl>{changed.filter(key => key !== 'template').map(key => <div key={key}>
      <dt>{t(fields[key])}</dt>
      <dd>{key === 'categoryId' && missingCategory
        ? t("삭제된 카테고리 ({0}) — 복원 시 현재 카테고리({1})가 유지돼요.", revision.categoryId, display(prompt, key))
        : <><del>{display(prompt, key) || '—'}</del>{' → '}<ins>{display(revision, key) || '—'}</ins></>}</dd>
    </div>)}</dl>
    <h4>{t("템플릿")}</h4>
    <pre className="pb-history__diff">{diff.map(({ mark, lines }, index) =>
      <span key={index} data-mark={mark}>{(changesOnly && mark === ' ' && diff.length > 1
        ? contextLines(lines, index > 0, index < diff.length - 1) : lines).join('\n')}</span>
    )}</pre>
  </section>;
}

function RevisionSession({ prompt, onClose }: Props) {
  const locale = useLocale();
  const actions = useActions();
  const library = useAppState(state => state.library, Object.is);
  const [checked, setChecked] = useState<{ library: typeof library; attempt: number }>();
  const [baselinePrompt, setBaselinePrompt] = useState(prompt);
  const [externalEdit, setExternalEdit] = useState(false);
  const [revisions, setRevisions] = useState<PromptRevision[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [selectedId, setSelectedId] = useState('');
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(false);
  // Keep the displayed comparison and expected write together, including on usage-only updates.
  if (prompt !== baselinePrompt && !samePromptContent(prompt, baselinePrompt)) {
    setBaselinePrompt(prompt);
    setRevisions(null);
    setLoadError(false);
    setRestoreError(false);
    setExternalEdit(true);
  }
  useEffect(() => {
    mounted.current = true;
    // Replacing the browser library with identical bytes only signals the separate history key.
    function historyChanged(event: StorageEvent) {
      if (event.key === 'promptbox.revisions.v1') setAttempt(n => n + 1);
    }
    window.addEventListener('storage', historyChanged);
    return () => {
      mounted.current = false;
      window.removeEventListener('storage', historyChanged);
    };
  }, []);
  useEffect(() => {
    let active = true;
    setLoadError(false);
    void actions.listPromptRevisions(baselinePrompt.id).then(items => {
      if (!active) return;
      const recent = items.slice(0, 10);
      setRevisions(recent);
      setChecked({ library, attempt });
      setSelectedId(id => recent.some(item => item.id === id) ? id : recent[0]?.id ?? '');
    }).catch(() => { if (active) setLoadError(true); });
    return () => { active = false; };
  }, [actions, baselinePrompt, library, attempt]);
  const selected = revisions?.find(item => item.id === selectedId);
  const canRestore = selected !== undefined && checked?.library === library && checked?.attempt === attempt && !loadError && !restoring;
  async function restore() {
    if (!selected || !canRestore || pending.current) return;
    pending.current = true;
    setRestoring(true);
    setRestoreError(false);
    function failed(error?: unknown) {
      if (!mounted.current) return;
      // Newer content and a backend conflict can each invalidate this comparison.
      const state = getState();
      const latest = state.library?.prompts.find(item => item.id === baselinePrompt.id);
      const message = error instanceof Error ? error.message : error;
      const conflict = message === restoreConflict || message === t(restoreConflict)
        || Boolean(latest && !samePromptContent(latest, baselinePrompt));
      if (conflict) setExternalEdit(true);
      setRestoreError(!conflict);
      setRevisions(null);
      setLoadError(false);
      setAttempt(n => n + 1);
    }
    try {
      let failureReason: string | undefined;
      const restored = await actions.restorePromptRevision(baselinePrompt.id, selected.id, baselinePrompt, message => { failureReason = message; });
      if (mounted.current) {
        if (restored) onClose();
        else failed(failureReason);
      }
    } catch (error) {
      failed(error);
    } finally {
      pending.current = false;
      if (mounted.current) setRestoring(false);
    }
  }
  return <Dialog open title={t("버전 기록")} onClose={() => { if (!pending.current) onClose(); }} width={720} closeLabel={t("닫기")}
    primary={{ label: restoring ? t("복원하는 중...") : t("이 버전으로 복원"), disabled: !canRestore, onClick: restore }}>
    {externalEdit && revisions && <InfoBar severity="informational"
      title={t("다른 창에서 프롬프트가 수정돼 최신 기록을 다시 불러왔어요. 변경 내용을 확인한 뒤 복원해 주세요.")} />}
    {loadError ? <div role="alert">{t("버전 기록을 불러오지 못했어요")}{' '}
      <Button size="sm" onClick={() => { setLoadError(false); setAttempt(n => n + 1); }}>{t("다시 시도")}</Button>
    </div> : !revisions ? <p role="status">{t("버전 기록을 불러오는 중...")}</p>
      : !revisions.length ? <div><p>{t("아직 저장된 이전 기록이 없어요.")}</p>
        <p>{t("프롬프트를 편집해 저장하면 최근 10개 버전이 자동으로 보관돼요.")}</p></div>
      : <div className="pb-history">
        <section><h3>{t("저장된 이전 버전 ({0})", revisions.length)}</h3>
          <div className="pb-history__versions">{revisions.map(item => {
            const changed = changedFields(baselinePrompt, item);
            const date = new Date(item.savedAt);
            const validDate = Number.isFinite(item.savedAt) && !Number.isNaN(date.getTime());
            return <button type="button" key={item.id} aria-pressed={selectedId === item.id} disabled={restoring}
              onClick={() => { setSelectedId(item.id); setRestoreError(false); }}>
              {validDate ? <>
                <strong>{formatRelativeTime(item.savedAt)}</strong>
                <time dateTime={date.toISOString()}>{date.toLocaleString(locale)}</time>
              </> : <strong>{t("시각 확인 불가")}</strong>}
              <span className="pb-history__badges">{changed.length
                ? changed.map(key => <small key={key}>{t(fields[key])}</small>) : t("변경 없음")}</span>
            </button>;
          })}</div>
        </section>
        {selected && <Comparison prompt={baselinePrompt} revision={selected} />}
      </div>}
    {restoreError && <p role="alert">{t("버전을 복원하지 못했어요")}</p>}
  </Dialog>;
}

export function RevisionHistoryDialog({ open, prompt, onClose }: Props & { open: boolean }) {
  return open ? <RevisionSession key={prompt.id} prompt={prompt} onClose={onClose} /> : null;
}
