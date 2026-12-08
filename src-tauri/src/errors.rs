//! User-facing (Korean) messages returned by commands.
//!
//! The frontend shows these strings as-is, and its in-browser mock backend
//! (`src/lib/mockBackend.ts`) uses the same wording, so keep them in sync
//! with the contract in `docs/ARCHITECTURE.md`.

use std::fmt::Display;
use std::io;

pub const TITLE_REQUIRED: &str = "제목을 입력하세요.";
pub const TEMPLATE_REQUIRED: &str = "템플릿을 입력하세요.";
pub const TITLE_TOO_LONG: &str = "제목은 200자 이하로 입력하세요.";
pub const CATEGORY_NOT_FOUND: &str = "카테고리를 찾을 수 없어요.";
pub const PROMPT_NOT_FOUND: &str = "프롬프트를 찾을 수 없어요.";
pub const CATEGORY_NAME_REQUIRED: &str = "카테고리 이름을 입력하세요.";
pub const CATEGORY_NAME_TOO_LONG: &str = "카테고리 이름은 40자 이하로 입력하세요.";
pub const CATEGORY_NAME_TAKEN: &str = "같은 이름의 카테고리가 이미 있어요.";
pub const LAST_CATEGORY: &str = "마지막 카테고리는 삭제할 수 없어요.";
pub const INVALID_MOVE_TARGET: &str = "옮길 카테고리를 다시 골라주세요.";
pub const IMPORT_UNREADABLE: &str = "가져올 파일을 읽을 수 없어요.";
pub const IMPORT_INVALID: &str = "가져올 파일 형식이 올바르지 않아요.";
pub const IMPORT_TOO_LARGE: &str = "가져올 파일이 너무 커요. 20MB 이하만 가져올 수 있어요.";
/// Save-time limits mirror the import limits, so every export re-imports.
pub const TEMPLATE_TOO_LONG: &str = "템플릿은 100,000자 이하로 입력하세요.";
pub const TOO_MANY_VARIABLES: &str = "변수는 50개까지 쓸 수 있어요.";
pub const TOO_MANY_VARIABLE_OPTIONS: &str = "선택지는 200개까지 넣을 수 있어요.";
pub const TOO_MANY_PROMPTS: &str = "프롬프트는 20,000개까지 저장할 수 있어요.";
pub const TOO_MANY_CATEGORIES: &str = "카테고리는 500개까지 저장할 수 있어요.";
pub const LIBRARY_TOO_LARGE: &str = "라이브러리는 백업 파일 기준 20MB 이하로 저장할 수 있어요.";
pub const NO_AUTO_BACKUP: &str = "복원할 자동 백업 파일이 없어요.";
pub const HISTORY_SAVE_WARNING: &str = "변경 사항은 저장했지만 버전 기록을 저장하지 못했어요.";
pub const INVALID_JOURNAL: &str = "라이브러리 복구 기록을 읽을 수 없어요.";
pub const MISSING_FILE_NAME: &str = "파일 이름이 없어요.";

/// `StoreStatus.message` for mode `recovered` (the damaged `library.json`
/// was kept as `library.corrupt-<ts>.json`).
pub const STATUS_RECOVERED: &str =
    "라이브러리 파일이 손상돼 직전 백업에서 복구했어요. 손상된 파일은 따로 보관했어요.";
/// Not in the contract: mode `recovered` when `library.json` was missing
/// (nothing damaged was kept aside, so the sentence above would be wrong).
pub const STATUS_RECOVERED_MISSING: &str = "라이브러리 파일이 없어 직전 백업에서 복구했어요.";
/// `StoreStatus.message` for mode `reset`.
pub const STATUS_RESET: &str =
    "라이브러리 파일을 읽을 수 없어 기본 라이브러리로 시작했어요. 원래 파일은 따로 보관했어요.";
/// `StoreStatus.message` for mode `readOnly`.
pub const STATUS_READ_ONLY: &str =
    "라이브러리 파일을 열 수 없어 읽기 전용으로 실행 중이에요. 변경 사항은 저장되지 않아요.";

pub fn duplicate_variable(name: &str) -> String {
    format!("변수 이름이 중복됐어요: {name}")
}

/// `subject` carries its own particle, e.g. "한 줄 설명은" or "태그는".
pub fn text_too_long(subject: &str) -> String {
    format!("{subject} 2,000자 이하로 입력하세요.")
}

pub fn invalid_shortcut(value: &str) -> String {
    format!("단축키 형식이 올바르지 않아요: {value}")
}

pub fn friendly_io_detail(error: &io::Error) -> String {
    #[cfg(windows)]
    match error.raw_os_error() {
        Some(5) => return ACCESS_DENIED.into(),
        Some(32 | 33) => return FILE_IN_USE.into(),
        Some(112) => return STORAGE_FULL.into(),
        _ => {}
    }
    match error.kind() {
        io::ErrorKind::PermissionDenied => ACCESS_DENIED,
        io::ErrorKind::StorageFull => STORAGE_FULL,
        io::ErrorKind::WouldBlock | io::ErrorKind::ResourceBusy => FILE_IN_USE,
        _ if error
            .get_ref()
            .is_some_and(|detail| detail.to_string() == LIBRARY_TOO_LARGE) =>
        {
            LIBRARY_TOO_LARGE
        }
        _ => "저장 위치와 파일 상태를 확인한 뒤 다시 시도해 주세요.",
    }
    .into()
}

const ACCESS_DENIED: &str = "저장 폴더 접근 권한이 없어요. 백신이나 폴더 권한을 확인해 주세요.";
const FILE_IN_USE: &str = "다른 프로그램이 파일을 사용 중이에요. 잠시 뒤 다시 시도해 주세요.";
const STORAGE_FULL: &str = "저장 공간이 부족해요. 디스크 여유 공간을 확보한 뒤 다시 시도해 주세요.";

pub fn save_io_failed(error: io::Error) -> String {
    save_failed(&friendly_io_detail(&error))
}

pub fn save_failed(detail: &str) -> String {
    format!("저장하지 못했어요: {detail}")
}

/// Not in the contract table: the accelerator parses but the OS refused it
/// (usually because another program already owns it).
pub fn shortcut_unavailable(value: &str) -> String {
    format!("단축키를 등록하지 못했어요. 다른 프로그램이 사용 중일 수 있어요: {value}")
}

/// Not in the contract table: Explorer could not be opened on the data folder.
pub fn reveal_failed(detail: impl Display) -> String {
    format!("데이터 폴더를 열지 못했어요: {detail}")
}

/// Not in the contract table: the OS reported no app data folder at all
/// (`get_data_dir` / `reveal_data_dir` error, and the read-only reason).
pub fn data_dir_unavailable(detail: impl Display) -> String {
    format!("데이터 폴더를 찾을 수 없어요: {detail}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_messages_hide_technical_details_and_keep_actionable_causes() {
        let unknown = io::Error::other("private/path: internal failure");
        assert_eq!(
            save_io_failed(unknown),
            "저장하지 못했어요: 저장 위치와 파일 상태를 확인한 뒤 다시 시도해 주세요."
        );
        assert_eq!(
            friendly_io_detail(&io::Error::from(io::ErrorKind::StorageFull)),
            STORAGE_FULL
        );
        assert_eq!(
            friendly_io_detail(&io::Error::other(LIBRARY_TOO_LARGE)),
            LIBRARY_TOO_LARGE
        );
        #[cfg(windows)]
        for (code, expected) in [
            (5, ACCESS_DENIED),
            (32, FILE_IN_USE),
            (33, FILE_IN_USE),
            (112, STORAGE_FULL),
        ] {
            assert_eq!(
                friendly_io_detail(&io::Error::from_raw_os_error(code)),
                expected
            );
        }
    }
}
