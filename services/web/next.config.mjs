/**
 * distDir 环境隔离：
 * - 默认 `.next`（dev / start-all.bat 生产启动不受影响）；
 * - 验证/CI 构建一律走 `npm run build:ci`，产物落在 `.next-build`，
 *   避免覆盖运行中 dev server 的 `.next` 导致页面 500（BUG-0006 教训固化）。
 */
const distDir = process.env.NEXT_DIST_DIR || ".next";

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  distDir,
};
export default nextConfig;
