// 曲名とアーティスト名の比較。カタカナと英字は、子音の並びで音の近さを比べる。
const KANA = {
  k: "カキクケコ", g: "ガギグゲゴジヂ", s: "サシスセソザズゼゾ", t: "タテト", ch: "チ", d: "ダデドヅ", n: "ナニヌネノン",
  h: "ハヒヘホ", f: "フ", b: "バビブベボヴ", p: "パピプペポ", m: "マミムメモ", r: "ラリルレロ", ts: "ツ",
};
const CONSONANT = new Map(Object.entries(KANA).flatMap(([c, kana]) => [...kana].map((k) => [k, c])));

export const isJapanese = (s) => /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(s);
const hasUnreadable = (s) => /[^\p{Script=Latin}\p{Script=Katakana}\p{Script=Common}\p{Script=Inherited}]/u.test(s);
export const normalize = (s) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
export const stripNote = (s) => s.replace(/\s*[(（[][^)）\]]*[)）\]]/g, "").trim() || s;

function skeleton(s) {
  const latin = s
    .normalize("NFKC")
    .replace(/[\u30a1-\u30fa]/g, (k) => CONSONANT.get(k) ?? "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
  return latin
    .replace(/ti(?=on)|th|sh/g, "s")
    .replace(/ph/g, "f")
    .replace(/ck|qu?/g, "k")
    .replace(/x/g, "ks")
    .replace(/c(?=[eiy])/g, "s")
    .replace(/c(?!h)/g, "k")
    .replace(/ch/g, "c")
    .replace(/j/g, "g")
    .replace(/z/g, "s")
    .replace(/l/g, "r")
    .replace(/v/g, "b")
    .replace(/[aeiouyw]/g, "")
    .replace(/(.)\1+/g, "$1");
}

function similarity(a, b) {
  if (!a || !b) return 0;
  let prev = new Array(b.length + 1).fill(0);
  for (const x of a) {
    const row = [0];
    for (let j = 0; j < b.length; j++) row.push(x === b[j] ? prev[j] + 1 : Math.max(prev[j + 1], row[j]));
    prev = row;
  }
  return (2 * prev[b.length]) / (a.length + b.length);
}

// true: 同じ名前 / false: 違う名前 / null: 漢字やひらがなと英字など、比べられない
export function compare(a, b) {
  if (isJapanese(a) === isJapanese(b)) {
    const [x, y] = [normalize(a), normalize(b)];
    return x !== "" && y !== "" && (x.includes(y) || y.includes(x));
  }
  if (hasUnreadable(a) || hasUnreadable(b)) return null;
  return similarity(skeleton(a), skeleton(b)) >= 0.6;
}
