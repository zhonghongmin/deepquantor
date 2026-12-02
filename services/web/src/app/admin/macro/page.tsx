"use client";

import { useEffect, useState } from "react";
import { apiGet, apiPost } from "@/lib/api";
import { EmptyState } from "@/components/EmptyState";
import type { ApiResponse } from "@/lib/api";
import type { DimSeries, MacroData, ValidItem } from "@/services/macro";

/** P10 宏观数据观察页（AD-10 两区稿，PRD §5.9.3 P10）：页头（数据截至/批次）
 *  + ① 数据支撑 + ② 指标监控预警命中日志，自上而下单列。
 *  ①当前结论（周期/配置）、④预测信号、⑤周期回溯整体删除，不留占位。
 *  只读展示副本：不写 macro_signal、不触发 confidence_delta、不触发调仓（D-19）；
 *  走势近 6 期真实落库，缺期断开，不补零/不填前值/不外推；
 *  方向只在主指标末值处以箭头呈现（now-arrow），标题行右侧为发布时点（dt-lag），
 *  不设「上行 / 下行 / 走平」方向文案标签（展示口径 R-AD-18），无来源脚注。 */

const DIM_META: Record<
  string,
  { name: string; cls: string; color: string; icon: string; keyLabel: string; unit: string; lag: string; cal: string }
> = {
  growth: { name: "增长", cls: "econ", color: "#0ea5e9", icon: "经", keyLabel: "制造业 PMI", unit: "", lag: "次月 1 日", cal: "当月值" },
  inflation: { name: "通胀", cls: "inf", color: "#f59e0b", icon: "胀", keyLabel: "CPI 同比", unit: "%", lag: "次月 9 日", cal: "当月同比" },
  money: { name: "货币", cls: "mon", color: "#6366f1", icon: "币", keyLabel: "M2 同比", unit: "%", lag: "次月 11–13 日", cal: "当月同比" },
  credit: { name: "信用", cls: "cred", color: "#10b981", icon: "信", keyLabel: "社融存量 同比", unit: "%", lag: "次月 10–15 日", cal: "当月同比" },
};

/** 验证层 6 项卡图标（复用维度色，数字编号）。 */
const VALID_CLS: Record<string, string> = {
  ppi: "inf", profit: "econ", fai: "econ", retail: "econ", indva: "econ", trade: "cred",
};

/** 同比口径徽标（需求文档 §5.9.3 口径表 2026-12-02）：官方有当月口径 → 「当月同比」；
 *  官方仅发累计（固投 / 工业利润）→ 「累计同比」实心琥珀徽标（#f59e0b 底深色字），防当月/累计误读。 */
const CAL_META: Record<string, string> = {
  ppi: "当月同比", profit: "累计同比", fai: "累计同比",
  retail: "当月同比", indva: "当月同比", trade: "当月同比",
};

/** 验证层 6 项静态骨架（PRD §5.9.3 P10 表）：SSR 无数据时也渲染卡片结构，
 *  数据由服务层填充；缺数 → 「待发布」空态，不造数。 */
const VALID_META: { key: string; name: string; source: string; lag: string }[] = [
  // source 仅留服务层口径说明（nbs_esdata / customs，2026-11-30 校正），卡片不展示
  { key: "ppi", name: "PPI 同比及细项", source: "nbs_esdata「工业生产者出厂价格指数」", lag: "次月 9–10 日" },
  { key: "profit", name: "工业企业利润", source: "nbs_esdata「工业企业主要经济指标」", lag: "次月 27 日" },
  { key: "fai", name: "固定资产投资", source: "nbs_esdata「按行业分固定资产投资增速」", lag: "次月 15–19 日" },
  { key: "retail", name: "社会消费品零售", source: "nbs_esdata「社会消费品零售总额 / 按消费类型分」", lag: "次月 15–19 日" },
  { key: "indva", name: "工业增加值", source: "nbs_esdata「按三大门类分工业增加值增长速度」", lag: "次月 15–19 日" },
  { key: "trade", name: "进出口（美元）", source: "nbs_esdata「货物进出口总额」；分国别/分商品 customs 兜底", lag: "次月 7 日" },
];

/** 真实序列折线（渐变面积 + 折线 + 端点）：消费期次 p，相邻期不连续即分段断开，
 *  段间不直连、不补点（N-AD13-02）。稀疏（≤10 期）逐期标注；密集只标最大/最小值。 */
function Spark({ vals, periods, color, dec, unit }: {
  vals: number[]; periods: string[]; color: string; dec: number; unit: string;
}) {
  if (vals.length < 2) return null;
  const W = 300, H = 56, padT = 17, padB = 8, padLR = 9;
  const mn = Math.min(...vals), mx = Math.max(...vals), rng = mx - mn || 1;
  const X = (i: number) => padLR + (i * (W - padLR * 2)) / (vals.length - 1);
  const Y = (v: number) => H - padB - ((v - mn) / rng) * (H - padT - padB);
  const pts = vals.map((v, i) => [X(i), Y(v)] as const);

  // 相邻期次（YYYY-MM）相差恰好 1 个月才连；缺期处另起路径，不生成任何中间点。
  const isAdjacent = (a: string, b: string): boolean => {
    const [ay, am] = a.split("-").map(Number);
    const [by, bm] = b.split("-").map(Number);
    if (![ay, am, by, bm].every(Number.isFinite)) return false;
    return by * 12 + bm === ay * 12 + am + 1;
  };
  // 连续段只由真实落库点构成；段与段之间不连线。
  const segments: { from: number; to: number }[] = [];
  let from = 0;
  for (let i = 1; i < vals.length; i++) {
    if (!isAdjacent(periods[i - 1] ?? "", periods[i] ?? "")) {
      segments.push({ from, to: i - 1 });
      from = i;
    }
  }
  segments.push({ from, to: vals.length - 1 });
  const paths = segments.map(({ from: s, to: e }) => {
    const segLine = pts.slice(s, e + 1)
      .map(([x, y], k) => `${k ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`)
      .join(" ");
    const segArea = `${segLine} L${pts[e][0].toFixed(1)} ${H} L${pts[s][0].toFixed(1)} ${H} Z`;
    return { segLine, segArea };
  });
  const gid = `sg-${color.replace("#", "")}`;
  // 标注点：稀疏全标（除末值，末值在 spk-now 展示）；密集只标最大/最小两处
  const markIdx = vals.length <= 10
    ? vals.map((_, i) => i).filter((i) => i !== vals.length - 1)
    : vals.reduce<{ im: number; ix: number }>(
        (acc, v, i) => ({
          im: v < vals[acc.im] ? i : acc.im,
          ix: v > vals[acc.ix] ? i : acc.ix,
        }),
        { im: 0, ix: 0 },
      );
  const marks: number[] = Array.isArray(markIdx)
    ? markIdx
    : ([markIdx.im, markIdx.ix] as number[]).filter((i, k, a) => a.indexOf(i) === k && vals[i] !== vals[vals.length - 1]);
  return (
    <svg className="spk" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity=".24" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {paths.map((p, i) => <path key={`a${i}`} d={p.segArea} fill={`url(#${gid})`} />)}
      {paths.map((p, i) => (
        <path key={`l${i}`} d={p.segLine} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round"
          vectorEffect="non-scaling-stroke" />
      ))}
      {marks.map((i) => (
        <text key={i} x={pts[i][0].toFixed(1)} y={(pts[i][1] - 5).toFixed(1)}
          textAnchor={i === 0 ? "start" : i === vals.length - 1 ? "end" : "middle"}
          fontSize="9" fontWeight="500" fill="#94a3b2">
          {vals[i].toFixed(dec)}{unit}
        </text>
      ))}
      <circle cx={pts[0][0].toFixed(1)} cy={pts[0][1].toFixed(1)} r="2.8" fill="#fff" stroke="#c3cedb" strokeWidth="1.6" />
      <circle cx={pts[pts.length - 1][0].toFixed(1)} cy={pts[pts.length - 1][1].toFixed(1)} r="3.4" fill={color} stroke="#fff" strokeWidth="1.8" />
    </svg>
  );
}

/** 方向仅箭头（末值 vs 前值，真实相邻两期）；无变化量文案、无「环比」。 */
function dirArrow(vals: number[]): { ch: string; cls: string } {
  if (vals.length < 2) return { ch: "→", cls: "flat" };
  const p = vals[vals.length - 2], c = vals[vals.length - 1];
  return c > p ? { ch: "↑", cls: "up" } : c < p ? { ch: "↓", cls: "dn" } : { ch: "→", cls: "flat" };
}

/** 密集序列均匀抽样刻度（含首尾，n 个；用于近 10 年走势的 x 轴标注）。 */
function sampleTicks(arr: { p: string }[], n: number): { p: string }[] {
  if (arr.length <= n) return arr;
  const out = new Map<string, { p: string }>();
  for (let k = 0; k < n; k++) {
    const x = arr[Math.round((k * (arr.length - 1)) / (n - 1))];
    out.set(x.p, x);
  }
  return [...out.values()];
}

/** 维度卡（核心 4 卡与验证层 6 项同款展开卡）：标题行右侧公布时点 +
 *  主指标末值（右侧同色箭头）+ 细项近 6 期。 */
function DimCard({ children, name, cls, icon, series, dec, unit, pendingSub, lag, asOf, color = "#0060c0", cal }: {
  children?: React.ReactNode;
  name: string;
  cls: string;
  icon: string;
  series?: DimSeries;
  dec?: number;
  unit?: string;
  pendingSub?: string;
  lag?: string;
  asOf?: string | null;
  color?: string;
  /** 同比口径徽标（§5.9.3 口径表 2026-12-02）：当月值 / 当月同比 / 累计同比（文案从简，官方仅发累计见口径表）。 */
  cal?: string;
}) {
  const vals = series?.values.map((x) => x.v) ?? [];
  const hasLine = vals.length >= 2;
  const last = vals[vals.length - 1];
  const arrow = dirArrow(vals);
  return (
    <div className="card dim">
      <div className="dim-top">
        <span className={`dim-ic ${cls}`}>{icon}</span>
        <span className="dt-nm">{name}</span>
        {cal && <span className={`cal-badge${cal.startsWith("累计") ? " cum" : ""}`}>{cal}</span>}
        {lag && <span className="dt-lag">{lag}</span>}
      </div>
      {!hasLine ? (
        <EmptyState title={pendingSub ?? "待数据落库"} sub={`数据时点 ${asOf ?? "—"} · 缺数不兜底，保留卡片`} />
      ) : (
        <>
          <div className="spk-row">
            <span className="spk-lbl">
              {series!.values.length} 期{series!.values.length < 6 ? "（数据不足）" : ""} · 截至 {asOf ?? "—"}
            </span>
            <span className="spk-now">
              {last.toFixed(dec ?? 1)}<small>{unit ?? ""}</small>
              <i className={`now-arrow ${arrow.cls}`}>{arrow.ch}</i>
            </span>
          </div>
          <Spark vals={vals} periods={series!.values.map((x) => x.p)} color={color} dec={dec ?? 1} unit={unit ?? ""} />
          <div className="spk-x">
            {sampleTicks(series!.values, 8).map((x) => <span key={x.p}>{x.p.slice(5)}</span>)}
          </div>
          {children}
        </>
      )}
    </div>
  );
}

export default function MacroPage() {
  const [data, setData] = useState<MacroData | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updErr, setUpdErr] = useState<string | null>(null);

  const load = () =>
    apiGet<MacroData>("/api/macro").then((r: ApiResponse<MacroData>) => {
      setLoaded(true);
      if (r.code === 0) { setData(r.data); setErr(null); setDenied(false); }
      else if (r.code === 403) setDenied(true); // 无权限态
      else setErr(r.message);
    });
  useEffect(() => { load(); }, []);

  /** 页头「⟳ 更新数据」（效果图 #macro 917 行 macroUpdate）：触发采集三管线写库入口
   *  （增量口径 R-AD-7 由 CLI 保证，非 ① ② 只读展示区行为，D-19 只约束展示区），
   *  成功后重新拉 /api/macro 刷新页头与卡片；失败显示错误且可重试。 */
  const runUpdate = async () => {
    if (updating) return;
    setUpdating(true);
    setUpdErr(null);
    try {
      const r = await apiPost("/api/macro/update");
      if (r.code === 0) await load();
      else setUpdErr(r.message);
    } catch (e) {
      setUpdErr(e instanceof Error ? e.message : String(e));
    } finally {
      setUpdating(false);
    }
  };

  if (denied) {
    return (
      <section>
        <div className="page-h"><b>宏观数据</b></div>
        <div className="card"><EmptyState title="无权限" sub="当前账号无宏观数据观察页查看权限" /></div>
      </section>
    );
  }

  if (err) {
    return (
      <section>
        <div className="page-h"><b>宏观数据</b></div>
        <div className="card"><EmptyState title="数据加载失败" sub={err} />
          <div className="text-center"><button className="btn ghost sm" onClick={() => { setErr(null); load(); }}>重试</button></div>
        </div>
      </section>
    );
  }

  const hasData = data?.dataAsOf != null;

  return (
    <section id="macro">
      <div className="page-h">
        <b>宏观数据</b>
        <span className="sec-sub">
          数据截至 {hasData ? data!.dataAsOf : "—"} · 批次 {data?.batch ?? "—"}
          {hasData ? "" : loaded ? "（暂无已落库数据）" : "（加载中）"}
          {" "}· 只读展示，不重算不写回
        </span>
        <span className="ml-auto inline-flex items-center gap-2">
          {updErr && (
            <span className="sec-sub" style={{ color: "var(--red)" }}>
              {updErr} <button className="btn ghost sm" onClick={runUpdate}>重试</button>
            </span>
          )}
          <button className="btn sm" id="macroUpdate" disabled={updating} onClick={runUpdate}>
            {updating ? "⟳ 采集中…" : "⟳ 更新数据"}
          </button>
        </span>
      </div>

      {/* ① 数据支撑：4 张核心维度卡 + 验证层关键数据 6 项（月频 · 只读 · 近 6 期；数据库保留 120 期供回测） */}
      <div className="sec-bar">
        <h3>① 数据支撑</h3>
        <span className="sec-sub">月频 · 近 6 期 · 缺期断开（不补零 / 不填前值 / 不外推）</span>
      </div>
      <div className="grid grid-cols-4 gap-4">
        {Object.keys(DIM_META).map((key) => {
          const meta = DIM_META[key];
          const dim: DimSeries | undefined = (data?.series ?? []).find((x) => x.key === key);
          const vals = dim?.values.map((x) => x.v) ?? [];
          return (
            <DimCard key={key} name={meta.name} cls={meta.cls} icon={meta.icon} series={dim}
              dec={1} unit={meta.unit} color={meta.color} pendingSub={loaded ? "待数据落库" : "加载中"}
              lag={meta.lag} asOf={dim?.asOf ?? null} cal={meta.cal}>
              {vals.length >= 2 && dim!.subs.length > 0 && (
                <table className="dim-t">
                  <tbody>
                    {dim!.subs.map((sub) => (
                      <tr key={sub.name}>
                        <td>{sub.name}</td>
                        <td>
                          {sub.values.length >= 2 ? (
                            <div className="sub-series">
                              {sub.values.map((v, idx) =>
                                idx === sub.values.length - 1 ? (
                                  <span key="last" className="s-last">
                                    {v.toFixed(sub.dec)}
                                    <i className={`s-arrow ${dirArrow(sub.values).cls}`}>{dirArrow(sub.values).ch}</i>
                                  </span>
                                ) : (
                                  <span key={idx}>{v.toFixed(sub.dec)}</span>
                                ),
                              )}
                            </div>
                          ) : (
                            <span className="sub-pending">缺口 · 数据时点 —</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </DimCard>
          );
        })}
      </div>

      <div className="md-grp-h">验证层关键数据（6 项 · 与维度卡同款）</div>
      <div className="grid grid-cols-4 gap-4" style={{ marginTop: 8 }}>
        {VALID_META.map((meta, idx) => {
          const v: ValidItem | undefined = (data?.valid ?? []).find((x) => x.key === meta.key);
          return (
            <DimCard key={meta.key} name={meta.name} cls={VALID_CLS[meta.key] ?? "econ"} icon={String(idx + 1)}
              series={{ key: meta.key, values: v?.mainValues ?? [], subs: [], asOf: v?.asOf ?? null }}
              dec={v?.dec ?? 1} unit={v?.unit ?? "%"}
              pendingSub="缺口（数据时点 —）"
              lag={meta.lag} asOf={v?.asOf ?? null} cal={CAL_META[meta.key]}>
              {(v?.mainValues ?? []).length >= 2 && (v?.subs ?? []).length > 0 && (
                <table className="dim-t">
                  <tbody>
                    {v!.subs.map((sub) => (
                      <tr key={sub.name}>
                        <td>{sub.name}</td>
                        <td>
                          {sub.values.length >= 2 ? (
                            <div className="sub-series">
                              {sub.values.map((x, idx2) =>
                                idx2 === sub.values.length - 1 ? (
                                  <span key="last" className="s-last">
                                    {x.toFixed(sub.dec)}
                                    <i className={`s-arrow ${dirArrow(sub.values).cls}`}>{dirArrow(sub.values).ch}</i>
                                  </span>
                                ) : (
                                  <span key={idx2}>{x.toFixed(sub.dec)}</span>
                                ),
                              )}
                            </div>
                          ) : (
                            <span className="sub-pending">缺口 · 数据时点 —</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </DimCard>
          );
        })}
      </div>

      {/* ② 指标监控预警命中日志：只读，不展示规则表、不提供配置入口（规则在 #datamgmt 维护） */}
      <div className="sec-bar">
        <h3>② 指标监控预警命中日志</h3>
        <span className="sec-sub">只读 · 规则与阈值在「数据管理 → 预警规则配置」维护 · 命中零写回</span>
      </div>
      <div className="card">
        {(data?.hitLog ?? []).length === 0 ? (
          <EmptyState title="暂无命中记录" sub={loaded ? "预警命中引擎接入后展示 · 缺数不兜底 0 值" : "加载中"} />
        ) : (
          /* 效果图 #macro JS 2141–2153：.al-item.hit + .al-tag.{warn|info|ref}，warn 级高亮（琥珀色） */
          <div className="alert-log">
            {data!.hitLog.map((h, k) => {
              const lvTxt = { warn: "预警", info: "提示", ref: "参考" }[h.level] ?? h.level;
              const lvCls = h.level === "warn" ? "warn" : h.level === "ref" ? "ref" : "info";
              return (
                <div key={k} className={`al-item${h.level === "warn" ? " hit" : ""}`}>
                  <span className="al-time">{h.time}</span>
                  <span className="al-body">
                    <span className="mono">{h.ruleCode}</span> · <b>{h.indicator}</b> {h.detail}
                  </span>
                  <span className={`al-tag ${lvCls}`}>{lvTxt}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
