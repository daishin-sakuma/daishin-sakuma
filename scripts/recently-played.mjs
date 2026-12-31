// ListenBrainz の再生履歴から、最近聴いた曲を README に文字で書き込む。
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { compare, isJapanese, normalize, stripNote } from "./names.mjs";

const COUNT = 6;
const README = "README.md";
const COVERS = "profile/covers";
const CACHE = "profile/recently-played.json";
const START = "<!-- recently-played:start -->";
const END = "<!-- recently-played:end -->";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function get(url, read = (res) => res) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { "user-agent": "profile-recently-played/1.0" },
        signal: AbortSignal.timeout(20000),
      });
      if (res.ok || res.status === 404) return await read(res);
      const wait = Number(res.headers.get("retry-after")) * 1000 || 0; // 待つ秒数を指定されたら従う
      throw Object.assign(new Error(`${res.status} ${url}`), { wait });
    } catch (error) {
      if (attempt === 4 || error.wait > 60000) throw error;
      await sleep(Math.max(attempt * 4000, error.wait ?? 0));
    }
  }
}

// 混雑したサーバーは、200 のまま HTML のページを返すことがある。それも失敗とみなして取り直す。
const getJson = (url) =>
  get(url, async (res) => {
    if (!res.ok) return null;
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`JSON ではない応答 ${url} ${text.replace(/<(style|script)[\s\S]*?<\/\1>|<[^>]*>|\s+/g, " ").trim().slice(0, 200)}`);
    }
  });

// iTunes の日本の検索は、カタカナ表記でも洋楽を見つけられる。
async function searchITunes(title, artist) {
  const store = { country: "JP", lang: "ja_jp" };
  const rate = (hits) =>
    hits
      .map((hit) => ({ hit, sameTitle: compare(stripNote(title), stripNote(hit.trackName ?? "")), sameArtist: compare(artist, hit.artistName ?? "") }))
      .filter((r) => r.sameTitle !== false && r.sameArtist !== false);
  const query = new URLSearchParams({ term: `${title} ${artist}`, media: "music", entity: "song", limit: "10", ...store });
  const results = (await getJson(`https://itunes.apple.com/search?${query}`))?.results ?? [];
  let usable = rate(results);
  if (!usable.some((r) => r.sameTitle)) {
    // 検索は人気の順に返すので、「Ride」のような短い曲名は、同じアーティストの他の曲に埋もれる。
    // 検索結果にいちばん多く出てきたアーティストの、曲の一覧から探す。
    const counts = new Map();
    for (const hit of results) if (hit.artistId && compare(artist, hit.artistName ?? "")) counts.set(hit.artistId, (counts.get(hit.artistId) ?? 0) + 1);
    const [id] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [];
    const songs = id ? ((await getJson(`https://itunes.apple.com/lookup?${new URLSearchParams({ id, entity: "song", limit: "200", ...store })}`))?.results ?? []) : [];
    usable = [...rate(songs.filter((hit) => hit.wrapperType === "track")).filter((r) => r.sameTitle), ...usable];
  }
  // 音の近さだけで選ぶと別の曲を拾うことがあるので、同じ綴りの曲を先に選ぶ。
  const sameSpelling = (r) => normalize(stripNote(r.hit.trackName ?? "")) === normalize(stripNote(title));
  const best = usable.find(sameSpelling) ?? usable.find((r) => r.sameTitle) ?? usable[0];
  if (!best) return null;
  // 日本だけで配信されている版は US の情報がないので、同じ曲の別の版も控えておく。
  const others = usable.filter((r) => r !== best && r.sameTitle && r.sameArtist);
  return { ...best, ids: [best, ...others].map((r) => r.hit.trackId) };
}

// Wikidata から、MusicBrainz の ID（P434）を持つ項目、つまり音楽のアーティストだけを探す。
async function findOnWikidata(name) {
  const api = (params) => getJson(`https://www.wikidata.org/w/api.php?${new URLSearchParams({ format: "json", ...params })}`);
  const srsearch = `haswbstatement:P434 "${name.replace(/["\\]/g, " ")}"`;
  const ids = (await api({ action: "query", list: "search", srsearch, srlimit: "10" }))?.query?.search?.map((r) => r.title) ?? [];
  if (ids.length === 0) return null;
  const { entities = {} } = (await api({ action: "wbgetentities", ids: ids.join("|"), props: "labels|aliases|claims", languages: "ja|en|mul" })) ?? {};
  for (const { labels = {}, aliases = {}, claims = {} } of ids.map((id) => entities[id] ?? {})) {
    const names = [...Object.values(labels), ...Object.values(aliases).flat()].map((n) => n.value);
    if (!names.some((n) => normalize(n) === normalize(name))) continue;
    // 国籍（P27）、グループの出身国（P495）、国（P17）
    const countries = ["P27", "P495", "P17"].flatMap((p) => claims[p] ?? []).map((c) => c.mainsnak.datavalue?.value.id).filter(Boolean);
    if (countries.includes("Q17")) return { japanese: true };
    const label = (labels.en ?? labels.mul)?.value;
    if (countries.length > 0 && label) return { japanese: false, name: label };
  }
  return null;
}

// MusicBrainz のアーティスト名は原語で書かれている。混雑でよく失敗するので、Wikidata で分からなかったときだけ使う。
async function findOnMusicBrainz(name) {
  await sleep(1100); // 1 秒に 1 回までの決まり
  const phrase = `"${name.replace(/["\\]/g, " ")}"`;
  const query = new URLSearchParams({ query: `artist:${phrase} OR alias:${phrase}`, fmt: "json", limit: "10" });
  const { artists = [] } = (await getJson(`https://musicbrainz.org/ws/2/artist?${query}`)) ?? {};
  const same = artists.filter((a) => [a.name, a["sort-name"], ...(a.aliases ?? []).map((x) => x.name)].some((n) => n && normalize(n) === normalize(name)));
  if (same.some((a) => a.country === "JP" || a.area?.name === "Japan" || (!a.country && isJapanese(a.name)))) return { japanese: true };
  const foreign = same.find((a) => a.country);
  return foreign ? { japanese: false, name: foreign.name } : null;
}

// 海外のアーティストだと確かめられた曲だけ、原語の表記にする。
async function originalNames(title, artist, found) {
  if (!isJapanese(title) && !isJapanese(artist)) return { title, artist };
  const us = found && (await getJson(`https://itunes.apple.com/lookup?id=${found.ids.join(",")}&country=US`))?.results?.[0];
  const first = (s) => s.split(/\s*(?:&|,|、|×|\bfeat\.?|\bwith\b)\s*/i)[0];
  // 曲に書かれた名前で見つからなければ、US での名前や、共演の 1 人目の名前でも探す。
  const names = [...new Set([artist, us?.artistName, first(artist), us && first(us.artistName)])].filter(Boolean);
  let origin = null;
  let name = null;
  let failure = null;
  for (const find of [findOnWikidata, findOnMusicBrainz]) {
    for (const other of names) {
      if (origin) break;
      try {
        origin = await find(other);
        name = other === artist ? origin?.name : us?.artistName;
      } catch (error) {
        failure = error;
      }
    }
  }
  if (!origin && failure) throw failure; // 次の実行でもう一度調べる
  if (!origin || origin.japanese) return { title, artist };
  const candidate = found?.sameTitle ? [us?.trackName, found.hit.trackName].find((t) => t && !isJapanese(t)) : null;
  return {
    title: isJapanese(title) && candidate ? (stripNote(title) === title ? stripNote(candidate) : candidate) : title,
    artist: name ?? artist,
  };
}

// 角を丸めるために SVG で包む。<img> で読み込む SVG は外の画像を取りに行けないので、中に埋め込む。
async function embed(name, url) {
  const res = await get(url);
  if (!res.ok) return null;
  const data = Buffer.from(await res.arrayBuffer()).toString("base64");
  return { name, body: `<clipPath id="r"><rect width="48" height="48" rx="6"/></clipPath><image href="data:image/jpeg;base64,${data}" width="48" height="48" preserveAspectRatio="xMidYMid slice" clip-path="url(#r)"/>` };
}

const NO_COVER = {
  name: "none.svg",
  body: '<rect width="48" height="48" rx="6" fill="#818b98" fill-opacity=".2"/><path d="M20 32V17l12-3v15" fill="none" stroke="#818b98" stroke-width="2"/><circle cx="17" cy="32" r="3" fill="#818b98"/><circle cx="29" cy="29" r="3" fill="#818b98"/>',
};

export async function resolve({ track_name: title, artist_name: artist, mbid_mapping: mapping }) {
  let complete = true;
  const attempt = async (fallback, run) => {
    try {
      return await run();
    } catch (error) {
      console.warn(`${title}: ${error.message}`);
      complete = false;
      return fallback;
    }
  };

  let art = null;
  const { caa_id: id, caa_release_mbid: release } = mapping ?? {};
  if (id && release) art = await attempt(null, () => embed(`${Number(id)}.svg`, `https://coverartarchive.org/release/${release}/${id}-250.jpg`));

  // ListenBrainz が照合できた曲は、原語の表記も付いてくる。
  const credit = mapping?.artists?.map((a) => a.artist_credit_name + (a.join_phrase ?? "")).join("");
  const mapped = mapping?.recording_name && credit ? { title: mapping.recording_name, artist: credit } : null;

  const found = art && mapped ? null : await attempt(null, () => searchITunes(title, artist));
  if (!art && found?.hit.artworkUrl100) {
    art = await attempt(null, () => embed(`itunes-${Number(found.hit.collectionId)}.svg`, found.hit.artworkUrl100.replace("100x100bb", "200x200bb")));
  }
  const names = mapped ?? (await attempt({ title, artist }, () => originalNames(title, artist, found)));
  return { ...names, art: art ?? NO_COVER, complete };
}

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
  <a href="${esc(searchUrl(t))}"><img align="left" width="48" height="48" src="./${COVERS}/${t.cover}" alt="${esc(t.title)} のジャケット" /></a>
  <a href="${esc(searchUrl(t))}"><b>${esc(t.title)}</b></a><br />
  ${esc(t.artist)} · ${date.format(t.at * 1000)}
</p>`,
    )
    .join("\n");
}

async function main() {
  const user = process.env.LISTENBRAINZ_USER;
  if (!user) throw new Error("LISTENBRAINZ_USER が必要です");
  const { listens } = (await getJson(`https://api.listenbrainz.org/1/user/${encodeURIComponent(user)}/listens?count=${COUNT}`)).payload;
  if (listens.length === 0) {
    console.log("再生履歴がないので、README は変えません");
    return;
  }

  const readme = await readFile(README, "utf8");
  const start = readme.indexOf(START);
  const end = readme.indexOf(END);
  if (start < 0 || end < start) throw new Error(`${README} に ${START} と ${END} が必要です`);

  // 一度調べた曲は使い回す。毎回調べると、通信の失敗で表記が行き来してしまう。
  const cache = JSON.parse(await readFile(CACHE, "utf8").catch(() => "{}"));
  await mkdir(COVERS, { recursive: true });
  const files = new Set(await readdir(COVERS));
  const next = {};
  const tracks = [];
  for (const { listened_at: at, track_metadata: m } of listens) {
    const key = [m.track_name, m.artist_name, m.mbid_mapping?.recording_mbid ?? ""].join("\t");
    let entry = next[key];
    if (!entry) {
      const old = cache[key];
      // ジャケットが見つからなかった曲は、次の実行でもう一度探す。
      if (!old || !files.has(old.cover) || old.cover === NO_COVER.name) {
        const { title, artist, art, complete } = await resolve(m);
        await writeFile(`${COVERS}/${art.name}`, `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">${art.body}</svg>\n`);
        files.add(art.name);
        // 探し直しが通信の失敗で終わったら、前に調べた表記を残す。
        entry = complete || !old ? { title, artist, cover: art.name } : { ...old, cover: art.name };
        if (complete || old) next[key] = entry;
      } else {
        entry = next[key] = old;
      }
    }
    tracks.push({ at, ...entry });
  }

  await writeFile(README, `${readme.slice(0, start + START.length)}\n${render(tracks)}\n${readme.slice(end)}`);
  await writeFile(CACHE, `${JSON.stringify(next, null, 2)}\n`);
  for (const file of files) if (!tracks.some((t) => t.cover === file)) await rm(`${COVERS}/${file}`);
  for (const t of tracks) console.log(`${date.format(t.at * 1000)} ${t.title} - ${t.artist} (${t.cover})`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
