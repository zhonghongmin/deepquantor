/**
 * AD-12 走势卡图形纯函数（效果图 micro_def / micro_js 渲染函数的 React 化，无 DOM / IO）。
 *
 * 几何基线与效果图 mtChart 一致：viewBox 300×116，padT=10 padB=14 padL=3 padR=3；
 * 三序列按各自区间归一化叠加，不共用纵轴（数据策略总文档 §3.2.3 展示约束 ①）。
 * 缺数（null）不补零、不外推：断点另起新路径段，端点取最后一个非空真实值（展示约束 ⑤）。
 */

/** 折线几何常量（与效果图 mtChart 完全一致，不得改动）。 */
export const CHART_W = 300;
export const CHART_H = 116;
export const PAD_T = 10;
export const PAD_B = 14;
export const PAD_L = 3;
export const PAD_R = 3;

export type ChangeCls = "up" | "dn" | "flat";

/** 近 1 年涨跌（首末非空值，阈值 ±0.005%；对照效果 mtChange；A股惯例 up=红/dn=绿由 CSS 决定）。 */
export function mtChange(vals: (number | null)[]): { cls: ChangeCls; ch: string; arrow: string } {
  const real = vals.filter((v): v is number => v != null && Number.isFinite(v));
  if (real.length < 2) return { cls: "flat", ch: "—", arrow: "→" };
  const f = real[0], l = real[real.length - 1];
  const pct = ((l - f) / Math.abs(f)) * 100;
  const cls: ChangeCls = pct > 0.005 ? "up" : pct < -0.005 ? "dn" : "flat";
  const ch = (pct > 0.005 ? "+" : "") + pct.toFixed(1) + "%";
  const arrow = cls === "up" ? "▲" : cls === "dn" ? "▼" : "→";
  return { cls, ch, arrow };
}

export interface SeriesPath {
  /** SVG path d（空串 = 该序列无可绘真实值）。 */
  d: string;
  /** 末点（最后一个非空值）坐标，供末点圆点。 */
  lx: number;
  ly: number;
  hasLine: boolean;
}

/** 单序列归一化折线（null 断开成段，不生成任何中间造点）。 */
export function seriesPaths(vals: (number | null)[]): SeriesPath {
  const n = vals.length;
  const real = vals.filter((v): v is number => v != null && Number.isFinite(v));
  const noLine: SeriesPath = { d: "", lx: 0, ly: 0, hasLine: false };
  if (n < 2 || real.length < 2) return noLine;
  const mn = Math.min(...real), mx = Math.max(...real), rg = mx - mn || 1;
  const X = (i: number) => PAD_L + (i * (CHART_W - PAD_L - PAD_R)) / (n - 1);
  const Y = (v: number) => CHART_H - PAD_B - ((v - mn) / rg) * (CHART_H - PAD_T - PAD_B);
  let d = "";
  let open = false;
  let lx = 0, ly = 0;
  for (let i = 0; i < n; i++) {
    const v = vals[i];
    if (v == null || !Number.isFinite(v)) {
      open = false; // 缺数断开：不补点、不跨段直连
      continue;
    }
    const cmd = open ? "L" : "M";
    d += `${d ? " " : ""}${cmd}${X(i).toFixed(1)} ${Y(v).toFixed(1)}`;
    open = true;
    lx = X(i); ly = Y(v);
  }
  // 虚线（名义 GDP TTM）由渲染层 stroke-dasharray 处理，本函数保持纯几何
  return { d: d.trim(), lx, ly, hasLine: d.length > 0 };
}

/** 横向网格线 y 坐标（4 条，对照效果 grid=[0,1,2,3]）。 */
export function gridYs(): number[] {
  return [0, 1, 2, 3].map((k) => PAD_T + (k * (CHART_H - PAD_T - PAD_B)) / 3);
}

/** x 轴 4 刻度：索引 0/81/162/242 处取 YYYY-MM（不足 243 点时按索引钳制到末位）。 */
export function axisTicks(dates: string[]): string[] {
  if (dates.length === 0) return [];
  const idxs = [0, 81, 162, 242].map((i) => Math.min(i, dates.length - 1));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const i of idxs) {
    const label = dates[i].slice(0, 7);
    if (!seen.has(label)) {
      seen.add(label);
      out.push(label);
    }
  }
  return out;
}

/** hover 索引：横坐标比例 → 当日索引（clamp 0..n-1）。 */
export function hoverIndex(pxRatio: number, n: number): number {
  const p = Math.max(0, Math.min(1, pxRatio));
  return Math.round(p * (n - 1));
}

/** 竖线 left 百分比（与效果 sx=(padL+i*(W-padL-padR)/(n-1))/W 一致）。 */
export function cursorLeftPct(i: number, n: number): number {
  if (n <= 1) return 50;
  return ((PAD_L + (i * (CHART_W - PAD_L - PAD_R)) / (n - 1)) / CHART_W) * 100;
}

/** 浮层左右翻转防溢出（对照效果 mt_js：tx+tw>宽 → 左侧翻转，再 clamp≥0）。 */
export function tipLeft(mouseX: number, tipW: number, wrapW: number): number {
  let tx = mouseX + 14;
  if (tx + tipW > wrapW) tx = mouseX - tipW - 14;
  return Math.max(0, tx);
}

/** 数值格式化：缺数显示 —（不补 0）。 */
export function fmtVal(v: number | null | undefined, dec: number, unit: string): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return v.toFixed(dec) + unit;
}
