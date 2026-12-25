const ANSI_SEQUENCE = /\x1B(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1B\\))/g;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const wideCharacter =
  /^(?:[\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|\p{Extended_Pictographic}|\p{Emoji_Presentation}|\p{Regional_Indicator})/u;

export function terminalText(value: string): string {
  return value
    .replace(ANSI_SEQUENCE, "")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");
}

export function dispWidth(s: string): number {
  let w = 0;
  for (const { segment } of graphemes.segment(terminalText(s))) {
    w += wideCharacter.test(segment) ? 2 : 1;
  }
  return w;
}

export function pad(s: string, n: number): string {
  const text = terminalText(s);
  return text + " ".repeat(Math.max(0, n - dispWidth(text)));
}
