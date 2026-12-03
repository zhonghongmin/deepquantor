// CI/验证专用构建入口：在隔离产物目录 .next-build 下执行 next build，
// 不触碰运行中 dev server 的 .next（BUG-0006：覆盖导致页面 500）。
process.env.NEXT_DIST_DIR = ".next-build";

const { spawnSync } = require("child_process");
const npx = process.platform === "win32" ? "npx.cmd" : "npx";
const res = spawnSync(npx, ["next", "build"], {
  stdio: "inherit",
  env: process.env,
  shell: process.platform === "win32", // Windows 下 .cmd 解析需要 shell
});
if (res.error) {
  console.error("[build:ci] spawn 失败:", res.error.message);
}
process.exit(res.status ?? 1);
