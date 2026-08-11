"use client";

import { ChangeEvent, useMemo, useState } from "react";
import * as XLSX from "xlsx";

type Strategy = "通常" | "新規キーワード" | "毎年需要" | "売れている商品";
type Decision = "おすすめ" | "要確認" | "見送り";
type Filter = "すべて" | Decision | "ボリュームあり" | "3語以上" | "狙い目" | "新着";

type KeywordRow = {
  keyword: string;
  volume: number | null;
  allintitle: number | null;
  popularity: number | null;
  intent: string;
  decision: Decision;
  reason: string;
  selected: boolean;
};

const BUY_WORDS = [
  "おすすめ", "比較", "口コミ", "評判", "最安", "安い", "価格", "値段",
  "購入", "予約", "通販", "どこで売ってる", "どこで買える", "レンタル",
];
const DO_WORDS = ["方法", "やり方", "作り方", "使い方", "直し方", "洗い方", "対策"];
const GO_WORDS = ["場所", "アクセス", "行き方", "店舗", "営業時間", "駐車場"];

function normalizeKeyword(value: string) {
  return value.replace(/\u3000/g, " ").replace(/\s+/g, " ").trim();
}

// \u30b9\u30da\u30fc\u30b9\u306e\u6709\u7121\u3092\u7121\u8996\u3057\u3066\u7a81\u304d\u5408\u308f\u305b\u308b\u305f\u3081\u306e\u30ad\u30fc\u3002
// \u30ad\u30fc\u30ef\u30fc\u30c9\u30d7\u30e9\u30f3\u30ca\u30fc\u306f\u300c\u7236 \u306e \u65e5\u300d\u306e\u3088\u3046\u306b\u533a\u5207\u3063\u3066\u8fd4\u3059\u3053\u3068\u304c\u3042\u308b\u305f\u3081\u3001
// \u30a2\u30d7\u30ea\u5074\u306e\u300c\u7236\u306e\u65e5\u300d\u3068\u30dc\u30ea\u30e5\u30fc\u30e0\u3092\u6b63\u3057\u304f\u7d10\u3065\u3051\u308b\u306e\u306b\u4f7f\u3046\u3002
function matchKey(value: string) {
  return normalizeKeyword(value).replace(/\s/g, "");
}

function wordCount(keyword: string) {
  return normalizeKeyword(keyword).split(" ").filter(Boolean).length;
}

// サジェスト出現の強さから出した“検索されてそう度”（実数ではなく仮の目安）
function popularityStars(score: number | null) {
  if (score === null) return "—";
  if (score >= 55) return "★★★";
  if (score >= 30) return "★★☆";
  if (score >= 12) return "★☆☆";
  return "☆☆☆";
}

// 「狙い目」から外したいノイズ語（収益化しにくい・崩れ・型番）
const NOISE_WORDS = [
  "捨て方", "処分", "ゴミ", "回収", "リサイクル", "修理", "故障", "分解",
  "求人", "バイト", "中古", "無料", "とは", "意味", "イラスト", "画像",
  "英語", "読み方", "歌詞", "由来", "漢字", "例文",
];
// 「を」「が」が単独で混じる時だけ崩れ語とみなす。
// 「の」「は」等は『父の日』『母の日』など正規の語に含まれるので除外対象にしない。
const PARTICLES = ["を", "が"];

// 記事候補になりにくい“崩れ語・型番・非収益語”を弾く
function isNoiseKeyword(keyword: string) {
  const tokens = normalizeKeyword(keyword).split(" ").filter(Boolean);
  // 非収益・情報系ワードを含む
  if (tokens.some((token) => NOISE_WORDS.some((word) => token.includes(word)))) return true;
  // 助詞だけのトークン（サジェストの崩れ）
  if (tokens.some((token) => PARTICLES.includes(token))) return true;
  // 英数字だけのトークンが2つ以上＝型番っぽい（例: ac dc / qse 45）
  const asciiTokens = tokens.filter((token) => /^[a-z0-9]+$/i.test(token));
  if (asciiTokens.length >= 2) return true;
  return false;
}

function classifyIntent(keyword: string) {
  const value = keyword.toLowerCase();
  if (BUY_WORDS.some((word) => value.includes(word))) return "Buy";
  if (GO_WORDS.some((word) => value.includes(word))) return "Go";
  if (DO_WORDS.some((word) => value.includes(word))) return "Do";
  return "Know";
}

function parseVolumeValue(value: unknown) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const normalized = raw.replace(/[,\s]/g, "");
  const exact = Number(normalized);
  if (Number.isFinite(exact)) return Math.round(exact);
  const rangeMatch = normalized.match(/(\d+(?:\.\d+)?)[^\d]+(\d+(?:\.\d+)?)/);
  if (rangeMatch) {
    const lower = Number(rangeMatch[1]);
    const upper = Number(rangeMatch[2]);
    if (Number.isFinite(lower) && Number.isFinite(upper)) {
      return Math.round((lower + upper) / 2);
    }
  }
  return null;
}

function evaluate(
  keyword: string,
  volume: number | null,
  allintitle: number | null,
  strategy: Strategy
): Pick<KeywordRow, "decision" | "reason"> {
  const count = wordCount(keyword);
  const isBuy = classifyIntent(keyword) === "Buy";

  if (count < 2) {
    return { decision: "見送り", reason: "複合キーワードではありません" };
  }

  // ボリューム未取得：ライバル数だけで切り捨てず、まず「要確認」にしてボリューム確認へ促す
  if (volume === null) {
    if (allintitle !== null) {
      if (allintitle <= 10) return { decision: "要確認", reason: "ライバル少なめ◎ ボリュームを確認" };
      if (allintitle <= 30) return { decision: "要確認", reason: "ライバル中くらい。ボリューム次第" };
      return { decision: "要確認", reason: "ライバル多め。ボリュームが高ければ可" };
    }
    if (strategy === "新規キーワード") {
      return { decision: "要確認", reason: "新規候補。検索上位を直接確認" };
    }
    return { decision: "要確認", reason: "ボリューム未取得" };
  }

  if (volume === 0) {
    return strategy === "新規キーワード"
      ? { decision: "要確認", reason: "新規候補なら残してライバル確認" }
      : { decision: "見送り", reason: "検索ボリュームがありません" };
  }

  if (volume < 10) {
    return { decision: "見送り", reason: "ボリュームが基準未満です" };
  }

  // ここから volume >= 10。ライバル未入力ならボリュームで仮判定し、ライバル確認を促す
  if (allintitle === null) {
    return {
      decision: "要確認",
      reason: isBuy ? "購買意欲あり。ライバル数を確認" : "ボリュームあり。ライバル数を確認",
    };
  }

  // 穴場度＝「ボリューム vs ライバル数(allintitle)」のバランスで判定
  if (allintitle <= 10) {
    return { decision: "おすすめ", reason: isBuy ? "ライバル少×購買意欲◎の穴場" : "ライバル少の穴場候補" };
  }
  if (allintitle <= 30) {
    return volume >= 100 || isBuy
      ? { decision: "おすすめ", reason: "ライバル中だがボリューム/意欲あり" }
      : { decision: "要確認", reason: "ライバル中くらい。上位を目視で確認" };
  }
  // allintitle が多い（30超）：よほど高ボリュームでなければ見送り
  return volume >= 500
    ? { decision: "要確認", reason: "ライバル多いが高ボリューム。目視必須" }
    : { decision: "見送り", reason: "ライバルが多めです" };
}

function parseVolumeRows(rows: string[][]) {
  if (rows.length < 2) return new Map<string, number>();

  const headerRowIndex = rows.findIndex((row) => {
    const cells = row.map((cell) => String(cell ?? "").trim());
    const hasKeyword = cells.some((cell) => /キーワード|keyword|検索語句/i.test(cell));
    const hasVolume = cells.some((cell) =>
      /月間平均検索ボリューム|月間平均検索数|月間検索数|検索ボリューム|検索数|avg\.?\s*monthly|volume/i.test(cell)
    );
    return hasKeyword && hasVolume;
  });

  if (headerRowIndex < 0) return new Map<string, number>();

  const headers = rows[headerRowIndex].map((cell) => String(cell ?? "").trim());
  const keywordIndex = headers.findIndex((header) =>
    /キーワード|keyword|検索語句/i.test(header)
  );
  const volumeIndex = headers.findIndex((header) =>
    /月間平均検索ボリューム|月間平均検索数|月間検索数|検索ボリューム|検索数|avg\.?\s*monthly|volume/i.test(header)
  );
  const result = new Map<string, number>();

  if (keywordIndex < 0 || volumeIndex < 0) return result;

  rows.slice(headerRowIndex + 1).forEach((cells) => {
    const keyword = normalizeKeyword(cells[keywordIndex] ?? "");
    const volume = parseVolumeValue(cells[volumeIndex]);
    if (keyword && volume !== null) result.set(keyword, volume);
  });

  return result;
}

function splitDelimitedRows(text: string) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter(Boolean);
  if (!lines.length) return [];
  // KWP\u306E\u66F8\u304D\u51FA\u3057\u306F\u5148\u982D\u306B\u300CKeyword Stats\u2026\u300D\u306E\u30BF\u30A4\u30C8\u30EB\u884C\u304C\u5165\u308A\u30BF\u30D6\u304C\u7121\u3044\u306E\u3067\u3001
  // 1\u884C\u76EE\u3060\u3051\u3067\u306A\u304F\u5168\u884C\u3092\u898B\u3066\u533A\u5207\u308A\u6587\u5B57\u3092\u5224\u5B9A\u3059\u308B
  const delimiter = lines.some((line) => line.includes("\t")) ? "\t" : ",";
  const splitLine = (line: string) => {
    if (delimiter === "\t") return line.split("\t");
    const cells: string[] = [];
    let cell = "";
    let quoted = false;
    for (let index = 0; index < line.length; index += 1) {
      const char = line[index];
      if (char === '"' && line[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = !quoted;
      } else if (char === "," && !quoted) {
        cells.push(cell);
        cell = "";
      } else {
        cell += char;
      }
    }
    cells.push(cell);
    return cells;
  };
  return lines.map((line) => splitLine(line).map((cell) => cell.trim()));
}

function parseCsv(text: string) {
  return parseVolumeRows(splitDelimitedRows(text));
}

// キーワードプランナーの「Keyword Stats」CSVはUTF-16(BOM付き)のことが多いので、
// 文字コードを判定してデコードする（UTF-8/UTF-16どちらでも読めるように）
function decodeBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(buffer);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(buffer);
  }
  return new TextDecoder("utf-8").decode(buffer);
}

async function parseVolumeFile(file: File) {
  const name = file.name.toLowerCase();
  if (name.endsWith(".xlsx") || name.endsWith(".xls")) {
    const workbook = XLSX.read(await file.arrayBuffer(), { type: "array" });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) return new Map<string, number>();
    const rows = XLSX.utils.sheet_to_json<string[]>(workbook.Sheets[firstSheetName], {
      header: 1,
      blankrows: false,
      raw: false,
    });
    return parseVolumeRows(rows);
  }
  return parseCsv(decodeBuffer(await file.arrayBuffer()));
}

function escapeCsv(value: string | number | null) {
  const text = value === null ? "" : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

const decisionStyle: Record<Decision, string> = {
  おすすめ: "bg-emerald-50 text-emerald-700 border-emerald-200",
  要確認: "bg-amber-50 text-amber-700 border-amber-200",
  見送り: "bg-gray-100 text-gray-500 border-gray-200",
};

export default function BlogKeywordPage() {
  const [seed, setSeed] = useState("");
  const [strategy, setStrategy] = useState<Strategy>("通常");
  const [pasteText, setPasteText] = useState("");
  const [rows, setRows] = useState<KeywordRow[]>([]);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<Filter>("すべて");
  const [newKeys, setNewKeys] = useState<Set<string>>(new Set());

  const refreshRows = (
    keywords: string[],
    volumes = new Map<string, number>(),
    existing = rows,
    scores = new Map<string, number>()
  ) => {
    const byKeyword = new Map(existing.map((row) => [row.keyword, row]));
    const unique = Array.from(new Set(keywords.map(normalizeKeyword).filter(Boolean)));
    const next = unique.map((keyword) => {
      const old = byKeyword.get(keyword);
      const volume = volumes.has(matchKey(keyword)) ? volumes.get(matchKey(keyword))! : old?.volume ?? null;
      const allintitle = old?.allintitle ?? null;
      const popularity = scores.has(keyword) ? scores.get(keyword)! : old?.popularity ?? null;
      const judgment = evaluate(keyword, volume, allintitle, strategy);
      return {
        keyword,
        volume,
        allintitle,
        popularity,
        intent: classifyIntent(keyword),
        ...judgment,
        selected: old?.selected ?? judgment.decision === "おすすめ",
      };
    });
    setRows(next.sort((a, b) => {
      const priority = { おすすめ: 0, 要確認: 1, 見送り: 2 };
      return priority[a.decision] - priority[b.decision] ||
        (b.volume ?? -1) - (a.volume ?? -1) ||
        (b.popularity ?? -1) - (a.popularity ?? -1);
    }));
  };

  const getSuggestions = async (query = seed, append = false) => {
    const normalized = normalizeKeyword(query);
    if (!normalized) return;
    setLoading(true);
    setStatus(`「${normalized}」をあいうえお戦略（五十音＋a〜z）で深掘りしています…`);
    try {
      const response = await fetch("/api/suggest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ seeds: [normalized], set: "full" }),
      });
      const data = await response.json();
      const items = (Array.isArray(data.items) ? data.items : []) as { keyword: string; popularity: number }[];
      const suggestions: string[] = items.length
        ? items.map((item) => item.keyword)
        : Array.isArray(data.suggestions)
          ? (data.suggestions as string[])
          : [];
      const scores = new Map<string, number>(
        items.map((item) => [normalizeKeyword(item.keyword), item.popularity])
      );
      const baseKeywords = append ? rows.map((row) => row.keyword) : [];
      refreshRows([...baseKeywords, ...suggestions], new Map<string, number>(), append ? rows : [], scores);
      if (append) {
        const before = new Set(rows.map((row) => row.keyword));
        const added = suggestions.map(normalizeKeyword).filter((keyword) => keyword && !before.has(keyword));
        setNewKeys(new Set(added));
        if (added.length) setFilter("新着");
        setStatus(
          added.length
            ? `「${normalized}」から${added.length}件を追加（「新着」表示中）。フィルタを切り替えると全体に戻ります。`
            : "新しい候補は見つかりませんでした（すでに出ている候補ばかりでした）。"
        );
      } else {
        setNewKeys(new Set());
        setFilter("すべて");
        setStatus(
          suggestions.length
            ? `「${normalized}」から候補を${suggestions.length}件集めました（あいうえお戦略＋質問系）`
            : data.error || "候補がありません。貼り付け入力も利用できます。"
        );
      }
    } catch {
      setStatus("取得できませんでした。候補を貼り付けて続けてください。");
    } finally {
      setLoading(false);
    }
  };

  const deepenCandidates = async () => {
    const targets = rows
      .filter((row) => {
        const count = wordCount(row.keyword);
        return count >= 2 && count <= 3;
      })
      .slice(0, 12)
      .map((row) => row.keyword);

    if (!targets.length) {
      setStatus("深掘りできる2語・3語の候補がまだありません。まず1語目で候補を探してください。");
      return;
    }

    setLoading(true);
    setStatus(`${targets.length}語ぶんの2語・3語を、あいうえお戦略で3語目・4語目まで増やしています…`);
    try {
      const response = await fetch("/api/suggest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ seeds: targets, set: "light" }),
      });
      const data = await response.json();
      const items = (Array.isArray(data.items) ? data.items : []) as { keyword: string; popularity: number }[];
      const collected: string[] = items.length
        ? items.map((item) => item.keyword)
        : Array.isArray(data.suggestions)
          ? (data.suggestions as string[])
          : [];
      const scores = new Map<string, number>(
        items.map((item) => [normalizeKeyword(item.keyword), item.popularity])
      );
      refreshRows(
        [...rows.map((row) => row.keyword), ...collected],
        new Map<string, number>(),
        rows,
        scores
      );
      const before = new Set(rows.map((row) => row.keyword));
      const added = collected.map(normalizeKeyword).filter((keyword) => keyword && !before.has(keyword));
      setNewKeys(new Set(added));
      if (added.length) setFilter("新着");
      setStatus(
        added.length
          ? `${added.length}件の3語・4語候補を追加（「新着」表示中）。フィルタを切り替えると全体に戻ります。`
          : (data.error || "新しい深掘り候補は見つかりませんでした。")
      );
    } catch {
      setStatus("深掘り候補を取得できませんでした。時間をおいてもう一度試してください。");
    } finally {
      setLoading(false);
    }
  };

  const addPasted = () => {
    const keywords = pasteText
      .split(/\r?\n|,/)
      .map(normalizeKeyword)
      .filter(Boolean);
    refreshRows([...rows.map((row) => row.keyword), ...keywords]);
    setPasteText("");
    setStatus(`${keywords.length}件を候補へ追加しました`);
  };

  const clearResearch = () => {
    setRows([]);
    setPasteText("");
    setStatus("前回の候補を消しました。新しい1語目で調べられます。");
    setFilter("すべて");
    setNewKeys(new Set());
  };

  const loadCsv = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const volumes = await parseVolumeFile(file);
    if (!volumes.size) {
      setStatus("キーワード列と検索ボリューム列を見つけられませんでした。CSVかExcelの見出しを確認してください。");
      return;
    }
    // スペース無視で照合できるようキーを作り直す
    const bySpaceless = new Map<string, number>();
    volumes.forEach((value, key) => bySpaceless.set(matchKey(key), value));
    // 既存候補に紐づかなかったファイル側のキーワードだけ新規行として足す
    const existing = new Set(rows.map((row) => matchKey(row.keyword)));
    const newKeywords = Array.from(volumes.keys()).filter((key) => !existing.has(matchKey(key)));
    refreshRows([...rows.map((row) => row.keyword), ...newKeywords], bySpaceless);
    setFilter("ボリュームあり");
    setStatus(`${file.name}から${volumes.size}件の検索ボリュームを読み込みました`);
    event.target.value = "";
  };

  const updateAllintitle = (keyword: string, raw: string) => {
    const value = raw === "" ? null : Number(raw);
    setRows((current) =>
      current.map((row) => {
        if (row.keyword !== keyword) return row;
        const judgment = evaluate(row.keyword, row.volume, value, strategy);
        return { ...row, allintitle: value, ...judgment };
      })
    );
  };

  const reEvaluate = (nextStrategy: Strategy) => {
    setStrategy(nextStrategy);
    setRows((current) =>
      current.map((row) => ({
        ...row,
        ...evaluate(row.keyword, row.volume, row.allintitle, nextStrategy),
      }))
    );
  };

  const filteredRows = useMemo(
    () =>
      rows.filter((row) => {
        if (filter === "すべて") return true;
        if (filter === "新着") return newKeys.has(row.keyword);
        if (filter === "ボリュームあり") return row.volume !== null && row.volume > 0;
        if (filter === "3語以上") return wordCount(row.keyword) >= 3;
        if (filter === "狙い目")
          return wordCount(row.keyword) >= 3 && (row.popularity ?? 0) >= 30 && !isNoiseKeyword(row.keyword);
        return row.decision === filter;
      }),
    [rows, filter, newKeys]
  );

  const counts = useMemo(
    () => ({
      all: rows.length,
      recommend: rows.filter((row) => row.decision === "おすすめ").length,
      check: rows.filter((row) => row.decision === "要確認").length,
      selected: rows.filter((row) => row.selected).length,
    }),
    [rows]
  );

  const copyKeywords = async () => {
    const selected = rows.filter((row) => row.selected);
    if (!selected.length) return;
    const text = selected.map((row) => row.keyword).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setStatus(`選択中${selected.length}件のキーワードをコピーしました。スプシの「キーワード」列に貼り付けられます。`);
    } catch {
      setStatus("コピーできませんでした。CSV出力をご利用ください。");
    }
  };

  const autoRivals = async () => {
    const targets = rows.filter((row) => row.selected).slice(0, 20);
    if (!targets.length) {
      setStatus("採用にチェックした候補がありません。ライバル数を調べたい行にチェックを入れてください。");
      return;
    }
    setLoading(true);
    setStatus(`選択中${targets.length}件のライバル数を1件ずつ取得中…（ブロック回避で間隔をあけるため1分前後かかります）`);
    try {
      const response = await fetch("/api/rivals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keywords: targets.map((row) => row.keyword) }),
      });
      const data = await response.json();
      const results = (Array.isArray(data.results) ? data.results : []) as {
        keyword: string;
        allintitle: number;
      }[];
      const map = new Map<string, number>(
        results.map((item) => [normalizeKeyword(item.keyword), item.allintitle])
      );
      setRows((current) =>
        current.map((row) => {
          if (!map.has(row.keyword)) return row;
          const fetched = map.get(row.keyword)!;
          // -1 は取得失敗。既存値を保持する
          const allintitle = fetched < 0 ? row.allintitle : fetched;
          return { ...row, allintitle, ...evaluate(row.keyword, row.volume, allintitle, strategy) };
        })
      );
      const failed = typeof data.failed === "number" ? data.failed : 0;
      const got = results.length - failed;
      setStatus(
        data.aborted
          ? `Googleにブロックされ途中で中断しました（取得${got}件）。少し時間をおくか、残りは行ごとの「ライバル確認」で目視してください。`
          : `ライバル数（概算）を取得：成功${got}件／失敗${failed}件。` +
              (failed
                ? "失敗分はブロックされた可能性。時間をおくか「ライバル確認」で目視を。"
                : "記事タイトルにする時は最後に目視確認を♪")
      );
    } catch {
      setStatus("ライバル数を取得できませんでした。時間をおくか、手動の「ライバル確認」をご利用ください。");
    } finally {
      setLoading(false);
    }
  };

  const copyAllShown = async () => {
    if (!filteredRows.length) return;
    const text = filteredRows.map((row) => row.keyword).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setStatus(`表示中の${filteredRows.length}件のキーワードをコピーしました。キーワードプランナーに貼り付けられます。`);
    } catch {
      setStatus("コピーできませんでした。CSV出力をご利用ください。");
    }
  };

  const downloadCsv = () => {
    const selected = rows.filter((row) => row.selected);
    const header = ["キーワード", "語数", "人気度", "検索ボリューム", "allintitle", "検索意図", "判定", "理由"];
    const body = selected.map((row) =>
      [
        row.keyword, wordCount(row.keyword), row.popularity, row.volume, row.allintitle,
        row.intent, row.decision, row.reason,
      ].map(escapeCsv).join(",")
    );
    const blob = new Blob(["\uFEFF" + [header.map(escapeCsv).join(","), ...body].join("\n")], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${normalizeKeyword(seed) || "keyword"}_ワントップ候補.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <main className="min-h-screen bg-[#f6f3ec] text-[#252821]">
      <header className="border-b border-[#ded7c8] bg-[#fffdf8]">
        <div className="mx-auto max-w-7xl px-4 py-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-xs font-bold tracking-[0.18em] text-[#6d765f]">BLOG KEYWORD</p>
              <h1 className="mt-1 text-2xl font-bold">ブログ用キーワード探し</h1>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-[#62685d]">
                1語目を入れて候補を集め、検索ボリュームとライバル数を見ながら、記事にするキーワードを選びます。
              </p>
            </div>
            <div className="rounded-full border border-[#d9d1bf] bg-white px-4 py-2 text-sm font-bold text-[#4e604a]">
              ワントップ式の整理メモつき
            </div>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-7xl px-4 py-5">
        <section className="grid gap-3 md:grid-cols-3">
          {[
            ["ステップ1", "候補を集める", "1語目を入れると、あいうえお戦略（五十音＋a〜z＋質問系）で2語目以降を一気に掘り出します。"],
            ["ステップ2", "数字を入れる", "キーワードプランナーのExcel/CSVで検索ボリュームを照合します。"],
            ["ステップ3", "記事候補を選ぶ", "おすすめ・要確認を見て、書くキーワードを残します。"],
          ].map(([step, title, text]) => (
            <div key={step} className="rounded-2xl border border-[#ded7c8] bg-white px-4 py-4 shadow-sm">
              <p className="text-xs font-bold text-[#7d6b3f]">{step}</p>
              <h2 className="mt-1 text-base font-bold">{title}</h2>
              <p className="mt-2 text-sm leading-6 text-[#65695f]">{text}</p>
            </div>
          ))}
        </section>

        <section className="mt-5 rounded-3xl border border-[#ded7c8] bg-white p-4 shadow-sm md:p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[#eee8dc] pb-4">
            <div>
              <p className="text-xs font-bold text-[#7d6b3f]">まずここから</p>
              <h2 className="text-lg font-bold">候補キーワードを集める</h2>
            </div>
            <p className="text-sm text-[#697061]">例: 日傘、ドライヤー、クリスマス</p>
          </div>

          <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
            <div className="rounded-2xl bg-[#f7f8f2] p-4">
              <label className="mb-2 block text-sm font-bold">1語目のキーワード</label>
              <div className="flex gap-2">
                <input
                  value={seed}
                  onChange={(event) => setSeed(event.target.value)}
                  onKeyDown={(event) => event.key === "Enter" && getSuggestions(seed, false)}
                  placeholder="例：日傘"
                  className="min-w-0 flex-1 rounded-xl border border-[#c7c9bb] bg-white px-4 py-3 text-base outline-none focus:border-[#477455]"
                />
                <button
                  onClick={() => getSuggestions(seed, false)}
                  disabled={loading || !seed.trim()}
                  className="rounded-xl bg-[#315f40] px-5 py-3 text-sm font-bold text-white disabled:opacity-40"
                >
                  {loading ? "探しています" : "候補を探す"}
                </button>
              </div>
              <p className="mt-2 text-xs leading-5 text-[#707769]">
                新しい1語目で探すと、前回の候補は消えて新しい調査に切り替わります。
              </p>
              {rows.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    onClick={deepenCandidates}
                    disabled={loading}
                    className="rounded-full bg-[#315f40] px-4 py-2 text-xs font-bold text-white disabled:opacity-40"
                  >
                    3語目・4語目を増やす
                  </button>
                  <button
                    onClick={autoRivals}
                    disabled={loading}
                    className="rounded-full border border-[#7d6b3f] bg-white px-4 py-2 text-xs font-bold text-[#7d6b3f] disabled:opacity-40"
                  >
                    選択中のライバル数を自動取得
                  </button>
                  <button
                    onClick={clearResearch}
                    className="rounded-full border border-[#c9c2b2] bg-white px-4 py-2 text-xs font-bold text-[#6b604e]"
                  >
                    前回の候補を消す
                  </button>
                </div>
              )}
            </div>

            <div className="rounded-2xl bg-[#f7f8f2] p-4">
              <label className="mb-2 block text-sm font-bold">今回の探し方</label>
              <select
                value={strategy}
                onChange={(event) => reEvaluate(event.target.value as Strategy)}
                className="w-full rounded-xl border border-[#c7c9bb] bg-white px-4 py-3 outline-none focus:border-[#477455]"
              >
                <option>通常</option>
                <option>新規キーワード</option>
                <option>毎年需要</option>
                <option>売れている商品</option>
              </select>
              <p className="mt-2 text-xs leading-5 text-[#707769]">
                迷ったら「通常」でOK。あとから変更しても判定は自動で見直されます。
              </p>
            </div>
          </div>

          <div className="mt-4 grid gap-4 border-t border-[#eee8dc] pt-4 lg:grid-cols-2">
            <div className="rounded-2xl border border-[#e6dfd1] p-4">
              <label className="mb-2 block text-sm font-bold">候補を自分で貼り付ける場合</label>
              <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
                <textarea
                  value={pasteText}
                  onChange={(event) => setPasteText(event.target.value)}
                  placeholder={"1行に1キーワード\n日傘 登校 小学生"}
                  className="h-24 min-w-0 resize-none rounded-xl border border-[#c7c9bb] px-4 py-3 text-sm outline-none focus:border-[#477455]"
                />
                <button
                  onClick={addPasted}
                  disabled={!pasteText.trim()}
                  className="self-end rounded-xl border border-[#667466] bg-white px-5 py-3 text-sm font-bold disabled:opacity-40"
                >
                  追加
                </button>
              </div>
            </div>
            <div className="rounded-2xl border border-[#e6dfd1] p-4">
              <label className="mb-2 block text-sm font-bold">検索ボリュームを入れる</label>
              <label className="flex h-24 cursor-pointer items-center justify-center rounded-xl border border-dashed border-[#98a596] bg-[#f7faf6] px-4 text-center text-sm font-bold hover:bg-[#eef5ec]">
                キーワードプランナーのExcel/CSVを選ぶ
                <input type="file" accept=".xlsx,.xls,.csv,.tsv,.txt" onChange={loadCsv} className="hidden" />
              </label>
              <p className="mt-2 text-xs leading-5 text-[#707769]">
                スプシをダウンロードしてExcelになっても、そのまま読み込めます。数字を入れると判定が正確になります。
              </p>
            </div>
          </div>
          {status && (
            <p className="mt-4 rounded-xl bg-[#eef5ec] px-4 py-3 text-sm font-bold text-[#476446]">
              {status}
            </p>
          )}
        </section>

        <section className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4">
          {[
            ["候補", counts.all],
            ["おすすめ", counts.recommend],
            ["要確認", counts.check],
            ["選択中", counts.selected],
          ].map(([label, value]) => (
            <div key={label} className="rounded-2xl border border-[#ded7c8] bg-white px-4 py-4 shadow-sm">
              <p className="text-xs font-medium text-[#6b746a]">{label}</p>
              <p className="mt-1 text-2xl font-bold">{value}</p>
            </div>
          ))}
        </section>

        <section className="mt-5 overflow-hidden rounded-3xl border border-[#ded7c8] bg-white shadow-sm">
          <div className="border-b border-[#eee8dc] px-4 py-4">
            <div>
              <p className="text-xs font-bold text-[#7d6b3f]">最後にここを見る</p>
              <h2 className="text-lg font-bold">記事にする候補を選ぶ</h2>
              <p className="mt-1 text-sm leading-6 text-[#65695f]">
                「おすすめ」は最初から採用にチェックが入ります。「要確認」は検索ボタンで上位サイトを見て判断します。
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#eee8dc] px-4 py-3">
            <div className="flex gap-1">
              {(["すべて", "新着", "おすすめ", "要確認", "狙い目", "ボリュームあり", "3語以上", "見送り"] as const).map((value) => (
                <button
                  key={value}
                  onClick={() => setFilter(value)}
                  className={`rounded-full px-4 py-2 text-sm font-bold ${
                    filter === value ? "bg-[#315f40] text-white" : "bg-[#eef1ed] text-[#4e594d]"
                  }`}
                >
                  {value}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={copyAllShown}
                disabled={!filteredRows.length}
                className="rounded-full border border-[#667466] bg-white px-4 py-2 text-sm font-bold text-[#3f4a3d] disabled:opacity-40"
              >
                表示中を全部コピー
              </button>
              <button
                onClick={copyKeywords}
                disabled={!counts.selected}
                className="rounded-full border border-[#667466] bg-white px-4 py-2 text-sm font-bold text-[#3f4a3d] disabled:opacity-40"
              >
                選択中だけコピー
              </button>
              <button
                onClick={downloadCsv}
                disabled={!counts.selected}
                className="rounded-full border border-[#315f40] px-4 py-2 text-sm font-bold text-[#315f40] disabled:opacity-40"
              >
                選択中をCSV出力
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[1050px] border-collapse text-sm">
              <thead className="bg-[#f0f2ef] text-left text-xs text-[#5c675b]">
                <tr>
                  <th className="w-12 px-3 py-2">採用</th>
                  <th className="px-3 py-2">キーワード</th>
                  <th className="w-14 px-3 py-2">語数</th>
                  <th className="w-20 px-3 py-2">人気度</th>
                  <th className="w-28 px-3 py-2">ボリューム</th>
                  <th className="w-32 px-3 py-2">ライバル数</th>
                  <th className="w-20 px-3 py-2">意図</th>
                  <th className="w-24 px-3 py-2">判定</th>
                  <th className="px-3 py-2">理由・操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.map((row) => (
                  <tr
                    key={row.keyword}
                    className={`border-t border-[#e5e8e3] align-top hover:bg-[#fafbf9] ${
                      newKeys.has(row.keyword) ? "bg-[#fff7e0]" : ""
                    }`}
                  >
                    <td className="px-3 py-3 text-center">
                      <input
                        type="checkbox"
                        checked={row.selected}
                        onChange={(event) =>
                          setRows((current) =>
                            current.map((item) =>
                              item.keyword === row.keyword ? { ...item, selected: event.target.checked } : item
                            )
                          )
                        }
                        className="h-4 w-4 accent-[#315f40]"
                      />
                    </td>
                    <td className="px-3 py-3 font-bold">
                      {newKeys.has(row.keyword) && (
                        <span className="mr-1 inline-block rounded bg-[#e8a33d] px-1.5 py-0.5 align-middle text-[10px] font-bold text-white">
                          新着
                        </span>
                      )}
                      {row.keyword}
                    </td>
                    <td className="px-3 py-3">{wordCount(row.keyword)}</td>
                    <td className="px-3 py-3 whitespace-nowrap text-[#b3852a]" title={row.popularity === null ? "" : `スコア ${row.popularity}`}>{popularityStars(row.popularity)}</td>
                    <td className="px-3 py-3">{row.volume ?? "未取得"}</td>
                    <td className="px-3 py-2">
                      <input
                        type="number"
                        min="0"
                        value={row.allintitle ?? ""}
                        onChange={(event) => updateAllintitle(row.keyword, event.target.value)}
                        placeholder="件数"
                        className="w-24 rounded-lg border border-[#cbd1c9] px-2 py-1.5"
                      />
                    </td>
                    <td className="px-3 py-3">{row.intent}</td>
                    <td className="px-3 py-3">
                      <span className={`inline-block border px-2 py-1 text-xs font-bold ${decisionStyle[row.decision]}`}>
                        {row.decision}
                      </span>
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[#596358]">{row.reason}</span>
                        <div className="flex shrink-0 gap-2">
                          <button
                            onClick={() => getSuggestions(row.keyword, true)}
                            className="rounded-full bg-[#eef5ec] px-3 py-1.5 text-xs font-bold text-[#315f40]"
                          >
                            深掘り
                          </button>
                          <a
                            href={`https://www.google.com/search?q=${encodeURIComponent(`allintitle:${row.keyword}`)}`}
                            target="_blank"
                            rel="noreferrer"
                            className="rounded-full bg-[#f3efe7] px-3 py-1.5 text-xs font-bold text-[#6b5b35]"
                          >
                            ライバル確認
                          </a>
                        </div>
                      </div>
                    </td>
                  </tr>
                ))}
                {!filteredRows.length && (
                  <tr>
                    <td colSpan={9} className="px-4 py-16 text-center text-[#778075]">
                      まずは上の「1語目のキーワード」に言葉を入れて、候補を探してください。
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="mt-5 rounded-2xl border border-[#ded7c8] bg-[#fffdf8] px-4 py-4">
          <h2 className="text-sm font-bold">判定の見方</h2>
          <div className="mt-3 grid gap-3 text-sm leading-6 text-[#62685d] md:grid-cols-3">
            <p><strong className="text-[#315f40]">おすすめ</strong> は、検索ボリュームや購買意欲の条件がよく、記事候補にしやすいものです。</p>
            <p><strong className="text-[#8a6414]">要確認</strong> は、検索上位やライバル数を見てから決めるものです。</p>
            <p><strong className="text-[#5f655d]">見送り</strong> は、今は優先度が低い候補です。消さずに残して比較できます。</p>
          </div>
        </section>
      </div>
    </main>
  );
}
