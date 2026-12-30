// 公開リポジトリ（フォークを除く）の言語の割合を、SVG のカードにする。
import { mkdir, writeFile } from "node:fs/promises";

const COUNT = 6;
const COLUMNS = 3;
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

// viewBox を付けず位置を % で決めるので、幅が変わっても文字の大きさは変わらない。
function render(theme) {
  let x = 0;
  const gaps = [];
  const bar = langs.map((l) => {
    const w = (l.size / sum) * 100;
    const rect = `<rect x="${x.toFixed(3)}%" width="${w.toFixed(3)}%" height="10" fill="${theme.palette[l.color]}"/>`;
    if (x > 0) gaps.push(`<line x1="${x.toFixed(3)}%" x2="${x.toFixed(3)}%" y2="10" stroke="#000" stroke-width="2"/>`);
    x += w;
    return rect;
  });
  const items = langs.map((l, i) => {
    const left = ((i % COLUMNS) * 100) / COLUMNS;
    const y = 40 + Math.floor(i / COLUMNS) * 28;
    return `<svg x="${left.toFixed(3)}%" y="${y - 12}" overflow="visible"><path transform="translate(0 3)" d="${SWATCH}" fill="${theme.palette[l.color]}"/><text x="15" y="13"><tspan class="n">${esc(l.name)}</tspan><tspan class="p" dx="4">${pct(l)}</tspan></text></svg>`;
  });
  const height = 28 + Math.ceil(langs.length / COLUMNS) * 28 - 8;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="${height}" role="img" aria-label="${esc(langs.map((l) => `${l.name} ${pct(l)}`).join(", "))}">
<style>
text { font: 14px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif }
.n { fill: ${theme.name}; font-weight: 600 }
.p { fill: ${theme.percent} }
@media (max-width: 480px) { text { font-size: 10px; letter-spacing: -.1px; transform: translateY(-1.4px) } }
</style>
<mask id="r"><rect width="100%" height="10" rx="5" fill="#fff"/>${gaps.join("")}</mask>
<g mask="url(#r)">${bar.join("")}</g>
${items.join("\n")}
</svg>
`;
}

await mkdir("profile", { recursive: true });
for (const [name, theme] of Object.entries(THEMES)) {
  await writeFile(`profile/top-langs-${name}.svg`, render(theme));
}
console.log(langs.map((l) => `${l.name} ${pct(l)}`).join(", "));
