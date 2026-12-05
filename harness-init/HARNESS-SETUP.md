# 开工初始化 · 操作参考（所有 harness 通用）

> **流程真值在各 harness 项目指令的 §5**（`codebuddy.md` / `QWEN.md` / `CLAUDE.md` / `AGENTS.md`，四份同源同构，位于本目录）。入口 §5 已内联完整流程：仓库就位 → `harness_sync.py` 自检同步 → 汇报「初始化完成」；脚本内部已含资产 md5 与 Spec 编译锁校验，无需另跑命令。本文只收录入口装不下的静态参考（边界、环境、就位清单），不重复流程。

## 0. 三条边界（先分清哪些共享、哪些自管）

| 类别 | 归属 | 说明 |
|---|---|---|
| 仓库与资产 | 所有 harness 相同 | 真值在本仓库 `assets/`；`ASSET-MANIFEST.json` 记录 md5/size 基线 |
| 项目指令 | 所有 harness 相同 | 四份入口与本文统一放 `harness-init/`；仓库根仅留 `AGENTS.md` 薄引导（平台自动加载只认根目录） |
| 本地路径 | 所有 harness 相同 | 项目 `D:\develop\deepquantor`；中间件根 `D:\develop`。**勿改**，改了跑不起来 |
| 云空间 | 各 harness 自管、不共享 | skill 目录与项目指令落点由各 harness 约定；真值分别在 `assets/` 与 `harness-init/`，不互相读写 |

> 在线文档中心发布 = `dq-doc-manage` skill 脚本：从 git `assets/` 取源 → `build_doc_center.py` 渲染 → `publish.js`/`lib.js` 上传。脚本与源码全在仓库，任何 harness 都能执行，**非平台自带能力**；端点不可用时降级本地 HTML。tdrive 是已废止的旧资产通道，不是发布能力。

## 1. 入口落点（各 harness 自管，只做一次）

| harness | 真源入口 | 本项目指令落点 | 自检命令 |
|---|---|---|---|
| CodeBuddy | `harness-init/codebuddy.md` | `~/.codebuddy/codebuddy.md` | `python3 scripts/harness_sync.py --harness codebuddy` |
| Qwen Code | `harness-init/QWEN.md` | 工作空间根 `AGENTS.md`（宿主按工作区生成，脚本按工作区 id 自动定位） | `python3 scripts/harness_sync.py --harness qwen`（技能目录与指令路径自动发现；歧义时用 `--skills-dir` / `--instruction` 显式指定） |
| Claude Code | `harness-init/CLAUDE.md` | `~/.claude/CLAUDE.md` | `python3 scripts/harness_sync.py --harness claude` |
| Cursor / 其它 | `harness-init/AGENTS.md` | `~/.agents/AGENTS.md` 或本 harness 约定路径 | `python3 scripts/harness_sync.py --harness agents --skills-dir <dir> --instruction <path>` |

> 首次落位由 `harness_sync.py` 自动完成（技能比对后在**已解析到的原目录内补写**、平台哈希目录同样原地更新，不会另建裸名副本；入口 md 只在**本地落后**时覆盖）；`--check` 只看不改，`--backup` 才把旧目录备份到 `skills-backup-<日期>`（默认不备份，恢复一律走 git 真值）。skill 目录名后缀差异由 `--suffix` 归一，平台哈希后缀（`dq-<域>-<哈希>`）由脚本自动识别。

## 2. 校验（已并入 `harness_sync.py`，无需单独执行）

入口 §5 的自检同步一步已含以下两项校验，脚本输出 `[VERIFY]` 段并计入退出码：

- **资产完整性**：`ASSET-MANIFEST.json` 全项 md5/size 一致。
- **Spec 编译锁**：`assets/specs/` 下全部 `*.md` 与同名 `*.spec.yaml` 双向一致，用同步后的 `dq-doc-manage/scripts/compile_spec.py check` 逐个跑。

> 环境：`compile_spec.py` 依赖 `pyyaml`。用 `--python <解释器路径>` 指定带依赖的解释器（默认当前解释器），Windows 本地可用 `D:\develop\venvs\deepquantor\Scripts\python.exe`。临时跳过校验加 `--no-verify`。

## 3. 本地环境（共享路径，勿写死到各自云空间）

| 组件 | 版本 | 路径 | 端口 / 账号 |
|---|---|---|---|
| Node.js | 22.22.2 | `D:\develop\Node-22.22.2\node.exe` | Web 3000；npm 10.9.7 |
| Python | 3.13.14 | `D:\develop\Python-3.13.14\python.exe` | 项目 venv `D:\develop\venvs\deepquantor\` |
| PostgreSQL | 16.8 | `D:\develop\PostgreSQL-16.8\` | 5432；库 `deepquantor`；只读 `dq_web_ro`；local trust |
| Redis | 8.10.3 | `D:\develop\Redis-8.10.3\` | 6379；无密码；热点缓存 |

- 四类运行时为便携版、扁平一层、普通用户进程，无需管理员 / Docker / 写注册表。
- **启停一律走项目根 `start-all.bat` / `stop-all.bat`，不在 AI 会话内启动长驻服务。**
- 项目当前不需要 Java / Docker；用全路径调用 Node/Python，不依赖系统 PATH。

## 4. 初始化后就位清单

- [ ] 本地仓库与 `origin/main` 同步
- [ ] 本 harness 入口文件已就位且为最新（与 `harness-init/` 对应入口 md5 一致）
- [ ] 六个 `dq-*` skill 已同步到本 harness 空间，门禁脚本齐备
- [ ] `harness_sync.py` 自检退出码 0（资产 md5 全绿 + Spec 编译锁通过）
- [ ] 已向用户汇报「初始化完成」

## 5. 开工后的纪律（详见 skill，不在本文展开）

- 开发 / 测试 / 进度 / 交付 → `dq-dev-loop`；文档 / Spec / 文档中心 → `dq-doc-manage`；git / 部署 → `dq-deploy`。
- 状态唯一真值 = `assets/tracking/` 当期跟踪表。`全量需求跟踪-2026.11.19.md` 是索引母集，不写状态。
- 交付定义 = 代码 + 测试 + `compile_spec.py check`（编译锁零漂移）+ 回写 tracking + git commit/push，缺一不算交付。
- 任何资产增删改必须同步更新 `ASSET-MANIFEST.json`；skill 变更重打 `dq-skills-backup.zip` 并更新清单。
