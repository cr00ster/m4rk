export function measureLine(text, fontString) {
  const size = Number(/(\d+(?:\.\d+)?)px/.exec(String(fontString || ""))?.[1] || 16);
  let width = 0;
  for (const ch of String(text)) {
    if (/[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7af\uf900-\ufaff\uffef]/.test(ch)) width += size;
    else if (/[ilI.,'!:;|]/.test(ch)) width += size * 0.3;
    else if (/[mwMW@%]/.test(ch)) width += size * 0.85;
    else if (/\s/.test(ch)) width += size * 0.28;
    else width += size * 0.55;
  }
  return width;
}
