import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/base.css';
import { applyCachedTheme } from './app/store/theme';
import { currentWindowKind } from './lib/api';
import { initializeLanguage, t } from './lib/i18n';

// Paint the last used theme right away instead of waiting for the library to load.
applyCachedTheme();

const kind = currentWindowKind();
if (kind !== 'library') document.documentElement.dataset.window = kind;
const root = createRoot(document.getElementById('root') as HTMLElement);

async function loadWindow() {
  if (kind === 'quick') return (await import('./app/quick')).QuickApp;
  if (kind === 'dock') return (await import('./app/dock/DockApp')).DockApp;
  return (await import('./App')).default;
}

void Promise.all([loadWindow(), initializeLanguage()]).then(([WindowApp]) => {
  root.render(<StrictMode><WindowApp /></StrictMode>);
}).catch(() => {
  root.render(<main role="alert" style={{ padding: 16 }}>
    <p>{t('화면을 열지 못했어요.')}</p>
    <button type="button" onClick={() => location.reload()}>{t('다시 시도')}</button>
  </main>);
});
