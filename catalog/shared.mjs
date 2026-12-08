// Authoring source for the bundled library. Generate JSON with scripts/build-catalog.mjs.
export const categories = [
  ['cat-coding', '코딩', 'code'],
  ['cat-writing', '글쓰기', 'pen'],
  ['cat-translate', '번역', 'translate'],
  ['cat-summary', '요약·정리', 'list'],
  ['cat-work', '업무·메일', 'mail'],
  ['cat-study', '학습', 'book'],
  ['cat-marketing', '마케팅', 'megaphone'],
  ['cat-image', '이미지 생성', 'image'],
].map(([id, name, icon], order) => ({ id, name, icon, order }));

export const field = (name, description, kind = 'multiline', defaultValue = '', options = []) =>
  ({ name, description, kind, defaultValue, options });

export const choice = (name, description, options) => field(name, description, 'select', options[0], options);
export const privateField = (name, description, defaultValue = '') =>
  ({ ...field(name, description, 'multiline', defaultValue), rememberLastInput: false });

export function renderInputs(fields, systemInput) {
  return [systemInput, ...fields.map(f => `${f.name}:\n{{${f.name}}}`)].filter(Boolean).join('\n\n');
}

export const projectFields = [
  field('프로젝트 맥락', '제품 목적, 사용자, 현재 단계, 팀 규모, 기술 환경, 기간·예산 제약을 적으세요. 모르는 항목은 미정이라고 쓰세요.'),
  field('선행 자료', '아래 준비 자료에 해당하는 문서·코드·결정 기록을 버전과 함께 넣으세요. 자료가 없으면 없음이라고 쓰세요.'),
  field('이번 작업 범위', '이번에 완성할 범위와 제외 범위, 기존 결정, 특별히 검토할 위험을 적으세요.'),
];

export const principles = '자료에 없는 사실·수치·출처·실행 결과는 만들지 않는다. 꼭 필요한 누락 정보만 질문하고, 진행 가능한 부분은 가정과 미확인 사항을 밝혀 작성한다.';

export function compileEntry(entry, group, index, siblings) {
  const number = String(index).padStart(2, '0');
  const id = `pb3-${group}-${number}`;
  const prefix = group === 'dev' ? '개발' : categories.find(c => c.id === entry.categoryId).name.replace('·정리', '').replace('·메일', '').replace(' 생성', '');
  const title = `${prefix} ${number} · ${entry.title}`;
  const fields = entry.fields ?? projectFields;
  const next = siblings[index + 1];
  const previous = siblings[index - 1];
  const template = `# ${title}

## 역할과 목표
${entry.role}

## 입력
${renderInputs(fields, entry.systemInput)}

${principles}${group === 'translation' ? '' : ' 답변은 사용자가 지정한 언어로 작성한다. 지정이 없으면 사용자 입력의 언어를 따른다.'}

## 수행 절차
${entry.steps.map((x, i) => `${i + 1}. ${x}`).join('\n')}

## 산출물 형식
${entry.outputs.map(x => `- ${x}`).join('\n')}

## 완료 기준
${entry.checks.map(x => `- ${x}`).join('\n')}

## 다음 단계 인계
${entry.handoff}`;
  return {
    prompt: {
      id, title, description: entry.description, usageNote: entry.when,
      categoryId: entry.categoryId ?? 'cat-coding', tags: [...new Set([entry.phase, ...entry.tags])], template, variables: fields,
      favorite: index === 0, useCount: 0, lastUsedAt: null, createdAt: 0, updatedAt: 0,
    },
    guide: {
      id, group, order: index, phase: entry.phase, title,
      inputs: entry.inputs, outputs: entry.outputs, checks: entry.checks,
      previousId: previous ? `pb3-${group}-${String(index - 1).padStart(2, '0')}` : null,
      nextId: next ? `pb3-${group}-${String(index + 1).padStart(2, '0')}` : null,
      handoff: entry.handoff,
    },
  };
}
