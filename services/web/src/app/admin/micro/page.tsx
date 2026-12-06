"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { apiGet } from "@/lib/api";
import { EmptyState } from "@/components/EmptyState";
import type { ApiResponse } from "@/lib/api";
import type { MicroObservations, MicroSeries } from "@/services/micro";
import {
  MICRO_CARDS_META,
  riskNote,
  riskSegments,
  riskTierOf,
  tipRows,
  type MicroCardMeta,
} from "@/services/microRisk";
import {
  RISK_AGG_DEFAULT,
  RISK_DEFAULT,
  RISK_KEYS,
  RISK_LEVELS,
  riskAggOf,
  riskFinalOf,
  riskRangesOf,
} from "@/services/microRiskConfig";
import {
  axisTicks,
  CHART_H,
  CHART_W,
  cursorLeftPct,
  gridYs,
  hoverIndex,
  mtChange,
  seriesPaths,
  tipLeft,
} from "@/lib/microChart";

/** P11 微观数据页（AD-12 页首观察区 · PRD §5.9.3 P11 / 效果图 #micro 唯一视觉基线）：
 *  页头（数据截至 / 候选清单·未总装）+ 页首观察区 5 张近 1 年日频走势卡（两列布局）+ 只读综合风控仪表 + 下部五区占位。
 *
 *  只读铁律（D-25 / D-26 / D-27）：本页只读，不写宏观状态字段、不触发采数、不含配置入口节点；
 *  不消费宏观输入、不输出市场方向结论、不给方向建议（宏观隔离：页面不出现宏观配置字段）。
 *  三序列按各自区间归一化叠加、不共用纵轴（§3.2.3 展示约束 ①）；每交易日一个观测点（②）；
 *  缺数空态保留卡片位，数值位留空不填 0、不外推（N-AD12-01 / N-AD12-02）。
 *  双轨风险标尺只读展示（结论档 = max(经验档, 分位档)，口径见 services/microRisk.ts）。 */

type CardState = "ok" | "loading" | "empty" | "error" | "denied";

/** 单张走势卡（结构/类名/文案对照效果 mt-card；四态覆盖层对照 mt-overlay）。 */
function MtCard({ meta, series, state, onRetry }: {
  meta: MicroCardMeta;
  series?: MicroSeries;
  state: CardState;
  onRetry: () => void;
}) {
  const points = series?.points ?? [];
  const mainVals = points.map((p) => p.main);
  const realMain = mainVals.filter((v): v is number => v != null && Number.isFinite(v));
  const lastMain = realMain.length ? realMain[realMain.length - 1] : null;
  const chg = mtChange(mainVals);
  const tier = lastMain != null ? riskTierOf(meta.key, lastMain) : null;
  const dates = points.map((p) => p.date);
  const ticks = axisTicks(dates);

  // hover 当日竖线 + 浮层（对照 micro_js：mousemove 定位、mouseleave 隐藏、左右翻转防溢出）
  const [hover, setHover] = useState<{ idx: number; mouseX: number } | null>(null);
  const [leftPx, setLeftPx] = useState(0);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!hover || !wrapRef.current) return;
    const w = tipRef.current?.offsetWidth ?? 180;
    setLeftPx(tipLeft(hover.mouseX, w, wrapRef.current.getBoundingClientRect().width));
  }, [hover]);

  const overlayTxt: Record<Exclude<CardState, "ok">, { t: string; s: string }> = {
    loading: { t: "加载中…", s: "正在读取近 1 年日频序列" },
    empty: { t: "暂无数据", s: "该指标尚未接入，保留卡片位" },
    error: { t: "数据加载失败", s: "请检查取数任务后重试" },
    denied: { t: "无权限", s: "当前账号无该观察项查看权限" },
  };
  const ov = state === "ok" ? null : overlayTxt[state];
  const hoverPoint = hover ? points[hover.idx] : null;

  return (
    <div className={`card mt-card${state !== "ok" ? ` is-${state === "denied" ? "empty" : state}` : ""}`}>
      {ov && (
        <div className="mt-overlay" data-state={state}>
          <div className="mt-spin" data-o="spin" style={{ display: state === "loading" ? "block" : "none" }} />
          <div className="t" data-o="t">{ov.t}</div>
          <div className="s" data-o="s">{ov.s}</div>
          {state === "error" && (
            <button className="retry" data-o="btn" onClick={onRetry}>重试</button>
          )}
        </div>
      )}
      <div className="mt-head">
        <span className="mt-ic" style={{ background: meta.icbg }}>{meta.ic}</span>
        <span className="mt-title"><b>{meta.title}</b><small>{meta.formula}</small></span>
        <span className="mt-badge">真实</span>
      </div>
      {state === "ok" && lastMain != null && tier && (
        <>
          <div className="mt-now">
            <span className="v">{lastMain.toFixed(2)}{series!.unit}</span>
            <span className={`c ${chg.cls}`}>{chg.arrow} {chg.ch}</span>
            <span className="u">近 1 年</span>
          </div>
          <div
            className="mt-chart-wrap"
            ref={wrapRef}
            onMouseMove={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              const idx = hoverIndex((e.clientX - r.left) / r.width, points.length);
              setHover({ idx, mouseX: e.clientX - r.left });
            }}
            onMouseLeave={() => setHover(null)}
          >
            <svg className="mt-chart" viewBox={`0 0 ${CHART_W} ${CHART_H}`} preserveAspectRatio="none" aria-hidden="true">
              {gridYs().map((y, k) => (
                <line key={k} x1="0" x2={CHART_W} y1={y.toFixed(1)} y2={y.toFixed(1)} stroke="#eef2f6" strokeWidth="1" strokeDasharray="3 4" />
              ))}
              {meta.series.map((s, si) => {
                const vals = si === 0 ? mainVals : points.map((p) => (s.compCode ? p.components[s.compCode] ?? null : null));
                const path = seriesPaths(vals);
                if (!path.hasLine) return null;
                return (
                  <g key={si}>
                    <path d={path.d} fill="none" stroke={s.color} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round"
                      strokeDasharray={s.dash ? "5 3" : "none"} vectorEffect="non-scaling-stroke" />
                    <circle cx={path.lx.toFixed(1)} cy={path.ly.toFixed(1)} r="2.6" fill={s.color} stroke="#fff" strokeWidth="1.4" />
                  </g>
                );
              })}
            </svg>
            {hover && hoverPoint && (
              <>
                <div className="mt-cursor" style={{ display: "block", left: `${cursorLeftPct(hover.idx, points.length).toFixed(2)}%` }} />
                <div className="mt-tip" ref={tipRef} style={{ display: "block", left: `${leftPx}px`, top: "6px" }}>
                  <div className="d">{dates[hover.idx]}</div>
                  {tipRows(meta, hoverPoint).map((r) => (
                    <div key={r.name} className="r">
                      <span><i style={{ background: r.color }} />{r.name}</span>
                      <b>{r.text}</b>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
          <div className="mt-axis">
            {ticks.map((t) => <span key={t}>{t}</span>)}
          </div>
          <div className="mt-legend">
            {meta.series.map((s, si) => {
              const vals = si === 0 ? mainVals : points.map((p) => (s.compCode ? p.components[s.compCode] ?? null : null));
              const d = mtChange(vals);
              const lv = vals.filter((v): v is number => v != null && Number.isFinite(v)).pop();
              return (
                <div key={s.name} className="mt-lg">
                  <i style={{ background: s.color }} />
                  <span className="n">{s.name}</span>
                  <span className="v">{lv != null ? lv.toFixed(s.dec) + s.unit : "—"}</span>
                  <span className={`d ${d.cls}`}>{d.ch}</span>
                </div>
              );
            })}
          </div>
          {/* 双轨风险标尺（只读展示，无配置入口 · N-RISK-01；结论档与 risk_tier.level 逐字相等 · A-RISK-01） */}
          <div className="mt-risk" title={tier.tip}>
            <span className="mt-risk-k">双轨风险</span>
            <div className="mt-risk-bar">
              {riskSegments(tier).map((seg, i) => (
                <i key={i} className={seg.on ? "on" : ""} style={{ background: seg.color }} />
              ))}
            </div>
            <span className="mt-risk-v" style={{ color: tier.color }}>{tier.level}</span>
          </div>
          <div className="mt-note">{riskNote(meta.key, lastMain, tier)}</div>
        </>
      )}
    </div>
  );
}

/** 综合风控过滤仪表（效果图 #micro #riskDash 唯一基线）：只读展示 5 维结论档/触发状态 + 叠加系数。 */
const RISK_DASH_NAMES: Record<(typeof RISK_KEYS)[number], string> = {
  buffett: "巴菲特指标",
  fin_lev: "融资杠杆率",
  deal_lev: "成交杠杆率",
  erp: "股债性价比",
  crowd_conc: "全市场拥挤度",
};

function RiskDash() {
  const levels = RISK_DEFAULT.map((cfg) => riskFinalOf(cfg));
  const agg = riskAggOf(RISK_DEFAULT, levels, RISK_AGG_DEFAULT);
  const need = RISK_LEVELS.indexOf(RISK_AGG_DEFAULT.trigger);
  const dims = RISK_DEFAULT.map((cfg, i) => {
    const level = levels[i];
    const triggered = cfg.on !== false && RISK_LEVELS.indexOf(level) >= need;
    return { cfg, name: RISK_DASH_NAMES[cfg.key], level, triggered, ranges: riskRangesOf(cfg) };
  });
  // 数值段直接取风险配置纯函数结果；停用态只留「未启用」，不渲染系数节点。
  const desc = agg.off
    ? "未启用"
    : `${agg.text.split("。")[0]}。${RISK_KEYS.length} 项均为风控过滤维度，仅作风险提示。`;

  return (
    <div className="risk-dash" id="riskDash">
      <div className="rd-left">
        <div className="rd-label">综合风控过滤 · {RISK_KEYS.length} 项维度</div>
        {agg.off ? (
          <div className="rd-coef"><span className="rd-off" id="rdOff">{agg.text}</span></div>
        ) : (
          <>
            <div className="rd-coef">
              <span>风险系数</span>
              <b id="rdCoef">×{agg.coef.toFixed(2)}</b>
              <em id="rdLevel">{agg.triggered >= 3 ? "偏高" : agg.triggered >= 1 ? "关注" : "低"}</em>
            </div>
            <div className="rd-desc" id="rdDesc">{desc}</div>
          </>
        )}
      </div>
      <div className="rd-dims" id="rdDims">
        {dims.map((d) => (
          <div key={d.cfg.key} className={`rd-dim${d.triggered && !agg.off ? " on" : ""}`}
            title={`结论档=${d.level}；5档区间：${d.ranges.join(" | ")}`}>
            <div className="n">{d.name}</div>
            <div className="v">{d.level}</div>
            <div className="t">{agg.off ? "○ 未启用" : d.triggered ? "● 触发过滤" : "○ 未触发"}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** 下部五区占位（本期未实现区保留区块 + 空态，不造演示数据 · 硬约束 4）。 */
function PendingZone({ title, sub, emptySub }: { title: string; sub: string; emptySub: string }) {
  return (
    <>
      <div className="sec-bar">
        <h3>{title}</h3>
        <span className="sec-sub">{sub}</span>
      </div>
      <div className="card">
        <EmptyState title="本期未实现" sub={emptySub} />
      </div>
    </>
  );
}

export default function MicroPage() {
  const [data, setData] = useState<MicroObservations | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);

  const load = () =>
    apiGet<MicroObservations>("/api/micro/observations").then((r: ApiResponse<MicroObservations>) => {
      setLoaded(true);
      if (r.code === 0) { setData(r.data); setErr(null); setDenied(false); }
      else if (r.code === 403) setDenied(true); // 无权限态
      else setErr(r.message);
    });
  useEffect(() => { load(); }, []);

  if (denied) {
    return (
      <section id="micro">
        <div className="page-h"><b>微观数据 · 市场观察与行业选择</b></div>
        <div className="card"><EmptyState title="无权限" sub="当前账号无微观数据页查看权限" /></div>
      </section>
    );
  }
  if (err) {
    return (
      <section id="micro">
        <div className="page-h"><b>微观数据 · 市场观察与行业选择</b></div>
        <div className="card">
          <EmptyState title="数据加载失败" sub={err} />
          <div className="text-center"><button className="btn ghost sm" onClick={() => { setErr(null); load(); }}>重试</button></div>
        </div>
      </section>
    );
  }

  // 页头数据截至 = 已有序列 data_as_of 最大期（真实落库数据，非 now()）
  const asOfList = (data?.series ?? []).map((s) => s.data_as_of).filter((v): v is string => v != null);
  const asOf = asOfList.length ? asOfList.reduce((a, b) => (a > b ? a : b)) : null;
  const pageState: CardState = !loaded ? "loading" : "ok";

  return (
    <section id="micro">
      <div className="page-h">
        <b>微观数据 · 市场观察与行业选择</b>
        <span className="sec-sub micro-status">
          <span>数据截至 {pageState === "loading" ? "—" : (asOf ?? "—")}{asOf ? " 收盘" : ""}{" "}</span>
          <span>· 中观 ⏸ 暂缓{" "}</span>
          <span>· skipped{" "}</span>
          <span>· 候选清单{" "}</span>
          <span>· 未总装</span>
        </span>
      </div>

      {/* 页首观察区：5 张近 1 年日频走势卡（两列布局，第 5 卡独占整行，窄屏单列 · A-AD12-01/02/03） */}
      <div className="sec-bar">
        <h3>◈ 微观数据观察 · 近 1 年日频走势</h3>
        <span className="sec-sub">
          5 张走势卡片（含全市场拥挤度）· 每个交易日一个观测点 · 真实数据{pageState === "ok" && asOf ? ` · 截至 ${asOf}` : ""}
        </span>
      </div>
      <RiskDash />
      <div className="grid mt-grid2 gap-4" id="microTrendCards">
        {MICRO_CARDS_META.map((meta) => {
          const series = (data?.series ?? []).find((s) => s.key === meta.key);
          let cardState: CardState = pageState;
          if (pageState === "ok") {
            if (!series || !series.available) cardState = "empty"; // 缺数保留卡片位（N-AD12-01）
          }
          return (
            <MtCard key={meta.key} meta={meta} series={pageState === "ok" ? series : undefined}
              state={cardState} onRetry={() => { setErr(null); load(); }} />
          );
        })}
      </div>

      {/* D-27 页首区脚注（效果图文案 · 口径与隔离铁律，非演示数据） */}
      <div className="foot-note" style={{ margin: "0 0 12px", textAlign: "left", lineHeight: 1.7 }}>
        <b>D-27 · 本页先主要集中在「行业选择」</b>：对申万一级 31 个行业用六维因子做<b>截面标准化</b>并加权得<b>标准综合评分</b>，
        按综合分<b>从高到低排序</b>；页面下部逐行业展开<b>原始观测值 + 该项标准评分</b>。<b>评分用于排序、原始值用于解释</b>——
        PB / PE / PS 等原始值量纲不同，<b>严禁直接跨行业排序</b>。
        因子定义、权重与有效性校验已迁至策略与因子页，本页不展示；候选个股 / ETF 降为下钻。
        本页<b>只读</b>：不消费宏观配置比例、不输出市场方向结论、不改写宏观状态字段、不触发调仓；行业评分<b>不产出超配比例</b>（D-25 / D-26 隔离铁律继续生效）。
        上方观察区为官方真实数据，仅作市场观察；下部占位区不设演示数值，后续条目交付后接入。
      </div>

      {/* 下部五区：本期未实现占位（保留区块 + 空态，注明后续条目 · 不做演示假数据） */}
      <PendingZone title="⓪ 行业综合评分榜（主区 · D-27）"
        sub="六维标准综合评分降序 · 按维度 Top-N 排序 · 点击行业行展开指数/拥挤度/杠杆率多线走势 · 准入名单只读"
        emptySub="行业综合评分榜 · 待中观任务交付后接入（候选清单 · 未总装）" />
      <PendingZone title="① 行业因子明细（原始观测值 + 分项标准评分）"
        sub="综合评分 Top-5 默认展开 · 其余点击展开 · 每维同时给出原始值、标准评分、5 年分位与行业中位数"
        emptySub="行业因子明细 · 后续条目交付后接入" />
      <PendingZone title="② 准入行业内候选个股 / ETF（下钻 · 非本页重点）"
        sub="本页先聚焦行业选择；个股与行业 ETF 同级同表"
        emptySub="候选个股 / ETF 下钻 · 后续条目交付后接入" />
      <PendingZone title="③ 数据健康与降级"
        sub="六维与行业数据项期次 / 缺口 / 状态 · 与运维监控同源 · 本页不触发采数"
        emptySub="数据健康与降级 · 后续条目交付后接入" />
      <div className="sec-bar">
        <h3>④ 口径与隔离铁律（页末）</h3>
        <span className="sec-sub">D-25 / D-26 / D-27 · 只读 · 零写回</span>
      </div>
      <div className="foot-note" style={{ margin: "0", textAlign: "left", lineHeight: 1.7 }}>
        本页任何数据<b>不写入</b>宏观状态字段、不改写 <code>confidence</code>、不触发调仓；宏观状态仅在宏观页展示。
        行业准入名单不写回宏观、不产出超配比例、不构成中观重启；M2-R 重启后由中观接管行业评分，禁止两套行业评价并存。
        观察区双轨风险标尺为只读展示，配置维护在数据管理页，本页不含配置入口。
      </div>
    </section>
  );
}
