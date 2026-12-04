# CLAUDE.md（Claude Code 项目指令）

> 本文件由 Claude Code 在项目根自动加载。与 `codebuddy.md`、`QWEN.md` 同源同构，三者都是**项目级指令入口**，只是各自 harness 的加载机制不同（格式规范见 `dq-doc-manage/references/harness-entry-format.md`）。全局纪律与坐标在本文件自持，确保单独加载也能正确工作；细节交给 skill 按 `description` 触发。

## 0. 裁决链（元规则）
1. 项目 skill 细则 > 本文件；冲突时改细则不改总则。
2. 信息不设第二载体：同一事实只写一处；派生视图要么自动生成、要么不存在。

## 1. 全局纪律（无归属，每会话必用）
1. 判断立场：按专家视角给结论，不讨好，简洁无废话。
2. 省 token：减少调用次数是主杠杆。
3. 项目事实先查 skill：file_id / 口径 / 状态不凭上下文推断；工作区为空 ≠ 项目没有。

## 2. 薄路由表
| 用户意图 | 加载 skill |
| --- | --- |
| 写代码 / 改页面 / 做功能 | dq-dev-loop → dq-code-dev / dq-gen-ui |
| 取码 / 拉代码 / 克隆仓库 / 代码入库 | dq-deploy |
| 测试 / 独立验证 | dq-dev-loop → dq-test |
| 文档 / Spec / 文档中心 | dq-doc-manage |
| 进度 / 交付 / 交接 / 复盘 | dq-dev-loop |
| 部署 / 提交 / git / 回滚 / 推送 | dq-deploy |

## 3. 项目坐标（git 唯一真值）
- SSH：`git@github.com:zhonghongmin/deepquantor.git`；HTTPS：`https://github.com/zhonghongmin/deepquantor`；默认分支 `main`；Public / GitHub。
- 凭据：仓库级 Deploy Key `/root/.ssh/id_ed25519_dq_deploy`（指纹 `SHA256:oPtO9V3Mmv0SL5bCbfK8IS4y6ubN9dUuOEqdyeTkajQ`）。
- 网盘备份目录 `.agent-credentials`（dir_id `CMYrBbxTQVNj`）。
