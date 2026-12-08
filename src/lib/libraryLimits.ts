export const STORAGE_KEY = 'promptbox.library.v1';
/** What `pickExportPath()` returns in a browser; `exportLibrary` then downloads. */
export const BROWSER_DOWNLOAD_PATH = 'browser-download';
/** Prefix of what `pickImportPath()` returns in a browser: `browser-file:<name>`. */
export const BROWSER_FILE_PREFIX = 'browser-file:';
export const EXPORT_FILE_NAME = 'promptbox-backup.json';

export const TITLE_MAX_CHARS = 200;
export const CATEGORY_NAME_MAX_CHARS = 40;
export const MAX_TAGS = 20;

/** Import limits (docs/ARCHITECTURE.md → Robustness). */
export const IMPORT_LIMITS = {
  /** Size of the file in UTF-8 bytes (20 MB). */
  maxBytes: 20 * 1024 * 1024,
  maxCategories: 500,
  maxPrompts: 20_000,
  maxTemplateChars: 100_000,
  /** Every other text field: ids, description, usage note, tags, variable texts. */
  maxTextChars: 2_000,
  maxVariables: 50,
  maxVariableOptions: 200,
} as const;

/** User-facing error messages — identical to the Rust backend's. */
export const MESSAGES = {
  titleRequired: '제목을 입력하세요.',
  templateRequired: '템플릿을 입력하세요.',
  titleTooLong: '제목은 200자 이하로 입력하세요.',
  categoryNotFound: '카테고리를 찾을 수 없어요.',
  promptNotFound: '프롬프트를 찾을 수 없어요.',
  duplicateVariable: (name: string) => `변수 이름이 중복됐어요: ${name}`,
  categoryNameRequired: '카테고리 이름을 입력하세요.',
  categoryNameTooLong: '카테고리 이름은 40자 이하로 입력하세요.',
  categoryNameTaken: '같은 이름의 카테고리가 이미 있어요.',
  lastCategory: '마지막 카테고리는 삭제할 수 없어요.',
  invalidMoveTarget: '옮길 카테고리를 다시 골라주세요.',
  invalidImportFile: '가져올 파일 형식이 올바르지 않아요.',
  importTooLarge: '가져올 파일이 너무 커요. 20MB 이하만 가져올 수 있어요.',
  // upsert_prompt enforces the import limits too, so every export can be imported again.
  templateTooLong: '템플릿은 100,000자 이하로 입력하세요.',
  tooManyVariables: '변수는 50개까지 쓸 수 있어요.',
  descriptionTooLong: '한 줄 설명은 2,000자 이하로 입력하세요.',
  usageNoteTooLong: '‘언제 쓰나요’는 2,000자 이하로 입력하세요.',
  tagTooLong: '태그는 2,000자 이하로 입력하세요.',
  variableNameTooLong: '변수 이름은 2,000자 이하로 입력하세요.',
  defaultValueTooLong: '기본값은 2,000자 이하로 입력하세요.',
  variableHintTooLong: '입력 힌트는 2,000자 이하로 입력하세요.',
  optionTooLong: '선택지는 2,000자 이하로 입력하세요.',
  tooManyVariableOptions: '선택지는 200개까지 넣을 수 있어요.',
  promptIdTooLong: '프롬프트 ID는 2,000자 이하로 입력하세요.',
  categoryIdTooLong: '카테고리 ID는 2,000자 이하로 입력하세요.',
  tooManyPrompts: '프롬프트는 20,000개까지 저장할 수 있어요.',
  tooManyCategories: '카테고리는 500개까지 저장할 수 있어요.',
  libraryTooLarge: '라이브러리는 백업 파일 기준 20MB 이하로 저장할 수 있어요.',
} as const;
