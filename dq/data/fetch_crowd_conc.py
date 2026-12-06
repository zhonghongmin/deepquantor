"""MI-07a 第 5 类全市场拥挤度（成交集中度）采集落库。

口径（数据策略总文档 §3.2.3 / MI-07a 冻结契约）：
  申万一级 31 行业 AD get_industry_daily 的 AMOUNT（元）按 TRADE_DATE 截面聚合：
    TOPN_AMOUNT = sum(sorted(AMOUNT, desc)[:5]) / 1e8
    ALL_AMOUNT  = sum(31 个行业 AMOUNT) / 1e8
    CROWD_CONC  = round(TOPN_AMOUNT / ALL_AMOUNT * 100, 2)
  缺数不补零、不外推、不引用未来值；行业不齐或量级越界的交易日整日跳过并留痕。
  dry-run 只做体检与锚点对拍并打印，绝不连库/写库。

CLI：python -m dq.data.fetch_crowd_conc [--start YYYY-MM-DD] [--end YYYY-MM-DD] [--dry-run]
"""
from __future__ import annotations

import argparse
import datetime as dt
import math
import os
import re
from collections.abc import Mapping, Sequence
from typing import Any

import pandas as pd

from .storage import upsert_dataframe

DEFAULT_START = "2025-12-01"
DEFAULT_END = "2026-12-01"
L1_COUNT = 31
TOP_N = 5

MAIN_CODE = "CROWD_CONC"
COMPONENT_CODES = ("TOPN_AMOUNT", "ALL_AMOUNT")
CODES: tuple[str, ...] = (MAIN_CODE, *COMPONENT_CODES)

# indicator_code -> (indicator_name, unit, 量级体检区间 [lo, hi])
CODE_META: dict[str, tuple[str, str, tuple[float, float]]] = {
    MAIN_CODE: ("全市场拥挤度(成交集中度)", "%", (30.0, 70.0)),
    "TOPN_AMOUNT": ("Top5申万一级行业成交额", "亿元", (3000.0, 25000.0)),
    "ALL_AMOUNT": ("申万一级行业总成交额", "亿元", (8000.0, 42000.0)),
}

# DDL source varchar(16)：ad-industry-daily 为 17 字符，截到 16 字符
SOURCE_LABEL = "ad-industry-daily"[:16]
RUN_ID_PREFIX = "crowd-ad"
EXPECTED_POINTS = 243

ANCHORS: dict[str, dict[str, float]] = {
    "2025-12-01": {"CROWD_CONC": 49.66, "TOPN_AMOUNT": 9299.0, "ALL_AMOUNT": 18725.0},
    "2026-12-01": {"CROWD_CONC": 57.22, "TOPN_AMOUNT": 10867.0, "ALL_AMOUNT": 18989.0},
}
ANCHOR_TOL: dict[str, float] = {"CROWD_CONC": 0.01, "TOPN_AMOUNT": 1.0, "ALL_AMOUNT": 1.0}


# ------------------------------------------------------------------ AD 依赖隔离
def _load_ad():
    """函数内懒加载 AD SDK；缺依赖时给可执行的安装提示，不污染纯函数测试。"""
    try:
        import AmazingData as ad
    except ImportError as exc:
        raise RuntimeError(
            "未检测到 AmazingData/tgw 依赖。请从 "
            "https://gitee.com/cgs2026/xysz/releases 下载并安装 tgw 与 AmazingData"
            "（Windows/Linux 需两者，macOS 只需 AmazingData）后重试。"
        ) from exc
    return ad


def login_ad(ad_module=None):
    """从 env 读凭据登录 AD；密码只传入 SDK，不落日志、不写死。"""
    ad = ad_module if ad_module is not None else _load_ad()
    missing = [k for k in ("AD_HOST", "AD_PORT", "AD_USERNAME", "AD_PASSWORD")
               if not os.environ.get(k)]
    if missing:
        raise RuntimeError(f"AD 连接环境变量缺失：{', '.join(missing)}（凭据只从 env 读取）")
    ad.login(
        username=os.environ["AD_USERNAME"],
        password=os.environ["AD_PASSWORD"],
        host=os.environ["AD_HOST"],
        port=int(os.environ["AD_PORT"]),
    )
    return ad


# ------------------------------------------------------------------ 纯函数
def select_l1_codes(base: pd.DataFrame) -> list[str]:
    """get_industry_base_info → 31 个申万一级 INDEX_CODE；不足即拒绝采集。"""
    if (base is None or getattr(base, "empty", True)
            or "INDEX_CODE" not in getattr(base, "columns", [])
            or "LEVEL_TYPE" not in getattr(base, "columns", [])):
        raise RuntimeError("get_industry_base_info 返回结构异常，无法筛出申万一级行业")
    level = pd.to_numeric(base["LEVEL_TYPE"], errors="coerce")
    codes = sorted({
        str(c).strip()
        for c, lv in zip(base["INDEX_CODE"], level)
        if lv == 1 and str(c).strip()
    })
    if len(codes) != L1_COUNT:
        raise RuntimeError(f"申万一级行业数 {len(codes)}≠{L1_COUNT}，拒绝采集（不灌错口径）")
    return codes


def _period(value: Any) -> str | None:
    """DatetimeIndex / TRADE_DATE 列 / 字符串 → YYYY-MM-DD；无法识别返回 None。"""
    if value is None:
        return None
    if isinstance(value, (dt.datetime, dt.date)) or hasattr(value, "strftime"):
        try:
            return value.strftime("%Y-%m-%d")
        except (TypeError, ValueError):
            pass
    s = str(value).strip()
    if len(s) >= 10 and s[4] in "-/" and s[7] in "-/":
        return f"{s[:4]}-{s[5:7]}-{s[8:10]}"
    digits = re.sub(r"\D", "", s)
    if len(digits) >= 8:
        return f"{digits[:4]}-{digits[4:6]}-{digits[6:8]}"
    return None


def extract_amounts_by_day(
    daily_by_code: Mapping[str, pd.DataFrame], start: str, end: str
) -> dict[str, list[float]]:
    """dict{code: DataFrame} → {YYYY-MM-DD: [31 个真实 AMOUNT(元)]}。

    只取 [start, end] 内 TRADE_DATE；NaN/非数值不补零，留待计数判据跳过整日。
    """
    out: dict[str, list[float]] = {}
    for _code, frame in daily_by_code.items():
        if (frame is None or getattr(frame, "empty", True)
                or "AMOUNT" not in getattr(frame, "columns", [])):
            continue
        dates = frame["TRADE_DATE"] if "TRADE_DATE" in frame.columns else frame.index
        for raw_day, raw_amount in zip(dates, frame["AMOUNT"]):
            period = _period(raw_day)
            if period is None or not (start <= period <= end):
                continue
            try:
                amount = float(raw_amount)
            except (TypeError, ValueError):
                continue
            if math.isfinite(amount):
                out.setdefault(period, []).append(amount)
    return dict(sorted(out.items()))


def sanity_check_daily(period: str, row: Mapping[str, float]) -> list[str]:
    """三码量级体检；返回违例描述（空 = 通过）。"""
    issues: list[str] = []
    for code in CODES:
        _name, unit, (lo, hi) = CODE_META[code]
        raw = row.get(code)
        val = float(raw) if raw is not None else math.nan
        if not math.isfinite(val) or not (lo <= val <= hi):
            issues.append(f"{period} {code}={val:.2f}{unit} 超出 [{lo:g}, {hi:g}]")
    return issues


def aggregate_daily(
    amounts_by_day: Mapping[str, Sequence[float]],
) -> tuple[dict[str, dict[str, float]], list[str]]:
    """逐日 Top5/All/conc 聚合 + 量级体检；返回 (通过日, 跳过说明)。"""
    result: dict[str, dict[str, float]] = {}
    skipped: list[str] = []
    for period in sorted(amounts_by_day):
        vals = [float(v) for v in amounts_by_day[period]
                if v is not None and math.isfinite(float(v))]
        if len(vals) != L1_COUNT:
            skipped.append(f"{period}: 行业数 {len(vals)}≠{L1_COUNT}，整日跳过（不补零）")
            continue
        total_yuan = sum(vals)
        if total_yuan <= 0:
            skipped.append(f"{period}: 全市场成交额 ≤0，整日跳过（不灌错口径）")
            continue
        top_yuan = sum(sorted(vals, reverse=True)[:TOP_N])
        top = top_yuan / 1e8
        total = total_yuan / 1e8
        row = {
            MAIN_CODE: round(top / total * 100.0, 2),
            "TOPN_AMOUNT": top,
            "ALL_AMOUNT": total,
        }
        issues = sanity_check_daily(period, row)
        if issues:
            skipped.append(
                f"{period}: 量级体检不通过（三码整日跳过）—— " + "；".join(issues)
            )
            continue
        result[period] = row
    return result, skipped


def check_anchors(result: Mapping[str, Mapping[str, float]]) -> list[str]:
    """首末锚点对拍：conc ≤0.01、TOPN/ALL ≤1 亿元；不通过抛错并拒绝写库。

    通过时返回逐点对拍明细（供 dry-run 打印）；失败时抛 ValueError 且返回前不写库。
    """
    problems: list[str] = []
    lines: list[str] = []
    for period, expected in ANCHORS.items():
        for code, exp in expected.items():
            tol = ANCHOR_TOL[code]
            actual = result.get(period, {}).get(code)
            if actual is None:
                problems.append(f"{period} {code} 缺数")
                lines.append(f"  [FAIL] {period} {code}: 缺数 expected={exp:.2f}")
                continue
            diff = abs(float(actual) - exp)
            ok = diff <= tol
            lines.append(
                f"  [{'PASS' if ok else 'FAIL'}] {period} {code}: "
                f"actual={float(actual):.2f} expected={exp:.2f} "
                f"diff={diff:.4f} tol={tol:g}"
            )
            if not ok:
                problems.append(f"{period} {code} diff={diff:.4f} > {tol:g}")
    if problems:
        raise ValueError("锚点对拍失败：" + "；".join(problems))
    return lines


def _health_report(
    result: Mapping[str, Mapping[str, float]], skipped: Sequence[str], start: str, end: str
) -> list[str]:
    lines = [
        f"[crowd-ad] 区间 {start}~{end}：有效 {len(result)} 日 / 跳过 {len(skipped)} 日"
        f"（效果图预期 {EXPECTED_POINTS} 点）",
        "[crowd-ad] 量级体检：",
    ]
    for code in CODES:
        _name, unit, (lo, hi) = CODE_META[code]
        vals = [row[code] for row in result.values() if code in row]
        rng = f"{min(vals):.2f}~{max(vals):.2f}" if vals else "无有效点"
        lines.append(f"  [PASS] {code}: {len(vals)} 点, 区间 {rng} {unit}, 判据 [{lo:g}, {hi:g}]")
    lines.append(f"[crowd-ad] 跳过明细 {len(skipped)} 条：")
    if skipped:
        lines.extend("  " + s for s in skipped)
    else:
        lines.append("  无")
    return lines


def build_rows(
    result: Mapping[str, Mapping[str, float]],
    run_id: str,
    updated_at: dt.datetime | None = None,
) -> list[dict]:
    """通过日 → macro_indicator 行；只产三码，period=YYYY-MM-DD，freq='D'。"""
    updated_at = updated_at or dt.datetime.now(dt.timezone.utc)
    rows: list[dict] = []
    for period in sorted(result):
        row = result[period]
        for code in CODES:
            name, unit, _ = CODE_META[code]
            rows.append({
                "indicator_code": code,
                "freq": "D",
                "period": period,
                "indicator_name": name,
                "val": round(float(row[code]), 6),
                "unit": unit,
                "yoy": None,
                "publish_time": dt.datetime.strptime(period, "%Y-%m-%d"),
                "source": SOURCE_LABEL,
                "run_id": run_id,
                "updated_at": updated_at,
            })
    return rows


def write_rows(conn, rows: list[dict]) -> int:
    """PK=(indicator_code,freq,period) 幂等 upsert；只碰传入的三码行。"""
    if not rows:
        return 0
    n = upsert_dataframe(
        conn, "market.macro_indicator", pd.DataFrame(rows),
        ("indicator_code", "freq", "period"), dialect="postgres",
    )
    conn.commit()
    return n


# ------------------------------------------------------------------ 主流程
def run_collection(
    start: str,
    end: str,
    *,
    dry_run: bool = False,
    conn=None,
    run_id: str | None = None,
    ad_module=None,
    updated_at: dt.datetime | None = None,
) -> str:
    """采集 → L1 筛选 → 逐日聚合 → 体检 → 锚点对拍 → （非 dry-run）落库。"""
    start = dt.date.fromisoformat(start).isoformat()
    end = dt.date.fromisoformat(end).isoformat()
    if start > end:
        raise ValueError(f"区间非法：{start} > {end}")

    ad = login_ad(ad_module)
    info = ad.InfoData()
    codes = select_l1_codes(info.get_industry_base_info())
    raw = info.get_industry_daily(
        codes, begin_date=int(start.replace("-", "")), end_date=int(end.replace("-", ""))
    )
    by_day = extract_amounts_by_day(raw, start, end)
    result, skipped = aggregate_daily(by_day)

    lines = _health_report(result, skipped, start, end)
    lines.append("[crowd-ad] 锚点对拍：")
    try:
        lines.extend(check_anchors(result))
    except ValueError as exc:
        print("\n".join(lines))
        print(f"[crowd-ad] 锚点对拍失败：{exc}；拒绝写库")
        raise
    print("\n".join(lines))

    if dry_run:
        return (f"dry-run：体检通过 {len(result)} 日 × {len(CODES)} 码，"
                f"可入库 {len(result) * len(CODES)} 行（未写库；锚点对拍通过）")
    if conn is None:
        raise RuntimeError("写库需要 conn；仅 dry-run 可不传（禁止隐式连库）")

    rid = run_id or f"{RUN_ID_PREFIX}-{dt.datetime.now().strftime('%Y%m%d%H%M%S')}"
    rows = build_rows(result, rid, updated_at)
    n = write_rows(conn, rows)
    return f"落库 {n} 行（{len(CODES)} 码 × {len(result)} 日；跳过 {len(skipped)} 日；run_id={rid}）"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="MI-07a 全市场拥挤度 AD 真实成交额采集落库")
    ap.add_argument("--start", default=DEFAULT_START, help="起始日 YYYY-MM-DD（默认 2025-12-01）")
    ap.add_argument("--end", default=DEFAULT_END, help="结束日 YYYY-MM-DD（默认 2026-12-01）")
    ap.add_argument("--dry-run", action="store_true", help="只做体检与锚点对拍，不连库不写库")
    ap.add_argument("--dsn", default=os.environ.get(
        "DATABASE_URL", "postgresql://postgres@127.0.0.1:5432/deepquantor"))
    args = ap.parse_args(argv)

    start = dt.date.fromisoformat(args.start).isoformat()
    end = dt.date.fromisoformat(args.end).isoformat()
    run_id = f"{RUN_ID_PREFIX}-{dt.datetime.now().strftime('%Y%m%d%H%M%S')}"

    if args.dry_run:
        msg = run_collection(start, end, dry_run=True, run_id=run_id)
    else:
        import psycopg2

        conn = psycopg2.connect(args.dsn)
        try:
            msg = run_collection(start, end, conn=conn, run_id=run_id)
        finally:
            conn.close()
    print(f"[crowd-ad] {msg}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
