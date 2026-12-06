/**
 * MI-07 五类数据供给 · 独立验证（verifier-micro，封闭命题清单派生）。
 *
 * 自包含：pg 全量 mock，零 live DB / 零 HTTP；窗口期与 data_as_of 显式固定为
 * 2026-12-02（请求日 2026-12-03），不接受 now() 冒充实时。
 * 本文件内每条 eligible 命题仅一个 @spec 标记，弱命题不标记。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const DATA_AS_OF = "2026-12-02";
const REQUEST_DAY = "2026-12-03";
const TODAY = new Date(`${REQUEST_DAY}T10:00:00+08:00`);
const WINDOW_START = "2025-12-03";
const BANNED = ["equity_weight", "asset_alloc", "weight"];

const { state, client } = vi.hoisted(() => {
  const client = { query: async () => ({ rows: [] as Row[] }), release: () => {} };
  const state = {
    handler: null as null | ((sql: string, params?: unknown[]) => Row[]),
    error: null as null | string,
  };
  return { state, client };
});

vi.mock("pg", () => ({
  Pool: class FakePool {
    async query(sql: string, params?: unknown[]) {
      if (state.error) throw new Error(state.error);
      return { rows: state.handler ? state.handler(sql, params) : [], rowCount: 0 };
    }
    async connect() {
      return client;
    }
  },
}));

let micro: typeof import("../../src/services/micro");

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", "postgres://fake");
  micro = await import("../../src/services/micro");
});
afterEach(() => {
  state.handler = null;
  state.error = null;
});

/** 独立硬编码契约（不取实现常量当预期值）：五类主值/分量 code + 单位。 */
const CONTRACT = [
  { key: "buffett", unit: "%", main: "BUFFETT_RATIO", comps: ["ALL_A_MKTCAP", "GDP_TTM"] },
  { key: "fin_lev", unit: "%", main: "FIN_LEV_RATIO", comps: ["FIN_BALANCE", "FLOAT_MKTCAP"] },
  { key: "deal_lev", unit: "%", main: "DEAL_LEV_RATIO", comps: ["FIN_BUY", "TRADE_AMOUNT"] },
  { key: "erp", unit: "pct", main: "ERP_SPREAD", comps: ["EARN_YIELD", "BOND10Y_YIELD"] },
  { key: "crowd_conc", unit: "%", main: "CROWD_CONC", comps: ["TOPN_AMOUNT", "ALL_AMOUNT"] },
] as const;

function tradingDays(n: number, end: string): string[] {
  const out: string[] = [];
  const d = new Date(`${end}T00:00:00Z`);
  while (out.length < n) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return out.reverse();
}

function row(code: string, period: string, val: number | null): Row {
  return { indicator_code: code, period, val };
}

function fullRows(days: string[]): Row[] {
  return CONTRACT.flatMap((def, i) =>
    [def.main, ...def.comps].flatMap((code, j) =>
      days.map((period, d) => row(code, period, 40 + i * 5 + j * 0.25 + (d % 13) / 100)),
    ),
  );
}

function strip(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

const pageSource = () => readFileSync(join(__dirname, "..", "..", "src", "app", "admin", "micro", "page.tsx"), "utf-8");

describe("五类供给：独立契约验证", () => {
  it("序列数五类、拥挤度 243 点、顶层窗口与 Top-N 契约", async () => {
    // @spec A-MI07-01
    const days = tradingDays(243, DATA_AS_OF);
    state.handler = () => fullRows(days);
    const data = await micro.getMicroObservations(WINDOW_START, TODAY, 5);
    expect(data.available).toBe(true);
    expect(data.reason).toBeNull();
    expect(data.window_start).toBe(WINDOW_START);
    expect(data.top_n).toBe(5);
    expect(data.series.map((s) => s.key)).toEqual(CONTRACT.map((c) => c.key));
    for (const s of data.series) expect(s.points).toHaveLength(243);
    expect(data.series.find((s) => s.key === "crowd_conc")!.points).toHaveLength(243);
  });

  it("序列/点/分量字段白名单与契约逐字段全等", async () => {
    // @spec A-MI07-02
    const days = tradingDays(2, DATA_AS_OF);
    state.handler = () => fullRows(days);
    const data = await micro.getMicroObservations(WINDOW_START, TODAY);
    expect(Object.keys(data).sort()).toEqual(["available", "reason", "series", "top_n", "window_start"]);
    for (const s of data.series) {
      const def = CONTRACT.find((c) => c.key === s.key)!;
      expect(s.unit).toBe(def.unit);
      expect(Object.keys(s).sort()).toEqual(
        ["available", "data_as_of", "degraded_dims", "key", "name", "points", "unit"].sort(),
      );
      for (const p of s.points) {
        expect(Object.keys(p).sort()).toEqual(["components", "date", "main"].sort());
        expect(Object.keys(p.components).sort()).toEqual([...def.comps].sort());
        for (const v of [p.main, ...Object.values(p.components)]) expect(v).toBeGreaterThan(0);
      }
    }
  });

  it("data_as_of 取显式落库期，不等于请求日 now()", async () => {
    // @spec A-MI07-03
    const days = tradingDays(3, DATA_AS_OF);
    state.handler = () => fullRows(days);
    const data = await micro.getMicroObservations(WINDOW_START, TODAY);
    for (const s of data.series) {
      expect(s.data_as_of).toBe(DATA_AS_OF);
      expect(s.data_as_of).not.toBe(REQUEST_DAY);
      expect(s.data_as_of).not.toMatch(/T|Z|\+/);
    }
    state.handler = () => [];
    const empty = await micro.getMicroObservations(WINDOW_START, TODAY);
    for (const s of empty.series) expect(s.data_as_of).toBeNull();
  });

  it("分量中途缺数：degraded_dims 如实标注且逐码计数可复算", async () => {
    // @spec A-MI07-04
    state.handler = () => [
      row("DEAL_LEV_RATIO", "2026-12-01", 9.7),
      row("DEAL_LEV_RATIO", DATA_AS_OF, 10.4),
      row("FIN_BUY", "2026-12-01", 2000),
      row("TRADE_AMOUNT", "2026-12-01", 21000),
      row("TRADE_AMOUNT", DATA_AS_OF, 19000),
    ];
    const data = await micro.getMicroObservations(WINDOW_START, TODAY);
    const s = data.series.find((x) => x.key === "deal_lev")!;
    expect(s.points).toHaveLength(2);
    expect(s.points[1].components.FIN_BUY).toBeNull();
    expect(s.points[1].components.FIN_BUY).not.toBe(0);
    expect(s.points[1].main).toBe(10.4);
    expect(s.degraded_dims).toContain("FIN_BUY 缺数 1/2 日");
    for (const note of s.degraded_dims) {
      const m = /(\S+) 缺数 (\d+)\/(\d+) 日/.exec(note)!;
      const code = m[1];
      const def = CONTRACT.find((c) => c.key === "deal_lev")!;
      expect([def.main, ...def.comps]).toContain(code);
      const actual = s.points.filter((p) =>
        code === def.main ? p.main === null : p.components[code] === null,
      ).length;
      expect(Number(m[2])).toBe(actual);
      expect(Number(m[3])).toBe(s.points.length);
    }
  });

  it("页面期次与库内期次逐字段全等（日期轴 + 数据时点 + 窗口起点）", async () => {
    // @spec A-MI07-05
    const days = tradingDays(5, DATA_AS_OF);
    state.handler = () => fullRows(days);
    const data = await micro.getMicroObservations(WINDOW_START, TODAY);
    for (const s of data.series) {
      expect(s.points.map((p) => p.date)).toEqual(days);
      expect(s.data_as_of).toBe(days[days.length - 1]);
      expect(new Set(s.points.map((p) => p.date)).size).toBe(days.length);
    }
    const page = pageSource();
    expect(page).toContain("s.data_as_of");
    expect(page).toContain("dates[hover.idx]");
    expect(page).toContain("data?.series ?? []");
  });

  it("拥挤度分量恰为 TOPN_AMOUNT / ALL_AMOUNT 两项，Top-N 默认 5", async () => {
    // @spec A-MI07-06
    const days = tradingDays(2, DATA_AS_OF);
    state.handler = () => fullRows(days);
    const data = await micro.getMicroObservations(WINDOW_START, TODAY);
    const crowd = data.series.find((s) => s.key === "crowd_conc")!;
    expect(Object.keys(crowd.points[0].components).sort()).toEqual(["ALL_AMOUNT", "TOPN_AMOUNT"]);
    expect(Object.keys(crowd.points[0].components)).toHaveLength(2);
    expect(crowd.unit).toBe("%");
    expect(data.top_n).toBe(5);
    const def = micro.MICRO_SERIES_DEF.find((d) => d.key === "crowd_conc")!;
    expect(def.mainCode).toBe("CROWD_CONC");
    expect([...def.componentCodes]).toEqual(["TOPN_AMOUNT", "ALL_AMOUNT"]);
    expect(micro.normalizeTopN("5")).toBe(5);
    expect(micro.normalizeTopN(99)).toBe(5);
    const metaSource = strip(readFileSync(join(__dirname, "..", "..", "src", "services", "microRisk.ts"), "utf-8"));
    expect(metaSource).toContain("Top-N（默认 5，可配）");
  });

  it("缺数态：保留五张卡位，缺序列仅一条空态说明，无裸空数组渲染", async () => {
    // @spec N-MI07-01
    state.handler = () => fullRows(tradingDays(2, DATA_AS_OF)).filter((r) =>
      String(r.indicator_code).startsWith("BUFFETT") || ["ALL_A_MKTCAP", "GDP_TTM"].includes(String(r.indicator_code)),
    );
    const data = await micro.getMicroObservations(WINDOW_START, TODAY);
    expect(data.series).toHaveLength(5);
    const missing = data.series.find((s) => s.key === "crowd_conc")!;
    expect(missing.available).toBe(false);
    expect(missing.points).toEqual([]);
    expect(missing.data_as_of).toBeNull();
    expect(missing.degraded_dims).toEqual(["全程缺数（库内无该类观测）"]);
    expect(missing.degraded_dims).toHaveLength(1);
    const page = pageSource();
    expect(page).toContain('cardState = "empty"');
    expect(page).toContain("EmptyState");
    expect(page).not.toContain("points={[]}");
    expect(page).not.toContain("MICRO_CARDS_META.filter");
  });

  it("隔离字段在响应 JSON 与页面/服务源码中出现 0 次", async () => {
    // @spec N-AD12-03
    state.handler = () => fullRows(tradingDays(2, DATA_AS_OF));
    const data = await micro.getMicroObservations(WINDOW_START, TODAY);
    const rendered = JSON.stringify(data);
    for (const tok of BANNED) expect(rendered.includes(tok), `响应含 ${tok}`).toBe(false);
    const root = join(__dirname, "..", "..", "src");
    const files = [
      join(root, "app", "admin", "micro", "page.tsx"),
      join(root, "app", "api", "micro", "observations", "route.ts"),
      join(root, "services", "micro.ts"),
      join(root, "services", "microRisk.ts"),
      join(root, "services", "microRiskConfig.ts"),
    ];
    for (const f of files) {
      const text = strip(readFileSync(f, "utf-8"));
      for (const tok of BANNED) expect(text.includes(tok), `${f} 含 ${tok}`).toBe(false);
    }
  });
});
