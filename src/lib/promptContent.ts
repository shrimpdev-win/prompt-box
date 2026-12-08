import type { Prompt } from './types';

/** Compare editable content, independent of usage and favorite changes in another window. */
export function samePromptContent(a: Prompt, b: Prompt): boolean {
  const content = (p: Prompt) => [
    p.id,
    p.title,
    p.description,
    p.usageNote,
    p.categoryId,
    p.tags,
    p.template,
    p.variables.map((v) => [v.name, v.kind, v.options, v.defaultValue, v.description, v.rememberLastInput !== false]),
  ];
  return JSON.stringify(content(a)) === JSON.stringify(content(b));
}

export const EDIT_CONFLICT = '다른 창에서 프롬프트가 변경되거나 삭제됐어요. 작성한 내용을 사본으로 저장해 주세요.';
