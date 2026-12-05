#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""跨 harness 启动自检与同步（harness 无关）。

真源 = 本仓库：
  - skill 包   assets/dq-skills-backup.zip
  - 项目指令   harness-init/<入口>.md（codebuddy.md / QWEN.md / CLAUDE.md / AGENTS.md）

每个 harness 启动时调用一次，比对「本地 harness 空间」与真源，落后即同步：
  python3 scripts/harness_sync.py --harness codebuddy
  python3 scripts/harness_sync.py --harness qwen
  python3 scripts/harness_sync.py --harness claude
  python3 scripts/harness_sync.py --harness agents --skills-dir <dir> --instruction <path>

只检查不改：加 --check。跳过 skill：--no-skills；跳过指令：--no-instruction。

设计约束：
  - 纯标准库，不依赖任何平台 MCP / 外部包；
  - 路径以参数为准，--harness 只提供默认值，便于任意 harness 复用；
  - 同步是覆盖式的，先备份旧目录到 <skills-dir>/../skills-backup-<date>，可回滚；
  - zip 内目录名 dq-<域>，某些 harness 习惯带 -skill 后缀，用 --suffix 映射。
"""
import argparse
import datetime
import glob
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.normpath(os.path.join(HERE, ".."))
ASSETS = os.path.join(REPO, "assets")
HARNESS_INIT = os.path.join(REPO, "harness-init")
MANIFEST_PATH = os.path.join(ASSETS, "ASSET-MANIFEST.json")
ZIP_PATH = os.path.join(ASSETS, "dq-skills-backup.zip")

# 各 harness 默认布局；--harness 只给默认值，显式参数优先。
DEFAULTS = {
    "codebuddy": {"skills": "~/.codebuddy/skills", "instruction": "~/.codebuddy/codebuddy.md", "entry": "codebuddy.md", "suffix": "-skill"},
    "qwen":      {"skills": "~/.qwen/skills",     "instruction": "~/.qwen/QWEN.md",       "entry": "QWEN.md",      "suffix": ""},
    "claude":    {"skills": "~/.claude/skills",   "instruction": "~/.claude/CLAUDE.md",   "entry": "CLAUDE.md",    "suffix": ""},
    "agents":    {"skills": "~/.agents/skills",   "instruction": "~/.agents/AGENTS.md",   "entry": "AGENTS.md",    "suffix": ""},
}


def expand(p):
    return os.path.normpath(os.path.expanduser(p))


def md5_file(path):
    h = hashlib.md5()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def load_manifest():
    with open(MANIFEST_PATH, encoding="utf-8") as f:
        return json.load(f)["files"]


def zip_entries(z):
    """{顶层技能目录: {相对路径: bytes md5}}，忽略 MANIFEST.txt / 目录项。"""
    out = {}
    for n in z.namelist():
        if n.endswith("/") or n == "MANIFEST.txt":
            continue
        parts = n.split("/")
        if len(parts) < 2:
            continue
        rel = "/".join(parts[1:])
        if parts[0] == "dq-doc-manage" and rel == SELF_REFERENTIAL_REL:
            continue
        out.setdefault(parts[0], {})[rel] = hashlib.md5(_norm_bytes(rel, z.read(n))).hexdigest()
    return out


def resolve_local_dir(skills_dir, top, suffix):
    """解析本地实际目录名：优先带 suffix，回退无后缀（容忍历史命名不一致）。"""
    for name in (top + suffix, top):
        p = os.path.join(skills_dir, name)
        if os.path.isdir(p):
            return p
    return os.path.join(skills_dir, top + suffix)


def _norm_bytes(rel, data):
    """比对归一化：SKILL.md 的 name 行去掉 -skill 后缀，消除目录名映射带来的预期差异。"""
    if rel == "SKILL.md":
        txt = data.decode("utf-8")
        import re
        txt = re.sub(r"(?m)^(name:\s*\S+)-skill\s*$", r"\1", txt)
        return txt.encode("utf-8")
    return data


# 自指文件：注册表在打包后才回写，包内必然滞后一版， md5 比对永远不等；
# 两侧同时排除，避免每次自检都把 dq-doc-manage 误判为 stale。
SELF_REFERENTIAL_REL = "assets/doc_center_assets.json"


def local_entries(skills_dir, top, suffix):
    """本地目录按 zip 顶层名 + suffix 映射（自动回退）；返回 {相对路径: md5}。"""
    root = resolve_local_dir(skills_dir, top, suffix)
    out = {}
    if not os.path.isdir(root):
        return out
    for dp, dn, fn in os.walk(root):
        dn[:] = [d for d in dn if d not in {"__pycache__", ".pytest_cache", ".ruff_cache", "node_modules"}]
        for f in fn:
            if f.endswith((".pyc", ".pyo")):
                continue
            p = os.path.join(dp, f)
            with open(p, "rb") as fh:
                data = fh.read()
            rel = os.path.relpath(p, root).replace(os.sep, "/")
            if top == "dq-doc-manage" and rel == SELF_REFERENTIAL_REL:
                continue
            out[rel] = hashlib.md5(_norm_bytes(rel, data)).hexdigest()
    return out


def diff_skill(zmap, skills_dir, suffix):
    """返回 [(顶层名, 状态, 说明)]；状态 = ok / missing / stale / extra。"""
    result = []
    for top in sorted(zmap):
        expected = zmap[top]
        actual = local_entries(skills_dir, top, suffix)
        miss = [k for k in expected if k not in actual]
        wrong = [k for k in expected if k in actual and expected[k] != actual[k]]
        extra = [k for k in actual if k not in expected]
        if not actual:
            result.append((top, "missing", "本地未安装"))
        elif miss or wrong:
            result.append((top, "stale", f"缺 {len(miss)} / 异 {len(wrong)} 文件"))
        elif extra:
            result.append((top, "extra", f"多 {len(extra)} 文件（不自动删，人工确认）"))
        else:
            result.append((top, "ok", "一致"))
    return result


def sync_skills(z, zmap, skills_dir, suffix, apply):
    os.makedirs(skills_dir, exist_ok=True)
    changed = False
    for top, expected in zmap.items():
        actual = local_entries(skills_dir, top, suffix)
        if all(k in actual and actual[k] == v for k, v in expected.items()) and len(actual) == len(expected):
            continue
        changed = True
        target = resolve_local_dir(skills_dir, top, suffix)
        print(f"  [SKILL] {top} -> {target}")
        if not apply:
            continue
        if os.path.isdir(target):
            stamp = datetime.date.today().isoformat()
            backup_root = os.path.normpath(os.path.join(skills_dir, "..", f"skills-backup-{stamp}"))
            os.makedirs(backup_root, exist_ok=True)
            old = os.path.join(backup_root, top + suffix)
            if os.path.isdir(old):
                shutil.rmtree(old)
            shutil.move(target, old)
        tmp = tempfile.mkdtemp(prefix="hsync-")
        try:
            stage = os.path.join(tmp, top)
            os.makedirs(stage, exist_ok=True)
            for rel in expected:
                data = z.read(f"{top}/{rel}")
                p = os.path.join(stage, rel.replace("/", os.sep))
                os.makedirs(os.path.dirname(p), exist_ok=True)
                with open(p, "wb") as f:
                    f.write(data)
            # 目录名带后缀时，同步 SKILL.md 的 name 字段，保持注册名与目录名一致
            if suffix:
                p = os.path.join(stage, "SKILL.md")
                if os.path.isfile(p):
                    txt = open(p, encoding="utf-8", newline="").read()
                    txt = txt.replace(f"name: {top}\n", f"name: {top}{suffix}\n", 1)
                    with open(p, "w", encoding="utf-8", newline="") as f:
                        f.write(txt)
            # 自指注册表保留本地较新版本，不用包内滞后一版的副本回退
            if top == "dq-doc-manage":
                local_reg = os.path.join(target, SELF_REFERENTIAL_REL.replace("/", os.sep))
                if not os.path.isfile(local_reg):
                    local_reg = os.path.join(backup_root, top + suffix, SELF_REFERENTIAL_REL.replace("/", os.sep))
                if os.path.isfile(local_reg):
                    dst = os.path.join(stage, SELF_REFERENTIAL_REL.replace("/", os.sep))
                    os.makedirs(os.path.dirname(dst), exist_ok=True)
                    shutil.copy2(local_reg, dst)
            shutil.move(stage, target)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    return changed


def sync_instruction(entry, instruction, apply):
    src = os.path.join(HARNESS_INIT, entry)
    if not os.path.isfile(src):
        print(f"  [INSTR] 真源缺失: harness-init/{entry}（跳过）")
        return False
    if os.path.isfile(instruction) and md5_file(src) == md5_file(instruction):
        return False
    print(f"  [INSTR] {entry} -> {instruction}")
    if apply:
        os.makedirs(os.path.dirname(instruction), exist_ok=True)
        if os.path.isfile(instruction):
            shutil.copy2(instruction, instruction + ".bak")
        shutil.copy2(src, instruction)
    return True


def verify_assets():
    """资产清单 md5/size 全项校验。返回错误列表（空 = 全绿）。"""
    errors = []
    for rel, meta in load_manifest().items():
        p = os.path.join(ASSETS, rel)
        if not os.path.isfile(p):
            errors.append(f"资产缺失: {rel}")
            continue
        if md5_file(p) != meta.get("md5", ""):
            errors.append(f"资产 md5 漂移: {rel}")
        if "size" in meta and os.path.getsize(p) != meta["size"]:
            errors.append(f"资产 size 漂移: {rel}")
    return errors


def verify_spec_locks(skills_dir, suffix, python_exe):
    """用同步后的 skill 版 compile_spec.py 校验 assets/specs 全部编译锁。"""
    local = resolve_local_dir(skills_dir, "dq-doc-manage", suffix)
    compiler = os.path.join(local, "scripts", "compile_spec.py")
    if not os.path.isfile(compiler):
        return [f"编译锁脚本缺失: {compiler}（先完成 skill 同步）"]
    errors = []
    specs = sorted(glob.glob(os.path.join(ASSETS, "specs", "*.md")))
    for md in specs:
        yml = md[:-3] + ".spec.yaml"
        if not os.path.isfile(yml):
            errors.append(f"Spec 缺编译物: {os.path.basename(md)}")
            continue
        r = subprocess.run(
            [python_exe, compiler, "check", md, yml],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
        )
        if r.returncode != 0:
            msg = (r.stdout or r.stderr or "").strip().replace("\n", " ")
            errors.append(f"{os.path.basename(md)}: {msg[:300]}")
    return errors


def main():
    ap = argparse.ArgumentParser(description="跨 harness 启动自检与同步")
    ap.add_argument("--harness", choices=sorted(DEFAULTS), default=None, help="harness 类型（只提供默认路径）")
    ap.add_argument("--skills-dir", default=None, help="本地 skill 目录（覆盖默认值）")
    ap.add_argument("--instruction", default=None, help="本地项目指令文件（覆盖默认值）")
    ap.add_argument("--suffix", default=None, help="skill 目录名后缀，如 -skill（覆盖默认值）")
    ap.add_argument("--check", action="store_true", help="只检查不改")
    ap.add_argument("--no-skills", action="store_true")
    ap.add_argument("--no-instruction", action="store_true")
    ap.add_argument("--no-verify", action="store_true", help="跳过资产 md5 与 Spec 编译锁校验")
    ap.add_argument("--python", default=sys.executable, help="校验用 Python（须装 pyyaml），默认当前解释器")
    ap.add_argument("--print-ssh", action="store_true", help="打印仓库 SSH 坐标（harness 无关，供降级路径取用）")
    args = ap.parse_args()

    if args.print_ssh:
        # 坐标真值在 harness-init/codebuddy.md §3；从那里提取，不硬编码到调用方
        entry = os.path.join(HARNESS_INIT, "codebuddy.md")
        if os.path.isfile(entry):
            import re
            m = re.search(r'git@[^\s`]+deepquantor\.git', open(entry, encoding="utf-8").read())
            if m:
                print(m.group(0))
                return 0
        print("git@github.com:zhonghongmin/deepquantor.git")  # 兜底
        return 0

    d = DEFAULTS.get(args.harness, DEFAULTS["agents"])
    skills_dir = expand(args.skills_dir or d["skills"])
    instruction = expand(args.instruction or d["instruction"])
    entry = d["entry"]
    suffix = args.suffix if args.suffix is not None else d["suffix"]
    apply = not args.check

    if not os.path.isfile(ZIP_PATH) or not os.path.isfile(MANIFEST_PATH):
        print("FATAL: 未定位到 git 仓库 assets/（脚本须在仓库内运行）")
        return 2

    manifest = load_manifest()
    changed = False
    with zipfile.ZipFile(ZIP_PATH) as z:
        zmap = zip_entries(z)
        if not args.no_skills:
            report = diff_skill(zmap, skills_dir, suffix)
            bad = [r for r in report if r[1] in ("missing", "stale")]
            print(f"[SKILL] 真源 {len(zmap)} 项 / {sum(len(v) for v in zmap.values())} 文件；异常 {len(bad)} 项")
            for top, st, msg in report:
                if st != "ok":
                    print(f"  - {top}: {st} ({msg})")
            if bad:
                changed |= sync_skills(z, zmap, skills_dir, suffix, apply)
    if not args.no_instruction:
        changed |= sync_instruction(entry, instruction, apply)

    # 校验（--check / 正常执行都跑，--no-verify 可跳）
    verify_bad = []
    if not args.no_verify:
        print("[VERIFY] 资产 md5/size + Spec 编译锁")
        verify_bad += verify_assets()
        verify_bad += verify_spec_locks(skills_dir, suffix, args.python)
        for e in verify_bad:
            print(f"  - {e}")

    if args.check:
        status = []
        if changed:
            status.append("需同步（去掉 --check 执行）")
        if verify_bad:
            status.append(f"校验未过 {len(verify_bad)} 项")
        print("初始化检查：" + ("；".join(status) if status else "已最新且校验通过"))
        return 1 if (changed or verify_bad) else 0
    if verify_bad:
        print("初始化未完成：校验未过，见上（skill/指令已同步）")
        return 1
    print("初始化完成" + ("（已同步 skill / 指令到本 harness 空间）" if changed else "（真值已最新）"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
