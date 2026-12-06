/**
 * AD-12 页首观察区测试（Coder 交付 · 逻辑层 mock + 源码级结构断言，不依赖 next start / 生产构建）。
 *
 * 断言来源（非实现自证）：
 *  - 《微观数据页开发Spec-2026.12.03》§4.1 / §4.3 验收行（spec.yaml acceptance / negative）
 *  - 《数据策略总文档》§3.2.3 双轨表 + 展示约束 ①~⑥
 *  - 《管理端效果图》#micro 锚点（micro_section / micro_def / micro_js 三提取件）
 *  - Orchestrator 决议 2026-12-03：data_as_of = 主值序列最新期（主值全缺才回退分量最新期）
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const { state, client } = vi.hoisted(() => {
  const client = {
    calls: [] as { sql: string; params?: unknown[] }[],
    release: () => {},
    query: async () => ({ rows: [] as Row[] }),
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

let micro: typeof import("../src/services/micro");
let risk: typeof import("../src/services/microRisk");
let chart: typeof import("../src/lib/microChart");

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", "postgres://fake");
  micro = await import("../src/services/micro");
  risk = await import("../src/services/microRisk");
  chart = await import("../src/lib/microChart");
});

beforeEach(() => {
  state.handler = null;
  state.error = null;
  client.calls = [];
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

const ROOT = join(__dirname, "..");
const pageSrc = () => readFileSync(join(ROOT, "src/app/admin/micro/page.tsx"), "utf-8");
const cssSrc = () => readFileSync(join(ROOT, "src/app/globals.css"), "utf-8");
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

// ─────────────────────────────────────────────────────────────
// A. data_as_of 语义（Orchestrator 决议 2026-12-03）
// ─────────────────────────────────────────────────────────────
describe("data_as_of 语义（决议：主值序列最新期）", () => {
  it("主值止于 11-05、分量到 12-02 → data_as_of = 主值最新期 2026-11-05（deal_lev 场景）", async () => {
    // @spec A-MI07-03 决议修正（原实现取主值+分量最大期 = 12-02，属语义偏差）
    state.handler = () => [
      row("DEAL_LEV_RATIO", "2026-11-04", 9.8),
      row("DEAL_LEV_RATIO", "2026-11-05", 10.1), // 主值最新期
      row("FIN_BUY", "2026-11-05", 2000),
      row("FIN_BUY", "2026-12-02", 2100), // 分量更新
      row("TRADE_AMOUNT", "2026-11-05", 21000),
      row("TRADE_AMOUNT", "2026-12-02", 19000),
    ];
    const data = await micro.getMicroObservations(WIN, TODAY);
    const s = data.series.find((x) => x.key === "deal_lev")!;
    expect(s.data_as_of).toBe("2026-11-05");
    expect(s.data_as_of).not.toBe("2026-12-02");
    // 主值缺失位如实标注（分量更新不冒充主值时点）
    expect(s.degraded_dims.some((d) => /DEAL_LEV_RATIO 缺数/.test(d))).toBe(true);
  });

  it("主值完全缺失 → 回退分量最新期，且 degraded_dims 必带主值缺数标注", async () => {
    state.handler = () => [
      row("FIN_BALANCE", "2026-12-01", 18000),
      row("FIN_BALANCE", "2026-12-02", 18100),
      row("FLOAT_MKTCAP", "2026-12-02", 950000),
    ];
    const data = await micro.getMicroObservations(WIN, TODAY);
    const s = data.series.find((x) => x.key === "fin_lev")!;
    expect(s.data_as_of).toBe("2026-12-02"); // 回退分量最新期
    expect(s.degraded_dims.some((d) => /FIN_LEV_RATIO 缺数/.test(d))).toBe(true); // 必须带降级标注
    for (const p of s.points) expect(p.main).toBeNull(); // 数值位空，不补 0
  });

  it("全无数据 → data_as_of = null（禁止 now() 冒充）", async () => {
    state.handler = () => [];
    const data = await micro.getMicroObservations(WIN, TODAY);
    for (const s of data.series) expect(s.data_as_of).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────
// A-AD12-01~03：五卡、两列布局、窄屏单列
// ─────────────────────────────────────────────────────────────
describe("A-AD12-01~03 五卡布局", () => {
  it("A-AD12-01 观察区走势卡出现数 = 5（卡片元数据 5 项，含全市场拥挤度卡）", () => {
    // @spec A-AD12-01
    expect(risk.MICRO_CARDS_META).toHaveLength(5);
    expect(risk.MICRO_CARDS_META.map((c) => c.key)).toEqual([
      "buffett", "fin_lev", "deal_lev", "erp", "crowd_conc",
    ]);
    for (const c of risk.MICRO_CARDS_META) expect(c.series).toHaveLength(3); // 主值 + 2 分量
    const crowd = risk.MICRO_CARDS_META.find((c) => c.key === "crowd_conc")!;
    expect(crowd.series.slice(1).map((s) => s.compCode)).toEqual(["TOPN_AMOUNT", "ALL_AMOUNT"]);
    const s = pageSrc();
    expect(s).toContain("MICRO_CARDS_META.map((meta)"); // 5 张卡由同一 map 生成
    expect(s).toContain('id="microTrendCards"');
  });

  it("A-AD12-02 卡片按两列排布且每行 2 张（mt-grid2 两列网格，页 + CSS 双向对齐）", () => {
    // @spec A-AD12-02
    expect(pageSrc()).toContain("grid mt-grid2");
    expect(cssSrc()).toContain(".mt-grid2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }");
  });

  it("A-AD12-03 窄屏（≤900px，max-width 降级）回退单列且卡片不重叠", () => {
    // @spec A-AD12-03
    const b900 = cssSrc().slice(cssSrc().indexOf("@media (max-width: 900px)"));
    expect(b900).toContain(".mt-grid2 { grid-template-columns: 1fr; }");
    expect(cssSrc()).not.toMatch(/@media\s*\(min-width/); // 禁止 min-width 顶替（语义相反）
  });
});

// ─────────────────────────────────────────────────────────────
// A-AD12-04~05：243±2 点、每交易日一个点（供给 mock 驱动）
// ─────────────────────────────────────────────────────────────
describe("A-AD12-04/05 近 1 年日频点数", () => {
  it("243 个交易日 mock → 五类各 243 点（含拥挤度），日期唯一升序（容差 ±2：241~245 逐一验证）", async () => {
    // @spec A-AD12-04
    for (const n of [241, 242, 243, 244, 245]) {
      const days = tradingDays(n, "2026-12-02");
      state.handler = () =>
        micro.MICRO_SERIES_DEF
          .flatMap((s) => [s.mainCode, ...s.componentCodes])
          .flatMap((c) => days.map((d) => row(c, d, 1.0)));
      const data = await micro.getMicroObservations(WIN, TODAY);
      expect(data.series).toHaveLength(5);
      expect(data.series.map((s) => s.key)).toEqual([
        "buffett", "fin_lev", "deal_lev", "erp", "crowd_conc",
      ]);
      for (const s of data.series) {
        expect(s.points).toHaveLength(n);
        const dates = s.points.map((p) => p.date);
        expect(new Set(dates).size).toBe(n); // 每交易日恰一个点
        expect(dates).toEqual([...dates].sort());
      }
      expect(data.series.find((s) => s.key === "crowd_conc")!.points).toHaveLength(n);
    }
  });

  it("A-AD12-05 走势卡每交易日一个点：折线坐标数 = 点数（243 点 → M + 242 个 L）", () => {
    // @spec A-AD12-05
    const vals = Array.from({ length: 243 }, (_, i) => 1 + Math.sin(i / 10));
    const p = chart.seriesPaths(vals);
    const cmds = p.d.match(/[ML]/g) ?? [];
    expect(cmds[0]).toBe("M");
    expect(cmds.filter((c) => c === "L")).toHaveLength(242);
  });

  it("x 轴 4 刻度取索引 0/81/162/242 处 YYYY-MM", () => {
    const days = tradingDays(243, "2026-12-02");
    const ticks = chart.axisTicks(days);
    expect(ticks).toHaveLength(4);
    expect(ticks[0]).toBe(days[0].slice(0, 7));
    expect(ticks[1]).toBe(days[81].slice(0, 7));
    expect(ticks[2]).toBe(days[162].slice(0, 7));
    expect(ticks[3]).toBe(days[242].slice(0, 7));
    expect(ticks.every((t) => /^\d{4}-\d{2}$/.test(t))).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────
// A-AD12-06~07：hover 竖线 + 浮层（逻辑函数级）
// ─────────────────────────────────────────────────────────────
describe("A-AD12-06/07 hover 当日竖线与浮层", () => {
  it("hoverIndex：比例 → 当日索引，边界 clamp（0 / 1 / 中点 / 出界）", () => {
    // @spec A-AD12-06
    expect(chart.hoverIndex(0, 243)).toBe(0);
    expect(chart.hoverIndex(1, 243)).toBe(242);
    expect(chart.hoverIndex(0.5, 243)).toBe(121);
    expect(chart.hoverIndex(-1, 243)).toBe(0); // clamp
    expect(chart.hoverIndex(2, 243)).toBe(242); // clamp
  });

  it("竖线 left 百分比与效果一致：i=0 → 1%，i=242 → 99%", () => {
    expect(chart.cursorLeftPct(0, 243)).toBeCloseTo(1, 5);
    expect(chart.cursorLeftPct(242, 243)).toBeCloseTo(99, 5);
  });

  it("浮层翻转防溢出：右侧溢出翻到左侧，再 clamp ≥ 0", () => {
    // @spec A-AD12-06
    const W = 600, tw = 180;
    expect(chart.tipLeft(100, tw, W)).toBe(114); // 100+14
    expect(chart.tipLeft(500, tw, W)).toBe(500 - tw - 14); // 翻转
    expect(chart.tipLeft(10, tw, 200)).toBe(0); // 窄容器翻转后仍溢出 → clamp
  });

  it("A-AD12-07 浮层列出日期 + 主值与分量当日真实值；缺数显示 — 不补 0", () => {
    // @spec A-AD12-07
    const meta = risk.MICRO_CARDS_META.find((c) => c.key === "deal_lev")!;
    const rows = risk.tipRows(meta, {
      date: "2026-12-01",
      main: 10.35,
      components: { FIN_BUY: 2100.5, TRADE_AMOUNT: null },
    } as never);
    expect(rows.map((r) => r.text)).toEqual(["10.35%", "2101亿元", "—"]); // FIN_BUY dec=0
    expect(rows.map((r) => r.name)).toEqual(["成交杠杆率", "融资买入额", "成交金额"]);
  });
});

// ─────────────────────────────────────────────────────────────
// A-AD12-08~10：口径文案（效果 micro_def 1:1）
// ─────────────────────────────────────────────────────────────
describe("A-AD12-08~10 卡片口径文案", () => {
  const meta = (k: string) => risk.MICRO_CARDS_META.find((c) => c.key === k)!;

  it("A-AD12-08 巴菲特：分子含沪北深三所全部 A 股市值", () => {
    // @spec A-AD12-08
    const f = meta("buffett").formula;
    expect(f).toContain("沪+深+京");
    expect(f).toContain("全 A 市值");
  });

  it("A-AD12-09 巴菲特：分母取滚动 12 个月名义 GDP（TTM）", () => {
    // @spec A-AD12-09
    expect(meta("buffett").formula).toContain("滚动 12 个月名义 GDP（TTM）");
  });

  it("A-AD12-10 成交杠杆率：分母取成交金额", () => {
    // @spec A-AD12-10
    expect(meta("deal_lev").formula).toContain("成交金额");
    expect(meta("deal_lev").series[2].name).toBe("成交金额");
  });
});

// ─────────────────────────────────────────────────────────────
// A-AD12-11~12 + A-RISK-01：双轨风险标尺（纯函数参数化 + 反例）
// ─────────────────────────────────────────────────────────────
describe("双轨风险标尺（A-AD12-11/12 · A-RISK-01）", () => {
  it("A-RISK-01 §3.2.3 双轨表当前值 → 结论档与 risk_tier.level 逐字相等（中/极高/极高/低/高）", () => {
    // @spec A-RISK-01（§3.2.3 双轨表：巴菲特 69.56/融资 2.45/成交 10.35/股债 4.63/拥挤度 57.4）
    const cases: [string, number, string][] = [
      ["buffett", 69.56, "中"],
      ["fin_lev", 2.45, "极高"],
      ["deal_lev", 10.35, "极高"],
      ["erp", 4.63, "低"],
      ["crowd_conc", 57.4, "高"],
    ];
    for (const [key, v, level] of cases) {
      const t = risk.riskTierOf(key as never, v);
      expect(t.level, `${key} 结论档`).toBe(level);
      expect(t.ranges.join("|")).toBe(risk.riskRanges(risk.MICRO_RISK_DEF[key as never]).join("|"));
    }
  });

  it("经验档按 §3.2.3 经验阈值 5 档映射（参数化边界：切点属更高档）", () => {
    // buffett：<50 极低 / 50–60 低 / 60–90 中 / 90–110 高 / ≥110 极高
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.buffett, 49.99)).toBe(0);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.buffett, 50)).toBe(1);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.buffett, 69.56)).toBe(2);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.buffett, 90)).toBe(3);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.buffett, 110)).toBe(4);
    // fin_lev：<1.5 / 1.5–2.5 / 2.5–3.5 / 3.5–4.5 / ≥4.5
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.fin_lev, 1.49)).toBe(0);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.fin_lev, 2.45)).toBe(1);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.fin_lev, 3.0)).toBe(2);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.fin_lev, 4.5)).toBe(4);
    // deal_lev：<5 / 5–8 / 8–12 / 12–16 / ≥16
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.deal_lev, 4.99)).toBe(0);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.deal_lev, 10.35)).toBe(2);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.deal_lev, 16)).toBe(4);
    // erp（反向）：≥5 极低 / 4–5 低 / 3–4 中 / 2–3 高 / <2 极高
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.erp, 5.05)).toBe(0);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.erp, 4.63)).toBe(1);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.erp, 3.5)).toBe(2);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.erp, 2)).toBe(3);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.erp, 1.99)).toBe(4);
    // crowd_conc 近 1 年分位切点 P20/P40/P60/P80（切点属更高档）
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.crowd_conc, 50.56)).toBe(0);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.crowd_conc, 50.57)).toBe(1);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.crowd_conc, 56.32)).toBe(3);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.crowd_conc, 60.18)).toBe(4);
  });

  it("反例：结论档取更保守者（经验档高于分位档 → 经验档；分位档更高 → 分位档）", () => {
    // 经验极低 + 分位极高 → 极高（fin_lev 低值场景）
    const t = risk.riskTierOf("fin_lev", 1.2); // 经验极低(0)，分位默认极高(4)
    expect(t.expTier).toBe("极低");
    expect(t.level).toBe("极高"); // 取保守
    // 经验高档压过分位默认低档（buffett 高值场景）
    const t2 = risk.riskTierOf("buffett", 120); // 经验极高(4)，分位默认中(2)
    expect(t2.expTier).toBe("极高");
    expect(t2.level).toBe("极高");
  });

  it("A-AD12-11 每卡 5 段色条且恰 1 段高亮（= 结论档位）", () => {
    // @spec A-AD12-11
    for (const key of ["buffett", "fin_lev", "deal_lev", "erp", "crowd_conc"] as const) {
      const t = risk.riskTierOf(key, 69.56);
      const segs = risk.riskSegments(t);
      expect(segs).toHaveLength(5);
      expect(segs.filter((s) => s.on)).toHaveLength(1);
      expect(segs.findIndex((s) => s.on)).toBe(t.risk - 1);
    }
    // 页面渲染 5 个 <i> 段
    expect(pageSrc()).toContain("riskSegments(tier)");
    expect(cssSrc()).toContain(".mt-risk-bar i {");
  });

  it("A-AD12-12 标尺 title 提示含经验档、分位档、结论与 5 档区间", () => {
    // @spec A-AD12-12
    const t = risk.riskTierOf("fin_lev", 2.45);
    expect(t.tip).toContain("经验档=低");
    expect(t.tip).toContain("分位档=极高");
    expect(t.tip).toContain("结论=极高");
    expect(t.tip).toContain("10年5档：");
    expect(t.tip).toContain("< 1.96%");
    expect(t.tip).toContain("≥ 2.37%");
  });

  it("脚注 note：5 档边界 + 当前档由真实值推导（非硬编码）+ 口径说明", () => {
    const t = risk.riskTierOf("buffett", 71.23);
    const note = risk.riskNote("buffett", 71.23, t);
    expect(note).toContain("近10年5档");
    expect(note).toContain("当前71.23%处"); // 当前值来自真实数据入参
    expect(note).toContain("双轨取保守");
    expect(note).toContain("口径=");
    expect(note).toContain("全A市值(沪深北)÷滚动12月GDP(TTM)");
    // 反例：换值 → note 随之变化（非固定文案）
    const t2 = risk.riskTierOf("buffett", 80.1);
    expect(risk.riskNote("buffett", 80.1, t2)).toContain("当前80.10%处");
  });

  it("股债性价比反向映射：档位随值降低而升高（10 年 5 档区间反向）", () => {
    const ranges = risk.riskRanges(risk.MICRO_RISK_DEF.erp);
    expect(ranges[0]).toBe("≥ 5.05pct");
    expect(ranges[4]).toBe("< 2.90pct");
    expect(risk.riskTierOf("erp", 5.5).level).toBe("低"); // 经验极低(0)+分位低(1)
    expect(risk.riskTierOf("erp", 1.5).level).toBe("极高"); // 经验极高(4)
  });
});

// ─────────────────────────────────────────────────────────────
// A-AD12-13：四态（源级结构断言）
// ─────────────────────────────────────────────────────────────
describe("A-AD12-13 四态结构（源级）", () => {
  // @spec A-AD12-13（空 / 加载 / 错误 / 无权限 各 1 条）
  it("加载态：spin + 「加载中…正在读取近 1 年日频序列」", () => {
    const s = pageSrc();
    expect(s).toContain("加载中…");
    expect(s).toContain("正在读取近 1 年日频序列");
    expect(s).toContain('data-o="spin"');
  });

  it("空态：「暂无数据 / 该指标尚未接入，保留卡片位」", () => {
    const s = pageSrc();
    expect(s).toContain("暂无数据");
    expect(s).toContain("该指标尚未接入，保留卡片位");
  });

  it("错误态：「数据加载失败 / 请检查取数任务后重试」+ 重试按钮", () => {
    const s = pageSrc();
    expect(s).toContain("数据加载失败");
    expect(s).toContain("请检查取数任务后重试");
    expect(s).toContain(">重试</button>");
  });

  it("无权限态：页面级「无权限」分支", () => {
    const s = pageSrc();
    expect(s).toContain("setDenied(true)"); // code===403
    expect(s).toContain("无权限");
  });

  it("缺数空态保留卡片位且数值位为空（N-AD12-01：5 卡恒渲染，值区在 ok 态内）", () => {
    // @spec N-AD12-01
    const s = pageSrc();
    expect(s).toContain('cardState = "empty"'); // !available → 空态
    expect(s).toContain("MICRO_CARDS_META.map((meta)"); // 卡片位恒保留（5 张恒渲染）
    // 数值区（mt-now 等）整体位于 state === "ok" 条件内：空态卡不渲染数值
    const iOk = s.indexOf('state === "ok" && lastMain != null && tier &&');
    const iMtNow = s.indexOf('className="mt-now"');
    const iMap = s.indexOf("MICRO_CARDS_META.map((meta)");
    expect(iOk).toBeGreaterThan(0);
    expect(iMtNow).toBeGreaterThan(iOk);
    expect(iOk).toBeLessThan(iMap); // 值区守卫在页面 map 之前的卡片组件内
  });
});

// ─────────────────────────────────────────────────────────────
// N-AD12-02 / N-AD12-03 / N-RISK-01：防造假 · 宏观隔离 · 只读
// ─────────────────────────────────────────────────────────────
describe("负向断言（N-AD12-02/03 · N-RISK-01）", () => {
  it("N-AD12-02 缺数填 0 或外推出现数 = 0：fmtVal(null)=—，折线 null 断开不造点", () => {
    // @spec N-AD12-02
    expect(chart.fmtVal(null, 2, "%")).toBe("—");
    expect(chart.fmtVal(null, 2, "%")).not.toBe("0%");
    // 中段缺数 → 坐标数 = 非空值数（不补点、不跨段直连）
    const vals = [1, 2, null, null, 5, 6];
    const p = chart.seriesPaths(vals);
    const coords = p.d.match(/[ML][\d. ]+/g) ?? [];
    expect(coords.length).toBe(4); // 仅 4 个真实值
    // 断开成两段：第 2 段以 M 开头
    const secondSeg = p.d.indexOf("M", 1);
    expect(secondSeg).toBeGreaterThan(0);
    // tipRows 缺数 → —
    const meta = risk.MICRO_CARDS_META[0];
    const rows = risk.tipRows(meta, { main: null, components: { ALL_A_MKTCAP: null, GDP_TTM: 1 } } as never);
    expect(rows[0].text).toBe("—");
    expect(rows[1].text).toBe("—");
    expect(rows[2].text).not.toBe("0");
  });

  it("N-AD12-03 宏观隔离：页面与新增模块源码中 equity_weight / asset_alloc / weight 出现数 = 0", () => {
    // @spec N-AD12-03
    const files = [
      "src/app/admin/micro/page.tsx",
      "src/services/microRisk.ts",
      "src/lib/microChart.ts",
    ];
    for (const f of files) {
      const s = stripComments(readFileSync(join(ROOT, f), "utf-8"));
      for (const tok of ["equity_weight", "asset_alloc", "weight"]) {
        expect(s.includes(tok), `${f} 出现禁用字段 ${tok}`).toBe(false);
      }
    }
    // 渲染级：note / tip / tier 全部输出串不含禁用词
    const t = risk.riskTierOf("buffett", 69.56);
    const rendered = JSON.stringify([
      risk.riskNote("buffett", 69.56, t),
      t.tip,
      risk.tipRows(risk.MICRO_CARDS_META[0], { main: 1, components: { ALL_A_MKTCAP: 1, GDP_TTM: 1 } }),
    ]);
    for (const tok of ["equity_weight", "asset_alloc", "weight"]) {
      expect(rendered.includes(tok)).toBe(false);
    }
  });

  it("N-RISK-01 标尺与脚注不含配置入口节点（无按钮 / 链接，只读标注在位）", () => {
    // @spec N-RISK-01
    const s = pageSrc();
    const riskBlock = s.slice(s.indexOf('className="mt-risk"'), s.indexOf('className="mt-note"'));
    expect(riskBlock).not.toContain("<button");
    expect(riskBlock).not.toContain("<a ");
    expect(riskBlock).not.toContain("href=");
    expect(s).toContain("本页不含配置入口"); // 页末铁律显式声明
    expect(s).not.toContain("riskCfgTbl"); // 配置表节点不得出现在页面侧
  });
});

// ─────────────────────────────────────────────────────────────
// nav 注册与零写回旁证
// ─────────────────────────────────────────────────────────────
describe("nav 注册（admin/micro 可达）", () => {
  it("nav.ts 已注册 micro；Shell 导航 inScope 且链接到 /admin/micro", () => {
    const nav = readFileSync(join(ROOT, "src/lib/nav.ts"), "utf-8");
    expect(nav).toContain("micro: \"微观数据\"");
    const shell = readFileSync(join(ROOT, "src/components/Shell.tsx"), "utf-8");
    expect(shell).toMatch(/key: "micro"[^}]*inScope: true/);
    expect(shell).toContain("/admin/${it.key}");
  });

  it("页面只读：无 POST/PUT/DELETE 触采、无 now() 冒充数据时点", () => {
    const s = stripComments(pageSrc());
    expect(s).not.toContain("apiPost");
    expect(s).not.toContain("apiPut");
    expect(s).not.toContain("apiDelete");
    expect(s).not.toMatch(/new Date\(\)/);
  });
});
