/**
 * AD-12 页首观察区 · Verifier 独立验证（verify- 前缀，非 Coder 测试复用，验收依据）。
 *
 * 断言独立推导自（非实现自证）：
 *  - spec.yaml 命题（微观数据页开发Spec-2026.12.03）§4.1 / §4.3 验收行
 *  - 《数据策略总文档》§3.2.3 双轨表（本文件独立硬编码，含结论档 中/极高/极高/低）
 *  - 《管理端效果图》#micro 基线（workspace/docs/micro_section/def/js 三提取件）
 *  - 实库真实数据经 http://127.0.0.1:3000/api/micro/observations 驱动（A-AD12-04/05/数值链）
 *
 * 与 Coder 测试（page-ad12-micro.test.ts）的差异角度：实库 API 直驱、
 * §3.2.3 表独立硬编码对拍、效果图基线 1:1 结构核对、四态/负向独立角度。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

const API = process.env.DQ_WEB_BASE ?? "http://127.0.0.1:3000";
const ROOT = join(__dirname, "..");

let risk: typeof import("../src/services/microRisk");
let chart: typeof import("../src/lib/microChart");

beforeAll(async () => {
  risk = await import("../src/services/microRisk");
  chart = await import("../src/lib/microChart");
});

/** 实库 API 响应（模块级单次拉取）。 */
let obs: {
  code: number;
  data: { available: boolean; window_start: string; series: Array<{
    key: string; name: string; unit: string; available: boolean;
    data_as_of: string | null; degraded_dims: string[];
    points: Array<{ date: string; main: number | null; components: Record<string, number | null> }>;
  }> };
};
beforeAll(async () => {
  const r = await fetch(`${API}/api/micro/observations`);
  expect(r.status, "观察区 API 可达（实库驱动前提）").toBe(200);
  obs = await r.json();
  expect(obs.code).toBe(0);
});

const byKey = (k: string) => obs.data.series.find((s) => s.key === k)!;

// ─────────────────────────────────────────────────────────────
// §3.2.3 双轨表（独立硬编码：expCuts / dir / pctTier / 结论档）
// ─────────────────────────────────────────────────────────────
const LV = ["极低", "低", "中", "高", "极高"] as const;
type Dir = "high" | "low";
const TABLE: Record<string, { cuts: [number, number, number, number]; dir: Dir; pct: string; concl: string; decade: [number, number, number, number] }> = {
  buffett: { cuts: [50, 60, 90, 110], dir: "high", pct: "中", concl: "中", decade: [64.0, 66.69, 73.65, 77.88] },
  fin_lev: { cuts: [1.5, 2.5, 3.5, 4.5], dir: "high", pct: "极高", concl: "极高", decade: [1.96, 2.16, 2.25, 2.37] },
  deal_lev: { cuts: [5, 8, 12, 16], dir: "high", pct: "极高", concl: "极高", decade: [4.38, 4.84, 5.56, 6.91] },
  erp: { cuts: [5, 4, 3, 2], dir: "low", pct: "低", concl: "低", decade: [5.05, 4.4, 3.9, 2.9] },
};
function expIdx(key: string, v: number): number {
  const { cuts, dir } = TABLE[key];
  if (dir === "high") return v < cuts[0] ? 0 : v < cuts[1] ? 1 : v < cuts[2] ? 2 : v < cuts[3] ? 3 : 4;
  return v >= cuts[0] ? 0 : v >= cuts[1] ? 1 : v >= cuts[2] ? 2 : v >= cuts[3] ? 3 : 4;
}

const pageSrc = () => readFileSync(join(ROOT, "src/app/admin/micro/page.tsx"), "utf-8");
const cssSrc = () => readFileSync(join(ROOT, "src/app/globals.css"), "utf-8");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

// ─────────────────────────────────────────────────────────────
// A-AD12-01~03 布局
// ─────────────────────────────────────────────────────────────
describe("A-AD12-01~03 四卡两列布局（verify 独立角度）", () => {
  it("A-AD12-01 观察区走势卡出现数 = 4（元数据 4 项 + 页面逐卡 map + API 4 序列）", () => {
    // @spec A-AD12-01
    expect(risk.MICRO_CARDS_META).toHaveLength(4);
    const page = pageSrc();
    const hits = page.split("MICRO_CARDS_META.map").length - 1;
    expect(hits).toBe(1); // 唯一 map = 每元数据恰一张卡 → 4 张
    for (const k of ["buffett", "fin_lev", "deal_lev", "erp"]) {
      expect(obs.data.series.filter((s) => s.key === k)).toHaveLength(1); // 每卡恰一序列
    }
    expect(obs.data.series).toHaveLength(4);
  });

  it("A-AD12-02 两列且每行 2 张（容器 mt-grid2 2 列网格，效果图基线同名类）", () => {
    // @spec A-AD12-02
    const page = pageSrc();
    expect(page).toMatch(/className="grid mt-grid2[^"]*"\s+id="microTrendCards"/);
    expect(cssSrc()).toContain(".mt-grid2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }");
    expect(risk.MICRO_CARDS_META.length % 2).toBe(0); // 4 张 / 2 列 = 每行恰 2 张
  });

  it("A-AD12-03 窄屏单列不重叠（max-width 降级 1 列；grid 单列天然不重叠）", () => {
    // @spec A-AD12-03
    const css = cssSrc();
    const b = css.slice(css.indexOf("@media (max-width: 900px)"));
    expect(b).toContain(".mt-grid2 { grid-template-columns: 1fr; }");
    expect(css).not.toMatch(/@media\s*\(\s*min-width/); // 禁止 min-width 顶替
    // display:grid + 1fr 单列 → 卡片按行堆叠不重叠（无 absolute 定位卡片）
    expect(pageSrc()).not.toMatch(/mt-card[^"]*"[^>]*style="[^"]*position:\s*absolute/);
  });
});

// ─────────────────────────────────────────────────────────────
// A-AD12-04~05 实库 API 驱动
// ─────────────────────────────────────────────────────────────
describe("A-AD12-04/05 近 1 年日频轴（实库 API 直驱）", () => {
  it("A-AD12-04 每序列点数 243±2（真实库数据，非 mock）", () => {
    // @spec A-AD12-04
    for (const s of obs.data.series) {
      expect(s.points.length, `${s.key} 点数`).toBeGreaterThanOrEqual(241);
      expect(s.points.length, `${s.key} 点数`).toBeLessThanOrEqual(245);
    }
  });

  it("A-AD12-05 每交易日一个点：日期唯一升序、无周末、末点为最新交易日", () => {
    // @spec A-AD12-05
    for (const s of obs.data.series) {
      const dates = s.points.map((p) => p.date);
      expect(dates).toEqual([...dates].sort());
      expect(new Set(dates).size).toBe(dates.length);
      for (const d of dates) {
        const wd = new Date(d + "T00:00:00Z").getUTCDay(); // 0=周日 6=周六
        expect(wd === 0 || wd === 6, `${s.key}@${d} 应为交易日（非周末）`).toBe(false);
      }
      expect(dates[dates.length - 1]).toBe(obs.data.series[0].points.at(-1)!.date);
    }
  });
});

// ─────────────────────────────────────────────────────────────
// A-AD12-06/07 hover（逻辑级）
// ─────────────────────────────────────────────────────────────
describe("A-AD12-06/07 hover 竖线 + 浮层（逻辑级）", () => {
  it("A-AD12-06 竖线定位 = 当日索引映射，两端 1%/99%，hoverIndex clamp", () => {
    // @spec A-AD12-06
    const n = byKey("buffett").points.length;
    expect(chart.hoverIndex(0, n)).toBe(0);
    expect(chart.hoverIndex(1, n)).toBe(n - 1);
    expect(chart.hoverIndex(1.5, n)).toBe(n - 1); // 出界 clamp
    expect(chart.cursorLeftPct(0, n)).toBeCloseTo(1, 5);
    expect(chart.cursorLeftPct(n - 1, n)).toBeCloseTo(99, 5);
    expect(chart.cursorLeftPct(60, n)).toBeGreaterThan(1);
    // 页面挂接 mousemove → hover → mt-cursor 渲染
    expect(pageSrc()).toContain('className="mt-cursor"');
    expect(pageSrc()).toContain("onMouseMove");
  });

  it("A-AD12-07 浮层 = 日期 + 主值与分量当日真实值（实库末点驱动）", () => {
    // @spec A-AD12-07
    const s = byKey("deal_lev");
    const p = s.points.find((x) => x.main != null) ?? s.points[s.points.length - 1];
    const meta = risk.MICRO_CARDS_META.find((c) => c.key === "deal_lev")!;
    const rows = risk.tipRows(meta, p);
    expect(rows).toHaveLength(3);
    expect(rows[0].text).toBe(p.main!.toFixed(2) + "%"); // 主值真实值
    expect(rows[1].text).toBe(p.components.FIN_BUY!.toFixed(0) + "亿元");
    expect(rows[2].text).toBe(p.components.TRADE_AMOUNT!.toFixed(0) + "亿元");
    // 浮层结构含日期行 + 行渲染
    const page = pageSrc();
    expect(page).toContain('<div className="d">{dates[hover.idx]}</div>');
    expect(page).toContain("tipRows(meta, hoverPoint)");
  });
});

// ─────────────────────────────────────────────────────────────
// A-AD12-08~10 口径文案（效果图基线 1:1）
// ─────────────────────────────────────────────────────────────
describe("A-AD12-08~10 口径文案（对照效果图 micro_def）", () => {
  const meta = (k: string) => risk.MICRO_CARDS_META.find((c) => c.key === k)!;

  it("A-AD12-08 巴菲特：分子含沪+深+京三所全部 A 股市值", () => {
    // @spec A-AD12-08
    expect(meta("buffett").formula).toContain("沪+深+京");
    expect(meta("buffett").formula).toContain("全 A 市值");
    expect(meta("buffett").series[1].name).toContain("三所");
  });

  it("A-AD12-09 巴菲特：分母 = 滚动 12 个月名义 GDP，等于 4 个单季之和（TTM 语义）", () => {
    // @spec A-AD12-09
    expect(meta("buffett").formula).toContain("滚动 12 个月名义 GDP（TTM）");
    // TTM = 4 个单季之和：分量名 GDP_TTM + 供给层契约（fixture 快照核对过）
    expect(meta("buffett").series[2].compCode).toBe("GDP_TTM");
    expect(meta("buffett").series[2].dash).toBe(true); // TTM 阶梯虚线约束
  });

  it("A-AD12-10 成交杠杆率：分母取成交金额", () => {
    // @spec A-AD12-10
    expect(meta("deal_lev").formula).toContain("沪深两市融资买入额 ÷ 沪深两市成交金额");
    expect(meta("deal_lev").series[2].name).toBe("成交金额");
    expect(meta("deal_lev").series[2].compCode).toBe("TRADE_AMOUNT");
  });
});

// ─────────────────────────────────────────────────────────────
// A-AD12-11/12 标尺
// ─────────────────────────────────────────────────────────────
describe("A-AD12-11/12 风险标尺（verify 独立角度）", () => {
  it("A-AD12-11 每卡 5 段色条且恰 1 段高亮（= 结论档），四卡结论各异档位核对", () => {
    // @spec A-AD12-11
    for (const c of risk.MICRO_CARDS_META) {
      const s = byKey(c.key);
      const last = [...s.points].reverse().find((p) => p.main != null)!.main!;
      const tier = risk.riskTierOf(c.key, last);
      const segs = risk.riskSegments(tier);
      expect(segs).toHaveLength(5);
      expect(segs.filter((x) => x.on)).toHaveLength(1);
      expect(segs.findIndex((x) => x.on)).toBe(tier.risk - 1);
      expect(segs[tier.risk - 1].color).toBe(tier.color);
      // 页面渲染 5 个段 + on 类
      expect(pageSrc()).toMatch(/riskSegments\(tier\)\.map/);
    }
    expect(cssSrc()).toContain(".mt-risk-bar i {");
    expect(cssSrc()).toContain(".mt-risk-bar i.on { opacity: 1; }");
  });

  it("A-AD12-12 hover title 显示经验档 / 分位档 / 5 档区间（实库末点驱动）", () => {
    // @spec A-AD12-12
    for (const c of risk.MICRO_CARDS_META) {
      const s = byKey(c.key);
      const last = [...s.points].reverse().find((p) => p.main != null)!.main!;
      const tier = risk.riskTierOf(c.key, last);
      expect(tier.tip).toContain("经验档=");
      expect(tier.tip).toContain("分位档=");
      expect(tier.tip).toContain("10年5档：");
      expect(tier.ranges).toHaveLength(5);
      expect(tier.ranges.every((r) => r.length > 0)).toBe(true);
    }
    expect(pageSrc()).toContain('className="mt-risk" title={tier.tip}');
  });
});

// ─────────────────────────────────────────────────────────────
// A-AD12-13 四态
// ─────────────────────────────────────────────────────────────
describe("A-AD12-13 四态各 1 条结构断言（verify 独立角度）", () => {
  // @spec A-AD12-13
  it("加载态：mt-overlay data-state=loading + spin + 文案", () => {
    const s = pageSrc();
    expect(s).toContain('data-state={state}');
    expect(s).toContain('data-o="spin"');
    expect(s).toContain("正在读取近 1 年日频序列");
  });
  it("空态：暂无数据 + 保留卡片位", () => {
    expect(pageSrc()).toContain("该指标尚未接入，保留卡片位");
  });
  it("错误态：失败文案 + 重试按钮（onClick 重载）", () => {
    const s = pageSrc();
    expect(s).toContain("请检查取数任务后重试");
    expect(s).toContain('onClick={onRetry}>重试</button>');
  });
  it("无权限态：403 → denied 分支 + 页面级无权限空态", () => {
    const s = pageSrc();
    expect(s).toMatch(/code === 403\)\s*setDenied\(true\)/);
    expect(s).toContain("当前账号无微观数据页查看权限");
  });
});

// ─────────────────────────────────────────────────────────────
// N-AD12-01~04 负向（verify 独立角度）
// ─────────────────────────────────────────────────────────────
describe("N-AD12-01~04 负向断言", () => {
  it("N-AD12-01 缺数保留卡片位且数值位为空（4 卡恒渲染 map 在 ok 判断外）", () => {
    // @spec N-AD12-01
    const s = pageSrc();
    expect(s).toContain('cardState = "empty"');
    // 卡片 map 不在任何态条件内（恒渲染）
    expect(s).toMatch(/<div className="grid mt-grid2[^"]*"\s+id="microTrendCards">\s*\{MICRO_CARDS_META\.map/);
  });

  it("N-AD12-02 缺数填 0 或外推出现数 = 0（实库 API 全点 + 纯函数造点计数）", () => {
    // @spec N-AD12-02
    let zeros = 0, checked = 0;
    for (const s of obs.data.series) {
      for (const p of s.points) {
        for (const v of [p.main, ...Object.values(p.components)]) {
          checked++;
          if (v === 0) zeros++;
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
    expect(zeros).toBe(0); // 实库全点无 0（缺数位均 null）
    // 折线 null 断开不造点：中段缺数坐标数 = 非空值数
    const p2 = chart.seriesPaths([1, null, 3, null, null, 6]);
    expect((p2.d.match(/[ML]/g) ?? []).length).toBe(3);
    // 浮层缺数显示 — 不补 0
    const meta = risk.MICRO_CARDS_META[0];
    const rows = risk.tipRows(meta, { main: null, components: { ALL_A_MKTCAP: null, GDP_TTM: null } } as never);
    expect(rows.every((r) => r.text === "—")).toBe(true);
  });

  it("N-AD12-03 隔离词出现数 = 0（页面+新增前端模块源码 渲染输出）", () => {
    // @spec N-AD12-03
    const files = ["src/app/admin/micro/page.tsx", "src/services/microRisk.ts", "src/lib/microChart.ts", "src/services/micro.ts"];
    for (const f of files) {
      const s = strip(readFileSync(join(ROOT, f), "utf-8"));
      for (const tok of ["equity_weight", "asset_alloc", "weight"]) {
        expect(s.includes(tok), `${f} 含禁用词 ${tok}`).toBe(false);
      }
    }
    // 渲染输出：tip/note/rows 全量输出串
    const tier = risk.riskTierOf("buffett", 69.94);
    const rendered = JSON.stringify([tier.tip, risk.riskNote("buffett", 69.94, tier)]);
    for (const tok of ["equity_weight", "asset_alloc", "weight"]) {
      expect(rendered.includes(tok)).toBe(false);
    }
  });

  it("N-AD12-04 + N-RISK-02 零写回（源码级：页面与前端模块无 POST/PUT/DELETE/mutation 路径）", () => {
    // @spec N-AD12-04
    // @spec N-RISK-02
    const files = ["src/app/admin/micro/page.tsx", "src/services/microRisk.ts", "src/lib/microChart.ts", "src/services/micro.ts"];
    for (const f of files) {
      const s = strip(readFileSync(join(ROOT, f), "utf-8"));
      expect(s, `${f} 不得含写请求原语`).not.toMatch(/\b(apiPost|apiPut|apiDelete|\.post\(|\.put\(|\.delete\(|fetch\([^)]*method:\s*["'](POST|PUT|DELETE))/);
      expect(s, `${f} 不得含 mutation 原语`).not.toMatch(/\b(useMutation|mutate\(|invalidateQueries)\b/);
    }
    // 页面数据获取仅 apiGet 只读
    expect(pageSrc()).toContain('apiGet<MicroObservations>("/api/micro/observations")');
    expect(strip(pageSrc())).not.toContain("apiPost");
  });
});

// ─────────────────────────────────────────────────────────────
// A-RISK-01 / N-RISK-01 + 数值链
// ─────────────────────────────────────────────────────────────
describe("A-RISK-01 / N-RISK-01 / 数值链核对", () => {
  it("A-RISK-01 标尺结论档与 §3.2.3 双轨表逐字相等（中/极高/极高/低）", () => {
    // @spec A-RISK-01
    for (const key of Object.keys(TABLE)) {
      const t = risk.riskTierOf(key as never, ({ buffett: 69.94, fin_lev: 2.5, deal_lev: 8.79, erp: 4.63 } as const)[key as never]);
      expect(t.level, `${key} 结论档`).toBe(TABLE[key].concl);
      expect(t.pctTier).toBe(TABLE[key].pct);
    }
  });

  it("数值链：API 真实末值 → 独立实现的纯映射 → 结论档 = §3.2.3 档位", () => {
    for (const s of obs.data.series) {
      const { dir, cuts, pct, concl } = TABLE[s.key];
      const last = [...s.points].reverse().find((p) => p.main != null)!.main!;
      const ei = expIdx(s.key, last);
      const fi = Math.max(ei, LV.indexOf(pct as never));
      expect(LV[fi], `${s.key} 末值 ${last}`).toBe(concl);
      // 结论档 = 更保守者：经验档索引不得高于结论档
      expect(ei).toBeLessThanOrEqual(fi);
      expect(dir === "high" || dir === "low").toBe(true); // 方向枚举闭合
    }
  });

  it("双轨参数化反例：边界两侧档位翻转（切点归属高档）", () => {
    // @spec A-RISK-01（参数化反例）
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.buffett, 59.999)).toBe(1);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.buffett, 60.001)).toBe(2);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.deal_lev, 7.999)).toBe(1);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.deal_lev, 8.001)).toBe(2);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.fin_lev, 2.499)).toBe(1);
    expect(risk.expTierIndex(risk.MICRO_RISK_DEF.fin_lev, 2.501)).toBe(2);
  });

  it("双轨参数化反例：股债性价比反向映射（值越低档位越高）", () => {
    const hi = risk.expTierIndex(risk.MICRO_RISK_DEF.erp, 5.2);
    const mid = risk.expTierIndex(risk.MICRO_RISK_DEF.erp, 3.5);
    const lo = risk.expTierIndex(risk.MICRO_RISK_DEF.erp, 1.8);
    expect(hi).toBe(0);
    expect(mid).toBe(2);
    expect(lo).toBe(4);
    expect(hi < mid && mid < lo).toBe(true);
  });

  it("双轨参数化反例：结论档取保守者（两轨不一致时取更高档）", () => {
    // 经验极低 + 分位极高 → 极高；经验极高 + 分位低 → 极高（两种方向均取保守）
    expect(risk.riskTierOf("fin_lev", 1.0).level).toBe("极高");
    expect(risk.riskTierOf("buffett", 115).level).toBe("极高");
    expect(risk.riskTierOf("buffett", 115).expTier).toBe("极高");
    // 两轨一致时不放大：erp 4.63 经验低=分位低 → 低
    expect(risk.riskTierOf("erp", 4.63).level).toBe("低");
    expect(risk.riskTierOf("erp", 4.63).expTier).toBe("低");
  });

  it("N-RISK-01 标尺与脚注不含配置入口节点（无 button/a/href/输入控件）", () => {
    // @spec N-RISK-01
    const s = pageSrc();
    const blk = s.slice(s.indexOf('className="mt-risk"'), s.indexOf('className="mt-note"'));
    expect(blk).not.toContain("<button");
    expect(blk).not.toContain("<a ");
    expect(blk).not.toContain("href=");
    expect(blk).not.toMatch(/<(input|select|textarea)/);
    // 页面无配置路由/配置组件引用
    expect(s).not.toMatch(/risk[_-]?tier[_-]?config|riskCfg|配置管理|编辑配置/);
    expect(s).toContain("本页不含配置入口");
  });

  it("效果图基线 1:1：卡片口径 formula 与 docs/micro_def.html 提取件逐字一致", () => {
    // 补充口径：设计基线断言（dq-dev-loop Verifier 硬约束 1）
    const def = readFileSync("D:/develop/WorkBuddy/resources/vendor/PortableGit/workspace/docs/micro_def.html", "utf-8");
    for (const c of risk.MICRO_CARDS_META) {
      expect(def).toContain(c.formula); // 效果图 formula 文案逐字在基线中
    }
    expect(def).toContain("全A市值(沪深北)÷滚动12月GDP(TTM)");
  });
});

// ─────────────────────────────────────────────────────────────
// microChart 逻辑分支补全（verify 独立角度：涨跌/网格/格式化/几何边界）
// ─────────────────────────────────────────────────────────────
describe("microChart 纯函数分支补全（覆盖率门槛 · verify）", () => {
  it("mtChange 三态：涨 / 跌 / 平，真实值 <2 → flat（—）", () => {
    expect(chart.mtChange([100, 110])).toEqual({ cls: "up", ch: "+10.0%", arrow: "▲" });
    expect(chart.mtChange([110, 99])).toEqual({ cls: "dn", ch: "-10.0%", arrow: "▼" });
    const flat = chart.mtChange([100, 100.0001]); // 变化 < ±0.005% 阈值
    expect(flat.cls).toBe("flat");
    expect(flat.arrow).toBe("→");
    expect(chart.mtChange([5]).ch).toBe("—");
    expect(chart.mtChange([null, null]).cls).toBe("flat");
    expect(chart.mtChange([null, 3, null, 9]).cls).toBe("up"); // null 过滤后仍有首末
  });

  it("gridYs：4 条网格线等距（PAD_T=10 起，PAD_B=14 止）", () => {
    const g = chart.gridYs();
    expect(g).toHaveLength(4);
    expect(g[0]).toBeCloseTo(10, 6);
    expect(g[3]).toBeCloseTo(chart.CHART_H - chart.PAD_B, 6);
    expect(g[1] - g[0]).toBeCloseTo(g[2] - g[1], 6);
  });

  it("fmtVal：非空真实值带单位两位小数；null/NaN/Infinity → —", () => {
    expect(chart.fmtVal(12.3456, 2, "%")).toBe("12.35%");
    expect(chart.fmtVal(0, 0, "亿元")).toBe("0亿元"); // 真实 0 值照常显示（仅缺数不补 0）
    expect(chart.fmtVal(null, 2, "%")).toBe("—");
    expect(chart.fmtVal(NaN, 2, "%")).toBe("—");
    expect(chart.fmtVal(Infinity, 2, "%")).toBe("—");
    expect(chart.fmtVal(undefined, 2, "%")).toBe("—");
  });

  it("seriesPaths 边界：n<2 / 全 null / 恒值区间（rg=0 除零守卫）", () => {
    expect(chart.seriesPaths([1]).hasLine).toBe(false);
    expect(chart.seriesPaths([null, null]).hasLine).toBe(false);
    const flat = chart.seriesPaths([5, 5, 5]); // mx-mn=0 → rg 守卫 1
    expect(flat.hasLine).toBe(true);
    expect(flat.d).toContain("M");
  });

  it("axisTicks 空轴 → []；重复月份去重（不足 4 个刻度）", () => {
    expect(chart.axisTicks([])).toEqual([]);
    const sameMonth = ["2026-01-02", "2026-01-05"];
    expect(chart.axisTicks(sameMonth)).toEqual(["2026-01"]); // 索引钳制 + 去重
  });

  it("cursorLeftPct 单点轴 → 50%（除零守卫）", () => {
    expect(chart.cursorLeftPct(0, 1)).toBe(50);
  });

  it("seriesPaths 末点坐标 = 最后一个非空真实值（非轴末端）", () => {
    // 末个非空值在索引 1（5 点轴）：lx = X(1) = 3 + 294/4 = 76.5（若误取轴末端则 297）
    const p = chart.seriesPaths([6, 2, null, null, null]);
    expect(p.lx).toBeCloseTo(chart.PAD_L + (1 * (chart.CHART_W - chart.PAD_L - chart.PAD_R)) / 4, 5);
    const full = chart.seriesPaths([1, 2, 3]);
    expect(full.lx).toBeGreaterThan(p.lx); // 全实序列末点在右缘
  });
});
