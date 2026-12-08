//! Text helpers that behave like their TypeScript counterparts, so the Rust
//! store and the in-browser mock (`src/lib/mockBackend.ts`) normalise user
//! text the same way: `String.prototype.trim`, `normalize('NFC')` and
//! `toLowerCase()`.

use unicode_normalization::UnicodeNormalization;

/// Whitespace removed by JavaScript's `String.prototype.trim`: Rust's
/// `White_Space` set without U+0085 (NEL), plus U+FEFF (BOM / ZWNBSP).
pub fn is_js_whitespace(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

/// Trims like `String.prototype.trim`.
pub fn trim(text: &str) -> &str {
    text.trim_matches(is_js_whitespace)
}

/// Trims `text` in place (no allocation when there is nothing to trim).
pub fn trim_in_place(text: &mut String) {
    let trimmed = trim(text);
    if trimmed.len() != text.len() {
        *text = trimmed.to_string();
    }
}

/// Comparison key for names that must be unique regardless of letter case
/// and Unicode composition (precomposed vs. decomposed Hangul or accents):
/// trimmed, NFC, lower-cased. Mirrors `nameKey` in the mock backend.
pub fn fold_key(text: &str) -> String {
    trim(text).nfc().collect::<String>().to_lowercase()
}

/// Length in Unicode scalar values (what the contract's "chars" means).
pub fn char_len(text: &str) -> usize {
    text.chars().count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trims_exactly_what_javascript_trims() {
        assert_eq!(
            trim(" \t\n\r\u{b}\u{c}\u{a0}\u{3000}\u{2028}\u{feff}가 나\u{2029}\u{205f}"),
            "가 나"
        );
        // NEL is whitespace in Rust but not in JavaScript.
        assert_eq!(trim("\u{85}x\u{85}"), "\u{85}x\u{85}");
        let mut text = String::from("  제목 ");
        trim_in_place(&mut text);
        assert_eq!(text, "제목");
        let mut text = String::from("그대로");
        trim_in_place(&mut text);
        assert_eq!(text, "그대로");
    }

    #[test]
    fn fold_key_ignores_case_composition_and_surrounding_space() {
        // "한국어" precomposed vs. as conjoining jamo (NFD, e.g. from macOS).
        let nfc = "한국어";
        let nfd: String = nfc.nfd().collect();
        assert_ne!(nfc, nfd);
        assert_eq!(fold_key(nfc), fold_key(&nfd));
        assert_eq!(fold_key("  Café "), fold_key("CAFE\u{301}"));
        assert_ne!(fold_key("Cafe"), fold_key("Café"));
        assert_eq!(char_len("가나다abc"), 6);
        // 한 = ᄒ ᅡ ᆫ, 국 = ᄀ ᅮ ᆨ, 어 = ᄋ ᅥ
        assert_eq!(char_len(&nfd), 8);
    }
}
