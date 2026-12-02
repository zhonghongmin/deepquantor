/**
 * AD-02 r4 数据侧终验（task.data_item 同步 + 调度 job_def）· Verifier 独立验证
 *
 * 断言来源（设计基线，非实现自证）：
 *  - 需求文档 P3 §4.5 ⑥：名称可改是用户权利（同步 upsert 不得覆盖已有行 name），
 *    删除判引用只走 data_item.id；
 *  - dq/data/data_item_sync.py：rows / latest_period 必须来自 market.macro_indicator
 *    实库聚合 SQL（硬约束「不造任何数」，禁止硬编码行数/期数）；
 *  - dq/jobs_macro.py：采集收尾同步钩子（macro-indicators / macro-aux / macro-valid）；
 *  - deploy/scheduler/jobs.yaml：任务定义唯一权威——5 条 job，macro-monthly cron
 *    0 4 10-20 * *（04:00 凌晨档，交易时段 09:30–15:00 之外，CronGuard R-AD-1）；
 *  - scripts/register_jobs.py：upsert 写 enabled，register 主流程 cron 守卫
 *    （落交易窗口抛 CronGuardViolation 退出码 2）→ job_def 5 条 enabled=true。
 *
 * 边界：仅本文件；纯静态源码断言（不触库、不 import Python 侧）；不改业务代码。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, ".."); // services/web
const REPO = join(ROOT, "..", ".."); // 仓库根

const syncPy = () => readFileSync(join(REPO, "dq/data/data_item_sync.py"), "utf-8");
const jobsMacroPy = () => readFileSync(join(REPO, "dq/jobs_macro.py"), "utf-8");
const jobsYaml = () => readFileSync(join(REPO, "deploy/scheduler/jobs.yaml"), "utf-8");
const registerPy = () => readFileSync(join(REPO, "scripts/register_jobs.py"), "utf-8");

/** 提取 Python 函数体（def name( → 下一个顶层 def / register_job 之前）。 */
function pyFunc(src: string, name: string): string {
  const i = src.indexOf(`def ${name}(`);
  expect(i, `函数 ${name} 缺失`).toBeGreaterThanOrEqual(0);
  const rest = src.slice(i + 4);
  const j = rest.search(/\ndef |\nregister_job\(/);
  return rest.slice(0, j > 0 ? j + 1 : undefined);
}

describe("data_item_sync.py 同步种子（§4.5 ⑥ + 不造数硬约束）", () => {
  it("upsert 不覆盖已有行 name（名称可改是用户权利）", () => {
    const src = syncPy();
    const upsertAt = src.indexOf('UPSERT_SQL = """');
    expect(upsertAt, "UPSERT_SQL 缺失").toBeGreaterThanOrEqual(0);
    const upsert = src.slice(upsertAt, src.indexOf("def sync_data_items"));
    expect(upsert, "upsert 缺 ON CONFLICT (id)").toContain("ON CONFLICT (id) DO UPDATE SET");
    // DO UPDATE SET 列表不得给 name 赋值（覆盖 / EXCLUDED.name 均算）
    const doUpdate = upsert.slice(upsert.indexOf("DO UPDATE SET"));
    expect(doUpdate, "upsert 覆盖了已有行 name（违反 §4.5 ⑥）").not.toMatch(/^\s*name\s*=/m);
    expect(doUpdate, "upsert 覆盖了已有行 name（EXCLUDED.name）").not.toContain("name = EXCLUDED.name");
  });

  it("rows / latest_period 来自实库聚合 SQL（无硬编码行数/期数）", () => {
    const src = syncPy();
    const aggAt = src.indexOf('AGG_SQL = """');
    expect(aggAt, "AGG_SQL 缺失").toBeGreaterThanOrEqual(0);
    const agg = src.slice(aggAt, src.indexOf('UPSERT_SQL = """'));
    expect(agg, "聚合未从实库 market.macro_indicator 取数").toContain("FROM market.macro_indicator");
    expect(agg, "非按指标码聚合").toContain("GROUP BY indicator_code");
    expect(agg, "rows 非实库 count(*) 聚合").toMatch(/count\(\*\)\s+AS\s+rows/i);
    expect(agg, "latest_period 非实库 max(period) 聚合").toMatch(/max\(period\)\s+AS\s+latest_period/i);
    // 不造数闸门：聚合 SQL 不得硬编码行数/期数（LIMIT 截断 / 字面行数）
    expect(agg, "聚合 SQL 出现 LIMIT（硬编码截断）").not.toMatch(/\bLIMIT\b/i);
    expect(agg, "聚合 SQL 出现硬编码行数/期数字面量").not.toMatch(/\b(46|120)\b/);
  });
});

describe("jobs_macro.py 采集收尾同步钩子", () => {
  it("macro-indicators / macro-aux / macro-valid 三个 handler 收尾调用同步钩子", () => {
    const src = jobsMacroPy();
    expect(src, "同步钩子 _sync_data_items_note 缺失").toContain(
      "def _sync_data_items_note(",
    );
    expect(src, "钩子未调用 sync_data_items").toContain("sync_data_items(conn)");
    for (const fn of ["macro_indicators", "macro_aux", "macro_valid"]) {
      expect(pyFunc(src, fn), `${fn} 收尾未调用同步钩子`).toContain(
        "_sync_data_items_note(conn",
      );
    }
  });
});

describe("jobs.yaml 调度定义（唯一权威）", () => {
  it("含 5 条 job 定义：macro-daily / macro-monthly / macro-indicators / macro-aux / macro-valid", () => {
    const yaml = jobsYaml();
    const keys = [...yaml.matchAll(/^\s{2}- job_key:\s*(\S+)\s*$/gm)].map((m) => m[1]);
    expect(keys, "job 定义须 5 条").toHaveLength(5);
    expect(keys).toEqual([
      "macro-daily", "macro-monthly", "macro-indicators", "macro-aux", "macro-valid",
    ]);
  });

  it("macro-monthly cron 在交易时段外（04:00 凌晨档，保持 10–20 日发布窗口）", () => {
    const yaml = jobsYaml();
    const monthly = yaml.slice(yaml.indexOf("job_key: macro-monthly"),
      yaml.indexOf("job_key: macro-indicators"));
    // 闸门：cron 若回退 10:00（0 10 10-20 * *，落 09:30–15:00 窗口）→ 此正则不匹配即 FAIL
    expect(monthly, "macro-monthly cron 须为 0 4 10-20 * *（04:00，交易时段外）")
      .toMatch(/cron_expr:\s*"0 4 10-20 \* \*"/);
  });

  it("5 条 job 全部 enabled=true（register 后 job_def 5 条启用）", () => {
    const yaml = jobsYaml();
    expect((yaml.match(/^\s{4}enabled:\s*true\s*$/gm) ?? []).length,
      "5 条 job 须全部 enabled: true").toBe(5);
    expect((yaml.match(/enabled:\s*false/g) ?? []).length).toBe(0);
    // 源码断言：register_jobs.py upsert 写 enabled（INSERT / UPDATE 均带）
    const reg = registerPy();
    const insertCols = reg.slice(reg.indexOf("INSERT INTO task.job_def"), reg.indexOf("VALUES"));
    expect(insertCols, "INSERT 缺 enabled 列").toContain("enabled");
    expect(reg, "UPDATE 缺 enabled 赋值").toMatch(/enabled=\{ph\}/);
  });
});
