// ListenBrainz の再生履歴から、最近聴いた曲を SVG のカードにする。
import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const COUNT = 3;
const ROW = 64;
const ART = 48;
const THEMES = {
  light: { title: "#1f2328", sub: "#59636e", art: "#eff2f5" },
  dark: { title: "#f0f6fc", sub: "#9198a1", art: "#212830" },
};

async function get(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (res.ok || res.status === 404) return res;
      throw new Error(`${res.status} ${url}`);
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 5000));
    }
  }
}

// <img> で読み込む SVG は外の画像を取りに行けないので、ジャケットは中に埋め込む。
async function cover({ caa_id: id, caa_release_mbid: release } = {}) {
  if (!id || !release) return null;
  try {
    const res = await get(`https://coverartarchive.org/release/${release}/${id}-250.jpg`);
    if (!res.ok) return null;
    return `data:image/jpeg;base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`;
  } catch (error) {
    console.warn(`ジャケットを取得できません: ${error.message}`);
    return null;
  }
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`).replace(/[\u0000-\u001f]/g, " ");

// 全角と幅の広い字を 2、大文字を 1.4、ほかを 1 と数えて、収まらない分を省く。
function clip(s, max) {
  let width = 0;
  let out = "";
  for (const c of s) {
    width += c.codePointAt(0) > 0x2e7f || /[MW@]/.test(c) ? 2 : /[A-Z]/.test(c) ? 1.4 : 1;
    if (width > max) return `${out.trimEnd()}…`;
    out += c;
  }
  return s;
}

const date = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

// viewBox を付けず右端を % で決めるので、幅が変わっても文字の大きさは変わらない。
export function render(tracks, theme) {
  const rows = tracks.map((t, i) => {
    const line = (cls, y, s) =>
      `<text class="${cls} wide" x="62" y="${y}">${esc(clip(s, 60))}</text><text class="${cls} narrow" x="62" y="${y}">${esc(clip(s, 24))}</text>`;
    const art = t.art
      ? `<image href="${t.art}" width="${ART}" height="${ART}" preserveAspectRatio="xMidYMid slice" clip-path="url(#r)"/>`
      : `<rect width="${ART}" height="${ART}" rx="6" fill="${theme.art}"/><path d="M20 32V17l12-3v15" fill="none" stroke="${theme.sub}" stroke-width="2"/><circle cx="17" cy="32" r="3" fill="${theme.sub}"/><circle cx="29" cy="29" r="3" fill="${theme.sub}"/>`;
    return `<svg y="${i * ROW}" width="100%" height="${ART}">${art}${line("t", 20, t.title)}${line("s", 39, t.artist)}<text class="s" x="100%" y="29" text-anchor="end">${date.format(t.at * 1000)}</text></svg>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="${tracks.length * ROW - (ROW - ART)}" role="img" aria-label="${esc(tracks.map((t) => `${t.title} - ${t.artist}`).join(", "))}">
<style>
text { font: 14px -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", "Noto Sans JP", Helvetica, Arial, sans-serif }
.t { fill: ${theme.title}; font-weight: 600 }
.s { fill: ${theme.sub}; font-size: 13px }
.narrow { display: none }
@media (max-width: 560px) { .wide { display: none } .narrow { display: inline } }
</style>
<clipPath id="r"><rect width="${ART}" height="${ART}" rx="6"/></clipPath>
${rows.join("\n")}
</svg>
`;
}

async function main() {
  const user = process.env.LISTENBRAINZ_USER;
  if (!user) throw new Error("LISTENBRAINZ_USER が必要です");
  const res = await get(`https://api.listenbrainz.org/1/user/${encodeURIComponent(user)}/listens?count=${COUNT}`);
  if (!res.ok) throw new Error(`ListenBrainz: ${res.status}`);
  const { listens } = (await res.json()).payload;
  if (listens.length === 0) {
    console.log("再生履歴がないので、カードは変えません");
    return;
  }
  const tracks = await Promise.all(
    listens.map(async ({ listened_at: at, track_metadata: m }) => ({
      at,
      title: m.track_name,
      artist: m.artist_name,
      art: await cover(m.mbid_mapping ?? undefined),
    })),
  );
  await mkdir("profile", { recursive: true });
  for (const [name, theme] of Object.entries(THEMES)) {
    await writeFile(`profile/recently-played-${name}.svg`, render(tracks, theme));
  }
  for (const t of tracks) console.log(`${date.format(t.at * 1000)} ${t.title} - ${t.artist} (${t.art ? "ジャケットあり" : "ジャケットなし"})`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
