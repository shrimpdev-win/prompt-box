import './Icon.css';

export type IconName =
  | 'plus'
  | 'grid'
  | 'star'
  | 'clock'
  | 'pen'
  | 'code'
  | 'translate'
  | 'list'
  | 'mail'
  | 'book'
  | 'megaphone'
  | 'image'
  | 'folder'
  | 'chat'
  | 'sparkle'
  | 'lightbulb'
  | 'briefcase'
  | 'chart'
  | 'search'
  | 'tag'
  | 'settings'
  | 'sort'
  | 'filter'
  | 'more'
  | 'copy'
  | 'clipboard'
  | 'checkCircle'
  | 'check'
  | 'close'
  | 'chevronDown'
  | 'chevronRight'
  | 'eye'
  | 'trash'
  | 'duplicate'
  | 'import'
  | 'export'
  | 'info'
  | 'warning'
  | 'error'
  | 'minimize'
  | 'maximize'
  | 'restore'
  | 'keyboard'
  | 'edit'
  | 'chevronUp'
  | 'move'
  | 'braces';

export interface IconProps {
  name: IconName;
  /** Rendered width and height in px. Default 16. */
  size?: number;
  /** Fills the shape (e.g. the starred state). Inner details are knocked out. */
  filled?: boolean;
  className?: string;
  /** Accessible name; without it the icon is decorative (aria-hidden). */
  title?: string;
}

/**
 * How a shape reacts to `filled`:
 * - body: outlined, filled with currentColor when filled
 * - detail: inner stroke; drawn in --pb-icon-knockout over a filled body
 * - line: always an unfilled stroke
 * - dot: always a filled dot without stroke
 */
type Part = 'body' | 'detail' | 'line' | 'dot';

type Shape =
  | { kind: 'path'; d: string; part: Part }
  | { kind: 'circle'; cx: number; cy: number; r: number; part: Part }
  | { kind: 'rect'; x: number; y: number; width: number; height: number; rx: number; part: Part };

const path = (d: string, part: Part = 'line'): Shape => ({ kind: 'path', d, part });
const circle = (cx: number, cy: number, r: number, part: Part = 'body'): Shape => ({ kind: 'circle', cx, cy, r, part });
const rect = (x: number, y: number, width: number, height: number, rx: number, part: Part = 'body'): Shape => ({
  kind: 'rect',
  x,
  y,
  width,
  height,
  rx,
  part,
});

const PEN = 'M4 20l4.2-1 10.3-10.3a2.1 2.1 0 0 0-3-3L5.2 16 4 20z';
const GEAR =
  'M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z';
const TRAY = 'M4.5 15v2.5A2.5 2.5 0 0 0 7 20h10a2.5 2.5 0 0 0 2.5-2.5V15';

/**
 * 24×24 outline icons in the mockup's style (round caps and joins). Paths for
 * plus, grid, star, clock, pen, code, translate, list, mail, book, megaphone,
 * image, settings, search, sort, filter, more, copy, checkCircle, close,
 * chevronDown and eye are copied from docs/design/fluent-mockup.dc.html.
 * Bodies come before details so a filled body never hides a detail.
 */
const ICONS: Record<IconName, readonly Shape[]> = {
  plus: [path('M12 5v14M5 12h14')],
  grid: [rect(4, 4, 7, 7, 1.5), rect(13, 4, 7, 7, 1.5), rect(4, 13, 7, 7, 1.5), rect(13, 13, 7, 7, 1.5)],
  star: [path('M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z', 'body')],
  clock: [circle(12, 12, 8.5), path('M12 7.5V12l3 2', 'detail')],
  pen: [path(PEN, 'body'), path('M13.5 7.5l3 3', 'detail')],
  code: [path('M8.5 7L3.5 12l5 5M15.5 7l5 5-5 5')],
  translate: [path('M4 5h9M8.5 3v2M6 5c.5 3.5 2.6 6.2 6 7.5M11 5c-.6 3.6-3 6.6-7 8'), path('M12.5 21l4-9 4 9M14 17.5h5')],
  list: [path('M9 6h11M9 12h11M9 18h11'), circle(4.5, 6, 1), circle(4.5, 12, 1), circle(4.5, 18, 1)],
  mail: [rect(3, 5.5, 18, 13, 2), path('M3.5 7l8.5 6 8.5-6', 'detail')],
  book: [path('M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z', 'body'), path('M5 17a3 3 0 0 1 3-3h11', 'detail')],
  megaphone: [
    path('M4 10v4a1 1 0 0 0 1 1h2l5 4V5L7 9H5a1 1 0 0 0-1 1z', 'body'),
    path('M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11'),
  ],
  image: [rect(3.5, 4.5, 17, 15, 2), circle(9, 10, 1.8, 'detail'), path('M20.5 16l-5-5-9.5 8.5', 'detail')],
  folder: [path('M3.5 7a2 2 0 0 1 2-2h3.6a2 2 0 0 1 1.4.6L12 7.5h6.5a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z', 'body')],
  chat: [
    path('M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v8a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 3.5V17A2.5 2.5 0 0 1 4 14.5z', 'body'),
    path('M8 9h8M8 12.5h5', 'detail'),
  ],
  sparkle: [
    path('M10 3.5c.5 3.6 2.9 6 6.5 6.5-3.6.5-6 2.9-6.5 6.5-.5-3.6-2.9-6-6.5-6.5 3.6-.5 6-2.9 6.5-6.5z', 'body'),
    path('M18 14.5c.2 1.6 1.4 2.8 3 3-1.6.2-2.8 1.4-3 3-.2-1.6-1.4-2.8-3-3 1.6-.2 2.8-1.4 3-3z', 'body'),
    path('M18.5 3v4M16.5 5h4'),
  ],
  lightbulb: [
    path('M8.5 14.5c-1.7-1.3-2.8-3.3-2.8-5.5a6.3 6.3 0 0 1 12.6 0c0 2.2-1.1 4.2-2.8 5.5-.6.5-1 1.2-1 2v.5h-5v-.5c0-.8-.4-1.5-1-2z', 'body'),
    path('M9.5 19.5h5M10.5 22h3'),
  ],
  briefcase: [
    rect(3.5, 7, 17, 12.5, 2),
    path('M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7'),
    path('M3.5 12.5h17', 'detail'),
  ],
  chart: [rect(4, 11, 4, 8.5, 1.2), rect(10, 4.5, 4, 15, 1.2), rect(16, 8, 4, 11.5, 1.2)],
  search: [circle(11, 11, 6.5), path('M20 20l-4.2-4.2')],
  tag: [
    path('M3.5 5.5v5.2a2 2 0 0 0 .6 1.4l7.8 7.8a2 2 0 0 0 2.8 0l5.2-5.2a2 2 0 0 0 0-2.8L12.1 4.1a2 2 0 0 0-1.4-.6H5.5a2 2 0 0 0-2 2z', 'body'),
    circle(8, 8, 1.5, 'detail'),
  ],
  settings: [path(GEAR, 'body'), circle(12, 12, 3, 'detail')],
  sort: [path('M7 4v16M3.5 16.5L7 20l3.5-3.5M17 20V4M13.5 7.5L17 4l3.5 3.5')],
  filter: [path('M4 5h16l-6 7.5V19l-4 1.5v-8z', 'body')],
  more: [circle(5, 12, 1.4, 'dot'), circle(12, 12, 1.4, 'dot'), circle(19, 12, 1.4, 'dot')],
  copy: [rect(8, 8, 12, 12, 2), path('M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2')],
  clipboard: [
    path('M8.5 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-1.5', 'body'),
    rect(8.5, 3, 7, 4, 1.5),
  ],
  checkCircle: [circle(12, 12, 9), path('M8 12.5l2.7 2.7L16 9.8', 'detail')],
  check: [path('M5 12.5l4.5 4.5L19 7.5')],
  close: [path('M6 6l12 12M18 6L6 18')],
  chevronDown: [path('M6 9l6 6 6-6')],
  chevronRight: [path('M9 6l6 6-6 6')],
  eye: [path('M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z', 'body'), circle(12, 12, 2.8, 'detail')],
  trash: [
    path('M6 6.5l.9 12.1a2 2 0 0 0 2 1.9h6.2a2 2 0 0 0 2-1.9L18 6.5', 'body'),
    path('M4 6.5h16M9.5 6.5V5A1.5 1.5 0 0 1 11 3.5h2A1.5 1.5 0 0 1 14.5 5v1.5'),
    path('M10 10.5v6M14 10.5v6', 'detail'),
  ],
  duplicate: [
    rect(8, 8, 12, 12, 2),
    path('M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2'),
    path('M14 11v6M11 14h6', 'detail'),
  ],
  import: [path('M12 4v10.5M7.5 10l4.5 4.5 4.5-4.5'), path(TRAY)],
  export: [path('M12 14.5V4M7.5 8.5L12 4l4.5 4.5'), path(TRAY)],
  info: [circle(12, 12, 9), path('M12 11v5.5M12 7.75v.01', 'detail')],
  warning: [
    path('M10.3 4.6a2 2 0 0 1 3.4 0l7.1 12.4a2 2 0 0 1-1.7 3H4.9a2 2 0 0 1-1.7-3z', 'body'),
    path('M12 9.5v4M12 16.75v.01', 'detail'),
  ],
  error: [circle(12, 12, 9), path('M9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6', 'detail')],
  minimize: [path('M4.5 12h15')],
  maximize: [rect(5.25, 5.25, 13.5, 13.5, 2.25)],
  restore: [rect(4.75, 7.75, 11.5, 11.5, 2), path('M7.75 4.75H17A2.25 2.25 0 0 1 19.25 7v9.25')],
  keyboard: [rect(2.5, 6, 19, 12, 2), path('M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M8 14h8', 'detail')],
  edit: [path(PEN, 'body'), path('M13.5 7.5l3 3', 'detail')],
  chevronUp: [path('M6 15l6-6 6 6')],
  // From docs/design/desktop-v2/Main.dc.html (이동, 변수 있음).
  move: [path('M3 7h7l2 2h9v10H3z', 'body'), path('M13.5 14h5.5M17 11.5l2.5 2.5-2.5 2.5', 'detail')],
  braces: [path('M8 4C5 4 6 10 3 12c3 2 2 8 5 8M16 4c3 0 2 6 5 8-3 2-2 8-5 8')],
};

/** Every icon name, in declaration order (gallery, tests). */
export const ICON_NAMES = Object.keys(ICONS) as IconName[];

/** Per-icon stroke weight relative to the base (the mockup draws settings at 1.5). */
const WEIGHT: Partial<Record<IconName, number>> = { settings: 0.94 };

/**
 * Stroke width in viewBox units: 1.6 at 16px (the mockup), 2 at 12px, 1.8 at 14px;
 * never thinner than 1.25 so large icons keep some weight.
 */
function strokeWidthFor(size: number, name: IconName): number {
  const base = Math.min(2, Math.max(1.25, 25.6 / size));
  return Math.round(base * (WEIGHT[name] ?? 1) * 100) / 100;
}

const KNOCKOUT = { stroke: 'var(--pb-icon-knockout, var(--pb-color-on-accent, #fff))' };

function renderShape(shape: Shape, index: number, filled: boolean) {
  // The <svg> sets fill="none" and stroke="currentColor"; shapes only override that.
  let fill: string | undefined;
  let stroke: string | undefined;
  let style: { stroke: string } | undefined;
  if (shape.part === 'body' && filled) fill = 'currentColor';
  else if (shape.part === 'detail' && filled) style = KNOCKOUT;
  else if (shape.part === 'dot') {
    fill = 'currentColor';
    stroke = 'none';
  }
  switch (shape.kind) {
    case 'path':
      return <path key={index} d={shape.d} fill={fill} stroke={stroke} style={style} />;
    case 'circle':
      return <circle key={index} cx={shape.cx} cy={shape.cy} r={shape.r} fill={fill} stroke={stroke} style={style} />;
    case 'rect':
      return (
        <rect
          key={index}
          x={shape.x}
          y={shape.y}
          width={shape.width}
          height={shape.height}
          rx={shape.rx}
          fill={fill}
          stroke={stroke}
          style={style}
        />
      );
  }
}

/** Inline SVG icon; colour comes from `currentColor`. */
export function Icon({ name, size = 16, filled = false, className, title }: IconProps) {
  const shapes = ICONS[name] ?? ICONS.folder;
  return (
    <svg
      className={className ? `pb-icon ${className}` : 'pb-icon'}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidthFor(size, name)}
      strokeLinecap="round"
      strokeLinejoin="round"
      data-icon={name}
      data-filled={filled ? '' : undefined}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      {title && <title>{title}</title>}
      {shapes.map((shape, index) => renderShape(shape, index, filled))}
    </svg>
  );
}
