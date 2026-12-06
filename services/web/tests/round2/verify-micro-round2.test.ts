/**
 * 微观数据页 Round2 · 独立集成套件（verifier-micro）。
 *
 * 把「五卡供给 → 页首风险标尺 → 5 维综合风控仪表」串成单一自包含 fixture；
 * 固定 data_as_of=2026-12-02，243 交易日轴，零 HTTP / 零 PG / 零 now()。
 * 本文件仅绑定 5 条命题，其余命题由另两个 verify 文件各绑定一次，无重复标记。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MICRO_CARDS_META,
  riskSegments,
  riskTierOf,
} from "../../src/services/microRisk";
import {
  RISK_AGG_DEFAULT,
  RISK_DEFAULT,
  riskAggOf,
  riskFinalOf,
} from "../../src/services/microRiskConfig";

const DATA_AS_OF = "2026-12-02";
const WINDOW_START = "2025-12-03";
const KEYS = ["buffett", "fin_lev", "deal_lev", "erp", "crowd_conc"] as const;
const COMPONENTS: Record<string, [string, string]> = {
  buffett: ["ALL_A_MKTCAP", "GDP_TTM"],
  fin_lev: ["FIN_BALANCE", "FLOAT_MKTCAP"],
  deal_lev: ["FIN_BUY", "TRADE_AMOUNT"],
  erp: ["EARN_YIELD", "BOND10Y_YIELD"],
  crowd_conc: ["TOPN_AMOUNT", "ALL_AMOUNT"],
};
const LAST = [69.94, 2.45, 8.79, 4.63, 57.4] as const;
const NAMES = [
  "巴菲特指标（TTM）", "融资杠杆率", "成交杠杆率", "股债性价比", "全市场拥挤度（成交集中度）",
] as const;
const UNITS = ["%", "%", "%", "pct", "%"] as const;
const EXPECTED_LEVELS = ["中", "极高", "极高", "低", "高"] as const;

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
const OBS = {
  available: true,
  reason: null as string | null,
  window_start: WINDOW_START,
  top_n: 5,
  data_as_of: DATA_AS_OF,
  series: KEYS.map((key, i) => ({
    key,
    name: NAMES[i],
    unit: UNITS[i],
    available: true,
    data_as_of: DATA_AS_OF,
    degraded_dims: [] as string[],
    points: DAYS.map((date, d) => ({
      date,
      main: d === DAYS.length - 1 ? LAST[i] : 50 + i * 2 + (d % 11) / 100,
      components: {
        [COMPONENTS[key][0]]: 1000 + i * 10 + (d % 13),
        [COMPONENTS[key][1]]: 2000 + i * 10 + (d % 7),
      },
    })),
  })),
};

const page = () => readFileSync(join(__dirname, "..", "..", "src", "app", "admin", "micro", "page.tsx"), "utf-8");

describe("五卡观察区集成", () => {
  it("供给五序列与页面五张走势卡一一对应，第五张为全市场拥挤度", () => {
    // @spec A-AD12-01
    expect(OBS.series).toHaveLength(5);
    expect(OBS.series.map((s) => s.key)).toEqual([...KEYS]);
    expect(MICRO_CARDS_META).toHaveLength(5);
    expect(MICRO_CARDS_META.map((c) => c.key)).toEqual([...KEYS]);
    expect(MICRO_CARDS_META[4].key).toBe("crowd_conc");
    expect(MICRO_CARDS_META[4].title).toContain("全市场拥挤度");
    for (const s of OBS.series) {
      expect(s.data_as_of).toBe(DATA_AS_OF);
      expect(s.points).toHaveLength(243);
    }
    const s = page();
    expect(s.split("MICRO_CARDS_META.map").length - 1).toBe(1);
    expect(s).toContain("5 张走势卡片（含全市场拥挤度）");
    expect(s).toContain('<div className="grid mt-grid2 gap-4" id="microTrendCards">');
  });

  it("拥挤度卡标尺 5 段、高亮档逐字为「高」", () => {
    // @spec A-AD12-15
    const last = OBS.series[4].points[OBS.series[4].points.length - 1].main;
    expect(last).toBe(57.4);
    const tier = riskTierOf("crowd_conc", last);
    expect(tier.level).toBe("高");
    expect(tier.expTier).toBe("高");
    expect(tier.pctTier).toBe("高");
    expect(tier.risk).toBe(4);
    const segs = riskSegments(tier);
    expect(segs).toHaveLength(5);
    expect(segs.filter((x) => x.on)).toHaveLength(1);
    expect(segs.findIndex((x) => x.on)).toBe(3);
    expect(segs[3].color).toBe(tier.color);
    expect(RISK_DEFAULT[4].key).toBe("crowd_conc");
    expect(RISK_DEFAULT[4].cuts).toEqual([50.57, 52.86, 56.32, 60.18]);
    const s = page();
    expect(s).toContain('className="mt-risk-v" style={{ color: tier.color }}>{tier.level}</span>');
    expect(s).toContain('riskSegments(tier).map((seg, i) =>');
  });
});

describe("五维综合风控仪表集成", () => {
  it("仪表展示 5 项维度结论档与触发状态", () => {
    // @spec A-AD12-17
    const levels = RISK_DEFAULT.map((c) => riskFinalOf(c));
    expect(levels).toEqual([...EXPECTED_LEVELS]);
    expect(RISK_DEFAULT).toHaveLength(5);
    const need = RISK_AGG_DEFAULT.trigger;
    expect(need).toBe("高");
    const triggered = levels.filter((lv, i) => RISK_DEFAULT[i].on !== false && ["高", "极高"].includes(lv));
    expect(triggered).toHaveLength(3);
    const s = page();
    for (const name of ["巴菲特指标", "融资杠杆率", "成交杠杆率", "股债性价比", "全市场拥挤度"]) {
      expect(s).toContain(name);
    }
    expect(s).toContain('id="rdDims"');
    expect(s).toContain('className={`rd-dim${d.triggered && !agg.off ? " on" : ""}`}');
    expect(s).toContain("● 触发过滤");
    expect(s).toContain("○ 未触发");
    expect(s).toContain("结论档=${d.level}");
    expect(s).toContain('className="rd-label">综合风控过滤 · {RISK_KEYS.length} 项维度');
  });

  it("叠加参数可配：触发计数与系数按注入配置精确计算", () => {
    // @spec A-RISK-04
    const cfg = RISK_DEFAULT.map((c) => ({ ...c }));
    const custom = { base: 2, step: 0.35, trigger: "极高" as const, on: true };
    const agg = riskAggOf(cfg, [...EXPECTED_LEVELS], custom);
    expect(agg).toEqual({
      coef: 2.7,
      triggered: 2,
      text: "当前触发 2 项（极高及以上）：2.00 + 2×0.35 = 2.70。5 项均为风控过滤维度，仅提示风险、不出仓位信号。",
      off: false,
    });
    cfg[1].on = false;
    expect(riskAggOf(cfg, [...EXPECTED_LEVELS], custom)).toMatchObject({ coef: 2.35, triggered: 1 });
    const byKey = riskAggOf(RISK_DEFAULT, {
      buffett: "低", fin_lev: "极高", deal_lev: "高", erp: "低", crowd_conc: "中",
    }, custom);
    expect(byKey).toMatchObject({ coef: 2.35, triggered: 1 });
    const byIndex = riskAggOf(RISK_DEFAULT, [2, 5, 4, 1, 3], custom);
    expect(byIndex).toMatchObject({ coef: 2.35, triggered: 1 });
    expect(riskAggOf(RISK_DEFAULT, [...EXPECTED_LEVELS], { ...custom, trigger: "低" }))
      .toMatchObject({ coef: 3.75, triggered: 5 });
  });

  it("叠加停用：系数节点 0 个，文案逐字「未启用」", () => {
    // @spec A-RISK-05
    const agg = riskAggOf(RISK_DEFAULT, RISK_DEFAULT.map((c) => riskFinalOf(c)), {
      ...RISK_AGG_DEFAULT,
      on: false,
    });
    expect(agg).toEqual({ coef: 1, triggered: 0, text: "未启用", off: true });
    expect(agg.text).toBe("未启用");
    const s = page();
    const at = s.indexOf("{agg.off ? (");
    expect(at).toBeGreaterThanOrEqual(0);
    const offBranch = s.slice(at, s.indexOf(") : (", at));
    expect(offBranch).toContain('id="rdOff"');
    expect(offBranch).toContain("{agg.text}");
    expect(offBranch).not.toContain('id="rdCoef"');
    expect(offBranch).not.toContain('id="rdDesc"');
    expect(s).toContain('○ 未启用');
  });
});
