# trae.md（Trae 项目指令）

> Trae IDE 的项目级指令文件，与 `codebuddy.md` / `QWEN.md` 同源同构，各自自包含，单独加载也能完成启动自检，不依赖另一份。格式规范见技能包 `dq-doc-manage/references/harness-entry-format.md`。

## 0. 裁决链（元规则）
1. 项目 skill 细则 > 本文件；冲突改细则不改总则。**例外：资产托管归属（§4）为元规则，任何 skill 的网盘资产读取条款在资产事项上一律失效。**
2. 信息不设第二载体：同一事实只写一处；派生视图要么自动生成、要么不存在。

## 1. 全局纪律（无归属，每会话必用）
1. 判断立场：按专家视角给结论，不讨好，简洁无废话。
2. 省 token：减少调用次数是主杠杆；先定位再读文件。
3. 项目事实先查 skill：口径 / 状态 / 编号不凭上下文推断；工作区为空 ≠ 项目没有。
4. 范围纪律：每次只实现用户当次需求，不擅自改动其它地方；发现其它问题只提示、不自行修改，等用户确认后再动。

## 2. 薄路由表
| 用户意图 | 加载 skill |
|---|---|
| 写代码 / 改页面 / 做功能 / UI 原型 | dq-dev-loop（Coder/UI 角色） |
| 行情 / 行业 / 成交额 / 财务取数 | 先读《数据策略总文档》§5.1/§5.2 三档路由；星耀走 `ad-api` skill |
| 测试 / 独立验证 | dq-dev-loop（Verifier 角色） |
| 取码 / 入库 / 提交 / 推送 / 部署 / 回滚 / 进度 / 交付 / 交接 | dq-dev-loop（Deployer 角色与状态管理） |
| 文档 / Spec / 文档中心 | dq-doc-manage |

## 3. 项目坐标（git 唯一真值）
- SSH：`git@github.com:zhonghongmin/deepquantor.git`；HTTPS：`https://github.com/zhonghongmin/deepquantor`；默认分支 `main`；Public / GitHub。
- **拉取代码与文档无需凭据**（Public 仓库 HTTPS 直接 clone）；仅 push 需要写权限。私钥不入库，各 harness 按自身安全存储管理，见 `dq-dev-loop/references/git-workflow.md`。
- **本地路径（所有 harness 相同，勿改）**：项目真实路径 `D://develop//deepquantor`；中间件共享根 `D://develop`，含 Node/Python/PostgreSQL/Redis 便携版与 `venvs/`。启停走项目根 `start-all.bat` / `stop-all.bat`，不在 AI 会话内起长驻服务。
- **云空间（各 harness 自管、不共享）**：skill 目录、项目指令文件位置由各 harness 按自身约定放置；两者真值都在仓库 `assets/`，开工前用 `harness_sync.py` 同步到本 harness 空间。

## 4. 资产托管（唯一真值）
- 项目资产唯一真值 = 本仓库 `assets/`，本地 `D://develop//deepquantor//assets//`，所有 harness 相同；`ASSET-MANIFEST.json` 记录 md5/size 基线，项数以清单为准。
- 文档 / Spec / tracking 一律直接读写本地 `assets/`；变更同步更新清单并提交 git。旧网盘 `dir_id=CEgKZcgndFHV` 停止写入，仅历史留存。
- 在线文档中心发布 = skill 脚本（`dq-doc-manage`）：从 git `assets/` 取源 → `build_doc_center.py` 渲染 → `publish.js`/`lib.js` 上传。脚本与源码全在仓库，任何 harness 都能执行，**非平台自带能力**；发布端点不可用时降级为本地 HTML 交付。tdrive 只是旧资产传输通道（已废止），不是发布能力。

## 5. 会话启动强制流程（所有 harness 必执行）
收到本项目第一条用户消息时，禁止直接回答业务问题，先完成初始化，全部通过后再回应：
1. **仓库就位**：无本地仓库则按 §3 clone（HTTPS 免凭据），有则 `git pull`。
2. **自检同步与校验**：运行 `python3 scripts/harness_sync.py --harness trae --skills-dir <your-skills-dir> --instruction <your-trae-md-path> --python <带pyyaml的解释器>`。脚本以 git 仓库为真值，比对本 harness 空间的技能包与入口 md，落后即覆盖同步并备份旧目录；同时校验资产 md5/size 与全部 Spec 编译锁，任一不过退出码非 0。`--check` 只看不改，`--no-verify` 临时跳过校验。
3. **汇报**：一句话输出「初始化完成」及同步结果，再处理用户请求。
未通过前不得输出业务回答（含寒暄）。
环境表与就位清单见仓库 `harness-init/HARNESS-SETUP.md`；流程以本节为准。同步内容 = ①`dq-*` 技能全量包（当前 2 个）②本 harness 项目指令；技能包真值在 `assets/`，指令真值在 `harness-init/`。
