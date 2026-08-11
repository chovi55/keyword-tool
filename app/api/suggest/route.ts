import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// 五十音（濁点・半濁点は2語目の頭文字としては不要なので清音のみ）
const GOJUON = [
  "あ", "い", "う", "え", "お",
  "か", "き", "く", "け", "こ",
  "さ", "し", "す", "せ", "そ",
  "た", "ち", "つ", "て", "と",
  "な", "に", "ぬ", "ね", "の",
  "は", "ひ", "ふ", "へ", "ほ",
  "ま", "み", "む", "め", "も",
  "や", "ゆ", "よ",
  "ら", "り", "る", "れ", "ろ",
  "わ", "を", "ん",
];
const ALPHA = "abcdefghijklmnopqrstuvwxyz".split("");
const DIGITS = "0123456789".split("");
// 深掘り（多数の種を一気に展開）用の軽量セット
const LIGHT = ["あ", "い", "う", "え", "お", "か", "さ", "た", "な", "は", "ま", "や", "ら", "わ"];
// ラッコの「質問系」に相当する、検索意図が出やすい語（5W1H＋意図ワード）
const QUESTION = [
  "とは", "なぜ", "いつ", "どこ", "誰", "どう", "方法", "やり方", "違い", "比較",
  "効果", "必要", "理由", "おすすめ", "ランキング", "口コミ", "評判", "値段",
  "相場", "デメリット", "メリット", "注意点", "コツ", "選び方",
];
const QUESTION_LIGHT = ["とは", "方法", "おすすめ", "違い", "口コミ"];

function normalize(value: string) {
  return value.replace(/　/g, " ").replace(/\s+/g, " ").trim();
}

// 比較専用の正規化。Googleサジェストは英字ブランド名を小文字で返すことが多く、
// 大文字小文字の違いだけで startsWith が false になり候補が全滅する事故があったため、
// 全角/半角(NFKC)も揃えたうえで小文字化して比較する（表示には normalize() の結果を使う）。
function normalizeForCompare(value: string) {
  return normalize(value).normalize("NFKC").toLowerCase();
}

function buildPrefixes(seed: string, set: "full" | "light"): string[] {
  const base = normalize(seed);
  if (!base) return [];
  const chars =
    set === "full"
      ? [...GOJUON, ...ALPHA, ...DIGITS, ...QUESTION]
      : [...LIGHT, ...QUESTION_LIGHT];
  // base 単体 と 「base␣」（2語目を促す）も入れる
  const prefixes = [base, `${base} `];
  for (const char of chars) prefixes.push(`${base} ${char}`);
  return prefixes;
}

async function fetchSuggest(prefix: string): Promise<string[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const url = new URL("https://suggestqueries.google.com/complete/search");
    url.searchParams.set("client", "firefox");
    url.searchParams.set("hl", "ja");
    url.searchParams.set("q", prefix);
    const response = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) return [];
    const data = (await response.json()) as [string, string[]];
    return Array.isArray(data[1]) ? data[1].filter((item) => typeof item === "string") : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function runPool<T>(items: T[], worker: (item: T) => Promise<void>, concurrency = 6) {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await worker(items[index]);
    }
  });
  await Promise.all(runners);
}

// サジェストの「出現の強さ」から“検索されてそう度”の仮スコア（0〜100）を出す。
// hits=何個のプレフィックスで出てきたか / topRank=サジェスト内で一番上に出た順位。
function popularityScore(hits: number, topRank: number) {
  const rankPart = topRank <= 1 ? 45 : topRank <= 3 ? 32 : topRank <= 6 ? 20 : topRank <= 9 ? 10 : 4;
  const hitPart = Math.min(hits, 8) * 7;
  return Math.min(100, rankPart + hitPart);
}

// 五十音／アルファベット戦略で複数の種をまとめて展開する
async function expand(seeds: string[], set: "full" | "light") {
  const seedList = Array.from(new Set(seeds.map(normalize).filter(Boolean)));
  const tasks: { seed: string; prefix: string }[] = [];
  for (const seed of seedList) {
    for (const prefix of buildPrefixes(seed, set)) tasks.push({ seed, prefix });
  }
  // 過負荷防止のため総プレフィックス数に上限を設ける
  const MAX_TASKS = 300;
  const limited = tasks.slice(0, MAX_TASKS);

  const stats = new Map<string, { hits: number; topRank: number }>();
  let ok = 0;
  await runPool(limited, async ({ seed, prefix }) => {
    const results = await fetchSuggest(prefix);
    if (results.length) ok += 1;
    const seedForCompare = normalizeForCompare(seed);
    results.forEach((result, index) => {
      const normalized = normalize(result);
      // その種で始まる候補だけ採用（脱線を防ぐ）。比較は大文字小文字・全角半角を無視する
      if (!normalized || !normalizeForCompare(normalized).startsWith(seedForCompare)) return;
      const current = stats.get(normalized);
      if (current) {
        current.hits += 1;
        if (index < current.topRank) current.topRank = index;
      } else {
        stats.set(normalized, { hits: 1, topRank: index });
      }
    });
  });

  const items = Array.from(stats.entries()).map(([keyword, s]) => ({
    keyword,
    hits: s.hits,
    topRank: s.topRank,
    popularity: popularityScore(s.hits, s.topRank),
  }));

  return { items, suggestions: items.map((i) => i.keyword), fetched: limited.length, ok };
}

export async function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams.get("q")?.trim();
  if (!query) return NextResponse.json({ suggestions: [] });

  const expandParam = request.nextUrl.searchParams.get("expand");
  if (expandParam) {
    const result = await expand([query], expandParam === "light" ? "light" : "full");
    return NextResponse.json(result);
  }

  // 後方互換：単純な1回サジェスト
  const list = await fetchSuggest(query);
  return NextResponse.json({ suggestions: list, fetched: 1, ok: list.length ? 1 : 0 });
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const seeds: string[] = Array.isArray(body?.seeds)
      ? body.seeds
      : typeof body?.q === "string"
        ? [body.q]
        : [];
    const set: "full" | "light" = body?.set === "light" ? "light" : "full";
    if (!seeds.length) return NextResponse.json({ suggestions: [], fetched: 0, ok: 0 });
    const result = await expand(seeds, set);
    return NextResponse.json(result);
  } catch {
    return NextResponse.json(
      { suggestions: [], error: "候補を展開できませんでした。時間をおいて試してください。", fetched: 0, ok: 0 },
      { status: 502 }
    );
  }
}
