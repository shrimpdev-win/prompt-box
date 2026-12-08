import fs from 'node:fs';
import ts from 'typescript';
import assert from 'node:assert/strict';

const messages = JSON.parse(fs.readFileSync('src/lib/locales/messages.json', 'utf8'));
const placeholders = text => [...text.matchAll(/\{\d+\}/g)].map(m => m[0]).sort();
for (const [key, translations] of Object.entries(messages)) {
  assert.equal(translations.length, 3, key);
  for (const text of translations) {
    assert.ok(typeof text === 'string' && text.length > 0, key);
    assert.ok(text === '한국어' || !/[가-힣]/u.test(text), `Untranslated Korean in ${key}: ${text}`);
    assert.deepEqual(placeholders(text), placeholders(key), `Interpolation mismatch: ${key}`);
  }
}
for (const file of fs.readdirSync('src', { recursive: true })) {
  if (!/\.(ts|tsx)$/.test(file) || /test|testing|Gallery/.test(file)) continue;
  const source = ts.createSourceFile(file, fs.readFileSync(`src/${file}`, 'utf8'), ts.ScriptTarget.Latest, true);
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 't' && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
      assert.ok(Object.hasOwn(messages, node.arguments[0].text), `Missing translation in ${file}: ${node.arguments[0].text}`);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}
console.log(`Checked ${Object.keys(messages).length} messages in all four languages.`);
