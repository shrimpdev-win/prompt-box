//! Template variables, ported from `src/lib/template.ts` (`parseVariables`,
//! `syncVariableSpecs`) so the backend re-syncs a prompt's `variables` with
//! its template exactly like the editor does (docs/ARCHITECTURE.md →
//! "Template syntax"):
//!
//! - `{{name}}` is a variable; name = trimmed text between the braces, any
//!   characters except `{`, `}`, `\r` and `\n`. An empty name is not a
//!   variable (the braces stay literal text).
//! - The same name may appear several times; it is one variable.
//! - `\{{` is an escaped literal `{{`, never the start of a variable.
//! - An unclosed `{{`, or a line break inside the braces, is plain text.

use std::collections::{HashMap, HashSet};

use crate::model::VariableSpec;
use crate::text::trim;

/// Every variable occurrence (trimmed name) in template order. Mirrors
/// `src/lib/template.ts`: a run of `n` backslashes immediately before `{{`
/// emits `n / 2` literal backslashes and escapes `{{` only when `n` is odd
/// (so `\\{{x}}` produces a literal `\` followed by variable `x`, enabling
/// Windows paths like `C:\Users\\{{user}}`). Every delimiter is ASCII, so
/// scanning bytes is safe for UTF-8.
fn occurrences(template: &str) -> Vec<&str> {
    let bytes = template.as_bytes();
    let mut names = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' {
            let mut j = i;
            while j < bytes.len() && bytes[j] == b'\\' {
                j += 1;
            }
            if bytes[j..].starts_with(b"{{") {
                if (j - i) % 2 == 1 {
                    i = j + 2;
                } else {
                    i = j;
                }
                continue;
            }
            i = j;
            continue;
        }
        if bytes[i..].starts_with(b"{{") {
            let start = i + 2;
            let end = bytes[start..]
                .iter()
                .position(|b| matches!(b, b'{' | b'}' | b'\r' | b'\n'))
                .map_or(bytes.len(), |offset| start + offset);
            if bytes[end..].starts_with(b"}}") {
                let name = trim(&template[start..end]);
                if !name.is_empty() {
                    names.push(name);
                }
                i = end + 2;
                continue;
            }
        }
        i += 1;
    }
    names
}

/// A name starting with `@` (`{{@클립보드}}`, `{{@오늘}}`) is a system
/// variable: the app fills it when the prompt is used, so it never gets a spec.
pub fn is_system_variable(name: &str) -> bool {
    name.starts_with('@')
}

/// Unique variable names (system variables excluded) in order of first appearance.
pub fn parse_variables(template: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    occurrences(template)
        .into_iter()
        .filter(|name| !is_system_variable(name) && seen.insert(*name))
        .map(str::to_string)
        .collect()
}

/// Metadata used for a variable that has none yet.
pub fn default_variable_spec(name: impl Into<String>) -> VariableSpec {
    VariableSpec {
        name: name.into(),
        ..VariableSpec::default()
    }
}

/// One spec per template variable, in template order: existing metadata is
/// kept (matched by trimmed name; the first spec wins when several share a
/// name), new names get the defaults, specs whose variable is no longer in
/// the template are dropped.
pub fn sync_variable_specs(template: &str, specs: Vec<VariableSpec>) -> Vec<VariableSpec> {
    let mut by_name: HashMap<String, VariableSpec> = HashMap::with_capacity(specs.len());
    for spec in specs {
        by_name.entry(trim(&spec.name).to_string()).or_insert(spec);
    }
    parse_variables(template)
        .into_iter()
        .map(|name| match by_name.remove(&name) {
            Some(spec) => VariableSpec { name, ..spec },
            None => default_variable_spec(name),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    //! Mirrors `src/lib/template.test.ts` (parseVariables / syncVariableSpecs).

    use super::*;
    use crate::model::VariableKind;

    fn names(template: &str) -> Vec<String> {
        parse_variables(template)
    }

    #[test]
    fn finds_variables_in_order_of_first_appearance() {
        assert_eq!(names("{{b}} and {{a}} then {{c}}"), ["b", "a", "c"]);
    }

    #[test]
    fn trims_names() {
        assert_eq!(names("{{  topic  }} / {{\tlang }}"), ["topic", "lang"]);
    }

    #[test]
    fn supports_korean_and_other_characters_in_names() {
        assert_eq!(
            names("{{언어}}로 번역: {{원문 텍스트}} ({{톤/스타일}})"),
            ["언어", "원문 텍스트", "톤/스타일"]
        );
    }

    #[test]
    fn counts_a_repeated_name_once_even_with_different_spacing() {
        assert_eq!(names("{{언어}} {{a}} {{ 언어 }} {{언어}}"), ["언어", "a"]);
    }

    #[test]
    fn leaves_out_system_variables() {
        assert_eq!(
            names("{{@클립보드}} {{주제}} {{ @오늘 }} {{@없는것}} {{메일@주소}}"),
            ["주제", "메일@주소"]
        );
        let specs = sync_variable_specs("{{@오늘}} {{a}}", vec![default_variable_spec("@오늘")]);
        assert_eq!(specs.len(), 1);
        assert_eq!(specs[0].name, "a");
    }

    #[test]
    fn mixed_system_aliases_never_create_user_fields() {
        let template = "{{@clipboard}}{{@today}}{{@now}}{{@weekday}} {{topic}} {{@클립보드}}{{@오늘}}{{@지금}}{{@요일}}{{topic}}";
        assert_eq!(parse_variables(template), ["topic"]);
        assert_eq!(
            sync_variable_specs(template, vec![default_variable_spec("@clipboard")]),
            [default_variable_spec("topic")]
        );
    }

    #[test]
    fn ignores_escaped_braces() {
        assert_eq!(names("\\{{not}} but {{yes}}"), ["yes"]);
        // Even runs of backslashes escape the backslashes themselves, leaving `{{x}}` as a variable.
        assert_eq!(names("\\\\{{x}}"), ["x"]);
        assert!(names("\\\\\\{{x}}").is_empty());
        assert_eq!(names("\\\\\\\\{{x}}"), ["x"]);
        assert_eq!(
            names(r"C:\Users\\{{user}}\DEV\\{{project}}"),
            ["user", "project"]
        );
    }

    #[test]
    fn treats_an_unclosed_opening_as_plain_text() {
        assert!(names("Hello {{name").is_empty());
        assert_eq!(names("{{open and {{closed}}"), ["closed"]);
        assert!(names("{{half}").is_empty());
    }

    #[test]
    fn does_not_let_a_variable_span_a_line_break() {
        assert!(names("{{first\nline}}").is_empty());
        assert_eq!(names("{{a\r\nb}} {{ok}}"), ["ok"]);
        assert!(names("{{a\rb}}").is_empty());
    }

    #[test]
    fn rejects_braces_inside_names_and_empty_names() {
        assert!(names("{{a{b}}").is_empty());
        assert!(names("{{}} {{   }}").is_empty());
        // A blank match is consumed whole, like the regex does.
        assert_eq!(names("{{ }}x}} {{y}}"), ["y"]);
    }

    #[test]
    fn finds_the_inner_variable_of_triple_braces() {
        assert_eq!(names("{{{json}}}"), ["json"]);
    }

    #[test]
    fn returns_nothing_for_a_template_without_variables() {
        assert!(names("").is_empty());
        assert!(names("그냥 텍스트 { } }}").is_empty());
    }

    fn lang() -> VariableSpec {
        VariableSpec {
            name: "언어".into(),
            kind: VariableKind::Select,
            options: vec!["영어".into(), "일본어".into()],
            default_value: "영어".into(),
            description: "번역할 언어".into(),
            ..Default::default()
        }
    }

    fn text() -> VariableSpec {
        VariableSpec {
            name: "text".into(),
            kind: VariableKind::Multiline,
            options: vec![],
            default_value: String::new(),
            description: "원문".into(),
            ..Default::default()
        }
    }

    #[test]
    fn sync_keeps_existing_metadata_by_name() {
        assert_eq!(
            sync_variable_specs("{{text}} → {{언어}}", vec![lang(), text()]),
            [text(), lang()]
        );
    }

    #[test]
    fn sync_adds_defaults_for_new_names() {
        assert_eq!(
            sync_variable_specs("{{언어}} {{tone}}", vec![lang()]),
            [
                lang(),
                VariableSpec {
                    name: "tone".into(),
                    kind: VariableKind::Text,
                    options: vec![],
                    default_value: String::new(),
                    description: String::new(),
                    ..Default::default()
                }
            ]
        );
        assert_eq!(
            default_variable_spec("x"),
            VariableSpec {
                name: "x".into(),
                kind: VariableKind::Text,
                options: vec![],
                default_value: String::new(),
                description: String::new(),
                ..Default::default()
            }
        );
    }

    #[test]
    fn sync_drops_specs_whose_variable_is_gone() {
        assert_eq!(
            sync_variable_specs("only {{text}}", vec![lang(), text()]),
            [text()]
        );
        assert!(sync_variable_specs("no variables", vec![lang(), text()]).is_empty());
    }

    #[test]
    fn sync_returns_specs_in_template_order() {
        let result = sync_variable_specs(
            "{{c}} {{a}} {{b}} {{a}}",
            vec![
                default_variable_spec("a"),
                default_variable_spec("b"),
                default_variable_spec("c"),
            ],
        );
        let order: Vec<&str> = result.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(order, ["c", "a", "b"]);
    }

    #[test]
    fn sync_uses_the_first_spec_when_the_input_has_duplicates() {
        let second = VariableSpec {
            default_value: "일본어".into(),
            ..lang()
        };
        assert_eq!(
            sync_variable_specs("{{언어}}", vec![lang(), second]),
            [lang()]
        );
    }

    #[test]
    fn sync_matches_untrimmed_spec_names_and_stores_the_trimmed_name() {
        let spaced = VariableSpec {
            name: "  언어 ".into(),
            ..lang()
        };
        assert_eq!(sync_variable_specs("{{ 언어 }}", vec![spaced]), [lang()]);
    }
}
