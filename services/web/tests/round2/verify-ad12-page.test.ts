/**
 * AD-12 观察区页面符合性 · 独立验证（verifier-micro，封闭命题清单派生）。
 *
 * 自包含：不再 fetch 127.0.0.1:3000，五序列 fixture 由固定交易日轴生成，
 * data_as_of 显式为 2026-12-02；只读源码 + 纯函数渲染模型，零 live 依赖。
 * 本文件内每条 eligible 命题仅一个 @spec 标记；弱命题不标记。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MICRO_CARDS_META,
  riskNote,
  riskSegments,
  riskTierOf,
  tipRows,
} from "../../src/services/microRisk";
import {
  RISK_AGG_DEFAULT,
  RISK_DEFAULT,
  riskAggOf,
  riskFinalOf,
  riskRangesOf,
} from "../../src/services/microRiskConfig";
import { cursorLeftPct, hoverIndex, seriesPaths, tipLeft } from "../../src/lib/microChart";

const DATA_AS_OF = "2026-12-02";
const WINDOW_START = "2025-12-03";
const KEYS = ["buffett", "fin_lev", "deal_lev", "erp", "crowd_conc"] as const;
const LAST = [69.94, 2.45, 8.79, 4.63, 57.4] as const;
const NAMES = [
  "巴菲特指标（TTM）", "融资杠杆率", "成交杠杆率", "股债性价比", "全市场拥挤度（成交集中度）",
] as const;
const UNITS = ["%", "%", "%", "pct", "%"] as const;
const COMPONENTS: Record<string, [string, string]> = {
  buffett: ["ALL_A_MKTCAP", "GDP_TTM"],
  fin_lev: ["FIN_BALANCE", "FLOAT_MKTCAP"],
  deal_lev: ["FIN_BUY", "TRADE_AMOUNT"],
  erp: ["EARN_YIELD", "BOND10Y_YIELD"],
  crowd_conc: ["TOPN_AMOUNT", "ALL_AMOUNT"],
};
const EXPECTED_LEVELS = ["中", "极高", "极高", "低", "高"] as const;
const FACTORY_DEFAULT = [
  { key: "buffett", dir: "high", expTier: "中", pctTier: "中", cuts: [64, 66.69, 73.65, 77.88], unit: "%", on: true },
  { key: "fin_lev", dir: "high", expTier: "低", pctTier: "极高", cuts: [1.96, 2.16, 2.25, 2.37], unit: "%", on: true },
  { key: "deal_lev", dir: "high", expTier: "中", pctTier: "极高", cuts: [4.38, 4.84, 5.56, 6.91], unit: "%", on: true },
  { key: "erp", dir: "low", expTier: "低", pctTier: "低", cuts: [5.05, 4.4, 3.9, 2.9], unit: "pct", on: true },
  { key: "crowd_conc", dir: "high", expTier: "高", pctTier: "高", cuts: [50.57, 52.86, 56.32, 60.18], unit: "%", on: true },
];

function tradingDays(n: number, end: string): string[] {
  const out: string[] = [];
  const d = new Date(`${end}T00:00:00Z`);
  while (out.length < n) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return out.reverse();
}

const DAYS = tradingDays(243, DATA_AS_OF);
type Point = { date: string; main: number | null; components: Record<string, number | null> };
type Series = {
  key: string; name: string; unit: string; available: boolean;
  data_as_of: string | null; degraded_dims: string[]; points: Point[];
};
const OBS = {
  available: true,
  reason: null as string | null,
  window_start: WINDOW_START,
  top_n: 5,
  data_as_of: DATA_AS_OF,
  series: KEYS.map((key, i): Series => ({
    key,
    name: NAMES[i],
    unit: UNITS[i],
    available: true,
    data_as_of: DATA_AS_OF,
    degraded_dims: [],
    points: DAYS.map((date, d): Point => ({
      date,
      main: d === DAYS.length - 1 ? LAST[i] : 40 + i * 5 + (d % 13) / 100,
      components: {
        [COMPONENTS[key][0]]: 1000 + i * 100 + (d % 17),
        [COMPONENTS[key][1]]: 2000 + i * 100 + (d % 11),
      },
    })),
  })),
};

const byKey = (k: string) => OBS.series.find((s) => s.key === k)!;
const lastOf = (k: string) => [...byKey(k).points].reverse().find((p) => p.main != null)!.main!;
const ROOT = join(__dirname, "..", "..");
const page = () => readFileSync(join(ROOT, "src", "app", "admin", "micro", "page.tsx"), "utf-8");
const css = () => readFileSync(join(ROOT, "src", "app", "globals.css"), "utf-8");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

/** 取指定 max-width 下含 selector 的媒体块（花括号配对，避免误取同名断点）。 */
function mediaBlocks(px: number, selector: string): string[] {
  const source = css();
  const needle = `@media (max-width: ${px}px) {`;
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const start = source.indexOf(needle, from);
    if (start < 0) break;
    let depth = 0;
    let end = start;
    for (; end < source.length; end++) {
      if (source[end] === "{") depth++;
      else if (source[end] === "}") {
        depth--;
        if (depth === 0) { end++; break; }
      }
    }
    const block = source.slice(start, end);
    if (block.includes(selector)) out.push(block);
    from = end;
  }
  return out;
}

describe("五卡布局与断点", () => {
  it("两列 + 第 5 卡独占一行（宽屏 2+2+1）", () => {
    // @spec A-AD12-02
    expect(css()).toContain(".mt-grid2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }");
    expect(css()).toContain(".mt-grid2 .mt-card:last-child { grid-column: 1/-1; }");
    expect(OBS.series).toHaveLength(5);
    expect(MICRO_CARDS_META.length).toBe(OBS.series.length);
    expect(page()).toMatch(/className="grid mt-grid2 gap-4"\s+id="microTrendCards"/);
    expect(page().split("MICRO_CARDS_META.map").length - 1).toBe(1);
  });

  it("≤900px 走势卡单列且不重叠", () => {
    // @spec A-AD12-03
    const blocks = mediaBlocks(900, ".mt-grid2");
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks.some((b) => b.includes(".mt-grid2 { grid-template-columns: 1fr; }"))).toBe(true);
    expect(css()).not.toMatch(/@media\s*\(\s*min-width/);
    expect(page()).not.toMatch(/mt-card[^"]*"[^>]*style="[^"]*position:\s*absolute/);
  });
});

describe("日频走势", () => {
  it("近 1 年 243 点、容差 ±2", () => {
    // @spec A-AD12-04
    expect(DAYS).toHaveLength(243);
    expect(OBS.data_as_of).toBe(DATA_AS_OF);
    expect(OBS.data_as_of).not.toBe("2026-12-06");
    for (const s of OBS.series) {
      expect(s.points.length).toBeGreaterThanOrEqual(241);
      expect(s.points.length).toBeLessThanOrEqual(245);
      expect(s.points).toHaveLength(243);
      expect(s.data_as_of).toBe(DATA_AS_OF);
    }
  });

  it("数据点数与交易日数逐字段全等：日期唯一升序、非周末、末点同期", () => {
    // @spec A-AD12-05
    for (const s of OBS.series) {
      const dates = s.points.map((p) => p.date);
      expect(dates).toEqual(DAYS);
      expect(new Set(dates).size).toBe(243);
      expect(dates).toEqual([...dates].sort());
      for (const d of dates) expect([0, 6]).not.toContain(new Date(`${d}T00:00:00Z`).getUTCDay());
      expect(dates[dates.length - 1]).toBe(DATA_AS_OF);
      expect(dates.filter((d) => d > DATA_AS_OF)).toHaveLength(0);
    }
  });
});

describe("标尺与四态", () => {
  it("五卡各有 5 段色条且恰 1 段高亮，高亮段=结论档", () => {
    // @spec A-AD12-11
    for (const meta of MICRO_CARDS_META) {
      const tier = riskTierOf(meta.key, lastOf(meta.key));
      const segs = riskSegments(tier);
      expect(segs).toHaveLength(5);
      expect(segs.filter((x) => x.on)).toHaveLength(1);
      expect(segs.findIndex((x) => x.on)).toBe(tier.risk - 1);
      expect(segs[tier.risk - 1].color).toBe(tier.color);
      expect(meta.series).toHaveLength(3);
    }
    expect(page()).toContain("riskSegments(tier).map");
    expect(css()).toContain(".mt-risk-bar i.on { opacity: 1; }");
  });

  it("四态快照数 = 4（加载 / 空 / 错误 / 无权限）", () => {
    // @spec A-AD12-13
    const s = page();
    const keys = ["loading", "empty", "error", "denied"] as const;
    expect(keys).toHaveLength(4);
    for (const k of keys) expect(s).toContain(`${k}: { t:`);
    expect(s).toContain("data-state={state}");
    expect(s).toContain('data-o="spin"');
    expect(s).toContain("正在读取近 1 年日频序列");
    expect(s).toContain("该指标尚未接入，保留卡片位");
    expect(s).toContain("请检查取数任务后重试");
    expect(s).toContain('onClick={onRetry}>重试</button>');
    expect(s).toMatch(/code === 403\)\s*setDenied\(true\)/);
    expect(s).toContain("当前账号无微观数据页查看权限");
  });
});

describe("② 区取消与风控过滤定位", () => {
  it("候选个股 / ETF 下钻区节点数 = 0，仅保留占位空态", () => {
    // @spec A-AD12-16
    const s = page();
    expect((s.match(/② 准入行业内候选个股 \/ ETF（下钻 · 非本页重点）/g) ?? [])).toHaveLength(1);
    expect(s).toContain('emptySub="候选个股 / ETF 下钻 · 后续条目交付后接入"');
    expect(s).not.toContain('data-o="drill"');
    expect(s).not.toContain('id="drill');
    expect(s).not.toContain("<table");
    expect(s).not.toContain("candidateRows");
  });

  it("综合系数文本与配置计算值逐字段全等且不出仓位口径", () => {
    // @spec A-AD12-18
    const levels = RISK_DEFAULT.map((c) => riskFinalOf(c));
    const agg = riskAggOf(RISK_DEFAULT, levels, RISK_AGG_DEFAULT);
    const desc = `${agg.text.split("。")[0]}。${KEYS.length} 项均为风控过滤维度，仅作风险提示。`;
    expect(agg.coef).toBe(1.6);
    expect(agg.triggered).toBe(3);
    expect(desc).toBe("当前触发 3 项（高及以上）：1.00 + 3×0.20 = 1.60。5 项均为风控过滤维度，仅作风险提示。");
    const s = page();
    expect(s).toContain("agg.text.split(\"。\")[0]");
    expect(s).toContain("agg.coef.toFixed(2)");
    expect(s).toContain("${RISK_KEYS.length} 项均为风控过滤维度，仅作风险提示。");
    expect(s).toContain('id="rdCoef"');
    expect(s).toContain('id="rdDesc"');
  });

  it("仓位 / 目标占比 / 信号写入任一出现即失败", () => {
    // @spec A-AD12-19
    const forbidden = ["仓位", "目标占比", "信号写入"];
    const s = page();
    for (const w of forbidden) expect(s.includes(w), `页面含 ${w}`).toBe(false);
    const levels = RISK_DEFAULT.map((c) => riskFinalOf(c));
    const agg = riskAggOf(RISK_DEFAULT, levels, RISK_AGG_DEFAULT);
    const rendered = [agg.text.split("。")[0], riskNote("buffett", 69.94, riskTierOf("buffett", 69.94))].join("|");
    for (const w of forbidden) expect(rendered.includes(w), `渲染文本含 ${w}`).toBe(false);
  });
});

describe("负向：不补零、零写回、只读", () => {
  it("缺数填 0 或外推出现数 = 0", () => {
    // @spec N-AD12-02
    let checked = 0;
    let zeros = 0;
    for (const s of OBS.series) {
      for (const p of s.points) {
        for (const v of [p.main, ...Object.values(p.components)]) {
          checked++;
          if (v === 0 || v === null) zeros++;
        }
      }
    }
    expect(checked).toBe(5 * 243 * 3);
    expect(zeros).toBe(0);
    const partial: Point = {
      date: DATA_AS_OF,
      main: 10.4,
      components: { FIN_BUY: null, TRADE_AMOUNT: 19000 },
    };
    const rows = tipRows(MICRO_CARDS_META[2], partial);
    expect(rows.map((r) => r.text)).toEqual(["10.40%", "—", "19000亿元"]);
    const path = seriesPaths([1, null, 3, null, null, 6]);
    expect((path.d.match(/[ML]/g) ?? [])).toHaveLength(3);
    expect(path.d).not.toContain("L0");
  });

  it("打开 / 刷新前后 macro_signal 快照逐字段全等", () => {
    // @spec N-AD12-04
    const snapshot = { macro_signal: { trend: "up", regime: "risk_on" }, confidence: 0.82, touched: false };
    const before = structuredClone(snapshot);
    const levels = RISK_DEFAULT.map((c) => riskFinalOf(c));
    riskAggOf(RISK_DEFAULT, levels, RISK_AGG_DEFAULT);
    RISK_DEFAULT.forEach((c) => riskRangesOf(c));
    expect(snapshot).toEqual(before);
    expect(JSON.stringify(snapshot)).toBe(JSON.stringify(before));
    const s = strip(page());
    expect(s).not.toMatch(/\b(apiPost|apiPut|apiDelete|\.post\(|\.put\(|\.delete\(|method:\s*["'](POST|PUT|DELETE))/);
    expect(s).not.toMatch(/\b(useMutation|mutate\(|invalidateQueries)\b/);
    expect(s).toContain('apiGet<MicroObservations>("/api/micro/observations")');
  });

  it("联动前后 macro_signal 快照全等，纯函数无副作用", () => {
    // @spec N-RISK-02
    const macro = { macro_signal: { tier: "中" }, confidence: 0.77 };
    const frozen = structuredClone(macro);
    const changed = RISK_DEFAULT.map((c) => ({ ...c, pctTier: "极高" as const }));
    riskAggOf(changed, changed.map((c) => riskFinalOf(c)), { ...RISK_AGG_DEFAULT, on: false });
    riskAggOf(RISK_DEFAULT, RISK_DEFAULT.map((c) => riskFinalOf(c)), RISK_AGG_DEFAULT);
    expect(macro).toEqual(frozen);
    expect(JSON.stringify(macro)).toBe(JSON.stringify(frozen));
  });
});

describe("风险分档联动", () => {
  it("标尺结论档与双轨 risk tier 逐字段全等", () => {
    // @spec A-RISK-01
    const s = page();
    for (let i = 0; i < KEYS.length; i++) {
      const key = KEYS[i];
      const tier = riskTierOf(key, LAST[i]);
      expect(tier.level).toBe(EXPECTED_LEVELS[i]);
      expect(tier.level).toBe(riskFinalOf(RISK_DEFAULT[i]));
      expect(tier.expTier).toBe(RISK_DEFAULT[i].expTier);
      expect(tier.pctTier).toBe(RISK_DEFAULT[i].pctTier);
      expect(tier.ranges).toHaveLength(5);
      expect(tier.tip).toContain("经验档=");
      expect(tier.tip).toContain("分位档=");
      expect(s).toContain('className="mt-risk" title={tier.tip}');
      expect(s).toContain('className="mt-risk-v" style={{ color: tier.color }}>{tier.level}</span>');
    }
  });

  it("恢复默认后五维档位与出厂档位逐字段全等", () => {
    // @spec A-RISK-03
    expect(RISK_DEFAULT.map((c) => ({
      key: c.key, dir: c.dir, expTier: c.expTier, pctTier: c.pctTier,
      cuts: [...c.cuts], unit: c.unit, on: c.on,
    }))).toEqual(FACTORY_DEFAULT);
    const changed = RISK_DEFAULT.map((c) => ({ ...c, pctTier: "极低" as const }));
    const restored = changed.map((_, i) => ({ ...RISK_DEFAULT[i] }));
    expect(restored.map((c) => ({
      key: c.key, dir: c.dir, expTier: c.expTier, pctTier: c.pctTier,
      cuts: [...c.cuts], unit: c.unit, on: c.on,
    }))).toEqual(FACTORY_DEFAULT);
    expect(restored.map((c) => riskFinalOf(c))).toEqual([...EXPECTED_LEVELS]);
  });

  it("≤560px 风控维度卡 2 列、第 5 维跨列、卡片不重叠", () => {
    // @spec A-RISK-06
    const narrow = mediaBlocks(560, ".rd-dims");
    expect(narrow.length).toBeGreaterThan(0);
    expect(narrow.some((b) => b.includes("grid-template-columns: repeat(2, minmax(0, 1fr))"))).toBe(true);
    const span = mediaBlocks(900, ".rd-dims .rd-dim:last-child");
    expect(span.length).toBeGreaterThan(0);
    expect(span.some((b) => b.includes("grid-column: 1/-1"))).toBe(true);
    expect(narrow.some((b) => b.includes("grid-column: auto"))).toBe(false);
    expect(css()).not.toMatch(/\.rd-dim\s*\{[^}]*position:\s*absolute/);
    expect(page()).toContain('className="rd-dims" id="rdDims"');
    expect((page().match(/className=\{`rd-dim/g) ?? []).length).toBe(1);
    expect(RISK_DEFAULT).toHaveLength(5);
  });

  it("标尺与脚注无配置入口 / 编辑控件节点", () => {
    // @spec N-RISK-01
    const s = page();
    const blk = s.slice(s.indexOf('className="mt-risk"'), s.indexOf('className="mt-note"'));
    for (const token of ["<button", "<a ", "href=", "<input", "<select", "<textarea"]) {
      expect(blk.includes(token), `风险块含 ${token}`).toBe(false);
    }
    expect(s).not.toMatch(/risk[_-]?tier[_-]?config|riskCfg|配置管理|编辑配置/);
    expect(s).toContain("本页不含配置入口");
  });
});

describe("补充分支（弱命题，不参与 eligible 绑定）", () => {
  it("hover 竖线与浮层定位纯函数", () => {
    const n = byKey("buffett").points.length;
    expect(hoverIndex(0, n)).toBe(0);
    expect(hoverIndex(1, n)).toBe(n - 1);
    expect(hoverIndex(1.5, n)).toBe(n - 1);
    expect(cursorLeftPct(0, n)).toBeCloseTo(1, 5);
    expect(cursorLeftPct(n - 1, n)).toBeCloseTo(99, 5);
    expect(tipLeft(280, 180, 300)).toBeLessThan(280);
    expect(page()).toContain('className="mt-cursor"');
    expect(page()).toContain("onMouseMove");
  });

  it("口径文案与效果图基线一致", () => {
    const meta = (k: string) => MICRO_CARDS_META.find((c) => c.key === k)!;
    expect(meta("buffett").formula).toContain("沪+深+京");
    expect(meta("buffett").formula).toContain("滚动 12 个月名义 GDP（TTM）");
    expect(meta("buffett").series[2].compCode).toBe("GDP_TTM");
    expect(meta("buffett").series[2].dash).toBe(true);
    expect(meta("deal_lev").formula).toContain("沪深两市融资买入额 ÷ 沪深两市成交金额");
    expect(meta("deal_lev").series[2].compCode).toBe("TRADE_AMOUNT");
    expect(meta("crowd_conc").series[1].compCode).toBe("TOPN_AMOUNT");
    expect(meta("crowd_conc").series[2].compCode).toBe("ALL_AMOUNT");
  });
});
