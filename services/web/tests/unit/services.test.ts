/**
 * services 层单测（dq-dev-loop Verifier：集成层，mock pg 不触真实 DB，DATABASE_URL 已配置）
 *
 * 断言口径源自设计基线：
 *  - P1 对账 OV-2：L1 与 #monitor 同源计数（COUNT FILTER 口径）
 *  - P2 MO-5：缺失项置顶、官方最新可获取缺日历 → null（前端空态）
 *  - DL-07：被引用即拒绝删除；DL-08：三处同一事务 + 失败 ROLLBACK
 *  - MC-05 只读契约：#macro 两区稿只读展示，返回结构零结论字段（无 regime/asset_alloc/equity_weight）
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const { state, client } = vi.hoisted(() => {
  // fake pg client：记录 BEGIN/DELETE/COMMIT/ROLLBACK 调用序列
  const client = {
    calls: [] as string[],
    failOnCommit: false,
    query: async (sql: string) => {
      client.calls.push(sql);
      if (client.failOnCommit && /COMMIT/.test(sql)) throw new Error("commit failed");
      return { rows: [] as Row[] };
    },
    release: () => {},
  };
  // fake pool.query 路由：按 SQL 关键字返回各测试注入的行；
  // 返回 { rowCount } 时模拟非查询语句（AD-02 INSERT/UPDATE/DELETE）
  const state = {
    handler: null as null | ((sql: string, params?: unknown[]) => Row[] | { rowCount: number }),
    error: null as null | string,
  };
  return { state, client };
});

vi.mock("pg", () => ({
  Pool: class FakePool {
    async query(sql: string, params?: unknown[]) {
      if (state.error) throw new Error(state.error);
      const res = state.handler ? state.handler(sql, params) : [];
      if (Array.isArray(res)) return { rows: res, rowCount: res.length };
      return { rows: [], rowCount: res.rowCount };
    }
    async connect() {
      return client;
    }
  },
}));

let db: typeof import("../../src/services/db");
let overview: typeof import("../../src/services/overview");
let monitor: typeof import("../../src/services/monitor");
let macro: typeof import("../../src/services/macro");
let advice: typeof import("../../src/services/advice");
let datamgmt: typeof import("../../src/services/datamgmt");
let warnrule: typeof import("../../src/services/warnrule");

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", "postgres://fake");
  db = await import("../../src/services/db");
  overview = await import("../../src/services/overview");
  monitor = await import("../../src/services/monitor");
  macro = await import("../../src/services/macro");
  advice = await import("../../src/services/advice");
  datamgmt = await import("../../src/services/datamgmt");
  warnrule = await import("../../src/services/warnrule");
});

beforeEach(() => {
  state.handler = null;
  state.error = null;
  client.calls = [];
  client.failOnCommit = false;
});

// ─────────────────────────────────────────────────────────────
// overview.ts（P1 / OV-2）
// ─────────────────────────────────────────────────────────────
describe("overview.ts", () => {
  it("宏观数据项 0 项 → L1 state=缺失（OV-2 口径）", async () => {
    state.handler = () => [{ total: 0, ok: 0, gap: 0, no_data: 0, last_fetch_at: null }];
    const d = await overview.getOverview();
    expect(d.available).toBe(true);
    expect(d.l1?.state).toBe("缺失");
  });

  it("gap>0 → L1 state=部分滞后；gap=0 → 运行中；last_fetch_at → ISO（OV-2 判定口径）", async () => {
    state.handler = () => [{ total: 15, ok: 10, gap: 5, no_data: 0, last_fetch_at: "2026-11-19T10:00:00Z" }];
    expect((await overview.getOverview()).l1?.state).toBe("部分滞后");
    state.handler = () => [{ total: 15, ok: 15, gap: 0, no_data: 0, last_fetch_at: null }];
    const d = await overview.getOverview();
    expect(d.l1?.state).toBe("运行中");
    expect(d.l1?.lastFetchAt).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────
// monitor.ts（P2 / MO-5）
// ─────────────────────────────────────────────────────────────
describe("monitor.ts", () => {
  it("状态映射：rows=0→no_data、gap>0→gap、否则 ok；缺失项置顶；频率中文化", async () => {
    state.handler = () => [
      { id: "pmi", name: "制造业PMI", freq: "monthly", latest_period: "2026-10", gap_periods: 0, rows: 120, last_fetch_at: "2026-11-19T10:00:00Z" },
      { id: "reverse_repo", name: "逆回购", freq: "daily", latest_period: null, gap_periods: 0, rows: 0, last_fetch_at: null },
      { id: "cpi", name: "CPI", freq: "quarterly", latest_period: "2026-09", gap_periods: 2, rows: 60, last_fetch_at: null },
    ];
    const d = await monitor.getMonitor();
    expect(d.items.map((i) => i.status)).toEqual(["gap", "ok", "no_data"]); // gap 置顶
    expect(d.items.find((i) => i.id === "pmi")?.freq).toBe("月频");
    expect(d.items.find((i) => i.id === "cpi")?.freq).toBe("季频");
    expect(d.items.find((i) => i.id === "pmi")?.lastFetchAt).toBe("2026-11-19T10:00:00.000Z");
    expect(d.items.every((i) => i.officialLatest === null)).toBe(true); // 发布日历未接入 → 空态
  });
});

// ─────────────────────────────────────────────────────────────
// datamgmt.ts（P3 / DL-07 / DL-08）
// ─────────────────────────────────────────────────────────────
describe("datamgmt.ts", () => {
  it("getDataMgmt：数据项/任务映射，无运行史 → lastRun=null", async () => {
    state.handler = (sql) => {
      if (/job_def/.test(sql)) {
        return [
          { job_key: "macro-monthly", job_name: "宏观月频", cron_expr: "0 10 10-20 * *", enabled: true, last_status: "success", last_ended: "2026-11-17T02:00:00Z", last_ms: 1200 },
          { job_key: "macro-daily", job_name: "宏观日频", cron_expr: "0 2 * * *", enabled: false, last_status: null, last_ended: null, last_ms: null },
        ];
      }
      return [
        { id: "pmi", name: "制造业PMI", freq: "monthly", factor_layer: "macro", api: "pmi", publish_slot: "10:00", job_code: "macro-monthly", rows: 120 },
      ];
    };
    const d = await datamgmt.getDataMgmt();
    expect(d.items[0]).toMatchObject({ field: "pmi", freq: "月频" }); // 字段=编码不可变（§4.5 ⑥）
    expect(d.jobs[1].lastRun).toBeNull();
    expect(d.jobs[0].lastRun?.status).toBe("success");
  });

  it("DL-07：被引用 → 拒绝删除，消息列占用方，不触事务", async () => {
    state.handler = () => [
      { used_by: "MC-01", kind: "factor_input", note: null },
      { used_by: "MC-09", kind: "grid_ref", note: "36 格查表" },
    ];
    const r = await datamgmt.deleteDataItem("pmi");
    expect(r.ok).toBe(false);
    expect(r.message).toContain("MC-01");
    expect(r.message).toContain("2 个"); // 引用计数
    expect(client.calls).toEqual([]); // 分支 A：拒绝即不动数据
  });

  it("DL-08：无引用 → BEGIN→DELETE 配置/引用→COMMIT 同事务，成功回报", async () => {
    state.handler = () => [];
    const r = await datamgmt.deleteDataItem("pmi");
    expect(r.ok).toBe(true);
    expect(client.calls.filter((s) => /BEGIN|DELETE|COMMIT/.test(s))).toHaveLength(4);
    expect(client.calls.some((s) => /ROLLBACK/.test(s))).toBe(false);
  });

  it("DL-08：事务失败 → ROLLBACK + ok=false（三处同事务原子性）", async () => {
    state.handler = () => [];
    client.failOnCommit = true;
    const r = await datamgmt.deleteDataItem("pmi");
    expect(r.ok).toBe(false);
    expect(client.calls.some((s) => /ROLLBACK/.test(s))).toBe(true);
  });

  it("checkRefs：映射 used_by/kind/note，note 缺失 → null", async () => {
    state.handler = () => [{ used_by: "MC-01", kind: "factor_input", note: null }];
    const r = await datamgmt.checkRefs("pmi");
    expect(r.available).toBe(true);
    expect(r.refs[0]).toEqual({ usedBy: "MC-01", kind: "factor_input", note: null });
  });
});

// ─────────────────────────────────────────────────────────────
// macro.ts（P10 两区稿：数据观察页，只读、零结论字段）
// ─────────────────────────────────────────────────────────────
describe("macro.ts（两区稿）", () => {
  it("A-AD10-05/06：批次与 data_as_of 取自已落库批次 as_of，非 now()", async () => {
    state.handler = (sql) => {
      if (/macro_signal/.test(sql)) return [{ as_of: new Date("2026-10-31") }];
      if (/macro_warn_hit/.test(sql)) return []; // 命中日志查询（AD-14）
      return [{ indicator_code: "PMI", period: "2026-10", val: 50.2, yoy: null }];
    };
    const d = await macro.getMacro();
    expect(d.available).toBe(true);
    expect(d.batch).toBe("2026-10-31");
    expect(d.dataAsOf).toBe("2026-10-31");
    expect(d.hitLog).toEqual([]); // 命中引擎 P3 接入，骨架期恒空
    expect(d.series).toHaveLength(4);
    expect(d.valid).toHaveLength(6);
  });

  it("无信号批次 → data_as_of 回落指标最新期，batch=null（页头仍非 now()）", async () => {
    state.handler = (sql) => {
      if (/macro_signal/.test(sql)) return [];
      return [{ indicator_code: "CPI", period: "2026-09", val: null, yoy: 0.4 }];
    };
    const d = await macro.getMacro();
    expect(d.dataAsOf).toBe("2026-09");
    expect(d.batch).toBeNull();
  });

  it("Spec §3 字段白名单：返回结构不含 regime / asset_alloc / equity_weight", async () => {
    state.handler = () => [];
    const d = await macro.getMacro();
    expect(JSON.stringify(d)).not.toMatch(/regime|asset_alloc|equity_weight/);
  });

  it("A-AD13-05 验证层缺数 → 空数组（前端「待发布」空态，不补零不外推）", async () => {
    state.handler = (sql) => {
      if (/macro_signal/.test(sql)) return [];
      return [{ indicator_code: "PPI", period: "2026-09", val: 97.8, yoy: -0.1 }];
    };
    const d = await macro.getMacro();
    expect(d.valid.find((x) => x.key === "ppi")?.mainValues.length).toBeGreaterThan(0);
    expect(d.valid.find((x) => x.key === "profit")?.mainValues).toEqual([]);
    expect(d.valid.find((x) => x.key === "profit")?.source).toContain("industrial_profit");
  });

  it("AD-14 命中日志映射：hit_time/rule_code/indicator/detail/level → time/ruleCode/…", async () => {
    state.handler = (sql) => {
      if (/macro_signal/.test(sql)) return [{ as_of: "2026-10-31" }];
      if (/macro_warn_hit/.test(sql)) {
        return [{
          hit_time: "2026-11-15 10:00", rule_code: "AL-01", indicator: "CPI",
          detail: "CPI 1.3 触发阈值（>1.2）", level: "warn",
        }];
      }
      return [];
    };
    const d = await macro.getMacro();
    expect(d.hitLog).toEqual([{
      time: "2026-11-15 10:00", ruleCode: "AL-01", indicator: "CPI",
      detail: "CPI 1.3 触发阈值（>1.2）", level: "warn",
    }]);
  });

  it("N-AD14 兜底反例：命中日志表不可用 → 空数组（缺数空态，不造数）", async () => {
    state.handler = (sql) => {
      if (/macro_signal/.test(sql)) return [{ as_of: "2026-10-31" }];
      if (/macro_warn_hit/.test(sql)) throw new Error("relation does not exist");
      return [];
    };
    const d = await macro.getMacro();
    expect(d.hitLog).toEqual([]);
    expect(d.batch).toBe("2026-10-31"); // 主数据不受日志表异常影响
  });

  it("批次为空 → 命中日志不查询恒空（无已落库批次即无日志）", async () => {
    state.handler = () => [];
    const d = await macro.getMacro();
    expect(d.hitLog).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────
// advice.ts（P6 零计算只读）
// ─────────────────────────────────────────────────────────────
describe("advice.ts", () => {
  it("无已发布信号 → available=true 但 signal=null（前端显式空态，不编造）", async () => {
    state.handler = () => [];
    const d = await advice.getAdvice();
    expect(d.available).toBe(true);
    expect(d.signal).toBeNull();
    expect(d.drilldown).toBeNull(); // 本期下钻恒空态（AD-08 验收③）
  });

  it("有信号 → MC-07 未确认副标签/五项资产/风格倾斜/金句从 signal_json 提取，零计算", async () => {
    state.handler = (sql) => {
      if (/macro_forecast/.test(sql) || /LIMIT 60/.test(sql)) return [];
      return [{
        as_of: "2026-10-31", regime: "复苏", money_credit: "双宽",
        equity_weight: 62, confidence: 1.0,
        signal_json: {
          phase: "复苏", asset_alloc: { stock: 62, bond: 30, commodity: 0, gold: 4, cash: 4 },
          style_tilt: { size: "大盘", value: "价值" }, sayings: ["金句"],
          _meta: { unconfirmed: true },
        },
      }];
    };
    const d = await advice.getAdvice();
    expect(d.signal?.unconfirmed).toBe(true); // 副标签「政策发力 · 待经济确认」依据
    expect(d.signal?.assetAlloc?.stock).toBe(62);
    expect(d.signal?.styleTilt).toEqual({ size: "大盘", value: "价值" });
    expect(d.signal?.sayings).toEqual(["金句"]);
  });

  it("signal_json 缺 asset_alloc/style_tilt → null（前端按空态处理）", async () => {
    state.handler = (sql) => {
      if (/macro_forecast/.test(sql) || /LIMIT 60/.test(sql)) return [];
      return [{
        as_of: "2026-10-31", regime: "复苏", money_credit: "双宽",
        equity_weight: 62, confidence: 1.0, signal_json: { _meta: {} },
      }];
    };
    const d = await advice.getAdvice();
    expect(d.signal?.assetAlloc).toBeNull();
    expect(d.signal?.styleTilt).toBeNull();
    expect(d.signal?.sayings).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────
// warnrule.ts（AD-02 / R-AD-17：数据项字典同源 + 必填校验 + 零写回）
// ─────────────────────────────────────────────────────────────
describe("warnrule.ts", () => {
  it("getWarnRules：规则映射 + 指标下拉与数据项字典同源（A-AD02-04）", async () => {
    state.handler = (sql) => {
      if (/macro_warn_rule/.test(sql)) {
        return [{
          rule_code: "AL-01", indicator: "CPI", rule_type: "threshold",
          condition_json: JSON.stringify({ or: [{ op: ">", value: 1.2 }] }),
          level: "warn", enabled: true,
        }];
      }
      return [{ id: "cpi", name: "CPI 同比" }];
    };
    const d = await warnrule.getWarnRules();
    expect(d.available).toBe(true);
    expect(d.rules[0]).toMatchObject({ ruleCode: "AL-01", ruleType: "threshold", enabled: true });
    expect(d.rules[0].condition).toEqual({ or: [{ op: ">", value: 1.2 }] });
    expect(d.indicators).toEqual([{ code: "cpi", name: "CPI 同比" }]);
  });

  it("createRule：编号 = 最大编号 + 1（A-AD02-02）", async () => {
    state.handler = (sql) => {
      if (/SELECT rule_code FROM signal.macro_warn_rule/.test(sql)) {
        return [{ rule_code: "AL-01" }, { rule_code: "AL-08" }];
      }
      if (/task.data_item/.test(sql)) return [{ id: "ppi" }];
      return { rowCount: 1 }; // INSERT
    };
    const r = await warnrule.createRule({
      indicator: "PPI", rule_type: "threshold", condition: { or: [{ op: ">", value: 2 }] },
      level: "ref", enabled: true,
    });
    expect(r.ok).toBe(true);
    expect(r.ruleCode).toBe("AL-09");
  });

  it("N-AD02-01：自由填写指标 → 拒绝（不在数据项字典）", async () => {
    state.handler = (sql) => {
      if (/SELECT rule_code FROM signal.macro_warn_rule/.test(sql)) return [];
      if (/task.data_item/.test(sql)) return [{ id: "cpi" }];
      return { rowCount: 0 };
    };
    const r = await warnrule.createRule({
      indicator: "MADE_UP", rule_type: "threshold", condition: { or: [{ op: ">", value: 1 }] },
      level: "warn", enabled: true,
    });
    expect(r.ok).toBe(false);
    expect(r.message).toContain("禁止自由填写");
  });

  it("N-AD02-02：触发条件为空 → 拒绝且规则数不变（无 INSERT 发生）", async () => {
    state.handler = () => [];
    const r = await warnrule.createRule({
      indicator: "CPI", rule_type: "threshold", condition: {}, level: "warn", enabled: true,
    });
    expect(r.ok).toBe(false);
    expect(r.message).toContain("阈值子条件"); // 触发条件为空被拒（文案按规则类型）
  });

  it("validateCondition：五类规则结构校验", () => {
    expect(warnrule.validateCondition("flip", {})).toBeNull();
    expect(warnrule.validateCondition("threshold", { or: [{ op: ">", value: 1 }] })).toBeNull();
    expect(warnrule.validateCondition("threshold", { or: [] })).toContain("阈值");
    expect(warnrule.validateCondition("streak", { op: ">=", value: 50, n: 3 })).toBeNull();
    expect(warnrule.validateCondition("streak", { op: ">=", value: 50 })).toContain("期数");
    expect(warnrule.validateCondition("cum_change", { n: 3, pct: 1 })).toBeNull();
    expect(warnrule.validateCondition("decline", { n: 2 })).toBeNull();
    expect(warnrule.validateCondition("unknown", {})).toContain("未知");
  });

  it("deleteRule / updateRule：零写回（仅触碰 macro_warn_rule 与字典表，D-25）", async () => {
    const seen: string[] = [];
    state.handler = (sql) => {
      seen.push(sql);
      if (/task.data_item/.test(sql)) return [{ id: "cpi" }];
      return { rowCount: 1 };
    };
    const u = await warnrule.updateRule({
      rule_code: "AL-01", indicator: "CPI", rule_type: "threshold",
      condition: { or: [{ op: ">", value: 1.3 }] }, level: "warn", enabled: false,
    });
    const d = await warnrule.deleteRule("AL-09");
    expect(u.ok).toBe(true);
    expect(d.ok).toBe(true);
    // 零写回断言：所有 SQL 只涉及规则表 / 字典表，不出现信号表（N-AD02-03 同源纪律）
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => /macro_warn_rule|task\.data_item/.test(s))).toBe(true);
  });
});
