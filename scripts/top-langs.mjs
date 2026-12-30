// 公開リポジトリ（フォークを除く）の言語の割合を、SVG のカードにする。
import { mkdir, writeFile } from "node:fs/promises";

const COUNT = 6;
const COLUMNS = 3;
const THEMES = {
  light: { name: "#1f2328", percent: "#59636e" },
  dark: { name: "#f0f6fc", percent: "#9198a1" },
};

const { GITHUB_TOKEN: token, LOGIN: login } = process.env;
if (!token || !login) throw new Error("GITHUB_TOKEN と LOGIN が必要です");

const query = `query($login: String!, $after: String) {
  user(login: $login) {
    repositories(first: 100, after: $after, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
      pageInfo { hasNextPage endCursor }
      nodes { languages(first: 20, orderBy: { field: SIZE, direction: DESC }) { edges { size node { name color } } } }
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
      const entry = totals.get(node.name) ?? { name: node.name, color: node.color ?? "#8b949e", size: 0 };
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

// viewBox を付けず位置を % で決めるので、幅が変わっても文字の大きさは変わらない。
function render(theme) {
  let x = 0;
  const bar = langs.map((l) => {
    const w = (l.size / sum) * 100;
    const rect = `<rect x="${x.toFixed(3)}%" width="${w.toFixed(3)}%" height="10" fill="${l.color}"/>`;
    x += w;
    return rect;
  });
  const items = langs.map((l, i) => {
    const left = ((i % COLUMNS) * 100) / COLUMNS;
    const y = 40 + Math.floor(i / COLUMNS) * 28;
    return `<svg x="${left.toFixed(3)}%" y="${y - 12}" overflow="visible"><circle cx="5" cy="8" r="5" fill="${l.color}"/><text x="15" y="13"><tspan class="n">${esc(l.name)}</tspan><tspan class="p" dx="4">${pct(l)}</tspan></text></svg>`;
  });
  const height = 28 + Math.ceil(langs.length / COLUMNS) * 28 - 8;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="${height}" role="img" aria-label="${esc(langs.map((l) => `${l.name} ${pct(l)}`).join(", "))}">
<style>
text { font: 14px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif }
.n { fill: ${theme.name}; font-weight: 600 }
.p { fill: ${theme.percent} }
@media (max-width: 480px) { text { font-size: 10px; letter-spacing: -.1px } }
</style>
<clipPath id="r"><rect width="100%" height="10" rx="5"/></clipPath>
<g clip-path="url(#r)">${bar.join("")}</g>
${items.join("\n")}
</svg>
`;
}

await mkdir("profile", { recursive: true });
for (const [name, theme] of Object.entries(THEMES)) {
  await writeFile(`profile/top-langs-${name}.svg`, render(theme));
}
console.log(langs.map((l) => `${l.name} ${pct(l)}`).join(", "));
