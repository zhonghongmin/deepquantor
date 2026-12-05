# deepquantor · 量化选股系统

代码基座（git 管理）。**当前为治理空壳**：早期生成的代码（宏观引擎 / 前端骨架 / 同步脚本）口径过期、与项目资产文档不一致，已于 2026-11-18 清除。开发在本地基座 `D:\develop\deepquantor` 接续，不在沙箱进行（决策 E-07）。

> **真值边界（2026-12-05 起）**：**文档 / Spec / 跟踪表 / 需求状态 → 本仓库 `assets/`（git 托管，唯一真值）**；代码亦在本仓库。同一事实只写一处，不互相镜像。
> 原网盘项目资产（`dir_id=CEgKZcgndFHV`）停止写入，仅作历史留存；读写一律走本地 `assets/`，变更同步更新 `ASSET-MANIFEST.json` 并提交 git。历史 `docs/` 与仓库根 `specs/` 已清理（内容以 `assets/` 为准，旧版可从 git 历史找回）。

## 当前保留内容

```
deepquantor/
├── AGENTS.md                  # 仓库根薄引导：harness 自动加载 + 会话启动流程（真值见 assets/）
├── scripts/
│   ├── compile_spec.py        # 编译锁 check / bind-md5 / doc-sync 闸门
│   ├── harness_sync.py        # 跨 harness 启动自检同步（skill + 项目指令）
│   ├── restore-git-credential.sh  # Deploy Key 恢复（幂等）
│   └── push-github.sh         # 推送回验
└── assets/                    # 唯一真值：32 项项目资产（需求/设计/DDL/Spec/tracking/skill 备份）
    ├── ASSET-MANIFEST.json    # 资产清单 + md5/size 基线
    ├── HARNESS-SETUP.md       # 开工初始化操作手册（所有 harness 通用，唯一操作细节源）
    ├── AGENTS.md              # harness 通用入口（Cursor / Codex / 其它）
    ├── codebuddy.md / QWEN.md / CLAUDE.md  # 各 harness 项目指令（同源同构、各自自包含）
    ├── specs/                 # 3 份当期 Spec（md + spec.yaml）
    └── tracking/              # 全量跟踪表 + 3 张当期表
```

## 跨 harness 接入（任意 AI 编码工具）

仓库是 Public，**拉代码与文档无需凭据**：`git clone https://github.com/zhonghongmin/deepquantor.git`。clone 后启动自检会自动把 skill 与项目指令同步到当前 harness 空间：

```bash
python3 scripts/harness_sync.py --harness codebuddy   # CodeBuddy（默认 ~/.codebuddy）
python3 scripts/harness_sync.py --harness qwen        # Qwen Code
python3 scripts/harness_sync.py --harness claude      # Claude Code
python3 scripts/harness_sync.py --harness agents --skills-dir <dir> --instruction <path>  # Cursor / 其它
```

脚本比对 git 真值（`assets/dq-skills-backup.zip` + 各入口 md）与本地空间，落后即覆盖同步并备份旧目录；`--check` 只看不改。仓库根 `AGENTS.md` 是通用 harness 自动加载入口，四份入口各自含「会话启动强制流程」，完整操作步骤见 `assets/HARNESS-SETUP.md`。本地路径（项目 `D:\develop\deepquantor`、中间件 `D:\develop`）所有 harness 相同；云空间（skill 目录 / 指令文件位置）各 harness 自管。在线文档中心发布 = skill 脚本从 git `assets/` 渲染与发布，脚本在仓库、**非平台自带能力**；端点不可用时降级本地 HTML。

## 门禁

```bash
python scripts/compile_spec.py check <spec.md> <spec.yaml>                    # 编译锁零漂移
python scripts/compile_spec.py doc-sync <需求文档.md> <spec.md> <spec.yaml>    # 需求 → Spec 同步
```

`pytest` / `ruff` / `vitest` / `tsc` / 迁移回滚配对等门禁待本地代码重建后恢复（见 `dq-deploy-skill` 的 `git-workflow.md` §4）。2026-12-05 已清除空转的 `spec/` + `spec_lint.py` + CI 门禁（扫描路径不存在、受检登记为空，门禁恒通过）；旧版可从 git 历史找回。

## 凭据

仓库级 Deploy Key，私钥托管在项目资产 `.agent-credentials`（file_id `CJukhqAlcBCS`），不入库。换机 / 沙箱重建后：

```bash
# 由 agent 签发直链后调用恢复脚本（勿手写直链）
bash scripts/restore-git-credential.sh <download_url>
```

`.env` 不入版本库（NFR-07）。

## 提交约定

Conventional Commits；分支 `feature/<需求ID>-<简述>`，需求 ID 取自《需求与Bug追踪》；文档与代码同 PR；推送后回验 SHA。细则见 `dq-deploy-skill` 的 `references/git-workflow.md`。

## 相关文档（唯一真值，已入库 `assets/`）

《需求文档》/《决策登记》/《系统设计总文档》/《数据策略总文档》/《数据库设计文档》/《数据库DDL.sql》/《环境与初始化文档》/《产品总览》/ 效果图 / 路演PPT / `specs/` / `tracking/`。清单与 md5 见 `assets/ASSET-MANIFEST.json`。
