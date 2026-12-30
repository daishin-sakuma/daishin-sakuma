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
async function embed(name, url) {
  const res = await get(url);
  if (!res.ok) return null;
  const data = Buffer.from(await res.arrayBuffer()).toString("base64");
  return { name, body: `<clipPath id="r"><rect width="48" height="48" rx="6"/></clipPath><image href="data:image/jpeg;base64,${data}" width="48" height="48" preserveAspectRatio="xMidYMid slice" clip-path="url(#r)"/>` };
}

async function fromCoverArtArchive({ mbid_mapping: mapping }) {
  const { caa_id: id, caa_release_mbid: release } = mapping ?? {};
  if (!id || !release) return null;
  return embed(`${Number(id)}.svg`, `https://coverartarchive.org/release/${release}/${id}-250.jpg`);
}

const normalize = (s) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const isJapanese = (s) => /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(s);

// 「ジャミロクワイ」と「Jamiroquai」のように文字の種類が違うと比べられないので、検索の結果を信じる。
export function matches(a, b) {
  if (isJapanese(a) !== isJapanese(b)) return true;
  const [x, y] = [normalize(a), normalize(b)];
  return x !== "" && y !== "" && (x.includes(y) || y.includes(x));
}

// ListenBrainz が照合できない、カタカナ表記の洋楽などのための予備。
async function fromITunes({ track_name: title, artist_name: artist }) {
  const query = new URLSearchParams({ term: `${title} ${artist}`, country: "JP", media: "music", entity: "song", lang: "ja_jp", limit: "10" });
  const res = await get(`https://itunes.apple.com/search?${query}`);
  if (!res.ok) return null;
  const { results } = await res.json();
  const hit = results.find((r) => r.artworkUrl100 && matches(title, r.trackName) && matches(artist, r.artistName));
  if (!hit) return null;
  return embed(`itunes-${Number(hit.collectionId)}.svg`, hit.artworkUrl100.replace("100x100bb", "200x200bb"));
}

async function cover(track) {
  for (const find of [fromCoverArtArchive, fromITunes]) {
    try {
      const art = await find(track);
      if (art) return art;
    } catch (error) {
      console.warn(`ジャケットを取得できません: ${error.message}`);
    }
  }
  return NO_COVER;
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

const searchUrl = (t) => `https://www.google.com/search?${new URLSearchParams({ q: `${t.title} ${t.artist}` })}`;

export function render(tracks) {
  return tracks
    .map(
      (t) => `<p>
  <a href="${esc(searchUrl(t))}"><img align="left" width="48" height="48" src="./${COVERS}/${t.art.name}" alt="${esc(t.title)} のジャケット" /></a>
  <a href="${esc(searchUrl(t))}"><b>${esc(t.title)}</b></a><br />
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
      art: await cover(m),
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
  for (const t of tracks) console.log(`${date.format(t.at * 1000)} ${t.title} - ${t.artist} (${t.art.name})`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
