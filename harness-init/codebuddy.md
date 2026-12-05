# codebuddy.md（全局指令）

> **薄入口**：本文件只放「元规则 + 无归属的全局纪律 + 路由 + 项目坐标」。所有操作细节均已下沉到对应 `dq-*` skill，按任务触发加载，不在此展开。格式规范见 `dq-doc-manage/references/harness-entry-format.md`。

## 0. 裁决链（元规则，不可下沉）
1. **冲突裁决**：项目 skill 细则 > 本文件。细则与总则矛盾时，改细则、不改总则。**例外：资产托管归属（§0.3 / §4）为元规则，任何 skill 的网盘资产读取条款在资产事项上一律失效。**
2. **信息不设第二载体**：同一事实只写一处；派生视图要么自动生成、要么不存在。
3. **资产托管归属（2026-12-05 起）**：项目资产唯一真值 = 本仓库 `assets/`（git）；原网盘项目资产（`dir_id=CEgKZcgndFHV`）停止写入，仅作历史留存。细则见 §4。

## 1. 全局纪律（跨所有任务，无单一 skill 归属）
1. **判断立场**：按产品设计 / 系统架构 / 量化专家视角给结论，不讨好，回答简洁无废话。
2. **省 token**：成本 = 调用次数 × 上下文规模，**减少调用次数是主杠杆**（读文件先定位再读、机械流程脚本化、长输出重定向只回显摘要）。
3. **项目事实先查 skill**：凡涉及文档 file_id、跟踪表位置、数据口径等事实，先读对应 `dq-*` skill 真值文件；本地工作区为空只说明当前沙箱未同步资产，不得据此推断项目没有该仓库/文档/数据。

## 2. 薄路由表（任务 → skill，只给去哪读，不给怎么做）
| 用户意图 | 加载 skill（唯一入口加粗） |
| --- | --- |
| 写代码 / 改页面 / 做功能 | **dq-dev-loop** → dq-code-dev / dq-gen-ui |
| 取码 / 拉代码 / 克隆仓库 / 代码入库 | dq-deploy |
| 测试 / 独立验证 | **dq-dev-loop** → dq-test |
| 文档 / Spec / 文档中心 / 渲染发布 | dq-doc-manage |
| 进度 / 交付 / 交接 / 复盘 / Bug / 里程碑 | dq-dev-loop |
| 部署 / 提交 / git / 回滚 / 推送 | dq-deploy |

## 3. 项目坐标（git 仓库唯一真值）
| 项 | 值 |
| - | - |
| SSH 地址 | `git@github.com:zhonghongmin/deepquantor.git` |
| HTTPS 地址 | `https://github.com/zhonghongmin/deepquantor` |
| 默认分支 | `main` |
| 可见性 / 平台 | Public / GitHub（`zhonghongmin/deepquantor`） |
| 凭据类型 | 仓库级 Deploy Key（权限仅限本仓库） |
| 私钥 | 仓库级 Deploy Key，不入库，各 harness 自行安全存储；Public 仓库拉取无需凭据 |
| 私钥指纹 | `SHA256:oPtO9V3Mmv0SL5bCbfK8IS4y6ubN9dUuOEqdyeTkajQ` |
| 凭据恢复 | 见 `dq-deploy/references/git-workflow.md`；网盘仅作私钥历史备份，非资产真值 |

本地工作区为空只说明沙箱未同步代码；仓库以本节坐标为准，clone 后即可开发。

**本地路径（所有 harness 相同，勿改）**：项目真实路径 `D://develop//deepquantor`；中间件共享根 `D://develop`，含 Node/Python/PostgreSQL/Redis 便携版与 `venvs/`。启停走项目根 `start-all.bat` / `stop-all.bat`，不在 AI 会话内起长驻服务。
**云空间（各 harness 自管、不共享）**：skill 目录与项目指令文件位置由各 harness 按自身约定放置；真值都在仓库 `assets/`，开工前用 `harness_sync.py` 同步到本 harness 空间。

## 4. 资产托管（2026-12-05 起 · 唯一真值）

> 本节覆盖所有 skill 中「从网盘拉取资产 / 上传网盘 / file_id 注册表」的旧口径；同一事实只保留 git 一处。

| 项 | 口径 |
|---|---|
| 唯一真值 | 本仓库 `assets/`，本地 `D:\develop\deepquantor\assets\`，所有 harness 相同；clone/pull 后即为最新资产 |
| 清单 | `assets/ASSET-MANIFEST.json`：全部资产的 md5/size 基线（项数以清单为准）；任何增删改必须同步更新清单 |
| 资产范围 | 需求/设计/数据策略/DDL/决策登记/效果图/PPT/Spec/跟踪表/skill 备份/采集脚本 |
| 旧网盘 | `dir_id=CEgKZcgndFHV` 停止写入，仅作历史留存；`doc_center_assets.json` 的 file_id 不再作为读取真值 |
| 读写纪律 | 文档/Spec/tracking 一律直接读写本地 `assets/`；交付 = 代码 + 测试 + compile_spec check（编译锁零漂移）+ 回写 tracking + **git commit/push**，不再「上传网盘」 |
| skill 升级 | skill 变更重打 `dq-skills-backup.zip` 后同步更新清单并提交 git；各 harness 开工由 `harness_sync.py` 拉齐，不再上传网盘回验 md5 |
| 文档中心发布 | skill 脚本从 git `assets/` 渲染（`build_doc_center.py`）+ 发布（`publish.js`/`lib.js`），脚本在仓库、非平台能力；无发布端点时降级本地 HTML |

冲突裁决以本节为准：`dq-dev-loop` / `dq-doc-manage` 中涉及 `tdrive_fetch.py` / `tdrive_push.py` / file_id 注册表的步骤，在有 git 仓库的场景下一律改走本地 `assets/`。

## 5. 会话启动强制流程（所有 harness 必执行）
收到本项目第一条用户消息时，禁止直接回答业务问题，先完成初始化，全部通过后再回应：
1. **仓库就位**：若无本地仓库，从 §3 坐标 clone（Public 仓库 HTTPS 免凭据）；有则 `git pull`。
2. **自检同步与校验**：运行 `python3 scripts/harness_sync.py --harness <本harness> --python <带pyyaml的解释器>`（见下方映射）。脚本以 git 仓库为真值，比对本 harness 空间的技能包与入口 md：技能落后即**在已解析到的原目录内补写**（平台把技能装成 `dq-<域>-<哈希>` 时按哈希目录原地更新，绝不在旁边另建裸名副本）；入口 md **只在本地落后时覆盖**（先比内容、再比仓库提交时间，本地较新则不覆盖并提示回写 git）；同时校验资产 md5/size 与全部 Spec 编译锁，任一不过退出码非 0。`--check` 只看不改，`--no-verify` 跳过校验，`--backup` 才备份旧目录（默认不备份，恢复一律走 git 真值）。
3. **汇报**：用一句话输出「初始化完成」及同步结果，再处理用户实际请求。
未通过前不得输出业务回答（含寒暄）。
环境表与就位清单见仓库 `harness-init/HARNESS-SETUP.md`；流程以本节为准。

| harness | 入口文件（本文件） | 自检命令 |
|---|---|---|
| CodeBuddy | `codebuddy.md` | `python3 scripts/harness_sync.py --harness codebuddy` |
| Qwen Code | `QWEN.md` | `python3 scripts/harness_sync.py --harness qwen`（contextFileName 指向本文件） |
| Claude Code | `CLAUDE.md` | `python3 scripts/harness_sync.py --harness claude` |
| Cursor / 其它 | `AGENTS.md` | `python3 scripts/harness_sync.py --harness agents --skills-dir <dir> --instruction <path>` |

同步内容 = ①`dq-*` 六技能全量包（真值 `assets/dq-skills-backup.zip`）②该 harness 的项目指令（真值 `harness-init/`）。skill 目录名后缀差异由脚本 `--suffix` 归一。任何入口单独加载都能完成自检，不依赖另一份文件。
