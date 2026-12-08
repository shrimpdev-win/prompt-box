import { useEffect, useRef } from 'react';
import { ShellDialogs } from './app/dialogs';
import { PromptDialogs } from './app/prompts';
import { AppShell } from './app/shell';
import { useActions, useAppState, type AppState } from './app/store';

const selectReady = (s: AppState) => s.status === 'ready';

export function App() {
  const actions = useActions();
  const ready = useAppState(selectReady);
  const started = useRef(false);

  useEffect(() => {
    // Once per mount, also under StrictMode's double effects.
    if (started.current) return;
    started.current = true;
    void actions.init();
  }, [actions]);

  return (
    <>
      <AppShell />
      {ready && <PromptDialogs />}
      {ready && <ShellDialogs />}
    </>
  );
}

export default App;
