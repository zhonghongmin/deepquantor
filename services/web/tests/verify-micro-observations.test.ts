/**
 * MI-07 Verifier 独立验证（非 Coder 测试 micro-observations.test.ts 的复用/修改）。
 *
 * 断言独立推导自 spec.yaml 命题 + Spec MD §3 数据契约 + 《数据策略总文档》§3.2.3。
 * 与 Coder 测试的差异角度：243 交易日轴生成、JSON 串级隔离 grep（N-AD12-03）、
 * 源码文件级隔离 grep、degraded 计数逐码复算、分量缺数构造场景。
 *
 * 注：A-MI07-02~04 / N-MI07-01 在 spec.yaml 中无决议来源（weak），不进本期验收，
 * 作为补充口径验证；N-AD12-03（D-25）为本期 eligible 命题。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const { state, client } = vi.hoisted(() => {
  const client = {
    query: async () => ({ rows: [] as Row[] }),
    release: () => {},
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
      if (state.error) throw new Error(state.error);
      return { rows: state.handler ? state.handler(sql, params) : [], rowCount: 0 };
    }
    async connect() {
      return client;
    }
  },
}));

let micro: typeof import("../src/services/micro");

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", "postgres://fake");
  micro = await import("../src/services/micro");
});

const TODAY = new Date("2026-12-03T10:00:00+08:00");
const WIN = "2025-12-03";

function row(code: string, period: string, val: number | null): Row {
  return { indicator_code: code, period, val };
}

/** 生成 n 个连续工作日（跳过周末，非交易日历近似，仅用于轴逻辑验证）。 */
function tradingDays(n: number, end: string): string[] {
  const out: string[] = [];
  const d = new Date(end + "T00:00:00Z");
  while (out.length < n) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return out.reverse();
}

const BANNED = ["equity_weight", "asset_alloc", "weight"];

describe("verify: MI-07 独立验证", () => {
  it("243 交易日轴原样返回（A-MI07-01）", async () => {
    // @spec A-MI07-01
    const days = tradingDays(243, "2026-12-02");
    state.handler = () =>
      micro.MICRO_SERIES_DEF
        .flatMap((s) => [s.mainCode, ...s.componentCodes])
        .flatMap((c) => days.map((d) => row(c, d, 1.0)));
    const data = await micro.getMicroObservations(WIN, TODAY);
    expect(data.available).toBe(true);
    expect(data.series).toHaveLength(4);
    for (const s of data.series) {
      expect(s.points).toHaveLength(243);
      const dates = s.points.map((p) => p.date);
      expect(dates).toEqual([...dates].sort());
      expect(new Set(dates).size).toBe(243);
    }
  });

  it("四类 key/主值/分量白名单与 §3.2.3 契约一致，无多余字段（A-MI07-02）", async () => {
    // @spec A-MI07-02（弱断言，补充口径）
    // 独立硬编码契约（不 import 实现常量参与断言，防实现漂移）
    const contract: Record<string, { main: string; comps: string[]; unit: string }> = {
      buffett: { main: "BUFFETT_RATIO", comps: ["ALL_A_MKTCAP", "GDP_TTM"], unit: "%" },
      fin_lev: { main: "FIN_LEV_RATIO", comps: ["FIN_BALANCE", "FLOAT_MKTCAP"], unit: "%" },
      deal_lev: { main: "DEAL_LEV_RATIO", comps: ["FIN_BUY", "TRADE_AMOUNT"], unit: "%" },
      erp: { main: "ERP_SPREAD", comps: ["EARN_YIELD", "BOND10Y_YIELD"], unit: "pct" },
    };
    state.handler = () =>
      Object.values(contract)
        .flatMap((c) => [c.main, ...c.comps])
        .flatMap((c) => [row(c, "2026-12-01", 1.5), row(c, "2026-12-02", 1.6)]);
    const data = await micro.getMicroObservations(WIN, TODAY);
    expect(data.series.map((s) => s.key)).toEqual(Object.keys(contract));
    for (const s of data.series) {
      const c = contract[s.key];
      expect(s.unit).toBe(c.unit);
      expect(Object.keys(s).sort()).toEqual(
        ["available", "data_as_of", "degraded_dims", "key", "name", "points", "unit"].sort(),
      );
      for (const p of s.points) {
        expect(Object.keys(p).sort()).toEqual(["components", "date", "main"].sort());
        expect(Object.keys(p.components).sort()).toEqual([...c.comps].sort());
      }
    }
  });

  it("data_as_of 取落库最新期，绝不等于 now（A-MI07-03）", async () => {
    // @spec A-MI07-03（弱断言，补充口径）
    state.handler = () => [
      row("BUFFETT_RATIO", "2026-12-02", 69.9),
      row("ALL_A_MKTCAP", "2026-12-02", 1020349.2),
      row("GDP_TTM", "2026-12-02", 1458982.5),
    ];
    const data = await micro.getMicroObservations(WIN, TODAY);
    const s = data.series.find((x) => x.key === "buffett")!;
    expect(s.data_as_of).toBe("2026-12-02");
    expect(s.data_as_of).not.toBe("2026-12-03"); // 请求日 = now()
    // 全程无数据 → data_as_of=null，不得冒充时点
    const fin = data.series.find((x) => x.key === "fin_lev")!;
    expect(fin.data_as_of).toBeNull();
  });

  it("分量中途缺数 → degraded_dims 逐码计数可复算，缺数位 null 非零（A-MI07-04）", async () => {
    // @spec A-MI07-04（弱断言，补充口径）
    state.handler = () => [
      row("DEAL_LEV_RATIO", "2026-12-01", 9.7),
      row("DEAL_LEV_RATIO", "2026-12-02", 10.4),
      row("FIN_BUY", "2026-12-01", 2000),
      // FIN_BUY 2026-12-02 缺（深市两融末端缺数场景）→ main 仍 10.4，分量 null
      row("TRADE_AMOUNT", "2026-12-01", 21000),
      row("TRADE_AMOUNT", "2026-12-02", 19000),
    ];
    const data = await micro.getMicroObservations(WIN, TODAY);
    const s = data.series.find((x) => x.key === "deal_lev")!;
    expect(s.points).toHaveLength(2);
    expect(s.points[1].components["FIN_BUY"]).toBeNull();
    expect(s.points[1].components["FIN_BUY"]).not.toBe(0); // 不补零
    expect(s.points[1].main).toBe(10.4); // 主值不受分量缺数污染
    expect(s.degraded_dims).toContain("FIN_BUY 缺数 1/2 日");
    // 逐码计数复算：声明缺数 N 与点轴实际 null 数一致
    const def = micro.MICRO_SERIES_DEF.find((d) => d.key === s.key)!;
    for (const d of s.degraded_dims) {
      const m = /(\S+) 缺数 (\d+)\/(\d+) 日/.exec(d)!;
      const code = m[1];
      expect(def.componentCodes).toContain(code);
      const actual = s.points.filter(
        (p) =>
          (code === def.mainCode && p.main === null) ||
          (code !== def.mainCode && p.components[code] === null),
      ).length;
      expect(Number(m[2])).toBe(actual);
    }
  });

  it("缺序列 → 空态对象保留（非裸空数组），空态带说明（N-MI07-01）", async () => {
    // @spec N-MI07-01（弱断言，补充口径）
    // 构造：仅 buffett 有数据，其余三类序列在库内不存在
    state.handler = () => [
      row("BUFFETT_RATIO", "2026-12-02", 69.9),
      row("ALL_A_MKTCAP", "2026-12-02", 1020349.2),
      row("GDP_TTM", "2026-12-02", 1458982.5),
    ];
    const data = await micro.getMicroObservations(WIN, TODAY);
    expect(data.available).toBe(true); // 供给层本身可用
    expect(data.series).toHaveLength(4); // 四个空态/实态对象，而非裸 []
    const buff = data.series.find((x) => x.key === "buffett")!;
    expect(buff.available).toBe(true);
    expect(buff.data_as_of).toBe("2026-12-02"); // 数据时点来自真实数据
    for (const key of ["fin_lev", "deal_lev", "erp"]) {
      const s = data.series.find((x) => x.key === key)!;
      expect(s.available).toBe(false);
      expect(s.points).toEqual([]);
      expect(s.data_as_of).toBeNull();
      expect(s.degraded_dims.length).toBeGreaterThan(0); // 空态说明而非静默
    }
  });

  it("隔离铁律：响应 JSON 与 micro.ts/route.ts 源码不含宏观仓位字段（N-AD12-03）", async () => {
    // @spec N-AD12-03（D-25 · 本期 eligible）
    state.handler = () =>
      micro.MICRO_SERIES_DEF
        .flatMap((s) => [s.mainCode, ...s.componentCodes])
        .map((c) => row(c, "2026-12-02", 1.0));
    const data = await micro.getMicroObservations(WIN, TODAY);
    const raw = JSON.stringify(data);
    for (const tok of BANNED) {
      expect(raw).not.toContain(tok);
    }
    const srcRoot = join(__dirname, "..", "src");
    for (const f of [join(srcRoot, "services", "micro.ts"), join(srcRoot, "app", "api", "micro", "observations", "route.ts")]) {
      const text = readFileSync(f, "utf-8");
      for (const tok of BANNED) {
        expect(text).not.toContain(tok);
      }
    }
  });

  it("点值与输入行逐值一致（A-MI07-05 逻辑层）", async () => {
    // @spec A-MI07-05（弱断言，补充口径；库内逐项比对在 verify_micro_supply.py 实库双路完成）
    state.handler = () => [
      row("ERP_SPREAD", "2026-09-30", 4.221),
      row("EARN_YIELD", "2026-09-30", 5.9032),
      row("BOND10Y_YIELD", "2026-09-30", 1.6822),
    ];
    const data = await micro.getMicroObservations(WIN, TODAY);
    const p = data.series.find((x) => x.key === "erp")!.points[0];
    expect(p.date).toBe("2026-09-30");
    expect(p.main).toBe(4.221);
    expect(p.components["EARN_YIELD"]).toBe(5.9032);
    expect(p.components["BOND10Y_YIELD"]).toBe(1.6822);
  });
});
