"use client";

import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api";
import { EmptyState } from "@/components/EmptyState";
import type { ApiResponse } from "@/lib/api";
import type { DimSeries, MacroData, ValidItem } from "@/services/macro";

/** P10 宏观数据观察页（AD-10 两区稿，PRD §5.9.3 P10）：页头（数据截至/批次）
 *  + ① 数据支撑 + ② 指标监控预警命中日志，自上而下单列。
 *  ①当前结论（周期/配置）、④预测信号、⑤周期回溯整体删除，不留占位。
 *  只读展示副本：不写 macro_signal、不触发 confidence_delta、不触发调仓（D-19）；
 *  走势近 6 期真实落库，缺期断开，不补零/不填前值/不外推；
 *  方向仅箭头，无变化量文案；卡脚注仅公布时点（来源不展示）。 */

const DIM_META: Record<
  string,
  { name: string; cls: string; color: string; icon: string; keyLabel: string; unit: string; lag: string }
> = {
  growth: { name: "经济 · 产出", cls: "econ", color: "#0ea5e9", icon: "经", keyLabel: "制造业 PMI", unit: "", lag: "次月 1 日" },
  inflation: { name: "通胀", cls: "inf", color: "#f59e0b", icon: "胀", keyLabel: "CPI 同比", unit: "%", lag: "次月 9 日" },
  money: { name: "货币", cls: "mon", color: "#6366f1", icon: "币", keyLabel: "M2 同比", unit: "%", lag: "次月 11–13 日" },
  credit: { name: "信用", cls: "cred", color: "#10b981", icon: "信", keyLabel: "社融存量 同比", unit: "%", lag: "次月 10–15 日" },
};

/** 验证层 6 项卡图标（复用维度色，数字编号）。 */
const VALID_CLS: Record<string, string> = {
  ppi: "inf", profit: "econ", fai: "econ", retail: "econ", indva: "econ", trade: "cred",
};

/** 验证层 6 项静态骨架（PRD §5.9.3 P10 表）：SSR 无数据时也渲染卡片结构，
 *  数据由服务层填充；缺数 → 「待发布」空态，不造数。 */
const VALID_META: { key: string; name: string; source: string; lag: string }[] = [
  { key: "ppi", name: "PPI 同比及细项", source: "macro_china_ppi / NBS 分类指数", lag: "次月 9–10 日" },
  { key: "profit", name: "工业企业利润", source: "macro_china_industrial_profit", lag: "次月 27 日" },
  { key: "fai", name: "固定资产投资", source: "macro_china_fixed_asset_investment", lag: "次月 15–19 日" },
  { key: "retail", name: "社会消费品零售", source: "macro_china_consumer_goods_retail", lag: "次月 15–19 日" },
  { key: "indva", name: "工业增加值", source: "macro_china_industrial_production", lag: "次月 15–19 日" },
  { key: "trade", name: "进出口（美元）", source: "macro_china_trade_*", lag: "次月 7 日" },
];

/** 真实序列折线（渐变面积 + 折线 + 端点；缺期由服务层断开，不补点）。
 *  稀疏（≤10 期）逐期标注；密集（验证层近 10 年）只标注最大/最小值，避免重叠。 */
function Spark({ vals, color, dec, unit }: { vals: number[]; color: string; dec: number; unit: string }) {
  if (vals.length < 2) return null;
  const W = 300, H = 56, padT = 17, padB = 8, padLR = 9;
  const mn = Math.min(...vals), mx = Math.max(...vals), rng = mx - mn || 1;
  const X = (i: number) => padLR + (i * (W - padLR * 2)) / (vals.length - 1);
  const Y = (v: number) => H - padB - ((v - mn) / rng) * (H - padT - padB);
  const pts = vals.map((v, i) => [X(i), Y(v)] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  const area = `${line} L${pts[pts.length - 1][0].toFixed(1)} ${H} L${pts[0][0].toFixed(1)} ${H} Z`;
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
      <path d={area} fill={`url(#${gid})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round"
        vectorEffect="non-scaling-stroke" />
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

/** 维度卡（核心 4 卡与验证层 6 项同款展开卡）：主指标折线 + 细项近 6 期。 */
function DimCard({ children, name, cls, icon, series, dec, unit, pendingSub, meta, color = "#0060c0" }: {
  children?: React.ReactNode;
  name: string;
  cls: string;
  icon: string;
  series?: DimSeries;
  dec?: number;
  unit?: string;
  pendingSub?: string;
  meta?: string;
  color?: string;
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
        {hasLine && <i className={`dt-arrow ${arrow.cls}`}>{arrow.ch}</i>}
      </div>
      {!hasLine ? (
        <EmptyState title={pendingSub ?? "待数据落库"} sub="月度序列待采集任务产出 · 展示保留" />
      ) : (
        <>
          <div className="spk-row">
            <span className="spk-lbl">{series!.values.length} 期{series!.values.length < 6 ? "（数据不足）" : ""}</span>
            <span className="spk-now">
              {last.toFixed(dec ?? 1)}<small>{unit ?? ""}</small>
            </span>
          </div>
          <Spark vals={vals} color={color} dec={dec ?? 1} unit={unit ?? ""} />
          <div className="spk-x">
            {sampleTicks(series!.values, 8).map((x) => <span key={x.p}>{x.p.slice(5)}</span>)}
          </div>
          {children}
        </>
      )}
      {meta && hasLine && <div className="foot-note">{meta}</div>}
    </div>
  );
}

export default function MacroPage() {
  const [data, setData] = useState<MacroData | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);

  const load = () =>
    apiGet<MacroData>("/api/macro").then((r: ApiResponse<MacroData>) => {
      setLoaded(true);
      if (r.code === 0) { setData(r.data); setErr(null); setDenied(false); }
      else if (r.code === 403) setDenied(true); // 无权限态
      else setErr(r.message);
    });
  useEffect(() => { load(); }, []);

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
              meta={`公布 ${meta.lag}`}>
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
                            <span className="sub-pending">待采数落库</span>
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
              series={{ key: meta.key, values: v?.mainValues ?? [], subs: [] }}
              dec={v?.dec ?? 1} unit={v?.unit ?? "%"}
              pendingSub="待发布"
              meta={`公布 ${meta.lag}`}>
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
                            <span className="sub-pending">待发布</span>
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
          <div className="tscroll">
            <table className="stacktable">
              <thead>
                <tr><th>时间</th><th>规则编号</th><th>指标 / 细项</th><th>触发情况</th><th>级别</th></tr>
              </thead>
              <tbody>
                {data!.hitLog.map((h, k) => {
                  const lvTxt = { warn: "预警", info: "提示", ref: "参考" }[h.level] ?? h.level;
                  return (
                    <tr key={k} style={h.level === "warn" ? { background: "rgba(229,72,77,.08)" } : undefined}>
                      <td data-l="时间" className="mono">{h.time}</td>
                      <td data-l="规则编号" className="mono">{h.ruleCode}</td>
                      <td data-l="指标 / 细项">{h.indicator}</td>
                      <td data-l="触发情况">{h.detail}</td>
                      <td data-l="级别">
                        <span className={`tag ${h.level === "warn" ? "bad" : h.level === "ref" ? "ok" : "gray"}`}>{lvTxt}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
