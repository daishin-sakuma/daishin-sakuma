// 公開リポジトリ（フォークを除く）の言語の割合を、README のグラフにする。
// 言語ごとにツールチップを出せるよう、棒は言語ごとに別の画像にして並べる。
import { mkdir, readFile, writeFile } from "node:fs/promises";

const COUNT = 6;
const COLUMNS = 3;
const README = "README.md";
const START = "<!-- top-langs:start -->";
const END = "<!-- top-langs:end -->";
const THEMES = {
  light: { name: "#1f2328", percent: "#59636e", palette: ["#d8008e", "#e9960d", "#6113d5", "#00adb4", "#db2d27", "#0071c3"] },
  dark: { name: "#f0f6fc", percent: "#9198a1", palette: ["#ff37ae", "#ffa92b", "#8558fe", "#1be5ee", "#fe564a", "#319cfc"] },
};

// palette の何番目の色を使うか。順位が入れ替わっても、言語の色は変えない。
const COLOR_OF = { TypeScript: 0, JavaScript: 1, "Objective-C": 2, CSS: 3, C: 4, HTML: 5 };

// 10 × 10 の Squircle。円弧の角丸と違い、辺から角へ曲がり方がなめらかに変わる。
const SWATCH = (() => {
  const [size, reach, handle] = [10, 3, 0.45]; // 曲がり始める位置と、制御点の角からの距離
  const [far, near] = [size - reach, size - handle];
  return `M${reach} 0H${far}C${near} 0 ${size} ${handle} ${size} ${reach}V${far}C${size} ${near} ${near} ${size} ${far} ${size}H${reach}C${handle} ${size} 0 ${near} 0 ${far}V${reach}C0 ${handle} ${handle} 0 ${reach} 0Z`;
})();

const { GITHUB_TOKEN: token, LOGIN: login } = process.env;
if (!token || !login) throw new Error("GITHUB_TOKEN と LOGIN が必要です");

const query = `query($login: String!, $after: String) {
  user(login: $login) {
    repositories(first: 100, after: $after, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
      pageInfo { hasNextPage endCursor }
      nodes { languages(first: 20, orderBy: { field: SIZE, direction: DESC }) { edges { size node { name } } } }
    }
  }
}`;

const totals = new Map();
let after = null;
do {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { authorization: `bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query, variables: { login, after } }),
  });
  const json = await res.json();
  if (!res.ok || json.errors || !json.data?.user) {
    throw new Error(`GitHub API: ${res.status} ${JSON.stringify(json.errors ?? json)}`);
  }
  const { nodes, pageInfo } = json.data.user.repositories;
  for (const { languages } of nodes) {
    for (const { size, node } of languages.edges) {
      const entry = totals.get(node.name) ?? { name: node.name, size: 0 };
      entry.size += size;
      totals.set(node.name, entry);
    }
  }
  after = pageInfo.hasNextPage ? pageInfo.endCursor : null;
} while (after);

const langs = [...totals.values()].sort((a, b) => b.size - a.size).slice(0, COUNT);
if (langs.length === 0) throw new Error("言語の情報がありません");
const sum = langs.reduce((n, l) => n + l.size, 0);
const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const pct = (l) => `${((l.size / sum) * 100).toFixed(1)}%`;

// ここに載っていない言語には、余っている色を割り当てる。
const spare = [...Array(COUNT).keys()].filter((i) => !langs.some((l) => COLOR_OF[l.name] === i));
for (const l of langs) l.color = COLOR_OF[l.name] ?? spare.shift();

// Retina の Firefox は viewBox のない SVG を横に縮めて描くので、どの SVG にも viewBox を付ける。
// slice と、画像より必ず広い viewBox を組み合わせると、等倍のまま端に寄せて切り抜かれ、角丸やすき間の大きさが幅で変わらない。
const BAR = 10;
const WIDE = 4000;
function renderSegment(i, theme) {
  const last = langs.length - 1;
  const svg = (width, ratio, shape) =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${BAR}" preserveAspectRatio="${ratio}"><path fill="${theme.palette[langs[i].color]}" d="${shape}"/></svg>\n`;
  if (last === 0) return svg(846, "none", "M5 0H841a5 5 0 0 1 0 10H5A5 5 0 0 1 5 0Z");
  // 両端は外側だけを丸める。
  if (i === 0) return svg(WIDE, "xMinYMid slice", `M5 0H${WIDE}V10H5A5 5 0 0 1 5 0Z`);
  if (i === last) return svg(WIDE, "xMaxYMid slice", `M0 0H${WIDE - 5}a5 5 0 0 1 0 10H0Z`);
  // 間の棒は左に 2px のすき間を空ける。最後の棒は右端に寄せるので、その手前の棒は右にも空ける。
  // 両側を空ける棒だけは端に寄せられないので、PC での幅（846px）を基準に伸び縮みさせる。
  if (i < last - 1) return svg(WIDE, "xMinYMid slice", `M2 0H${WIDE}V10H2Z`);
  const width = Math.round((langs[i].size / sum) * 846);
  return svg(width, "none", `M2 0H${width - 2}V10H2Z`);
}

// 凡例は言語ごとに別の画像にする。列の幅が足りるうちは等倍で左に寄り、足りなければ文字ごと縮む。
const ITEM = { width: Math.ceil(Math.max(...langs.map((l) => l.name.length)) * 7.6 + 60), height: 21 };
function renderLegendItem(l, theme) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${ITEM.width} ${ITEM.height}" preserveAspectRatio="xMinYMid meet">
<style>
text { font: 14px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif }
.n { fill: ${theme.name}; font-weight: 600 }
.p { fill: ${theme.percent} }
</style>
<path transform="translate(0 5.5)" d="${SWATCH}" fill="${theme.palette[l.color]}"/><text x="15" y="15.5"><tspan class="n">${esc(l.name)}</tspan><tspan class="p" dx="4">${pct(l)}</tspan></text>
</svg>
`;
}

const picture = (file, attrs) =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="./profile/${file}-dark.svg" /><img src="./profile/${file}-light.svg" ${attrs} /></picture>`;

// 合計が 100% を超えると折り返すので切り捨てる。画像の間に空白が入ってもずれるので、1 行につなげる。
const bar = langs.map((l, i) => {
  const label = `${esc(l.name)} ${pct(l)}`;
  const width = Math.floor((l.size / sum) * 10000) / 100;
  const link = `https://github.com/${login}?${new URLSearchParams({ tab: "repositories", language: l.name.toLowerCase().replace(/ /g, "-") })}`;
  return `<a href="${esc(link)}">${picture(`top-langs-${i + 1}`, `width="${width}%" height="${BAR}" title="${label}" alt="${label}"`)}</a>`;
});

// 3 つで 1 行。棒と同じく、合計が 100% を超えないようにする。
const legend = langs.map((l, i) => {
  const item = picture(`top-langs-legend-${i + 1}`, `width="${Math.floor(10000 / COLUMNS) / 100}%" height="${ITEM.height}" alt="${esc(l.name)} ${pct(l)}"`);
  return i % COLUMNS === 0 ? `<br />${item}` : item;
});

const readme = await readFile(README, "utf8");
const start = readme.indexOf(START);
const end = readme.indexOf(END);
if (start < 0 || end < start) throw new Error(`${README} に ${START} と ${END} が必要です`);

await mkdir("profile", { recursive: true });
for (const [name, theme] of Object.entries(THEMES)) {
  for (const [i, l] of langs.entries()) {
    await writeFile(`profile/top-langs-${i + 1}-${name}.svg`, renderSegment(i, theme));
    await writeFile(`profile/top-langs-legend-${i + 1}-${name}.svg`, renderLegendItem(l, theme));
  }
}
const block = `<p>${bar.join("")}${legend.join("")}</p>`;
await writeFile(README, `${readme.slice(0, start + START.length)}\n${block}\n${readme.slice(end)}`);
console.log(langs.map((l) => `${l.name} ${pct(l)}`).join(", "));
