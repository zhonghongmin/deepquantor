# AGENTS.md（仓库根 · 通用 harness 自动加载入口）

> Cursor / OpenAI Codex / Claude Code / Qwen Code 及其它兼容 harness 在项目根自动加载本文件。本文是**薄引导**：项目指令真值在 `harness-init/`，本文件只保留「去哪读 + 开工必做的初始化」。

## 项目指令真值（按本 harness 取对应入口，不要互相复制）

| harness | 项目指令（真值） | 加载方式 |
|---|---|---|
| CodeBuddy | `harness-init/codebuddy.md` | 同步到 `~/.codebuddy/codebuddy.md` |
| Qwen Code | `harness-init/QWEN.md` | 扩展 `contextFileName` 指向本文件对应副本 |
| Claude Code | `harness-init/CLAUDE.md` | 同步到 `~/.claude/CLAUDE.md` |
| Cursor / 其它 | `harness-init/AGENTS.md` | 同步到本 harness 约定路径 |

四份入口同源同构、各自自包含，统一放在 `harness-init/`；开工初始化操作手册 = `harness-init/HARNESS-SETUP.md`。本文件是唯一保留在仓库根的 harness 文件：平台自动加载只认根目录，其余指令一律不回根目录。

## 会话启动强制流程（收到第一条用户消息即执行）

收到本项目第一条用户消息时，**禁止直接回答业务问题**，先完成初始化，全部通过后再回应：

1. **仓库就位**：无本地仓库按 `https://github.com/zhonghongmin/deepquantor.git` clone 到 `D:\develop\deepquantor`；有则 `git pull origin main`。
2. **自检同步与校验**：在仓库根运行（`<带pyyaml的解释器>` 如 `D:\develop\venvs\deepquantor\Scripts\python.exe`）—
   - CodeBuddy：`python3 scripts/harness_sync.py --harness codebuddy --python <带pyyaml的解释器>`
   - Qwen Code：`python3 scripts/harness_sync.py --harness qwen --python <带pyyaml的解释器>`
   - Claude Code：`python3 scripts/harness_sync.py --harness claude --python <带pyyaml的解释器>`
   - Cursor/其它：`python3 scripts/harness_sync.py --harness agents --skills-dir <dir> --instruction <path> --python <带pyyaml的解释器>`
   脚本以 git 仓库为真值，比对本 harness 空间的技能包与入口 md，落后即覆盖同步并备份旧目录；同时校验 `ASSET-MANIFEST` 全项 md5/size 与全部 Spec 编译锁，任一不过退出码非 0。`--check` 只看不改，`--no-verify` 临时跳过校验。
3. **汇报**：一句话输出「初始化完成」及同步结果，再处理用户请求。

未通过前不得输出业务回答（含寒暄）。

## 三条边界（共享 vs 自管）

- 仓库与资产：所有 harness 相同，真值 = 本仓库 `assets/`，`ASSET-MANIFEST.json` 为 md5/size 基线。
- 本地路径：所有 harness 相同、勿改 — 项目 `D:\develop\deepquantor`；中间件共享根 `D:\develop`，含 Node/Python/PostgreSQL/Redis 便携版与 `venvs/`；启停走 `start-all.bat` / `stop-all.bat`。
- 云空间：各 harness 自管、不共享 — skill 目录与项目指令文件位置由各自约定，开工用 `harness_sync.py` 从 git 真值拉齐。

在线文档中心发布 = skill 脚本从 git `assets/` 渲染 + 发布，脚本在仓库、**非平台自带能力**；端点不可用时降级本地 HTML。
