import { createElement, type ReactNode } from 'react';

function inline(text: string): ReactNode[] {
  return text.split(/(\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*)/g).map((part, index) => {
    if (index % 2 === 0) return part;
    return part.startsWith('**')
      ? <strong key={index}>{part.slice(2, -2)}</strong>
      : <code key={index}>{part.slice(1, -1)}</code>;
  });
}

const heading = /^(#{1,6})\s+(.+)$/;
const openingFence = /^\s*(`{3,})/;
const closingFence = /^\s*(`{3,})\s*$/;
const item = /^\s*(-|\d+\.)\s+(.*)$/;

export function MarkdownPreview({ text }: { text: string }) {
  const lines = text.split(/\r\n?|\n/);
  const blocks: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const key = i;
    const line = lines[i++];
    if (!line.trim()) continue;
    const title = heading.exec(line);
    const first = item.exec(line);
    const fence = openingFence.exec(line);
    if (fence) {
      const start = i;
      while (i < lines.length) {
        const end = closingFence.exec(lines[i]);
        if (end && end[1].length >= fence[1].length) break;
        i++;
      }
      blocks.push(<pre key={key}><code>{lines.slice(start, i).join('\n')}</code></pre>);
      if (i < lines.length) i++;
    } else if (title) {
      blocks.push(createElement(`h${title[1].length}`, { key }, inline(title[2])));
    } else if (first) {
      const ordered = first[1] !== '-';
      const items = [<li key={key}>{inline(first[2])}</li>];
      while (i < lines.length) {
        const next = item.exec(lines[i]);
        if (!next || (next[1] !== '-') !== ordered) break;
        items.push(<li key={i++}>{inline(next[2])}</li>);
      }
      blocks.push(ordered ? <ol key={key} start={parseInt(first[1], 10)}>{items}</ol> : <ul key={key}>{items}</ul>);
    } else {
      while (i < lines.length && lines[i].trim() && !heading.test(lines[i]) && !openingFence.test(lines[i]) && !item.test(lines[i])) i++;
      blocks.push(<p key={key}>{inline(lines.slice(key, i).join('\n'))}</p>);
    }
  }
  return <div className="pb-pane__result pb-pane__markdown pb-selectable">{blocks}</div>;
}
