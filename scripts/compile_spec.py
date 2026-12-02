#!/usr/bin/env python3
"""compile_spec —— Spec 编译锁守卫 + doc-sync 闸门（2026-12-03 治理项）。

背景：Spec MD 是唯一真源，spec.yaml 是其机器编译物（meta.source_md5 = MD 的 md5）。
2026-12-02 曾发生「需求文档改了、Spec 没跟」的链路断裂：现有门禁只校验
spec↔代码（spec_lint）与 spec MD↔yaml（md5 锁），**需求文档→Spec 方向无校验**。
本工具补齐两个方向：

  1. check     编译锁 check（yaml→MD 反查 + 结构校验）
     - yaml 可解析；meta.source_md5 == md5(Spec MD)
     - acceptance 断言：id 唯一、字段齐全（id/raw/decision_id）
     - 每条断言 raw（规范化后）必须能在 Spec MD 文本（规范化后）中找到出处
       —— 抓「yaml 加了断言但 MD 没写」的漂移
  2. bind-md5  MD 修改后重绑 source_md5（替代手改 yaml）
  3. doc-sync  需求文档→Spec 方向闸门（本轮新增的防复发机制）
     - 扫描需求文档中带日期标记的规则块（如「**同比口径统一规则**（2026-12-02 新增）」），
       提取加粗关键词，要求每个关键词在 Spec MD 或 spec.yaml 中出现 ≥1 次
     - 找不到 → 红：需求文档新增/修订了规则但 Spec 未覆盖，禁止派工开发
     - 无加粗关键词的说明性行（如 blockquote 依据）跳过，不产生噪音

退出码：0 通过 / 1 校验不通过 / 2 用法或文件错误

用法：
    python scripts/compile_spec.py check <spec.md> <spec.yaml>
    python scripts/compile_spec.py bind-md5 <spec.md> <spec.yaml>
    python scripts/compile_spec.py doc-sync <需求文档.md> <spec.md> <spec.yaml>
"""
from __future__ import annotations

import argparse
import hashlib
import re
import sys
from pathlib import Path

try:
    import yaml
except ImportError:  # pragma: no cover
    print("缺 pyyaml：pip install pyyaml", file=sys.stderr)
    sys.exit(2)

REQUIRED_ASSERT_FIELDS = ("id", "raw", "decision_id")

# 日期标记规则块的识别：行内含「（YYYY-MM-DD ...）」或「(YYYY-MM-DD ...)";
# 提取该行/邻近标题中的 **加粗** 词作为规则关键词
DATE_MARK = re.compile(r"[（(]\s*(20\d{2}-\d{2}-\d{2})[^）)]*[）)]")
BOLD = re.compile(r"\*\*([^*]+)\*\*")


def norm(text: str) -> str:
    """规范化：去所有空白字符，供子串反查（表格换行/空格差异不影响匹配）。"""
    return re.sub(r"\s+", "", text)


def md5_of(path: Path) -> str:
    return hashlib.md5(path.read_bytes()).hexdigest()


def _load(path: Path) -> str:
    if not path.is_file():
        print(f"文件不存在：{path}", file=sys.stderr)
        sys.exit(2)
    return path.read_text(encoding="utf-8")


# ---------------------------------------------------------------- check


def check(spec_md: Path, spec_yaml: Path) -> list[str]:
    """编译锁 check。返回错误列表（空 = 通过）。"""
    errors: list[str] = []
    md_text = _load(spec_md)
    try:
        data = yaml.safe_load(_load(spec_yaml)) or {}
    except yaml.YAMLError as e:
        return [f"spec.yaml 不可解析：{e}"]

    # ① md5 编译锁
    locked = ((data.get("meta") or {}).get("source_md5") or "").strip().lower()
    actual = md5_of(spec_md)
    if locked != actual:
        errors.append(
            f"编译锁不匹配：yaml meta.source_md5={locked or '(空)'}，"
            f"Spec MD 当前 md5={actual}。MD 已改而 yaml 未重编译——"
            f"运行 bind-md5 重绑或重新编译。"
        )

    # ② acceptance 断言结构与唯一性
    acc = data.get("acceptance") or []
    if not acc:
        errors.append("yaml 缺 acceptance 断言列表")
    seen: dict[str, int] = {}
    for i, a in enumerate(acc):
        aid = str(a.get("id") or f"(第{i}条无id)")
        seen[aid] = seen.get(aid, 0) + 1
        for field in REQUIRED_ASSERT_FIELDS:
            if not a.get(field):
                errors.append(f"断言 {aid} 缺必需字段 {field}")
    for aid, n in seen.items():
        if n > 1:
            errors.append(f"断言 id 重复：{aid} 出现 {n} 次")

    # ③ raw → MD 反查（doc-sync 的 yaml→MD 方向）
    md_norm = norm(md_text)
    for a in acc:
        aid = str(a.get("id") or "?")
        raw = str(a.get("raw") or "").strip()
        if not raw:
            continue
        if norm(raw) not in md_norm:
            errors.append(
                f"断言 {aid} 的 raw 在 Spec MD 中找不到出处（yaml 加了断言但 MD 没写，或两者已漂移）："
                f"「{raw[:60]}{'…' if len(raw) > 60 else ''}」"
            )
    return errors


# ---------------------------------------------------------------- bind-md5


def bind_md5(spec_md: Path, spec_yaml: Path) -> int:
    """重绑 meta.source_md5 为 Spec MD 当前 md5。文本级替换，不重排 yaml。"""
    text = _load(spec_yaml)
    actual = md5_of(spec_md)
    new_text, n = re.subn(
        r"(source_md5:\s*)([0-9a-fA-F]{32})", rf"\g<1>{actual}", text, count=1
    )
    if n == 0:
        print("yaml 中未找到 source_md5 字段，无法绑定", file=sys.stderr)
        return 2
    spec_yaml.write_text(new_text, encoding="utf-8")
    print(f"source_md5 已重绑为 {actual}（{spec_yaml.name}）")
    return 0


# ---------------------------------------------------------------- doc-sync


def extract_dated_rules(req_text: str) -> list[tuple[str, str]]:
    """从需求文档提取「带日期标记的规则关键词」。

    返回 [(date, keyword), ...]。仅收有 **加粗** 关键词的行（说明性行跳过）。
    """
    out: list[tuple[str, str]] = []
    for line in req_text.splitlines():
        m = DATE_MARK.search(line)
        if not m:
            continue
        bolds = BOLD.findall(line)
        if not bolds:
            continue
        # 取最长的加粗词作为规则关键词（规则名通常是最长的强调块）
        kw = max(bolds, key=len).strip()
        if kw:
            out.append((m.group(1), kw))
    return out


def doc_sync(req_doc: Path, spec_md: Path, spec_yaml: Path) -> list[str]:
    """需求文档→Spec 方向闸门。返回错误列表（空 = 通过）。

    关键词匹配规则（容忍措辞差、不放过真漂移）：
      1. 加粗词先剥离内嵌日期标记（如「同比口径统一规则（2026-12-02 新增）」→「同比口径统一规则」）
      2. 完整关键词未命中时，退用前 6 字核心词（规则名前缀足够特异：
         Spec 覆盖了规则时几乎必然出现其核心词；完全没覆盖时核心词也不会出现）
    """
    req_text = _load(req_doc)
    spec_text = _load(spec_md)
    try:
        ytext = _load(spec_yaml)
    except OSError as e:  # pragma: no cover
        return [f"spec.yaml 不可读：{e}"]

    haystack = norm(spec_text) + norm(ytext)
    errors: list[str] = []
    rules = extract_dated_rules(req_text)
    if not rules:
        print("提示：需求文档中未发现带日期标记的规则块，doc-sync 无可检项（通过）", file=sys.stderr)
        return []
    for date, kw in rules:
        kw_clean = norm(DATE_MARK.sub("", kw))
        if not kw_clean:
            continue
        core = kw_clean if len(kw_clean) <= 6 else kw_clean[:6]
        if kw_clean in haystack or core in haystack:
            continue
        errors.append(
            f"需求文档 {date} 的规则「{kw_clean}」未在 Spec（MD/yaml）中出现——"
            f"需求变更未同步 Spec，先按 doc-linkage 联动流程回填 Spec 再开发"
        )
    return errors


# ---------------------------------------------------------------- main


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="compile_spec（编译锁守卫 + doc-sync 闸门）")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p1 = sub.add_parser("check", help="编译锁 check：md5 锁 + 断言结构 + raw→MD 反查")
    p1.add_argument("spec_md")
    p1.add_argument("spec_yaml")

    p2 = sub.add_parser("bind-md5", help="MD 修改后重绑 yaml 的 source_md5")
    p2.add_argument("spec_md")
    p2.add_argument("spec_yaml")

    p3 = sub.add_parser("doc-sync", help="需求文档→Spec 方向闸门：带日期标记的规则块须被 Spec 覆盖")
    p3.add_argument("req_doc")
    p3.add_argument("spec_md")
    p3.add_argument("spec_yaml")

    a = ap.parse_args(argv)

    spec_md = Path(a.spec_md).resolve()
    spec_yaml = Path(a.spec_yaml).resolve()

    if a.cmd == "check":
        errors = check(spec_md, spec_yaml)
    elif a.cmd == "doc-sync":
        req_doc = Path(a.req_doc).resolve()
        errors = doc_sync(req_doc, spec_md, spec_yaml)
    else:
        return bind_md5(spec_md, spec_yaml)

    if errors:
        print(f"{a.cmd} 未通过：{len(errors)} 项\n", file=sys.stderr)
        for e in errors:
            print(f"  - {e}", file=sys.stderr)
        return 1
    print(f"{a.cmd} 通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
