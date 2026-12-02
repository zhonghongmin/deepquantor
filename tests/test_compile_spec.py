"""compile_spec.py（编译锁守卫 + doc-sync 闸门）单测。

覆盖：
  - check：md5 锁、断言结构/唯一性、raw→MD 反查
  - bind-md5：MD 改后重绑恢复绿灯
  - doc-sync：需求文档带日期标记规则块须被 Spec 覆盖（含日期后缀剥离、真漂移必须红）
"""
from __future__ import annotations

import hashlib
import subprocess
import sys
from pathlib import Path

import pytest

TOOL = Path(__file__).resolve().parent.parent / "scripts" / "compile_spec.py"

SPEC_MD = """# 测试 Spec

> **机器编译物**：spec.yaml — 由 compile_spec.py 从本 MD 确定性编译；改本 MD 后须重编译并重跑编译锁 check。

## 1. 开工前置

| 编号 | 前置 | 当前状态 | 处理 |
|---|---|---|---|
| G1 | 需求文档合入 | 已合入 | — |

## 4. 条目拆解

| 条目 | 职责 | 验收 | 断言ID | 决议来源 |
| --- | --- | --- | --- | --- |
| XX-01 | 卡片 | 维度卡 出现数 = 4 | A-XX01-01 | D-1 |
| XX-01 | 卡片 | 同卡内当月 / 累计混用 出现数 = 0 | A-XX01-02 | D-1 |
"""

SPEC_YAML_TMPL = """# 由 compile_spec.py 从 Spec MD 确定性编译，非手写真源
meta:
  spec_source: 改造Spec.md
  source_md5: {md5}
  compiler: compile_spec.py v1.0
traceability:
  tracking_sheet: 测试跟踪表
  decision_id: []
gates:
  dev_entry:
  - id: G1
    item: 需求文档合入
    status: 已合入
    consequence: —
acceptance:
- id: A-XX01-01
  source: '### 4. 条目拆解'
  given: 维度卡
  when: 维度卡 出现数 = 4
  then:
  - op: count_eq
    target: 维度卡
    value: 4
  raw: 维度卡 出现数 = 4
  decision_id: D-1
- id: A-XX01-02
  source: '### 4. 条目拆解'
  given: 口径
  when: 同卡内当月 / 累计混用 出现数 = 0
  then:
  - op: count_eq
    target: 混用
    value: 0
  raw: 同卡内当月 / 累计混用 出现数 = 0
  decision_id: D-1
"""

REQ_DOC = """# 测试需求文档

- **维度口径统一规则**（2026-12-02 新增）：每卡口径单一且一致。
- 正文说明行（2026-11-30）：无加粗关键词的说明行，跳过不检。
"""


def run(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(TOOL), *args], capture_output=True, text=True
    )


@pytest.fixture()
def pair(tmp_path: Path) -> tuple[Path, Path]:
    """最小合法 Spec MD + yaml 对（md5 已绑定）。"""
    md = tmp_path / "spec.md"
    md.write_text(SPEC_MD, encoding="utf-8")
    yml = tmp_path / "spec.yaml"
    yml.write_text(
        SPEC_YAML_TMPL.format(md5=hashlib.md5(md.read_bytes()).hexdigest()),
        encoding="utf-8",
    )
    return md, yml


# ---------------------------------------------------------------- check


def test_check_pass(pair: tuple[Path, Path]) -> None:
    r = run("check", str(pair[0]), str(pair[1]))
    assert r.returncode == 0, r.stderr


def test_check_fail_md5_mismatch(pair: tuple[Path, Path]) -> None:
    md, yml = pair
    md.write_text(md.read_text(encoding="utf-8") + "\n<!-- 改了一行 -->\n", encoding="utf-8")
    r = run("check", str(md), str(yml))
    assert r.returncode == 1
    assert "编译锁不匹配" in r.stderr


def test_check_fail_raw_not_in_md(pair: tuple[Path, Path]) -> None:
    """yaml 加了断言但 MD 没写 → raw 反查必须红（抓 yaml 单方面漂移）。"""
    _, yml = pair
    text = yml.read_text(encoding="utf-8").replace(
        "  decision_id: D-1\n",
        "  decision_id: D-1\n- id: A-XX01-99\n  raw: 幽灵断言凭空出现\n  decision_id: D-1\n",
    )
    yml.write_text(text, encoding="utf-8")
    r = run("check", str(pair[0]), str(yml))
    assert r.returncode == 1
    assert "找不到出处" in r.stderr


def test_check_fail_duplicate_id(pair: tuple[Path, Path]) -> None:
    _, yml = pair
    text = yml.read_text(encoding="utf-8").replace(
        "- id: A-XX01-02", "- id: A-XX01-01", 1
    )
    yml.write_text(text, encoding="utf-8")
    r = run("check", str(pair[0]), str(yml))
    assert r.returncode == 1
    assert "重复" in r.stderr


def test_check_fail_unparsable_yaml(tmp_path: Path) -> None:
    md = tmp_path / "spec.md"
    md.write_text(SPEC_MD, encoding="utf-8")
    yml = tmp_path / "spec.yaml"
    yml.write_text("meta: [oops", encoding="utf-8")
    r = run("check", str(md), str(yml))
    assert r.returncode == 1
    assert "不可解析" in r.stderr


# ---------------------------------------------------------------- bind-md5


def test_bind_md5_rebinds_and_restores_green(pair: tuple[Path, Path]) -> None:
    md, yml = pair
    md.write_text(md.read_text(encoding="utf-8") + "\n<!-- MD 修订 -->\n", encoding="utf-8")
    assert run("check", str(md), str(yml)).returncode == 1  # 改 MD 后先红

    r = run("bind-md5", str(md), str(yml))
    assert r.returncode == 0, r.stderr
    md5 = hashlib.md5(md.read_bytes()).hexdigest()
    assert md5 in yml.read_text(encoding="utf-8")
    assert run("check", str(md), str(yml)).returncode == 0  # 重绑后恢复绿灯


# ---------------------------------------------------------------- doc-sync


def test_doc_sync_pass_when_covered(tmp_path: Path, pair: tuple[Path, Path]) -> None:
    """规则核心词已出现在 Spec MD → 通过（含日期后缀剥离）。"""
    req = tmp_path / "req.md"
    # 关键词「维度口径统一规则」前 6 字「维度口径统一」不在 MD；用完整词命中需 MD 有词——
    # 此处 MD 表格无该词，故构造一条 MD 确实覆盖的规则
    req.write_text("- **当月 / 累计混用规则**（2026-12-02 新增）：同卡禁混用。\n", encoding="utf-8")
    r = run("doc-sync", str(req), str(pair[0]), str(pair[1]))
    assert r.returncode == 0, r.stderr


def test_doc_sync_fail_on_uncovered_rule(tmp_path: Path, pair: tuple[Path, Path]) -> None:
    """需求文档新增 Spec 完全没提的规则 → 必须红（本轮断裂场景的回归用例）。"""
    req = tmp_path / "req.md"
    req.write_text("- **杠杆率预警展示规则**（2026-12-03 新增）：细项含融资余额徽标。\n", encoding="utf-8")
    r = run("doc-sync", str(req), str(pair[0]), str(pair[1]))
    assert r.returncode == 1
    assert "未在 Spec" in r.stderr


def test_doc_sync_strips_date_inside_keyword(tmp_path: Path, pair: tuple[Path, Path]) -> None:
    """日期标记在加粗词内部（**xx规则（日期 新增）**）时剥离后匹配，不误报。"""
    req = tmp_path / "req.md"
    md, yml = pair
    # 在 MD 中补一行，使「口径统一」可命中
    md.write_text(md.read_text(encoding="utf-8") + "\n口径统一规则已在 §4 落地。\n", encoding="utf-8")
    # MD 变了必须重绑，否则 check 维度先红
    run("bind-md5", str(md), str(yml))
    req.write_text("- **口径统一规则（2026-12-02 新增）**：每卡口径单一。\n", encoding="utf-8")
    r = run("doc-sync", str(req), str(md), str(yml))
    assert r.returncode == 0, r.stderr


def test_doc_sync_no_dated_rules_passes(tmp_path: Path, pair: tuple[Path, Path]) -> None:
    req = tmp_path / "req.md"
    req.write_text("# 无日期标记的需求文档\n\n普通条目内容。\n", encoding="utf-8")
    r = run("doc-sync", str(req), str(pair[0]), str(pair[1]))
    assert r.returncode == 0
