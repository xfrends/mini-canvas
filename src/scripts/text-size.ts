/**
 * How large a text is. Its box decides: every line gets the same share of the height, and the letters
 * are 0.8 of that, or smaller when the lines are set further apart.
 */
interface TextBox {
  height: number;
  text: string;
  lineSpacing?: number;
}

export const FONT_RATIO = 0.8;
export const lineCount = (el: Pick<TextBox, 'text'>): number => Math.max(1, (el.text || '').split('\n').length);
/** Distance between lines, 1 = the usual. One line has nothing to be apart from. */
export const lineSpacingOf = (el: TextBox): number => (lineCount(el) > 1 ? el.lineSpacing || 1 : 1);
export const fontSizeOf = (el: TextBox): number => ((el.height / lineCount(el)) * FONT_RATIO) / lineSpacingOf(el);
/** The height of the box that gives a text letters of this size. */
export const heightFor = (el: TextBox, fontSize: number): number => (fontSize * lineCount(el) * lineSpacingOf(el)) / FONT_RATIO;
