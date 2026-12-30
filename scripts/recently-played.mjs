// ListenBrainz の再生履歴から、最近聴いた曲を README に文字で書き込む。
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const COUNT = 3;
const README = "README.md";
const COVERS = "profile/covers";
const START = "<!-- recently-played:start -->";
const END = "<!-- recently-played:end -->";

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

// 角を丸めるために SVG で包む。<img> で読み込む SVG は外の画像を取りに行けないので、中に埋め込む。
async function cover({ caa_id: id, caa_release_mbid: release } = {}) {
  if (!id || !release) return null;
  try {
    const res = await get(`https://coverartarchive.org/release/${release}/${id}-250.jpg`);
    if (!res.ok) return null;
    const data = Buffer.from(await res.arrayBuffer()).toString("base64");
    return { name: `${Number(id)}.svg`, body: `<clipPath id="r"><rect width="48" height="48" rx="6"/></clipPath><image href="data:image/jpeg;base64,${data}" width="48" height="48" preserveAspectRatio="xMidYMid slice" clip-path="url(#r)"/>` };
  } catch (error) {
    console.warn(`ジャケットを取得できません: ${error.message}`);
    return null;
  }
}

const NO_COVER = {
  name: "none.svg",
  body: '<rect width="48" height="48" rx="6" fill="#818b98" fill-opacity=".2"/><path d="M20 32V17l12-3v15" fill="none" stroke="#818b98" stroke-width="2"/><circle cx="17" cy="32" r="3" fill="#818b98"/><circle cx="29" cy="29" r="3" fill="#818b98"/>',
};

const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`).replace(/[\u0000-\u001f]/g, " ");

const date = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function render(tracks) {
  return tracks
    .map(
      (t) => `<p>
  <img align="left" width="48" height="48" src="./${COVERS}/${t.art.name}" alt="" />
  <b>${esc(t.title)}</b><br />
  ${esc(t.artist)} · ${date.format(t.at * 1000)}
</p>`,
    )
    .join("\n");
}

async function main() {
  const user = process.env.LISTENBRAINZ_USER;
  if (!user) throw new Error("LISTENBRAINZ_USER が必要です");
  const res = await get(`https://api.listenbrainz.org/1/user/${encodeURIComponent(user)}/listens?count=${COUNT}`);
  if (!res.ok) throw new Error(`ListenBrainz: ${res.status}`);
  const { listens } = (await res.json()).payload;
  if (listens.length === 0) {
    console.log("再生履歴がないので、README は変えません");
    return;
  }
  const tracks = await Promise.all(
    listens.map(async ({ listened_at: at, track_metadata: m }) => ({
      at,
      title: m.track_name,
      artist: m.artist_name,
      art: (await cover(m.mbid_mapping ?? undefined)) ?? NO_COVER,
    })),
  );
  const readme = await readFile(README, "utf8");
  const start = readme.indexOf(START);
  const end = readme.indexOf(END);
  if (start < 0 || end < start) throw new Error(`${README} に ${START} と ${END} が必要です`);
  await writeFile(README, `${readme.slice(0, start + START.length)}\n${render(tracks)}\n${readme.slice(end)}`);
  await rm(COVERS, { recursive: true, force: true });
  await mkdir(COVERS, { recursive: true });
  for (const { art } of tracks) {
    await writeFile(`${COVERS}/${art.name}`, `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">${art.body}</svg>\n`);
  }
  for (const t of tracks) console.log(`${date.format(t.at * 1000)} ${t.title} - ${t.artist} (${t.art === NO_COVER ? "ジャケットなし" : "ジャケットあり"})`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
