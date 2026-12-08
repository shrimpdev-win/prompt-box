import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreStatus } from '../../lib/types';
import { StoreStatusBar } from './StoreStatusBar';

const mock = vi.hoisted(() => ({ status: null as StoreStatus | null, revealDataDir: vi.fn(), exportLibrary: vi.fn() }));
vi.mock('../../lib/api', () => ({ isTauri: () => true }));
vi.mock('../store', () => ({
  useAppState: () => mock.status,
  useActions: () => ({ revealDataDir: mock.revealDataDir, exportLibrary: mock.exportLibrary }),
}));
afterEach(cleanup);

it('a dismissed recovery notice does not suppress a later read-only problem', () => {
  mock.status = { mode: 'recovered', message: '백업 복구', preservedFiles: [], shortcutError: '' };
  const view = render(<StoreStatusBar />);
  expect(screen.getByRole('region', { name: '라이브러리 상태' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '알림 닫기' }));
  expect(screen.queryByRole('region')).toBeNull();
  mock.status = { mode: 'readOnly', message: '쓰기 실패', preservedFiles: [], shortcutError: '' };
  view.rerender(<StoreStatusBar />);
  expect(screen.getByText(/쓰기 실패.*다시 실행/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '현재 라이브러리 내보내기' }));
  expect(mock.exportLibrary).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: '데이터 폴더 열기' }));
  expect(mock.revealDataDir).toHaveBeenCalledOnce();
});
