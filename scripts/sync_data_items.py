#!/usr/bin/env python3
"""数据项同步 CLI：market.macro_indicator 实库聚合 → task.data_item 幂等种子。

用法：
    python3 scripts/sync_data_items.py            # 同步 + 打印摘要与抽样
    python3 scripts/sync_data_items.py --dry-run  # 只打印将写入的行，不落库

连接：DATABASE_URL 环境变量优先，否则读 services/web/.env，兜底本地默认。
幂等：按 id upsert，已有行不改 name（§4.5 ⑥），可重复执行。
"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

DEFAULT_DATABASE_URL = "postgres://postgres@127.0.0.1:5432/deepquantor"
ENV_FILE = Path(__file__).resolve().parents[1] / "services" / "web" / ".env"


def resolve_dsn() -> str:
    env = os.environ.get("DATABASE_URL")
    if env:
        return env
    if ENV_FILE.exists():
        for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line.startswith("DATABASE_URL="):
                return line.partition("=")[2].strip().strip("'\"")
    return DEFAULT_DATABASE_URL


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="sync_data_items")
    p.add_argument("--dry-run", action="store_true", help="只打印，不落库")
    args = p.parse_args(argv)

    import psycopg2

    from dq.data.data_item_sync import AGG_SQL, sync_data_items

    conn = psycopg2.connect(resolve_dsn())
    cur = conn.cursor()
    cur.execute(AGG_SQL)
    agg = cur.fetchall()
    print(f"实库聚合：market.macro_indicator 共 {len(agg)} 个已接入码")

    if args.dry_run:
        for r in agg[:5]:
            print("  样例（前 5 码）：", r[0], r[1], f"rows={r[2]}", f"latest={r[3]}")
        print("dry-run：未落库")
        return 0

    summary = sync_data_items(conn)
    print(f"data_item 同步完成：入库 {summary['codes']} 行"
          f"（新插入 {summary['inserted']}，更新 {summary['updated']}）")

    cur.execute(
        "SELECT id, name, freq, api, publish_slot, job_code, rows, latest_period,"
        " gap_periods, status FROM task.data_item ORDER BY id LIMIT 5")
    print("抽样（前 5 行，按 id 序）：")
    for row in cur.fetchall():
        print("  ", row)
    cur.execute("SELECT status, count(*) FROM task.data_item GROUP BY status")
    print("状态分布：", dict(cur.fetchall()))
    return 0


if __name__ == "__main__":
    sys.exit(main())
