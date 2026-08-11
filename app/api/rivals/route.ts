import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

function normalize(value: string) {
  return value.replace(/　/g, " ").replace(/\s+/g, " ").trim();
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// allintitle:キーワード のGoogle検索結果件数（概算）を取得する。
// 取れない／弾かれた場合は -1 を返す（スプシ特典ツールと同じ仕様）。
async function allintitleCount(keyword: string): Promise<number> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const url = new URL("https://www.google.com/search");
    url.searchParams.set("q", `allintitle:${keyword}`);
    url.searchParams.set("hl", "ja");
    url.searchParams.set("gl", "jp");
    url.searchParams.set("num", "10");
    const response = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "ja,en;q=0.9",
        // Googleの同意（consent）ページに飛ばされるのを避けるためのクッキー（効かない場合もある）
        Cookie: "CONSENT=YES+cb.20240101-00-p0.ja+FX+999; SOCS=CAESEwgDEgk",
      },
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) return -1;
    const html = await response.text();

    // 「通常と異なるトラフィック」やCAPTCHA等のブロックページ
    if (/unusual traffic|通常と異なるトラフィック|captcha|recaptcha/i.test(html)) return -1;

    // 0件ページ
    if (/に一致する情報は見つかりませんでした|did not match any documents/.test(html)) return 0;

    // 「約 1,230 件」「About 1,230 results」を拾う
    const stats = html.match(/id="result-stats"[^>]*>([\s\S]*?)<\/div>/);
    const target = stats ? stats[1] : html;
    const matched =
      target.match(/約?\s*([\d,]{1,})\s*件/) || target.match(/About\s+([\d,]+)\s+results/i);
    if (matched) return parseInt(matched[1].replace(/,/g, ""), 10);

    return -1;
  } catch {
    return -1;
  } finally {
    clearTimeout(timer);
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const keywords: string[] = Array.isArray(body?.keywords)
      ? Array.from(new Set(body.keywords.map((k: unknown) => normalize(String(k))).filter(Boolean)))
      : [];
    // 一気に叩くとブロックされるので、件数を絞り1件ずつ間隔をあけて取得する
    const limited = keywords.slice(0, 20);

    const results: { keyword: string; allintitle: number }[] = [];
    let blockedStreak = 0;
    for (const keyword of limited) {
      // 1.5〜3.5秒のランダム間隔（連続アクセスでのブロックを避ける）
      await sleep(1500 + Math.floor(Math.random() * 2000));
      const allintitle = await allintitleCount(keyword);
      results.push({ keyword, allintitle });
      // 連続で弾かれ始めたら（5回連続失敗）以降は中断して残りはスキップ
      blockedStreak = allintitle < 0 ? blockedStreak + 1 : 0;
      if (blockedStreak >= 5) break;
    }

    const failed = results.filter((r) => r.allintitle < 0).length;
    const aborted = blockedStreak >= 5;
    return NextResponse.json({ results, failed, total: results.length, aborted });
  } catch {
    return NextResponse.json(
      { results: [], error: "ライバル数を取得できませんでした。", failed: 0, total: 0 },
      { status: 502 }
    );
  }
}
