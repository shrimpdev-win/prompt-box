// Existing UI tests exercise the Korean interface; locale tests override this explicitly.
Object.defineProperty(navigator, 'languages', { configurable: true, get: () => ['ko-KR'] });
Object.defineProperty(navigator, 'language', { configurable: true, get: () => 'ko-KR' });
