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

千问Go（Qwen Code 宿主，技能装成 dq-<域>-<哈希> 且入口文件名是 AGENTS.md）——
用 qwen 档并显式给出本 harness 的两个路径与真源入口名：
  python3 scripts/harness_sync.py --harness qwen \
    --skills-dir "<宿主 User Data>/qwen-agent/<项目>/skills" \
    --instruction "<项目根>/AGENTS.md" --entry-source QWEN.md \
    --python <带 pyyaml 的解释器>

只检查不改：加 --check。跳过 skill：--no-skills；跳过指令：--no-instruction。
覆盖前备份：加 --backup（默认关闭——项目恢复约定一律走 git 真值，不落本地副本）。

设计约束：
  - 纯标准库，不依赖任何平台 MCP / 外部包；
  - 路径以参数为准，--harness 只提供默认值，便于任意 harness 复用；
  - 技能同步是覆盖式的：只按清单写落后的文件，且**只在已解析到的本地目录里改**，
    解析不到唯一目录就跳过并报 WARN，绝不在旁边新建裸名目录（否则新旧两套
    同时被平台索引，看着"同步成功"实际仍在跑旧版）；--backup 才备份旧目录；
  - zip 不下载、不整包解压：包的新旧由 git pull 决定，脚本只按需取包内文件；
  - 项目指令只在**本地确实落后**时才覆盖（先比内容，再比仓库侧真实更新时间），
    本地较新则不覆盖并提示回写 git，避免把某个 harness 的指令降级。
"""
import argparse
import datetime
import glob
import hashlib
import json
import os
import re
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
# source = 该 harness 在 harness-init/ 下对应的真源入口名（默认与 entry 同名）。
DEFAULTS = {
    "codebuddy": {"skills": "~/.codebuddy/skills", "instruction": "~/.codebuddy/codebuddy.md", "entry": "codebuddy.md", "suffix": "-skill", "hash_match": True},
    "qwen":      {"skills": "~/.qwen/skills",     "instruction": "~/.qwen/QWEN.md",       "entry": "QWEN.md",      "suffix": "",       "hash_match": True, "source": "QWEN.md"},
    "claude":    {"skills": "~/.claude/skills",   "instruction": "~/.claude/CLAUDE.md",   "entry": "CLAUDE.md",    "suffix": "",       "hash_match": True},
    "agents":    {"skills": "~/.agents/skills",   "instruction": "~/.agents/AGENTS.md",   "entry": "AGENTS.md",    "suffix": "",       "hash_match": True},
    "trae":      {"skills": "~/.trae/skills",     "instruction": "~/.trae/trae.md",       "entry": "trae.md",      "suffix": "",       "hash_match": True},
}

# 平台（千问Go 等）会把技能装成 dq-<域>-<8~12位十六进制哈希>，与 zip 顶层名只差哈希段。
HASH_TAIL = re.compile(r"-[0-9a-f]{6,12}$")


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


def _norm_bytes(rel, data):
    """比对归一化：SKILL.md 的 name 行去掉 -skill 后缀，消除目录名映射带来的预期差异。"""
    if rel == "SKILL.md":
        try:
            txt = data.decode("utf-8")
        except UnicodeDecodeError:
            return data
        txt = re.sub(r"(?m)^(name:\s*\S+)-skill\s*$", r"\1", txt)
        return txt.encode("utf-8")
    return data


# 自指文件：注册表在打包后才回写，包内必然滞后一版，md5 比对永远不等；
# 两侧同时排除，避免每次自检都把 dq-doc-manage 误判为 stale。
SELF_REFERENTIAL_REL = "assets/doc_center_assets.json"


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


def resolve_local_dir(skills_dir, top, suffix, hash_match=True):
    """解析本地实际目录名：① top+suffix ② 裸名 top ③ 平台哈希后缀目录（须唯一命中）。

    返回 None 表示「有多个哈希目录、无法判定哪个在用」——调用方必须跳过而不是新建目录。
    """
    for name in (top + suffix, top):
        p = os.path.join(skills_dir, name)
        if os.path.isdir(p):
            return p
    if hash_match:
        cands = [d for d in sorted(glob.glob(os.path.join(skills_dir, top + "-*")))
                 if os.path.isdir(d) and HASH_TAIL.match(os.path.basename(d)[len(top):])]
        if len(cands) == 1:
            return cands[0]
        if len(cands) > 1:
            print(f"  [WARN] {top}: 哈希目录歧义 {[os.path.basename(c) for c in cands]}，跳过（不在旁边新建裸名目录）")
            return None
    return os.path.join(skills_dir, top + suffix)


def local_entries(skills_dir, top, suffix, hash_match=True):
    """本地目录按解析结果读取；返回 {相对路径: md5}。解析失败返回空。"""
    root = resolve_local_dir(skills_dir, top, suffix, hash_match)
    out = {}
    if root is None or not os.path.isdir(root):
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


def diff_skill(zmap, skills_dir, suffix, hash_match=True):
    """返回 [(顶层名, 状态, 说明)]；状态 = ok / missing / stale / extra。"""
    result = []
    for top in sorted(zmap):
        expected = zmap[top]
        actual = local_entries(skills_dir, top, suffix, hash_match)
        miss = [k for k in expected if k not in actual]
        wrong = [k for k in expected if k in actual and expected[k] != actual[k]]
        extra = [k for k in actual if k not in expected]
        if not actual:
            result.append((top, "missing", "本地未安装或目录解析失败"))
        elif miss or wrong:
            result.append((top, "stale", f"缺 {len(miss)} / 异 {len(wrong)} 文件"))
        elif extra:
            result.append((top, "extra", f"多 {len(extra)} 文件（不自动删，人工确认）"))
        else:
            result.append((top, "ok", "一致"))
    return result


def discover_qwen_skills_dir():
    """千问Go（宿主 App）的技能目录由平台按工作区生成，形如
    <LOCALAPPDATA>/Qianwen/User Data/qwen-agent/<工作区id>/skills，路径含机器与工作区变量，
    没法写死进默认值。qwen 不像 WorkBuddy 那样由 APP 代劳装载 skill，脚本必须自己认路：
    在固定父目录下扫「装着 dq-* 技能」的 skills 目录，唯一命中才采用，多命中则要求显式传参。
    """
    roots = []
    for env in ("LOCALAPPDATA", "APPDATA"):
        base = os.environ.get(env)
        if base:
            roots.append(os.path.join(base, "Qianwen", "User Data", "qwen-agent", "*", "skills"))
            roots.append(os.path.join(base, "Qianwen", "qwen-agent", "*", "skills"))
    hits = []
    for pat in roots:
        for d in glob.glob(pat):
            if not os.path.isdir(d) or d in hits:
                continue
            if any(re.match(r"dq-[a-z]", x) for x in os.listdir(d)):
                hits.append(d)
    uniq = sorted(set(hits))
    if len(uniq) == 1:
        return uniq[0], None
    if len(uniq) > 1:
        return None, "发现多个装着 dq-* 的宿主技能目录：" + "; ".join(uniq) + "；请用 --skills-dir 指定"
    return None, None


def discover_qwen_instruction(skills_dir):
    """从宿主技能目录里的 <工作区id> 反推项目根的 AGENTS.md（qwen 唯一上下文入口）。

    宿主项目根形如 <文档根>/qwen-agent/<工作区id>/<项目名>/AGENTS.md，项目名由用户起，
    因此只认「同一工作区 id 下唯一存在 AGENTS.md 的项目」，多命中则要求显式传参。
    """
    m = re.search(r"[\\/]qwen-agent[\\/]([^\\/]+)[\\/]skills$", skills_dir)
    if not m:
        return None, None
    ws = m.group(1)
    doc_roots = [os.path.join(os.path.expanduser("~"), "Documents", "qwen-agent", ws),
                 os.path.join("D:", os.sep, "Documents", "qwen-agent", ws),
                 os.path.join("C:", os.sep, "Users", os.environ.get("USERNAME", ""), "Documents", "qwen-agent", ws)]
    hits = []
    for base in doc_roots:
        for p in glob.glob(os.path.join(base, "*", "AGENTS.md")):
            if os.path.isfile(p) and p not in hits:
                hits.append(os.path.normpath(p))
    uniq = sorted(set(hits))
    if len(uniq) == 1:
        return uniq[0], None
    if len(uniq) > 1:
        return None, "同一工作区下找到多个 AGENTS.md：" + "; ".join(uniq) + "；请用 --instruction 指定"
    return None, None


def sync_skills(z, zmap, skills_dir, suffix, apply, hash_match=True, backup=False):
    if not os.path.isdir(skills_dir):
        print(f"  [WARN] 技能目录不存在: {skills_dir}")
        print("         不凭空新建目录（否则会与宿主真实技能目录并成两套、假性同步成功）。")
        print("         首次安装请显式传 --skills-dir 指向宿主真实技能目录。")
        return False
    changed = False
    backup_root = os.path.join(os.path.dirname(os.path.abspath(skills_dir)),
                               f"skills-backup-{datetime.date.today().isoformat()}")
    for top, expected in zmap.items():
        target = resolve_local_dir(skills_dir, top, suffix, hash_match)
        if target is None:
            print(f"  [SKIP] {top}: 本地目录无法唯一解析，需人工处理")
            continue
        actual = local_entries(skills_dir, top, suffix, hash_match)
        miss = [k for k in expected if k not in actual]
        wrong = [k for k in expected if k in actual and actual[k] != expected[k]]
        if not actual and not os.path.isdir(target):
            miss = list(expected)  # 全新安装：整包铺到期望目录
        if not miss and not wrong:
            continue
        changed = True
        print(f"  [SKILL] {top} -> {target}（写入 {len(miss) + len(wrong)} 文件）")
        if not apply:
            continue
        if backup and os.path.isdir(target):
            os.makedirs(backup_root, exist_ok=True)
            old = os.path.join(backup_root, os.path.basename(target))
            if os.path.isdir(old):
                shutil.rmtree(old)
            shutil.move(target, old)
        tmp = tempfile.mkdtemp(prefix="hsync-")
        try:
            fresh = not os.path.isdir(target)
            stage = os.path.join(tmp, "stage")
            if not fresh:
                # 原地补写：以现网目录为底，只覆盖落后文件，保住本地多出的文件（仅提示不删）
                shutil.copytree(target, stage)
            else:
                os.makedirs(stage, exist_ok=True)
            for rel in miss + wrong:
                p = os.path.join(stage, rel.replace("/", os.sep))
                os.makedirs(os.path.dirname(p), exist_ok=True)
                with open(p, "wb") as f:
                    f.write(z.read(f"{top}/{rel}"))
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
                rel_local = SELF_REFERENTIAL_REL.replace("/", os.sep)
                local_reg = os.path.join(target, rel_local)
                if not os.path.isfile(local_reg):
                    local_reg = os.path.join(backup_root, os.path.basename(target), rel_local)
                if os.path.isfile(local_reg):
                    dst = os.path.join(stage, rel_local)
                    os.makedirs(os.path.dirname(dst), exist_ok=True)
                    shutil.copy2(local_reg, dst)
            if fresh:
                os.makedirs(os.path.dirname(target), exist_ok=True)
                shutil.move(stage, target)
            else:
                shutil.copytree(stage, target, dirs_exist_ok=True)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    return changed


def canon_text(b):
    """指令文件内容归一化：忽略 BOM、CRLF/CR 行尾与文件末尾空白（多为换行符差异）。"""
    return re.sub(r"\s+$", "", b.decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n")).encode()


def repo_update_time(rel):
    """仓库侧真实更新时间。

    工作区对该文件有未提交改动 → 用其 mtime（刚改的就是最新）；
    工作区干净 → 用 git 最后提交时间（checkout 会重写 mtime，不能当更新依据）。
    """
    p = os.path.join(REPO, rel.replace("/", os.sep))
    try:
        st = subprocess.run(["git", "-C", REPO, "status", "--porcelain", "--", rel],
                            capture_output=True, text=True, encoding="utf-8", errors="replace")
        if (st.stdout or "").strip():
            return int(os.path.getmtime(p)), "工作区未提交改动"
    except OSError:
        pass
    try:
        r = subprocess.run(["git", "-C", REPO, "log", "-1", "--format=%ct", "--", rel],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        v = (r.stdout or "").strip()
        if v.isdigit():
            return int(v), "git 提交时间"
    except OSError:
        pass
    return int(os.path.getmtime(p)), "工作区 mtime"


def fmt_ts(ts):
    return datetime.datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M:%S") if ts else "不存在"


def sync_instruction(source, instruction, apply, backup=False, explicit=True):
    """项目指令：先比内容，再比真实更新时间，只有本地落后才覆盖。

    未显式传 --instruction 且默认路径上不存在该文件时，只提示不创建——
    凭空生成一份指令不会有任何 harness 去加载它，只会留下误导性的"已同步"假象。
    """
    src = os.path.join(HARNESS_INIT, source)
    if not os.path.isfile(src):
        print(f"  [INSTR] 真源缺失: harness-init/{source}（跳过）")
        return False
    if not explicit and not os.path.isfile(instruction):
        print(f"  [WARN] 本 harness 的项目指令文件不存在: {instruction}")
        print("         不凭空创建；请显式传 --instruction 指向本 harness 实际加载的入口文件。")
        return False
    src_b = open(src, "rb").read()
    dst_b = open(instruction, "rb").read() if os.path.isfile(instruction) else None

    if dst_b is not None and canon_text(src_b) == canon_text(dst_b):
        how = "字节完全一致" if src_b == dst_b else "内容等价（仅末尾换行等空白差异）"
        print(f"  [INSTR] {source} ↔ 本地指令 已最新：{how}，不覆盖")
        return False

    rt, rsrc = repo_update_time(f"harness-init/{source}")
    lt = int(os.path.getmtime(instruction)) if os.path.isfile(instruction) else 0
    print(f"  [INSTR] 有实质差异｜仓库({source}) {fmt_ts(rt)}（{rsrc}） vs 本地 {fmt_ts(lt)}")
    if lt and lt > rt:
        print("  [INSTR] 本地较新，不覆盖；请把本地改动回写仓库 harness-init/ 并提交 git（真值在仓库）")
        return False
    if not apply:
        print("  [INSTR] 本地落后，需覆盖（--check 未执行）")
        return True
    if backup and os.path.isfile(instruction):
        shutil.copy2(instruction, instruction + ".bak")
    os.makedirs(os.path.dirname(instruction), exist_ok=True)
    with open(instruction, "wb") as f:
        f.write(src_b)
    print(f"  [INSTR] 本地落后，已覆盖 -> {instruction}")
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


def verify_spec_locks(skills_dir, suffix, python_exe, hash_match=True):
    """用同步后的 skill 版 compile_spec.py 校验 assets/specs 全部编译锁。"""
    local = resolve_local_dir(skills_dir, "dq-doc-manage", suffix, hash_match)
    compiler = os.path.join(local or "", "scripts", "compile_spec.py")
    if not local or not os.path.isfile(compiler):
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
    ap.add_argument("--entry-source", default=None, help="该 harness 在 harness-init 下的真源入口名（如千问Go 用 QWEN.md 喂本地 AGENTS.md）")
    ap.add_argument("--suffix", default=None, help="skill 目录名后缀，如 -skill（覆盖默认值）")
    ap.add_argument("--no-hash-match", action="store_true", help="关闭平台哈希目录（dq-<域>-<哈希>）自动识别")
    ap.add_argument("--check", action="store_true", help="只检查不改")
    ap.add_argument("--no-skills", action="store_true")
    ap.add_argument("--no-instruction", action="store_true")
    ap.add_argument("--no-verify", action="store_true", help="跳过资产 md5 与 Spec 编译锁校验")
    ap.add_argument("--backup", action="store_true", help="覆盖前备份旧目录（默认关闭：恢复一律走 git 真值）")
    ap.add_argument("--python", default=sys.executable, help="校验用 Python（须装 pyyaml），默认当前解释器")
    ap.add_argument("--print-ssh", action="store_true", help="打印仓库 SSH 坐标（harness 无关，供降级路径取用）")
    args = ap.parse_args()

    if args.print_ssh:
        # 坐标真值在 harness-init/codebuddy.md §3；从那里提取，不硬编码到调用方
        entry = os.path.join(HARNESS_INIT, "codebuddy.md")
        if os.path.isfile(entry):
            m = re.search(r'git@[^\s`]+deepquantor\.git', open(entry, encoding="utf-8").read())
            if m:
                print(m.group(0))
                return 0
        print("git@github.com:zhonghongmin/deepquantor.git")  # 兜底
        return 0

    d = DEFAULTS.get(args.harness, DEFAULTS["agents"])
    skills_dir = expand(args.skills_dir or d["skills"])
    instruction = expand(args.instruction or d["instruction"]) if args.instruction else None
    instr_explicit = args.instruction is not None

    # qwen 档：宿主（千问Go App）的 skill 目录与项目指令路径都带机器/工作区变量，
    # 不像 WorkBuddy 由 APP 代劳装载，脚本必须自己按工作区 id 认路。未显式传参时才探测。
    if args.harness == "qwen" and args.skills_dir is None:
        found, w = discover_qwen_skills_dir()
        if found:
            skills_dir = found
            print(f"  [DISCOVER] 宿主技能目录: {found}")
        elif w:
            print(f"  [WARN] {w}")
    if args.harness == "qwen" and not instr_explicit:
        found, w = discover_qwen_instruction(skills_dir)
        if found:
            instruction = found
            print(f"  [DISCOVER] 项目指令（本 harness 上下文唯一入口）: {found}")
        elif w:
            print(f"  [WARN] {w}")
    if instruction is None:
        instruction = expand(d["instruction"])

    entry = d["entry"]
    source = args.entry_source or d.get("source", entry)
    suffix = args.suffix if args.suffix is not None else d["suffix"]
    hash_match = not args.no_hash_match and d.get("hash_match", True)
    apply = not args.check

    if not os.path.isfile(ZIP_PATH) or not os.path.isfile(MANIFEST_PATH):
        print("FATAL: 未定位到 git 仓库 assets/（脚本须在仓库内运行）")
        return 2

    changed = False
    with zipfile.ZipFile(ZIP_PATH) as z:
        zmap = zip_entries(z)
        if not args.no_skills:
            report = diff_skill(zmap, skills_dir, suffix, hash_match)
            bad = [r for r in report if r[1] in ("missing", "stale")]
            print(f"[SKILL] 真源 {len(zmap)} 项 / {sum(len(v) for v in zmap.values())} 文件；异常 {len(bad)} 项")
            for top, st, msg in report:
                if st != "ok":
                    print(f"  - {top}: {st} ({msg})")
            if bad:
                changed |= sync_skills(z, zmap, skills_dir, suffix, apply, hash_match, args.backup)
    if not args.no_instruction:
        changed |= sync_instruction(source, instruction, apply, args.backup, explicit=instr_explicit)

    # 校验（--check / 正常执行都跑，--no-verify 可跳）
    verify_bad = []
    if not args.no_verify:
        print("[VERIFY] 资产 md5/size + Spec 编译锁")
        verify_bad += verify_assets()
        verify_bad += verify_spec_locks(skills_dir, suffix, args.python, hash_match)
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
