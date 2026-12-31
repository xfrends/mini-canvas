/**
 * Templates: sets of ready-made slides. They are not stored pictures but laid out on the spot, in the
 * size, colors and typeface of the design they go into, so they look like the rest of it. In a video
 * the same slides come with entrances, a camera move and a length that leaves time to read them.
 */
import { elementInputSchema, slideSchema, type CanvasElement, type CanvasState, type ElementInput, type Slide } from './canvas.ts';
import { DEFAULT_COLORS, type DesignSystem } from './design-system.ts';
import { contrast, isVideoDesign } from './lint.ts';
import { FONT_RATIO } from '../scripts/text-size.ts';

export interface Template {
  id: string;
  name: string;
  about: string;
  slides: Slide[];
}

type Values = Partial<ElementInput>;
type Place = Pick<CanvasState, 'width' | 'height'> & { designSystem: DesignSystem | null; video: boolean };
type Point = { title: string; text: string };

const WORDS_PER_SECOND = 3;

/** One slide while it is being laid out. */
class Page {
  readonly elements: CanvasElement[] = [];
  readonly w: number;
  readonly h: number;
  /** The short side: sizes are shares of it. */
  readonly s: number;
  readonly tall: boolean;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly colors: DesignSystem['colors'];
  readonly font: DesignSystem['fontFamily'];
  /** What comes in together in a video; the next group follows a moment later. */
  private group = 0;
  private words = 0;

  constructor(readonly place: Place, private readonly name: string, readonly background: string) {
    const { width, height, designSystem } = place;
    [this.w, this.h, this.s, this.tall] = [width, height, Math.min(width, height), height > width];
    const margin = this.s * 0.075;
    // A phone shows its own buttons over the top and bottom of a tall video.
    const ends = height > width * 1.6 ? height * 0.12 : margin;
    [this.left, this.right, this.top, this.bottom] = [margin, width - margin, ends, height - ends];
    this.colors = designSystem?.colors ?? DEFAULT_COLORS;
    this.font = designSystem?.fontFamily ?? 'sans';
    this.add({ type: 'rect', x: 0, y: 0, width, height, fill: background }, false);
  }

  get wide(): number {
    return this.right - this.left;
  }

  /**
   * A color that reads well on `on`: `wanted` if it is clear enough there (contrast `least`), or else
   * the color of the page on a colored surface, the color of text on a page, and black or white if neither will do.
   */
  ink(on: string, wanted?: string, least = 4.6): string {
    const { text, background } = this.colors;
    const clear = (color: string) => contrast(color, on) ?? 0;
    const found = [wanted, background, text].find((color) => color && clear(color) >= least);
    return found ?? (clear('#ffffff') > clear('#000000') ? '#ffffff' : '#000000');
  }

  /** What is added from here on comes in after what is there. */
  next(): this {
    this.group += 1;
    return this;
  }

  add(values: Values & Pick<ElementInput, 'type'>, moves = true): CanvasElement {
    const start = Math.round(this.group * 0.25 * 100) / 100;
    const entrance: Values = this.place.video && moves ? { animIn: 'rise', animStart: start, animDuration: 0.4 } : {};
    const round = (n = 0) => Math.round(n * 10) / 10;
    const box = { x: round(values.x), y: round(values.y), width: round(values.width), height: round(values.height) };
    const el: CanvasElement = { id: `${this.name}-${this.elements.length}`, ...elementInputSchema.parse({ fill: this.colors.primary, fontFamily: this.font, ...entrance, ...values, ...box }) };
    this.elements.push(el);
    return el;
  }

  /** Everything `draw` adds belongs together: the editor picks and moves it as one. */
  together(draw: () => void): void {
    const first = this.elements.length;
    draw();
    for (const el of this.elements.slice(first)) el.group = `${this.name}-${first}`;
  }

  /** A panel to put things on; in a video it lies a little above the page. */
  panel(x: number, y: number, width: number, height: number, values: Values = {}): CanvasElement {
    const depth: Values = this.place.video ? { effects: { shadow: { strength: 0.5, opacity: 0.2, blur: this.s * 0.022 } } } : {};
    return this.add({ type: 'rect', x, y, width, height, radius: Math.round(this.s * 0.03), ...depth, ...values });
  }

  /** Text of `size` px, broken into lines that fit `width`; smaller if a word is wider than that. Returns where it ends. */
  text(content: string, x: number, y: number, width: number, size: number, values: Values & { on?: string } = {}): number {
    const { on = this.background, ...rest } = values;
    const bold = rest.bold !== false;
    const letter = (this.font === 'mono' ? 0.63 : bold ? 0.6 : 0.55) * (rest.uppercase ? 1.18 : 1) + (rest.letterSpacing ?? 0);
    const longest = Math.max(...content.split(/\s+/).map((word) => word.length));
    const px = Math.min(size, width / (longest * letter + 0.3));
    const room = Math.floor(width / (px * letter));
    const rows: string[] = [];
    for (const word of content.split(/\s+/)) {
      const last = rows.at(-1);
      if (last !== undefined && last.length + 1 + word.length <= room) rows[rows.length - 1] = `${last} ${word}`;
      else rows.push(word);
    }
    this.words += content.split(/\s+/).length;
    const height = (px / FONT_RATIO) * rows.length;
    this.add({ type: 'text', x, y, width, height, fill: this.ink(on, undefined, px >= 24 ? 3.05 : 4.6), ...rest, text: rows.join('\n') });
    return y + height;
  }

  /** A small line in capitals above a title. */
  label(content: string, x: number, y: number, width: number, values: Values & { on?: string } = {}): number {
    return this.text(content, x, y, width, this.s * 0.027, { uppercase: true, letterSpacing: 0.12, ...values });
  }

  /** Lay something out from the top, then move it so it stands in the middle between `from` and `to`. */
  middle(from: number, to: number, draw: (y: number) => number): void {
    const first = this.elements.length;
    const end = draw(from);
    const down = Math.max(0, (to - end) / 2);
    for (const el of this.elements.slice(first)) el.y = Math.round((el.y + down) * 10) / 10;
  }

  /** The finished slide; `zoom` = the camera moves in slowly. */
  slide(zoom = false): Slide {
    const { video } = this.place;
    const duration = video ? Math.max(4, Math.ceil((this.group * 0.25 + 1.5 + this.words / WORDS_PER_SECOND) * 2) / 2) : undefined;
    return slideSchema.parse({
      id: this.name,
      elements: this.elements,
      ...(video ? { duration, transition: 'fade', camera: zoom ? [{ t: 0 }, { t: duration, zoom: 1.06, ease: 'linear' }] : [] } : {}),
    });
  }
}

// ---------- Layouts ----------

type Draw = (place: Place, name: string) => Slide;

/** Title on the primary color, with a few circles beside it. */
const cover = (label: string, title: string, about: string): Draw => (place, name) => {
  const colors = place.designSystem?.colors ?? DEFAULT_COLORS;
  const p = new Page(place, name, colors.primary);
  const big = p.s * (p.tall ? 0.5 : 0.62);
  const [cx, cy] = p.tall ? [p.right - big, p.top] : [p.right - big, (p.h - big) / 2];
  p.add({ type: 'circle', x: cx, y: cy, width: big, height: big, fill: p.colors.background, opacity: 0.14 }, false);
  p.add({ type: 'circle', x: cx + big * 0.2, y: cy + big * 0.2, width: big * 0.6, height: big * 0.6, fill: p.colors.accent }, false);
  p.add({ type: 'circle', x: cx - big * 0.06, y: cy + big * 0.7, width: big * 0.24, height: big * 0.24, fill: p.colors.background }, false);
  const width = p.tall ? p.wide : p.wide - big - p.s * 0.12;
  p.middle(p.tall ? p.top + big + p.s * 0.06 : p.top, p.bottom, (y) => {
    y = p.text(label, p.left, y, width, p.s * 0.036, { uppercase: true, letterSpacing: 0.12 });
    y = p.text(title, p.left, y + p.s * 0.025, width, p.s * 0.105);
    return p.next().text(about, p.left, y + p.s * 0.035, width, p.s * 0.042, { bold: false });
  });
  return p.slide(true);
};

/** Title on the background, with a panel that shows one large shape. */
const showcase = (label: string, title: string, about: string): Draw => (place, name) => {
  const p = new Page(place, name, (place.designSystem?.colors ?? DEFAULT_COLORS).background);
  const box = p.tall ? { x: p.left, y: p.top, w: p.wide, h: (p.bottom - p.top) * 0.46 } : { x: p.left + p.wide * 0.58, y: p.top, w: p.wide * 0.42, h: p.bottom - p.top };
  p.panel(box.x, box.y, box.w, box.h, { animIn: 'none' });
  const size = Math.min(box.w, box.h) * 0.55;
  p.add({ type: 'polygon', shape: 'star', x: box.x + (box.w - size) / 2, y: box.y + (box.h - size) / 2, width: size, height: size, fill: p.ink(p.colors.primary, p.colors.accent, 1.5) }, false);
  const width = p.tall ? p.wide : p.wide * 0.52;
  p.middle(p.tall ? box.y + box.h + p.s * 0.05 : p.top, p.bottom, (y) => {
    y = p.label(label, p.left, y, width, { fill: p.ink(p.background, p.colors.primary) });
    y = p.text(title, p.left, y + p.s * 0.025, width, p.s * 0.1);
    return p.next().text(about, p.left, y + p.s * 0.035, width, p.s * 0.042, { bold: false });
  });
  return p.slide(true);
};

/** A thick bar beside a large title. */
const front = (label: string, title: string, about: string): Draw => (place, name) => {
  const p = new Page(place, name, (place.designSystem?.colors ?? DEFAULT_COLORS).background);
  const bar = p.s * 0.03;
  const x = p.left + bar + p.s * 0.06;
  p.add({ type: 'rect', x: p.left, y: p.top, width: bar, height: p.bottom - p.top, fill: p.colors.primary }, false);
  const width = (p.right - x) * (p.tall ? 1 : 0.85);
  p.middle(p.top, p.bottom, (y) => {
    y = p.label(label, x, y, width, { fill: p.ink(p.background, p.colors.primary) });
    y = p.text(title, x, y + p.s * 0.03, width, p.s * 0.125);
    return p.next().text(about, x, y + p.s * 0.04, width, p.s * 0.042, { bold: false });
  });
  return p.slide(true);
};

/** One point: a very large number, and what it stands for. */
const point = (number: string, title: string, about: string): Draw => (place, name) => {
  const p = new Page(place, name, (place.designSystem?.colors ?? DEFAULT_COLORS).background);
  const big = p.s * 0.5;
  const width = p.tall ? p.wide : p.wide * 0.6;
  const x = p.right - width;
  const color = p.ink(p.background, p.colors.primary, 3);
  if (!p.tall) p.text(number, p.left, (p.h - big / FONT_RATIO) / 2, p.wide * 0.34, big, { fill: color });
  p.middle(p.top, p.bottom, (y) => {
    if (p.tall) y = p.text(number, x, y, width, big, { fill: color }) + p.s * 0.02;
    y = p.next().text(title, x, y, width, p.s * 0.075);
    return p.next().text(about, x, y + p.s * 0.035, width, p.s * 0.038, { bold: false });
  });
  return p.slide();
};

/** A title and a few numbered lines. */
const list = (title: string, items: Point[]): Draw => (place, name) => {
  const p = new Page(place, name, (place.designSystem?.colors ?? DEFAULT_COLORS).background);
  const dot = p.s * 0.085;
  p.middle(p.top, p.bottom, (y) => {
    y = p.text(title, p.left, y, p.wide, p.s * 0.075) + p.s * (p.tall ? 0.09 : 0.055);
    const x = p.left + dot + p.s * 0.04;
    items.forEach((item, i) => {
      const size = p.s * 0.04;
      p.next().together(() => {
        p.add({ type: 'circle', x: p.left, y, width: dot, height: dot });
        p.text(String(i + 1), p.left, y + (dot - size / FONT_RATIO) / 2, dot, size, { align: 'center', on: p.colors.primary });
      });
      const end = p.text(item.title, x, y, p.right - x, p.s * 0.044);
      y = p.text(item.text, x, end, p.right - x, p.s * 0.034, { bold: false }) + p.s * (p.tall ? 0.075 : 0.045);
    });
    return y - p.s * 0.05;
  });
  return p.slide();
};

/** One sentence, large, on a colored page. */
const statement = (text: string, below: string): Draw => (place, name) => {
  const colors = place.designSystem?.colors ?? DEFAULT_COLORS;
  const p = new Page(place, name, colors.text);
  p.middle(p.top, p.bottom, (y) => {
    p.add({ type: 'rect', x: p.left, y, width: p.s * 0.14, height: p.s * 0.014, fill: p.colors.accent });
    y = p.text(text, p.left, y + p.s * 0.06, p.wide, p.s * 0.105);
    return p.next().text(below, p.left, y + p.s * 0.045, p.wide * (p.tall ? 1 : 0.75), p.s * 0.042, { bold: false });
  });
  return p.slide(true);
};

/** What someone said, on a panel. */
const quote = (text: string, who: string, role: string): Draw => (place, name) => {
  const p = new Page(place, name, (place.designSystem?.colors ?? DEFAULT_COLORS).background);
  const on = p.colors.primary;
  p.panel(p.left, p.top, p.wide, p.bottom - p.top, { animIn: 'none' });
  const pad = p.s * 0.08;
  p.middle(p.top + pad / 2, p.bottom - pad / 2, (y) => {
    const width = p.wide - 2 * pad;
    y = p.text('“', p.left + pad, y, width, p.s * 0.2, { on, fill: p.ink(on, p.colors.accent, 3), fontFamily: 'serif' });
    y = p.text(text, p.left + pad, y, width, p.s * 0.066, { on, italic: true, bold: false });
    y = p.next().text(who, p.left + pad, y + p.s * 0.05, width, p.s * 0.04, { on });
    return p.text(role, p.left + pad, y, width, p.s * 0.036, { on, bold: false });
  });
  return p.slide(true);
};

/** Three cards, side by side or below each other. */
const cards = (title: string, items: Point[], kinds: ElementInput['kind'][]): Draw => (place, name) => {
  const p = new Page(place, name, (place.designSystem?.colors ?? DEFAULT_COLORS).background);
  const on = p.colors.primary;
  const top = p.text(title, p.left, p.top, p.wide, p.s * 0.075) + p.s * 0.06;
  const gap = p.s * 0.035;
  const pad = p.s * 0.045;
  const width = p.tall ? p.wide : (p.wide - gap * (items.length - 1)) / items.length;
  const height = p.tall ? (p.bottom - top - gap * (items.length - 1)) / items.length : p.bottom - top;
  const icon = p.s * (p.tall ? 0.12 : 0.11);
  items.forEach((item, i) => {
    const [x, y] = p.tall ? [p.left, top + i * (height + gap)] : [p.left + i * (width + gap), top];
    const beside = p.tall ? icon + pad : 0;
    p.next().together(() => {
      p.panel(x, y, width, height);
      p.middle(y + pad / 2, y + height - pad / 2, (at) => {
        const first = at;
        if (!p.tall) at += icon + p.s * 0.035;
        at = p.text(item.title, x + pad + beside, at, width - 2 * pad - beside, p.s * 0.046, { on });
        at = p.text(item.text, x + pad + beside, at + p.s * 0.012, width - 2 * pad - beside, p.s * 0.036, { on, bold: false });
        p.add({ type: 'node', kind: kinds[i], text: '', x: x + pad, y: p.tall ? first + (at - first - icon) / 2 : first, width: icon, height: icon, fill: p.ink(on, p.colors.accent, 3) });
        return at;
      });
    });
  });
  return p.slide();
};

/** One figure, as large as it goes. */
const figure = (label: string, value: string, about: string): Draw => (place, name) => {
  const p = new Page(place, name, (place.designSystem?.colors ?? DEFAULT_COLORS).background);
  p.middle(p.top, p.bottom, (y) => {
    y = p.label(label, p.left, y, p.wide, { align: 'center' });
    y = p.next().text(value, p.left, y, p.wide, p.s * 0.34, { align: 'center', fill: p.ink(p.background, p.colors.primary, 3) });
    const width = p.wide * (p.tall ? 0.9 : 0.62);
    return p.next().text(about, (p.w - width) / 2, y + p.s * 0.01, width, p.s * 0.042, { align: 'center', bold: false });
  });
  return p.slide(true);
};

/** A chart, and the one thing to take from it. */
const chart = (title: string, about: string, data: { label: string; value: number }[]): Draw => (place, name) => {
  const p = new Page(place, name, (place.designSystem?.colors ?? DEFAULT_COLORS).background);
  const width = p.tall ? p.wide : p.wide * 0.4;
  const words = (y: number) => {
    y = p.text(title, p.left, y, width, p.s * 0.075);
    return p.text(about, p.left, y + p.s * 0.03, width, p.s * 0.036, { bold: false });
  };
  let top = p.top;
  if (p.tall) top = words(p.top) + p.s * 0.08;
  else p.middle(p.top, p.bottom, words);
  const x = p.tall ? p.left : p.left + p.wide * 0.48;
  p.next().add({ type: 'chart', chartType: 'bar', data, x, y: top, width: p.right - x, height: p.bottom - top, fill: p.ink(p.background, p.colors.primary, 3) });
  return p.slide();
};

/** A table that compares two things. */
const table = (title: string, cells: string[][]): Draw => (place, name) => {
  const p = new Page(place, name, (place.designSystem?.colors ?? DEFAULT_COLORS).background);
  p.middle(p.top, p.bottom, (y) => {
    y = p.text(title, p.left, y, p.wide, p.s * 0.075) + p.s * 0.06;
    const height = Math.min(p.bottom - y, cells.length * p.s * (p.tall ? 0.15 : 0.115));
    p.next().add({ type: 'table', cells, x: p.left, y, width: p.wide, height, fill: p.ink(p.background, p.colors.primary) });
    return y + height;
  });
  return p.slide();
};

/** Steps along a line. */
const steps = (title: string, items: Point[]): Draw => (place, name) => {
  const p = new Page(place, name, (place.designSystem?.colors ?? DEFAULT_COLORS).background);
  const dot = p.s * 0.1;
  const size = p.s * 0.045;
  const top = p.text(title, p.left, p.top, p.wide, p.s * 0.075) + p.s * (p.tall ? 0.09 : 0.14);
  const step = (p.tall ? p.bottom - top : p.wide) / items.length;
  const line = p.s * 0.008;
  const length = step * (items.length - 1);
  p.add({ type: 'rect', fill: p.colors.secondary, ...(p.tall ? { x: p.left + (dot - line) / 2, y: top + dot / 2, width: line, height: length } : { x: p.left + dot / 2, y: top + (dot - line) / 2, width: length, height: line }) });
  items.forEach((item, i) => {
    const [x, y] = p.tall ? [p.left, top + i * step] : [p.left + i * step, top];
    p.next().together(() => {
      p.add({ type: 'circle', x, y, width: dot, height: dot });
      p.text(String(i + 1), x, y + (dot - size / FONT_RATIO) / 2, dot, size, { align: 'center', on: p.colors.primary });
    });
    const [tx, ty] = p.tall ? [x + dot + p.s * 0.05, y] : [x, y + dot + p.s * 0.045];
    const width = p.tall ? p.right - tx : step - p.s * 0.05;
    const end = p.text(item.title, tx, ty, width, p.s * 0.044);
    p.text(item.text, tx, end + p.s * 0.008, width, p.s * 0.034, { bold: false });
  });
  return p.slide();
};

/** What to do next, with a button and an address. */
const closing = (title: string, button: string, address: string): Draw => (place, name) => {
  const p = new Page(place, name, (place.designSystem?.colors ?? DEFAULT_COLORS).primary);
  const on = p.ink(p.background, p.colors.accent, 1.5);
  p.middle(p.top, p.bottom, (y) => {
    const wide = p.wide * (p.tall ? 1 : 0.8);
    y = p.text(title, (p.w - wide) / 2, y, wide, p.s * 0.11, { align: 'center' }) + p.s * 0.07;
    const [width, height, size] = [p.s * 0.52, p.s * 0.125, p.s * 0.042];
    p.next().together(() => {
      p.panel((p.w - width) / 2, y, width, height, { fill: on, radius: height / 2 });
      p.text(button, (p.w - width) / 2 + height / 3, y + (height - size / FONT_RATIO) / 2, width - (height * 2) / 3, size, { align: 'center', on });
    });
    return p.next().text(address, p.left, y + height + p.s * 0.05, p.wide, p.s * 0.036, { align: 'center', bold: false });
  });
  return p.slide(true);
};

// ---------- The sets ----------

const SETS: { id: string; name: string; about: string; slides: Draw[] }[] = [
  {
    id: 'tips',
    name: 'Tips',
    about: 'Teach something in a few points',
    slides: [
      cover('Tips', 'Three habits that save you time', 'Small changes you can start today'),
      point('1', 'Say what the first tip is', 'Explain in one or two short sentences why it helps and how to begin.'),
      list('What to do each day', [
        { title: 'Start with one thing', text: 'Choose what matters most before you open your mail.' },
        { title: 'Work in blocks', text: 'Give each task its own stretch of time.' },
        { title: 'Close the day', text: 'Write down where you will go on tomorrow.' },
      ]),
      statement('One sentence people will remember', 'A line that explains it, or says what it means for them.'),
      closing('Try it this week', 'Follow for more', '@yourname'),
    ],
  },
  {
    id: 'product',
    name: 'Product',
    about: 'Show what you offer and why',
    slides: [
      showcase('New', 'The name of your product', 'Say in one line what it does and for whom'),
      cards(
        'Why people choose it',
        [
          { title: 'First benefit', text: 'What gets easier or better.' },
          { title: 'Second benefit', text: 'What they no longer have to do.' },
          { title: 'Third benefit', text: 'What makes it different.' },
        ],
        ['check', 'calendar', 'user'],
      ),
      figure('From', '$00', 'Put your price or your strongest number here, and say what is included.'),
      quote('Put here what a customer said about you, in their own words.', 'Name of the customer', 'What they do'),
      closing('Ready to start?', 'Order now', 'yourwebsite.com'),
    ],
  },
  {
    id: 'report',
    name: 'Report',
    about: 'Figures, a comparison and a plan',
    slides: [
      front('Report', 'What we learned this quarter', 'Your team, month and year'),
      chart('The headline of your chart', 'Say what the figures mean. These are examples: put in your own.', [
        { label: 'Jan', value: 24 },
        { label: 'Feb', value: 31 },
        { label: 'Mar', value: 45 },
        { label: 'Apr', value: 58 },
      ]),
      table('Before and after', [
        ['', 'Before', 'After'],
        ['First point', 'How it was', 'How it is'],
        ['Second point', 'How it was', 'How it is'],
        ['Third point', 'How it was', 'How it is'],
      ]),
      steps('What comes next', [
        { title: 'Prepare', text: 'What has to be ready first.' },
        { title: 'Build', text: 'Who makes it, and when.' },
        { title: 'Launch', text: 'How you know it worked.' },
      ]),
      closing('Questions?', 'Get in touch', 'you@yourcompany.com'),
    ],
  },
];

/** All templates, laid out for this design. */
export function templatesFor(canvas: CanvasState): Template[] {
  const place: Place = { width: canvas.width, height: canvas.height, designSystem: canvas.designSystem, video: isVideoDesign(canvas) };
  return SETS.map(({ id, name, about, slides }) => ({ id, name, about, slides: slides.map((draw, i) => draw(place, `${id}-${i + 1}`)) }));
}
