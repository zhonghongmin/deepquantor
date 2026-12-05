# 开工初始化操作手册（所有 harness 通用）

> 本文是**唯一真值**的初始化操作说明，位于仓库 `harness-init/`。任何 harness（CodeBuddy / Qwen Code / Claude Code / Cursor / 其它）开工前按本文自行完成初始化，不依赖别的 harness 空间或历史上下文。项目指令四份入口（`codebuddy.md` / `QWEN.md` / `CLAUDE.md` / `AGENTS.md`）同源同构，统一放在 `harness-init/`；各自 §5 的「会话启动强制流程」以本文为操作细节。仓库根仅保留 `AGENTS.md` 薄引导，因为平台自动加载只认根目录。

## 0. 三条边界（先分清哪些共享、哪些自管）

| 类别 | 归属 | 说明 |
|---|---|---|
| 仓库与资产 | 所有 harness 相同 | 项目资产真值在本仓库 `assets/`；`ASSET-MANIFEST.json` 记录 md5/size 基线 |
| 项目指令 | 所有 harness 相同 | 四份入口与本文统一放在仓库 `harness-init/`，不再散落仓库根或 `assets/` |
| 本地路径 | 所有 harness 相同 | 项目 `D:\develop\deepquantor`；中间件共享根 `D:\develop`，含 Node/Python/PostgreSQL/Redis 便携版与 `venvs/`。**勿改**，改了跑不起来 |
| 云空间 | 各 harness 自管、不共享 | skill 目录、项目指令文件位置由各 harness 按自身约定放置；真值分别在仓库 `assets/` 与 `harness-init/`，不互相读写 |

> 在线文档中心发布 = skill 脚本（`dq-doc-manage`）：从 git `assets/` 取源 → `build_doc_center.py` 渲染 → `publish.js`/`lib.js` 上传。脚本与源码全在仓库，任何 harness 都能执行，**非平台自带能力**；发布端点不可用时降级为本地 HTML 交付。tdrive 只是旧资产传输通道（已废止），不是发布能力。

## 1. 仓库就位

```bash
# 无本地仓库：Public 仓库 HTTPS 免凭据直接 clone
git clone https://github.com/zhonghongmin/deepquantor.git D:\develop\deepquantor
# 有仓库：拉最新
git -C D:\develop\deepquantor pull origin main
```

- SSH 坐标 `git@github.com:zhonghongmin/deepquantor.git`，分支 `main`，Public / GitHub。
- 拉取代码与文档**无需凭据**；仅 push 需要写权限。私钥为仓库级 Deploy Key，不入库，各 harness 自行安全存储，细则见 `dq-deploy/references/git-workflow.md`。

## 2. 入口就位（按本 harness 约定，只做一次）

| harness | 入口文件（真值） | 加载方式 | 本项目指令落点 |
|---|---|---|---|
| CodeBuddy | `harness-init/codebuddy.md` | 同步到 harness 空间后加载 | `~/.codebuddy/codebuddy.md` |
| Qwen Code | `harness-init/QWEN.md` | 扩展 `contextFileName` 指向 | `~/.qwen/QWEN.md` |
| Claude Code | `harness-init/CLAUDE.md` | 同步到 harness 空间后加载 | `~/.claude/CLAUDE.md` |
| Cursor / 其它 | `harness-init/AGENTS.md` | 同步到 harness 空间后加载 | `~/.agents/AGENTS.md` 或本 harness 约定路径 |

> 仓库根只保留 `AGENTS.md` 薄引导（平台自动加载只认根目录），其表格指向 `harness-init/` 四份入口。部分平台（如 Qwen）把「会话启动强制流程」写进 `AGENTS.md`/`QWEN.md` 本体；这正是本文 §3 流程，按本 harness 入口文件里的 §5 执行即可。

## 3. 会话启动强制流程（每会话第一条消息即执行）

收到本项目第一条用户消息时，**禁止直接回答业务问题**，先完成初始化，全部通过后再回应：

1. **仓库就位**：按 §1 clone / pull，确保本地仓库与 `origin/main` 同步。
2. **自检同步**：在仓库根运行同步脚本（纯标准库，无平台依赖）：
   ```bash
   python3 scripts/harness_sync.py --harness <本harness>
   # 例：codebuddy / qwen / claude
   # Cursor/其它：--harness agents --skills-dir <dir> --instruction <path>
   # 只看不改：加 --check
   ```
   脚本以 git 仓库为真值，比对本 harness 空间的技能包与入口 md：落后即**覆盖同步**并备份旧目录（`skills-backup-<日期>`），可回滚。

   skill 目录名后缀差异由 `--suffix` 归一。真值位置：技能包 `assets/dq-skills-backup.zip`，入口 `harness-init/<入口>.md`。
3. **校验**（见 §4）：资产 md5 全绿、Spec 编译锁零漂移。
4. **汇报**：用一句话输出「初始化完成」及同步结果，再处理用户实际请求。

未通过前不得输出任何业务回答（含寒暄）。

## 4. 校验（初始化完成的判据）

```bash
# ① 资产完整性：ASSET-MANIFEST 全项 md5/size 一致（在仓库根执行）
python3 -c "import json,hashlib,os; r='assets'; m=json.load(open(os.path.join(r,'ASSET-MANIFEST.json'),encoding='utf-8')); bad=[k for k,v in m['files'].items() if not os.path.exists(os.path.join(r,k)) or hashlib.md5(open(os.path.join(r,k),'rb').read()).hexdigest()!=v['md5']]; print('OK' if not bad else 'BAD: '+str(bad))"

# ② Spec 编译锁：三份当期 Spec 全绿
python3 scripts/compile_spec.py check assets/specs/宏观数据观察页改造Spec-2026.11.28.md assets/specs/宏观数据观察页改造Spec-2026.11.28.spec.yaml
python3 scripts/compile_spec.py check assets/specs/微观数据页开发Spec-2026.12.03.md assets/specs/微观数据页开发Spec-2026.12.03.spec.yaml
python3 scripts/compile_spec.py check assets/specs/M1因子实验室开发Spec-2026.12.01.md assets/specs/M1因子实验室开发Spec-2026.12.01.spec.yaml
```

> 环境提示：`compile_spec.py` 需要 `pyyaml`；Windows 本地可用便携版 Python（`D:\develop\Python-3.13.14\python.exe`）或已装依赖的 venv。

## 5. 本地环境准备（共享路径，勿写死到各自云空间）

| 组件 | 版本 | 路径 | 端口 / 账号 |
|---|---|---|---|
| Node.js | 22.22.2 | `D:\develop\Node-22.22.2\node.exe` | Web 3000；npm 10.9.7 |
| Python | 3.13.14 | `D:\develop\Python-3.13.14\python.exe` | 项目 venv `D:\develop\venvs\deepquantor\` |
| PostgreSQL | 16.8 | `D:\develop\PostgreSQL-16.8\` | 5432；库 `deepquantor`；只读 `dq_web_ro`；local trust |
| Redis | 8.10.3 | `D:\develop\Redis-8.10.3\` | 6379；无密码；热点缓存 |

- 四类运行时为便携版、扁平一层、普通用户进程，无需管理员 / Docker / 写注册表。
- **启停一律走项目根 `start-all.bat` / `stop-all.bat`，不在 AI 会话内启动长驻服务。**
- 项目当前不需要 Java / Docker；用全路径调用 Node/Python，不依赖系统 PATH。

## 6. 初始化后就位状态（自检清单）

- [ ] 本地仓库与 `origin/main` 同步
- [ ] 本 harness 入口文件已就位且为最新（与 `harness-init/` 对应入口 md5 一致）
- [ ] 六个 `dq-*` skill 已同步到本 harness 空间，门禁脚本齐备
- [ ] `ASSET-MANIFEST` 全项校验通过
- [ ] 三份 Spec 编译锁通过
- [ ] 已向用户汇报「初始化完成」

## 7. 开工后的纪律（详见 skill，不在本文展开）

- 开发 / 测试 / 进度 / 交付 → `dq-dev-loop`；文档 / Spec / 文档中心 → `dq-doc-manage`；git / 部署 → `dq-deploy`。
- 状态唯一真值 = `assets/tracking/` 当期跟踪表。`全量需求跟踪-2026.11.19.md` 是索引母集，不写状态。
- 交付定义 = 代码 + 测试 + `compile_spec.py check`（编译锁零漂移）+ 回写 tracking + git commit/push，缺一不算交付。
- 任何资产增删改必须同步更新 `ASSET-MANIFEST.json`；skill 变更重打 `dq-skills-backup.zip` 并更新清单。
