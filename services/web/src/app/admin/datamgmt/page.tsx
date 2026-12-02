"use client";

import { useEffect, useState } from "react";
import { apiGet, apiPost, apiPut, apiDelete } from "@/lib/api";
import { EmptyState } from "@/components/EmptyState";
import type { ApiResponse } from "@/lib/api";
import type { DataMgmtData, DataItemRow, JobRow, JobHistoryRow } from "@/services/datamgmt";
import type { WarnRuleData, WarnRuleRow } from "@/services/warnrule";
import { RULE_TYPE_TXT, RULE_LEVEL_TXT } from "@/lib/warnrule-meta";

/** P3 数据管理（AD-02 / SC-06 / DL-05）：数据项 / 定时任务两 Tab，唯一数据资产写入口。 */

interface RefRow { usedBy: string; kind: string; note: string | null }

/** 执行历史触发方式文案（P3 规格：自动 / 手动 / 补跑）。 */
const TRIGGER_TXT: Record<string, string> = { auto: "自动", manual: "手动", rerun: "补跑" };

export default function DataMgmtPage() {
  const [tab, setTab] = useState<"items" | "jobs" | "warn">("items");
  const [data, setData] = useState<DataMgmtData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [cat, setCat] = useState("");
  const [freq, setFreq] = useState("");
  const [layer, setLayer] = useState("");
  const [kw, setKw] = useState("");
  const [editing, setEditing] = useState<DataItemRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [refModal, setRefModal] = useState<{ item: DataItemRow; refs: RefRow[] } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<DataItemRow | null>(null);
  // AD-02 定时任务补充能力：「立即执行」确认 + loading 态 / 「执行历史」弹窗（P3 规格 §5.9.3）
  const [confirmRun, setConfirmRun] = useState<JobRow | null>(null);
  const [runningKey, setRunningKey] = useState<string | null>(null);
  const [hist, setHist] = useState<{ job: JobRow; rows: JobHistoryRow[]; loading: boolean; err: string | null } | null>(null);

  const load = () =>
    apiGet<DataMgmtData>("/api/datamgmt/items").then((r: ApiResponse<DataMgmtData>) => {
      if (r.code === 0) { setData(r.data); setErr(null); } else setErr(r.message);
    });
  useEffect(() => { load(); }, []);

  const shown = (data?.items ?? []).filter((i) => {
    if (cat && !i.name.includes(cat.replace("宏观", "")) && !i.name.includes(cat)) return false;
    if (freq && i.freq !== freq) return false;
    if (layer) {
      const m = { 宏观: "macro", 中观: "meso", 微观: "micro" }[layer];
      if (i.factorLayer !== m) return false;
    }
    if (kw && !i.name.includes(kw) && !i.field.includes(kw)) return false;
    return true;
  });

  const askDelete = async (item: DataItemRow) => {
    const r = await apiGet<{ refs: RefRow[] }>(`/api/datamgmt/items/delete?id=${encodeURIComponent(item.id)}`);
    if (r.code === 0 && r.data.refs.length > 0) {
      setRefModal({ item, refs: r.data.refs }); // 分支 A：有引用即拒绝
    } else {
      setConfirmDelete(item); // 分支 B：无引用，二次确认
    }
  };

  const doDelete = async (item: DataItemRow) => {
    const r = await apiDelete("/api/datamgmt/items", { id: item.id });
    setToast(r.message);
    setConfirmDelete(null);
    load();
  };

  // AD-02「立即执行」：POST 触发 dq.cli（route 零写库，job_instance 由 CLI 自写），完成后刷新列表
  const doRun = async (j: JobRow) => {
    setRunningKey(j.jobKey);
    const r = await apiPost<{ jobKey: string; runId: string; exitCode: number | null; detail?: string }>(
      "/api/datamgmt/jobs/run", { jobKey: j.jobKey },
    );
    setRunningKey(null);
    setConfirmRun(null);
    setToast(`${r.message}${r.data?.detail ? ` · ${r.data.detail}` : ""}`);
    load();
  };

  // AD-02「执行历史」：该任务最近 20 条 job_instance（按 started_at 倒序）
  const openHistory = async (j: JobRow) => {
    setHist({ job: j, rows: [], loading: true, err: null });
    const r = await apiGet<{ available: boolean; reason?: string; rows: JobHistoryRow[] }>(
      `/api/datamgmt/jobs/history?job_key=${encodeURIComponent(j.jobKey)}`,
    );
    setHist((h) => (h && h.job.jobKey === j.jobKey
      ? { job: j, rows: r.data?.rows ?? [], loading: false, err: r.code === 0 ? null : r.message }
      : h));
  };

  const fmt = (iso: string) => {
    const d = new Date(iso);
    return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };
  const fmtFull = (iso: string | null) => {
    if (!iso) return "—";
    const d = new Date(iso);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  };
  const fmtMs = (ms: number | null) => (ms == null ? "—" : ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`);

  if (err) {
    return (
      <section>
        <div className="page-h"><b>数据管理</b></div>
        <div className="card"><EmptyState title="数据加载失败" sub={err} />
          <div className="text-center"><button className="btn ghost sm" onClick={() => { setErr(null); load(); }}>重试</button></div>
        </div>
      </section>
    );
  }

  return (
    <section id="datamgmt">
      <div className="tabs">
        <button className={tab === "items" ? "active" : ""} onClick={() => setTab("items")}>数据项</button>
        <button className={tab === "jobs" ? "active" : ""} onClick={() => setTab("jobs")}>定时任务</button>
        <button className={tab === "warn" ? "active" : ""} onClick={() => setTab("warn")}>预警规则</button>
      </div>

      {tab === "items" && (
        <div id="dmTab-items">
          <div className="dl-bar">
            <span className="grp">类别
              <select style={{ minWidth: 120 }} value={cat} onChange={(e) => setCat(e.target.value)}>
                <option value="">全部</option><option>国内宏观</option><option>海外宏观</option>
              </select></span>
            <span className="grp">频率
              <select style={{ minWidth: 96 }} value={freq} onChange={(e) => setFreq(e.target.value)}>
                <option value="">全部</option><option>日频</option><option>周频</option><option>月频</option><option>季频</option>
              </select></span>
            <span className="grp">因子层级
              <select style={{ minWidth: 96 }} value={layer} onChange={(e) => setLayer(e.target.value)}>
                <option value="">全部</option><option>宏观</option><option>中观</option><option>微观</option>
              </select></span>
            <input type="text" placeholder="搜索数据项 / 字段…" style={{ minWidth: 190 }}
              value={kw} onChange={(e) => setKw(e.target.value)} />
            <button className="btn sm" onClick={() => setCreating(true)}>新增数据项</button>
            <span className="right">共 <b>{shown.length}</b> 项{layer === "中观" ? "（中观层尚未接入数据）" : ""}</span>
          </div>
          <div className="card">
            {data?.available && data.items.length === 0 ? (
              <EmptyState title="当前筛选下没有数据项" sub={`数据截至 ${data ? fmt(data.stamp) : "—"}`} />
            ) : (
              <div className="tscroll">
                <table className="stacktable">
                  <thead>
                    <tr>
                      <th>数据项</th><th>字段</th><th>频率</th><th>因子层级</th><th>数据源接口</th>
                      <th>公布时间</th><th>归属任务</th><th>已落库</th><th style={{ textAlign: "right" }}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((i) => (
                      <tr key={i.id}>
                        <td data-l="数据项"><b>{i.name}</b></td>
                        <td data-l="字段" className="mono">{i.field}</td>
                        <td data-l="频率">{i.freq}</td>
                        <td data-l="因子层级">
                          {i.factorLayer ? { macro: "宏观", meso: "中观", micro: "微观" }[i.factorLayer] ?? i.factorLayer : "—"}
                        </td>
                        <td data-l="数据源接口" className="mono">{i.api ?? "—"}</td>
                        <td data-l="公布时间">{i.publishSlot ?? "—"}</td>
                        <td data-l="归属任务">{i.jobCode ?? "未挂载"}</td>
                        <td data-l="已落库">{i.rows > 0 ? `${i.rows} 行` : "—"}</td>
                        <td data-l="操作" style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                          <button className="btn ghost sm" onClick={() => setEditing(i)}>编辑</button>{" "}
                          <button className="btn ghost sm" onClick={() => askDelete(i)}>删除</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === "jobs" && (
        <div id="dmTab-jobs">
          <div className="dl-bar">
            <span className="right">共 <b>{data?.jobs.length ?? 0}</b> 个任务 · 同机构同时点发布的数据项归为一个任务</span>
          </div>
          <div className="card">
            {(data?.jobs.length ?? 0) === 0 ? (
              <EmptyState title="暂无定时任务" sub="任务定义唯一权威为 deploy/scheduler/jobs.yaml，经 register_jobs.py 登记" />
            ) : (
              <div className="tscroll">
                <table className="stacktable">
                  <thead>
                    <tr>
                      <th>任务</th><th>发布机构</th><th>覆盖数据项</th><th>执行时点</th>
                      <th>下次执行</th><th>最近执行</th><th style={{ textAlign: "right" }}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data?.jobs ?? []).map((j: JobRow) => (
                      <tr key={j.jobKey}>
                        <td data-l="任务"><b>{j.jobName}</b> <span className="mono">{j.jobKey}</span></td>
                        <td data-l="发布机构">—</td>
                        <td data-l="覆盖数据项">—</td>
                        <td data-l="执行时点" className="mono">{j.cronExpr ?? "—"}</td>
                        <td data-l="下次执行">—</td>
                        <td data-l="最近执行">
                          {j.lastRun ? (
                            <>
                              <span className={`tag ${j.lastRun.status === "success" ? "ok" : "bad"}`}>{j.lastRun.status}</span>{" "}
                              <span className="mono">{j.lastRun.endedAt ? fmt(j.lastRun.endedAt) : "—"}</span>
                            </>
                          ) : "—"}
                        </td>
                        <td data-l="操作" style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                          {/* 「编辑」（启停/改 cron）属 AD-02 另一验收面，本轮不做，保留占位 */}
                          <button className="btn ghost sm">编辑</button>{" "}
                          <button className="btn ghost sm" onClick={() => openHistory(j)}>执行历史</button>{" "}
                          <button className="btn ghost sm" disabled={runningKey === j.jobKey}
                            onClick={() => setConfirmRun(j)}>
                            {runningKey === j.jobKey ? "执行中…" : "立即执行"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === "warn" && <WarnRuleTab />}

      {toast && (
        <div className="foot-note" onClick={() => setToast(null)} style={{ cursor: "pointer" }}>{toast}</div>
      )}

      {/* 新增/编辑弹窗 */}
      {(creating || editing) && (
        <ItemForm
          initial={editing}
          onClose={() => { setCreating(false); setEditing(null); }}
          onSaved={() => { setCreating(false); setEditing(null); setToast("已保存"); load(); }}
        />
      )}

      {/* DL-07 分支 A：被引用即拒绝，仅「我知道了」 */}
      {refModal && (
        <div className="card" style={{ position: "fixed", inset: "20% 30%", zIndex: 50, overflow: "auto" }}>
          <h3>无法删除：数据项仍被引用</h3>
          <p className="foot-note">
            「{refModal.item.name}」正被 {refModal.refs.length} 个使用方引用，直接删除会导致其运行失败或结果失真。
            请先到「策略与因子」页解除引用，再删除。
          </p>
          <table className="stacktable">
            <thead><tr><th>引用方</th><th>类型</th><th>用途</th></tr></thead>
            <tbody>
              {refModal.refs.map((r, k) => (
                <tr key={k}>
                  <td data-l="引用方">{r.usedBy}</td>
                  <td data-l="类型"><span className="tag gray">{r.kind === "strategy" ? "策略" : "报表"}</span></td>
                  <td data-l="用途">{r.note ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="text-center mt-3">
            <button className="btn ghost" onClick={() => setRefModal(null)}>我知道了</button>
          </div>
        </div>
      )}

      {/* DL-08 分支 B：先列删除范围再确认 */}
      {confirmDelete && (
        <div className="card" style={{ position: "fixed", inset: "26% 32%", zIndex: 50 }}>
          <h3>删除数据项及其数据</h3>
          <p>「{confirmDelete.name}」（编码 {confirmDelete.id}）删除后不可逆：</p>
          <ul className="text-[13px] text-muted list-disc pl-5">
            <li>历史数据 <b className="red">{confirmDelete.rows} 条</b>（库内全部期次）</li>
            <li>运行日志（仅该数据项相关记录）</li>
            <li>采集任务本身保留，仅移除该项</li>
          </ul>
          <p className="foot-note">
            <b>删除后该项不再采集，历史期次无法回滚。</b>建议先确认下游无其他系统依赖此数据。
          </p>
          <div className="flex gap-2 justify-end">
            <button className="btn ghost" onClick={() => setConfirmDelete(null)}>取消</button>
            <button className="btn" style={{ background: "var(--red)" }} onClick={() => doDelete(confirmDelete)}>
              确认删除并清除数据
            </button>
          </div>
        </div>
      )}
      {/* AD-02「立即执行」：确认弹窗（显示任务名）→ POST /api/datamgmt/jobs/run */}
      {confirmRun && (
        <div className="card" style={{ position: "fixed", inset: "30% 32%", zIndex: 50 }}>
          <h3>立即执行 · {confirmRun.jobName}</h3>
          <p>
            确认立即触发 <b className="mono">{confirmRun.jobKey}</b>？
            将以手动方式（trigger=manual、操作人 admin-web）执行一次采集，
            状态 / 退出码 / 日志摘要由 CLI 自写 <span className="mono">task.job_instance</span>，
            结果可在「执行历史」中查看。
          </p>
          <div className="flex gap-2 justify-end mt-3">
            <button className="btn ghost" onClick={() => setConfirmRun(null)}>取消</button>
            <button className="btn" disabled={runningKey === confirmRun.jobKey}
              onClick={() => doRun(confirmRun)}>
              {runningKey === confirmRun.jobKey ? "执行中…" : "确认执行"}
            </button>
          </div>
        </div>
      )}

      {/* AD-02「执行历史」：job_instance 最近 20 条（触发方式/起止时间/耗时/退出码/状态/重试/操作人/日志摘要） */}
      {hist && (
        <div className="card" style={{ position: "fixed", inset: "10% 16%", zIndex: 50, overflow: "auto" }}>
          <div className="flex items-center justify-between">
            <h3>执行历史 · {hist.job.jobName} <span className="mono">{hist.job.jobKey}</span></h3>
            <button aria-label="关闭" className="btn ghost sm" onClick={() => setHist(null)} style={{ border: "none" }}>×</button>
          </div>
          {hist.loading ? (
            <EmptyState title="加载中…" />
          ) : hist.err ? (
            <EmptyState title="执行历史加载失败" sub={hist.err} />
          ) : hist.rows.length === 0 ? (
            <EmptyState title="暂无执行记录" sub={`任务 ${hist.job.jobKey} 尚无 job_instance 记录`} />
          ) : (
            <div className="tscroll">
              <table className="stacktable">
                <thead>
                  <tr>
                    <th>触发方式</th><th>开始时间</th><th>结束时间</th><th>耗时</th>
                    <th>退出码</th><th>状态</th><th>重试</th><th>操作人</th><th>日志摘要</th>
                  </tr>
                </thead>
                <tbody>
                  {hist.rows.map((r, k) => (
                    <tr key={r.runId || k}>
                      <td data-l="触发方式">
                        <span className={`tag ${r.triggerType === "auto" ? "gray" : "ok"}`}>
                          {TRIGGER_TXT[r.triggerType] ?? r.triggerType}
                        </span>
                      </td>
                      <td data-l="开始时间" className="mono">{fmtFull(r.startedAt)}</td>
                      <td data-l="结束时间" className="mono">{fmtFull(r.endedAt)}</td>
                      <td data-l="耗时" className="mono">{fmtMs(r.durationMs)}</td>
                      <td data-l="退出码" className="mono">{r.exitCode ?? "—"}</td>
                      <td data-l="状态">
                        <span className={`tag ${r.status === "success" ? "ok" : r.status === "running" ? "gray" : "bad"}`}>{r.status}</span>
                      </td>
                      <td data-l="重试">{r.retryCnt}</td>
                      <td data-l="操作人">{r.operator ?? "—"}</td>
                      <td data-l="日志摘要" className="mono" style={{ maxWidth: 360, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={r.logSummary ?? ""}>
                        {(r.logSummary ?? "").slice(0, 80) || "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function ItemForm({ initial, onClose, onSaved }: {
  initial: DataItemRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState({
    id: initial?.id ?? "",
    name: initial?.name ?? "",
    freq: initial?.freq ?? "月频",
    factor_layer: initial?.factorLayer ?? "",
    api: initial?.api ?? "",
    publish_slot: initial?.publishSlot ?? "",
    job_code: initial?.jobCode ?? "",
  });
  const [msg, setMsg] = useState<string | null>(null);

  const save = async () => {
    const r = await apiPost("/api/datamgmt/items", form);
    if (r.code === 0) onSaved();
    else setMsg(r.message);
  };

  return (
    <div className="card" style={{ position: "fixed", inset: "18% 34%", zIndex: 50 }}>
      <h3>{initial ? `编辑数据项 · ${initial.name}` : "新增数据项"}</h3>
      <div className="grid gap-2 text-[13px]">
        <label>数据项名 * <input className="w-full" type="text" value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
        <label>频率 *
          <select className="w-full" value={form.freq} onChange={(e) => setForm({ ...form, freq: e.target.value })}>
            <option>日频</option><option>周频</option><option>月频</option><option>季频</option>
          </select></label>
        <label>因子层级 *
          <select className="w-full" value={form.factor_layer} onChange={(e) => setForm({ ...form, factor_layer: e.target.value })}>
            <option value="">— 请选择（必填）—</option>
            <option value="macro">宏观</option><option value="meso">中观</option><option value="micro">微观</option>
          </select></label>
        <label>数据源接口 <input className="w-full" type="text" value={form.api}
          onChange={(e) => setForm({ ...form, api: e.target.value })} /></label>
        <label>公布时间 <input className="w-full" type="text" value={form.publish_slot}
          onChange={(e) => setForm({ ...form, publish_slot: e.target.value })} /></label>
        <label>归属定时任务 <input className="w-full" type="text" value={form.job_code}
          onChange={(e) => setForm({ ...form, job_code: e.target.value })} /></label>
      </div>
      {msg && <p className="foot-note" style={{ color: "var(--red)" }}>{msg}</p>}
      <div className="flex gap-2 justify-end mt-3">
        <button className="btn ghost" onClick={onClose}>取消</button>
        <button className="btn" onClick={save}>保存</button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// AD-02 预警规则配置（R-AD-17）：增删改 + 数据项下拉同源 + 必填校验
// 零写回（D-25）：仅写 signal.macro_warn_rule，与信号库隔离
// ─────────────────────────────────────────────────────────────

/** 触发条件人类可读文本（效果图语义：阈值突破=比较符+数值；连续期/连续变化=期数+条件）。
 *  结构化 condition_json 原样存储不变（预警引擎不受影响），仅展示层转换。 */
/** 比较符号 → 展示符号（效果图口径：≥ / ≤）。 */
const OPSYM: Record<string, string> = { ">=": "≥", "<=": "≤", ">": ">", "<": "<" };
const normOp = (op: string) =>
  op === "≥" ? ">=" : op === "≤" ? "<=" : op;

/** condition JSON → 人类可读文本（表格摘要 + 编辑弹窗回显共用）。 */
function conditionToText(ruleType: string, c: Record<string, unknown>): string {
  const f = (v: unknown) => (typeof v === "number" ? `${v}` : String(v ?? ""));
  if (ruleType === "threshold") {
    const or = Array.isArray(c.or) ? (c.or as Record<string, unknown>[]) : [];
    return or.length
      ? or.map((x) => `${OPSYM[String(x.op)] ?? String(x.op)} ${f(x.value)}`).join(" 或 ")
      : "";
  }
  if (ruleType === "streak") return `连续 ${f(c.n)} 期 ${OPSYM[String(c.op)] ?? String(c.op)} ${f(c.value)}`;
  if (ruleType === "flip") return "由正转负 / 由负转正";
  if (ruleType === "cum_change") return `连续 ${f(c.n)} 期累计上行 ≥ ${f(c.pct)}%`;
  if (ruleType === "decline") return `连续 ${f(c.n)} 期回落`;
  return "";
}

/** 各类型触发条件输入框动态 placeholder（效果图：单行文本输入）。 */
const COND_PLACEHOLDER: Record<string, string> = {
  threshold: "如：≥ 1.2",
  streak: "如：连续 3 期 ≥ 50",
  cum_change: "如：连续 3 期累计上行 ≥ 1%",
  decline: "如：连续 2 期回落",
  flip: "如：由正转负 / 由负转正",
};

/**
 * 触发条件文本 → 结构化 condition JSON（存储结构不变，预警引擎不受影响）。
 * 解析失败返回错误文案（提示具体格式示例），由调用方拒绝保存，不做静默兜底。
 * 解析口径覆盖初始 8 条种子规则常见写法：≥/≤/>/</「突破 X%」、连续 N 期 op X、
 * 连续 N 期累计上行 op X%、连续 N 期（同比）回落、符号翻转任意说明文本。
 */
function textToCondition(ruleType: string, text: string): Record<string, unknown> | string {
  const t = text.trim();
  const fail = (example: string) =>
    `无法解析触发条件「${t || "空"}」，请按格式填写，如：${example}`;
  const num = "-?\\d+(?:\\.\\d+)?";
  if (ruleType === "flip") return {}; // 符号翻转无参数（validateCondition 放行空对象）
  if (ruleType === "threshold") {
    // 逐条拆分（或 / or / 分号 / 逗号），每条提取 op 与数值；「突破 X%」视为 > X
    const parts = t.split(/\s*(?:或|或者|or|OR|；|;|，)\s*/i).filter(Boolean);
    const or: { op: string; value: number }[] = [];
    for (const p of parts) {
      const m = new RegExp(`(?:突破|单期|达到|超过)?\\s*(>=|<=|≥|≤|>|<)\\s*(${num})\\s*%?`).exec(p);
      if (m) { or.push({ op: normOp(m[1]), value: Number(m[2]) }); continue; }
      const b = new RegExp(`突破\\s*(${num})\\s*%?`).exec(p);
      if (b) { or.push({ op: ">", value: Number(b[1]) }); continue; }
      return fail("≥ 1.2 或 < 49.5 或 > 50.5（阈值突破可写「突破 1.2%」）");
    }
    if (!or.length) return fail("≥ 1.2 或 < 49.5 或 > 50.5");
    return { or };
  }
  if (ruleType === "streak") {
    const m = new RegExp(`连续\\s*(\\d+)\\s*期\\s*(>=|<=|≥|≤|>|<)\\s*(${num})\\s*%?`).exec(t);
    if (!m) return fail("连续 3 期 ≥ 50");
    return { op: normOp(m[2]), value: Number(m[3]), n: Number(m[1]) };
  }
  if (ruleType === "cum_change") {
    const m = new RegExp(
      `连续\\s*(\\d+)\\s*期\\s*(?:累计|同比)?\\s*(上行|涨幅|上升|回落|下行|下降)?\\s*(>=|<=|≥|≤|>|<)?\\s*(${num})\\s*%?(?:pct|个百分点)?`,
    ).exec(t);
    if (!m || !m[4]) return fail("连续 3 期累计上行 ≥ 1%");
    if (m[2] && !/^(上行|涨幅|上升)$/.test(m[2]))
      return fail("连续 3 期累计上行 ≥ 1%（连续回落请选「连续回落」类型）");
    return { n: Number(m[1]), pct: Number(m[4]) };
  }
  if (ruleType === "decline") {
    const m = /连续\s*(\d+)\s*期/.exec(t);
    if (!m) return fail("连续 2 期回落（或：连续 2 期同比回落）");
    return { n: Number(m[1]) };
  }
  return fail("连续 3 期 ≥ 50");
}

/** 触发条件摘要（表格展示）。 */
function condSummary(r: WarnRuleRow): string {
  return conditionToText(r.ruleType, r.condition);
}

function WarnRuleTab() {
  const [data, setData] = useState<WarnRuleData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<WarnRuleRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [confirmDel, setConfirmDel] = useState<WarnRuleRow | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const load = () =>
    apiGet<WarnRuleData>("/api/datamgmt/warnrules").then((r: ApiResponse<WarnRuleData>) => {
      if (r.code === 0) { setData(r.data); setErr(null); } else setErr(r.message);
    });
  useEffect(() => { load(); }, []);

  const toggle = async (r: WarnRuleRow) => {
    // 启停即时生效（R-AD-17）：走编辑入口，仅翻转 enabled
    const res = await apiPut("/api/datamgmt/warnrules", {
      rule_code: r.ruleCode, indicator: r.indicator, rule_type: r.ruleType,
      condition: r.condition, level: r.level, enabled: !r.enabled,
    });
    setToast(res.message);
    load();
  };

  const doDelete = async (r: WarnRuleRow) => {
    const res = await apiDelete("/api/datamgmt/warnrules", { rule_code: r.ruleCode });
    setToast(res.message);
    setConfirmDel(null);
    load();
  };

  if (err) return <div className="card"><EmptyState title="规则加载失败" sub={err} /></div>;

  const rules = data?.rules ?? [];
  return (
    <div id="dmTab-warn">
      <div className="dl-bar">
        <span className="grp">指标 / 细项只能从已接入数据项中选择（与数据项 Tab 同源），自由填写会被拒绝</span>
        <button className="btn sm" onClick={() => setCreating(true)}>新增规则</button>
        <span className="right">共 <b>{rules.length}</b> 条规则 · 启停即时生效</span>
      </div>
      <div className="card">
        {rules.length === 0 ? (
          <EmptyState title="暂无预警规则" sub="规则表未初始化或已被清空 · 初始应含 AL-01~08" />
        ) : (
          <div className="tscroll">
            <table className="stacktable">
              <thead>
                <tr>
                  <th>编号</th><th>指标 / 细项</th><th>规则类型</th><th>触发条件</th>
                  <th>级别</th><th>启用</th><th style={{ textAlign: "right" }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {rules.map((r) => {
                  const ind = data?.indicators.find((x) => x.code.toUpperCase() === r.indicator.toUpperCase());
                  return (
                    <tr key={r.ruleCode}>
                      <td data-l="编号" className="mono"><b>{r.ruleCode}</b></td>
                      <td data-l="指标 / 细项">{ind ? ind.name : r.indicator}</td>
                      <td data-l="规则类型">{RULE_TYPE_TXT[r.ruleType] ?? r.ruleType}</td>
                      <td data-l="触发条件" className="mono">{condSummary(r)}</td>
                      <td data-l="级别">
                        <span className={`tag ${r.level === "warn" ? "bad" : r.level === "ref" ? "ok" : "gray"}`}>
                          {RULE_LEVEL_TXT[r.level] ?? r.level}
                        </span>
                      </td>
                      <td data-l="启用">
                        <button className="btn ghost sm" onClick={() => toggle(r)}>
                          {r.enabled ? "已启用" : "已停用"}
                        </button>
                      </td>
                      <td data-l="操作" style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        <button className="btn ghost sm" onClick={() => setEditing(r)}>编辑</button>{" "}
                        <button className="btn ghost sm" onClick={() => setConfirmDel(r)}>删除</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {(creating || editing) && (
        <RuleForm
          initial={editing}
          indicators={data?.indicators ?? []}
          onClose={() => { setCreating(false); setEditing(null); }}
          onSaved={() => { setCreating(false); setEditing(null); setToast("已保存"); load(); }}
        />
      )}

      {confirmDel && (
        <div className="card" style={{ position: "fixed", inset: "30% 34%", zIndex: 50 }}>
          <h3>删除预警规则</h3>
          <p>
            确认删除 <b className="mono">{confirmDel.ruleCode}</b>
            （{RULE_TYPE_TXT[confirmDel.ruleType] ?? confirmDel.ruleType}）？删除后该编号不再命中，
            历史命中日志保留。不可恢复。
          </p>
          <div className="flex gap-2 justify-end mt-3">
            <button className="btn ghost" onClick={() => setConfirmDel(null)}>取消</button>
            <button className="btn" style={{ background: "var(--red)" }} onClick={() => doDelete(confirmDel)}>
              确认删除
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

type Condition = Record<string, unknown>;

function RuleForm({ initial, indicators, onClose, onSaved }: {
  initial: WarnRuleRow | null;
  indicators: { code: string; name: string }[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState({
    indicator: initial?.indicator ?? "",
    rule_type: initial?.ruleType ?? "threshold",
    level: initial?.level ?? "warn",
    enabled: initial?.enabled ?? true,
  });
  // 触发条件（效果图：单行文本框；编辑时由 condition JSON 回显，保存时解析回结构化存储）
  const [cond, setCond] = useState<string>(() =>
    initial ? conditionToText(initial.ruleType, initial.condition) : "");
  const [msg, setMsg] = useState<string | null>(null);

  // 规则类型下拉以效果图为准（阈值突破/阈值/连续期/连续变化/符号翻转）；
  // 「阈值」内部映射 threshold（与阈值突破同构型）；「连续回落」不在下拉集合中，
  // 仅编辑既有 decline 规则时临时追加并选中（保存保持 decline，不静默改类型）。
  const typeOpts: { label: string; type: string }[] = [
    { label: "阈值突破", type: "threshold" },
    { label: "阈值", type: "threshold" },
    { label: "连续期", type: "streak" },
    { label: "连续变化", type: "cum_change" },
    { label: "符号翻转", type: "flip" },
  ];
  if (initial?.ruleType === "decline") typeOpts.push({ label: RULE_TYPE_TXT["decline"], type: "decline" });
  const curTypeLabel = typeOpts.find((o) => o.type === form.rule_type)?.label ?? form.rule_type;

  const changeType = (label: string) => {
    const opt = typeOpts.find((o) => o.label === label);
    if (!opt) return;
    setForm({ ...form, rule_type: opt.type });
    setCond(""); // 换类型后条件格式不同，清空待重新填写
  };

  const save = async () => {
    // N-AD02-01/02 前置校验（后端仍强校验）：指标必选、触发条件必填且可解析
    if (!form.indicator) { setMsg("请选择指标 / 细项。"); return; }
    if (!cond.trim()) { setMsg("请填写触发条件。"); return; }
    const parsed = textToCondition(form.rule_type, cond);
    if (typeof parsed === "string") { setMsg(parsed); return; } // 解析失败 → 提示格式示例并拒绝保存
    const payload = { ...form, condition: parsed };
    const res = initial
      ? await apiPut<{ ruleCode?: string }>("/api/datamgmt/warnrules", { rule_code: initial.ruleCode, ...payload })
      : await apiPost<{ ruleCode?: string }>("/api/datamgmt/warnrules", payload);
    if (res.code === 0) onSaved();
    else setMsg(res.message);
  };

  // 历史规则指标不在字典 → 下拉回显原编码，可编辑时重新选择（保留原引用，不造名）
  const histMissing = !!initial && !indicators.some((i) => i.code.toUpperCase() === initial.indicator.toUpperCase());

  return (
    <div className="card" style={{ position: "fixed", inset: "12% 28%", zIndex: 50, overflow: "auto" }}>
      {/* 弹窗按效果图（#datamgmt openModal）：标题行 + × 关闭，底部取消 / 保存；不设编号横幅 */}
      <div className="flex items-center justify-between">
        <h3>{initial ? `编辑预警规则 · ${initial.ruleCode}` : "新增预警规则"}</h3>
        <button aria-label="关闭" className="btn ghost sm" onClick={onClose} style={{ border: "none" }}>×</button>
      </div>
      <div className="grid gap-2 text-[13px]">
        <label>指标 / 细项 *
          <select className="w-full" value={form.indicator}
            onChange={(e) => setForm({ ...form, indicator: e.target.value })}>
            <option value="">请选择已有数据项</option>
            {/* 指标 / 细项显示已接入数据项名（N-AD02-01：与数据项 Tab 同源字典） */}
            {indicators.map((i) => <option key={i.code} value={i.code}>{i.name}</option>)}
            {histMissing && <option value={initial!.indicator}>{initial!.indicator}</option>}
          </select></label>
        <label>规则类型
          <select className="w-full" value={curTypeLabel}
            onChange={(e) => changeType(e.target.value)}>
            {typeOpts.map((o) => <option key={o.label} value={o.label}>{o.label}</option>)}
          </select></label>
        {/* 触发条件（效果图：单行文本输入框，* 必填；保存时解析为结构化 condition） */}
        <label>触发条件 *
          <input className="w-full" type="text" value={cond}
            placeholder={COND_PLACEHOLDER[form.rule_type] ?? "如：连续 3 期 ≥ 50"}
            onChange={(e) => setCond(e.target.value)} /></label>
        <label>级别
          <select className="w-full" value={form.level} onChange={(e) => setForm({ ...form, level: e.target.value })}>
            {Object.entries(RULE_LEVEL_TXT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select></label>
        <label>启用
          <select className="w-full" value={form.enabled ? "1" : "0"}
            onChange={(e) => setForm({ ...form, enabled: e.target.value === "1" })}>
            <option value="1">启用</option>
            <option value="0">停用</option>
          </select></label>
      </div>
      {/* 底部固定隔离说明（效果图 alertRuleForm mtip，逐字对齐；新增时末尾追加编号说明） */}
      <p className="mtip">
        指标 / 细项仅可从已接入的数据项中选择；规则命中后只在宏观数据观察页生成提醒日志，不写回 macro_signal。
        {!initial && "保存后自动分配新编号。"}
      </p>
      {msg && <p className="foot-note" style={{ color: "var(--red)" }}>{msg}</p>}
      <div className="flex gap-2 justify-end mt-3">
        <button className="btn ghost" onClick={onClose}>取消</button>
        <button className="btn" onClick={save}>保存</button>
      </div>
    </div>
  );
}
