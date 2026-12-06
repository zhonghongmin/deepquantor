/**
 * MI-07 微观观测供给 API 单测（只读层，mock pg 不触真实 DB）。
 *
 * 断言口径：
 *  - A-MI07-01/02：五类观测（含 crowd_conc）、字段白名单（key/main/components 字段名与契约一致）
 *  - A-MI07-03：data_as_of 存在且取自落库数据，绝不等于 now()
 *  - A-MI07-04：degraded_dims 语义（缺数维度如实说明，不补零）
 *  - N-MI07-01：缺序列 → available=false + 空态说明，而非裸空数组
 *  - 只读纪律：SQL 仅 SELECT 且显式 ORDER BY；窗口参数由数据驱动
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const { state, client } = vi.hoisted(() => {
  const client = {
    calls: [] as { sql: string; params?: unknown[] }[],
    release: () => {},
    query: async (sql: string, params?: unknown[]) => ({ rows: [] as Row[] }),
  };
  const state = {
    handler: null as null | ((sql: string, params?: unknown[]) => Row[]),
    error: null as null | string,
  };
  return { state, client };
});

vi.mock("pg", () => ({
  Pool: class FakePool {
    async query(sql: string, params?: unknown[]) {
      client.calls.push({ sql, params });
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

beforeEach(() => {
  state.handler = null;
  state.error = null;
  client.calls = [];
});

const TODAY = new Date("2026-12-03T10:00:00+08:00");

function row(code: string, period: string, val: number | null): Row {
  return { indicator_code: code, period, val };
}

function obsCalls() {
  // probe() 的 SELECT 1 也在调用记录里，只取 observations 主查询
  return client.calls.filter((c) => /macro_indicator/.test(c.sql));
}

describe("getMicroObservations", () => {
  it("SQL 只读且显式 ORDER BY（确定性铁律）", async () => {
    state.handler = () => [];
    await micro.getMicroObservations("2025-12-03", TODAY);
    const calls = obsCalls();
    expect(calls).toHaveLength(1);
    const sql = calls[0].sql;
    expect(/ORDER BY\s+indicator_code,\s*period/i.test(sql)).toBe(true);
    expect(/SELECT\s/i.test(sql)).toBe(true);
    expect(/INSERT|UPDATE|DELETE|CREATE/i.test(sql)).toBe(false);
    expect(calls[0].params).toEqual(["2025-12-03"]);
  });

  it("五类观测齐全，key 与字段白名单与契约一致（A-MI07-02）", async () => {
    state.handler = (sql) => {
      if (!/macro_indicator/.test(sql)) return [];
      const codes = micro.MICRO_SERIES_DEF.flatMap((s) => [s.mainCode, ...s.componentCodes]);
      return codes.flatMap((c) => [row(c, "2026-12-01", 1.5), row(c, "2026-12-02", 1.6)]);
    };
    const data = await micro.getMicroObservations("2025-12-03", TODAY);
    expect(data.available).toBe(true);
    expect(data.series.map((s) => s.key)).toEqual(["buffett", "fin_lev", "deal_lev", "erp", "crowd_conc"]);
    for (const s of data.series) {
      const def = micro.MICRO_SERIES_DEF.find((d) => d.key === s.key)!;
      for (const p of s.points) {
        expect(Object.keys(p).sort()).toEqual(["components", "date", "main"]);
        expect(Object.keys(p.components).sort()).toEqual([...def.componentCodes].sort());
      }
    }
    const crowd = data.series.find((s) => s.key === "crowd_conc")!;
    expect(Object.keys(crowd.points[0].components).sort()).toEqual(["ALL_AMOUNT", "TOPN_AMOUNT"]);
    expect(crowd.unit).toBe("%");
  });

  it("data_as_of 取落库最新期且非 now（A-MI07-03）", async () => {
    state.handler = () => [row("BUFFETT_RATIO", "2026-12-02", 69.5)];
    const data = await micro.getMicroObservations("2025-12-03", TODAY);
    const s = data.series.find((x) => x.key === "buffett")!;
    expect(s.data_as_of).toBe("2026-12-02");
    expect(s.data_as_of).not.toBe("2026-12-03"); // 绝不用请求日/now() 冒充
  });

  it("缺数日期数值位 null，不补零（A-MI07-04）", async () => {
    state.handler = () => [
      row("BUFFETT_RATIO", "2026-12-01", 69.0),
      row("BUFFETT_RATIO", "2026-12-02", 69.5),
      row("ALL_A_MKTCAP", "2026-12-01", 1010000),
      // ALL_A_MKTCAP 2026-12-02 缺（北交所分量缺）→ null 而非 0
      row("GDP_TTM", "2026-12-01", 1458982.5),
      row("GDP_TTM", "2026-12-02", 1458982.5),
    ];
    const data = await micro.getMicroObservations("2025-12-03", TODAY);
    const s = data.series.find((x) => x.key === "buffett")!;
    expect(s.points.map((p) => p.date)).toEqual(["2026-12-01", "2026-12-02"]);
    expect(s.points[0].main).toBe(69.0);
    expect(s.points[1].components["ALL_A_MKTCAP"]).toBeNull();
    expect(s.points[1].components["ALL_A_MKTCAP"]).not.toBe(0);
    // 主值 2026-12-02 也在 → 69.5
    expect(s.points[1].main).toBe(69.5);
  });

  it("缺数维度进入 degraded_dims，无缺数为空数组（A-MI07-04）", async () => {
    state.handler = () => [
      row("BUFFETT_RATIO", "2026-12-01", 69.0),
      row("ALL_A_MKTCAP", "2026-12-01", 1010000),
      row("GDP_TTM", "2026-12-01", 1458982.5),
    ];
    const data = await micro.getMicroObservations("2025-12-03", TODAY);
    const s = data.series.find((x) => x.key === "buffett")!;
    expect(s.degraded_dims).toEqual([]); // 三个码同日齐全 → 无降级

    state.handler = () => [
      row("BUFFETT_RATIO", "2026-12-01", 69.0),
      row("ALL_A_MKTCAP", "2026-12-01", 1010000),
      row("GDP_TTM", "2026-12-01", 1458982.5),
      row("GDP_TTM", "2026-12-02", 1458982.5),
    ];
    const data3 = await micro.getMicroObservations("2025-12-03", TODAY);
    const s3 = data3.series.find((x) => x.key === "buffett")!;
    expect(s3.degraded_dims.some((d) => /ALL_A_MKTCAP 缺数 1\/2 日/.test(d))).toBe(true);
    expect(s3.degraded_dims.some((d) => /BUFFETT_RATIO 缺数 1\/2 日/.test(d))).toBe(true);
  });

  it("缺序列 → available=false 空态而非裸空数组（N-MI07-01）", async () => {
    // fin_lev 两码全程无行
    state.handler = () => [row("BUFFETT_RATIO", "2026-12-02", 69.5)];
    const data = await micro.getMicroObservations("2025-12-03", TODAY);
    const s = data.series.find((x) => x.key === "fin_lev")!;
    expect(s.available).toBe(false);
    expect(s.points).toEqual([]);
    expect(s.data_as_of).toBeNull();
    expect(s.degraded_dims).toContain("全程缺数（库内无该类观测）");
  });

  it("DB 不可用 → available=false + reason（缺数据空态，绝不编造兜底值）", async () => {
    state.error = "connection refused";
    const data = await micro.getMicroObservations("2025-12-03", TODAY);
    expect(data.available).toBe(false);
    expect(data.reason).toBe("connection refused");
    expect(data.series).toEqual([]);
  });

  it("窗口缺省 = 请求日往前 1 个自然年（数据驱动，不硬编码 243）", async () => {
    state.handler = () => [];
    await micro.getMicroObservations(undefined, TODAY);
    const calls = obsCalls();
    expect(calls[0].params).toEqual(["2025-12-03"]);
    expect(/period >= \$1/.test(calls[0].sql)).toBe(true);
  });
});

describe("route.ts 响应壳", () => {
  it("data_as_of 字段存在于 series 契约（text_contains: data_as_of）", async () => {
    state.handler = () => [row("ERP_SPREAD", "2026-12-02", 4.63)];
    const data = await micro.getMicroObservations("2025-12-03", TODAY);
    const s = data.series.find((x) => x.key === "erp")!;
    expect("data_as_of" in s).toBe(true);
    expect("degraded_dims" in s).toBe(true);
    expect("points" in s).toBe(true);
    expect(s.data_as_of).toBe("2026-12-02");
  });
});
