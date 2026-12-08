//! Global shortcut (default Ctrl+Shift+Space): toggles the quick popup
//! (see [`crate::quick::toggle`]).
//!
//! Registration goes through [`Registrar`] (implemented by the plugin's
//! `GlobalShortcut`) so the logic is unit-tested with a fake.

use std::str::FromStr;

use tauri::Runtime;
use tauri::plugin::TauriPlugin;
use tauri_plugin_global_shortcut::{GlobalShortcut, Shortcut, ShortcutState};

use crate::errors;

/// The global-shortcut plugin with PromptBox's handler. Shortcuts are
/// registered later, from the saved settings.
pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, _shortcut, event| {
            if event.state == ShortcutState::Pressed {
                crate::quick::toggle(app);
            }
        })
        .build()
}

/// What the shortcut logic needs from the global-shortcut plugin.
pub trait Registrar {
    fn try_register(&self, shortcut: Shortcut) -> Result<(), String>;
    fn try_unregister(&self, shortcut: Shortcut) -> Result<(), String>;
    /// Registered by this app (the plugin's own bookkeeping).
    fn registered(&self, shortcut: Shortcut) -> bool;
}

impl<R: Runtime> Registrar for GlobalShortcut<R> {
    fn try_register(&self, shortcut: Shortcut) -> Result<(), String> {
        self.register(shortcut).map_err(|e| e.to_string())
    }

    fn try_unregister(&self, shortcut: Shortcut) -> Result<(), String> {
        self.unregister(shortcut).map_err(|e| e.to_string())
    }

    fn registered(&self, shortcut: Shortcut) -> bool {
        self.is_registered(shortcut)
    }
}

/// Parses a Tauri accelerator ("CommandOrControl+Shift+Space"), mapping a
/// bad one to the contract message.
pub fn parse(accelerator: &str) -> Result<Shortcut, String> {
    Shortcut::from_str(accelerator).map_err(|_| errors::invalid_shortcut(accelerator))
}

/// Registers the saved shortcut (at startup, or to retry an unchanged one).
/// Empty = disabled = nothing to do. The error is the user-facing reason:
/// `단축키를 등록하지 못했어요. …: {value}` when the OS refuses (another
/// program owns the keys), `단축키 형식이 올바르지 않아요: {value}` for a
/// hand-edited value that doesn't parse.
pub fn register_saved(registrar: &impl Registrar, accelerator: &str) -> Result<(), String> {
    if accelerator.is_empty() {
        return Ok(());
    }
    let shortcut = parse(accelerator)?;
    if registrar.registered(shortcut) {
        return Ok(());
    }
    registrar.try_register(shortcut).map_err(|e| {
        eprintln!("[promptbox] could not register {accelerator:?}: {e}");
        errors::shortcut_unavailable(accelerator)
    })
}

/// `StoreStatus.shortcutError` for the saved accelerator: empty when it is
/// registered or disabled, otherwise why it isn't active.
pub fn registration_error(registrar: &impl Registrar, accelerator: &str) -> String {
    if accelerator.is_empty() {
        return String::new();
    }
    match parse(accelerator) {
        Err(invalid) => invalid,
        Ok(shortcut) if registrar.registered(shortcut) => String::new(),
        Ok(_) => errors::shortcut_unavailable(accelerator),
    }
}

/// Moves the registration from accelerator `from` to `to` (empty = none).
/// On any error the `from` registration is left in place.
pub fn replace(registrar: &impl Registrar, from: &str, to: &str) -> Result<(), String> {
    if from == to {
        // Unchanged (e.g. only the theme changed): retry in case it could not
        // be registered at startup, but never block saving the settings.
        if let Err(e) = register_saved(registrar, to) {
            eprintln!("[promptbox] global shortcut {to:?} still not registered: {e}");
        }
        return Ok(());
    }

    let next = if to.is_empty() {
        None
    } else {
        Some(parse(to)?)
    };
    let current = if from.is_empty() {
        None
    } else {
        parse(from).ok().filter(|s| registrar.registered(*s))
    };
    if next.is_some() && next == current {
        // Same keys spelled differently ("Ctrl" vs "CommandOrControl").
        return Ok(());
    }

    if let Some(current) = current
        && let Err(e) = registrar.try_unregister(current)
    {
        eprintln!("[promptbox] could not unregister {from:?}: {e}");
    }
    if let Some(next) = next
        && let Err(e) = registrar.try_register(next)
    {
        eprintln!("[promptbox] could not register {to:?}: {e}");
        if let Some(current) = current {
            let _ = registrar.try_register(current);
        }
        return Err(errors::shortcut_unavailable(to));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashSet;

    /// Keys in `taken` belong to "another program": registering them fails.
    #[derive(Default)]
    struct FakeRegistrar {
        registered: RefCell<HashSet<u32>>,
        taken: RefCell<HashSet<u32>>,
    }

    impl FakeRegistrar {
        fn take(&self, accelerator: &str) {
            self.taken
                .borrow_mut()
                .insert(parse(accelerator).unwrap().id());
        }

        fn release(&self, accelerator: &str) {
            self.taken
                .borrow_mut()
                .remove(&parse(accelerator).unwrap().id());
        }

        fn has(&self, accelerator: &str) -> bool {
            self.registered(parse(accelerator).unwrap())
        }
    }

    impl Registrar for FakeRegistrar {
        fn try_register(&self, shortcut: Shortcut) -> Result<(), String> {
            if self.taken.borrow().contains(&shortcut.id()) {
                return Err("HotKey already registered".into());
            }
            self.registered.borrow_mut().insert(shortcut.id());
            Ok(())
        }

        fn try_unregister(&self, shortcut: Shortcut) -> Result<(), String> {
            self.registered.borrow_mut().remove(&shortcut.id());
            Ok(())
        }

        fn registered(&self, shortcut: Shortcut) -> bool {
            self.registered.borrow().contains(&shortcut.id())
        }
    }

    const DEFAULT: &str = "CommandOrControl+Shift+Space";
    const OTHER: &str = "Alt+Shift+P";

    #[test]
    fn parses_accelerators() {
        for valid in [
            "CommandOrControl+Shift+Space",
            "Ctrl+Alt+K",
            "Alt+Shift+P",
            "Shift+F12",
        ] {
            assert!(parse(valid).is_ok(), "{valid}");
        }
        assert_eq!(
            parse("CommandOrControl+Shift+Space").unwrap(),
            parse("Control+Shift+Space").unwrap()
        );
        for invalid in ["Ctrl+Shift+", "Ctrl+Shift", "Ctrl+Nope", "Ctrl+K+L", "+"] {
            assert_eq!(
                parse(invalid).unwrap_err(),
                format!("단축키 형식이 올바르지 않아요: {invalid}")
            );
        }
    }

    #[test]
    fn startup_registration_failure_is_reported_with_the_contract_message() {
        let keys = FakeRegistrar::default();
        assert_eq!(register_saved(&keys, DEFAULT), Ok(()));
        assert!(keys.has(DEFAULT));
        assert_eq!(registration_error(&keys, DEFAULT), "");

        let keys = FakeRegistrar::default();
        keys.take(DEFAULT);
        let expected =
            format!("단축키를 등록하지 못했어요. 다른 프로그램이 사용 중일 수 있어요: {DEFAULT}");
        assert_eq!(register_saved(&keys, DEFAULT), Err(expected.clone()));
        assert_eq!(registration_error(&keys, DEFAULT), expected);

        // Disabled: nothing to register, nothing to report.
        assert_eq!(register_saved(&keys, ""), Ok(()));
        assert_eq!(registration_error(&keys, ""), "");
        // A hand-edited value that doesn't parse.
        assert_eq!(
            register_saved(&keys, "Ctrl+Nope"),
            Err("단축키 형식이 올바르지 않아요: Ctrl+Nope".into())
        );
        assert_eq!(
            registration_error(&keys, "Ctrl+Nope"),
            "단축키 형식이 올바르지 않아요: Ctrl+Nope"
        );
    }

    #[test]
    fn unchanged_shortcut_is_retried_without_blocking_the_save() {
        let keys = FakeRegistrar::default();
        keys.take(DEFAULT);
        assert!(register_saved(&keys, DEFAULT).is_err());

        // Still owned by the other program: the save goes through, the error stays.
        assert_eq!(replace(&keys, DEFAULT, DEFAULT), Ok(()));
        assert!(!keys.has(DEFAULT));
        assert_ne!(registration_error(&keys, DEFAULT), "");

        // Released meanwhile: the retry registers it and the error clears.
        keys.release(DEFAULT);
        assert_eq!(replace(&keys, DEFAULT, DEFAULT), Ok(()));
        assert!(keys.has(DEFAULT));
        assert_eq!(registration_error(&keys, DEFAULT), "");
    }

    #[test]
    fn replace_moves_the_registration_and_clears_the_error() {
        let keys = FakeRegistrar::default();
        keys.take(DEFAULT);
        assert!(register_saved(&keys, DEFAULT).is_err());

        assert_eq!(replace(&keys, DEFAULT, OTHER), Ok(()));
        assert!(keys.has(OTHER));
        assert_eq!(registration_error(&keys, OTHER), "");

        // Same keys spelled differently: nothing to do.
        assert_eq!(replace(&keys, OTHER, "Shift+Alt+P"), Ok(()));
        assert!(keys.has(OTHER));

        // Disabling unregisters and clears the error.
        assert_eq!(replace(&keys, OTHER, ""), Ok(()));
        assert!(!keys.has(OTHER));
        assert_eq!(registration_error(&keys, ""), "");
    }

    #[test]
    fn replace_keeps_the_old_shortcut_when_the_new_one_fails() {
        let keys = FakeRegistrar::default();
        register_saved(&keys, DEFAULT).unwrap();

        keys.take(OTHER);
        assert_eq!(
            replace(&keys, DEFAULT, OTHER),
            Err(format!(
                "단축키를 등록하지 못했어요. 다른 프로그램이 사용 중일 수 있어요: {OTHER}"
            ))
        );
        assert!(keys.has(DEFAULT));
        assert!(!keys.has(OTHER));
        assert_eq!(registration_error(&keys, DEFAULT), "");

        assert_eq!(
            replace(&keys, DEFAULT, "Ctrl+Nope"),
            Err("단축키 형식이 올바르지 않아요: Ctrl+Nope".into())
        );
        assert!(keys.has(DEFAULT));
    }
}
