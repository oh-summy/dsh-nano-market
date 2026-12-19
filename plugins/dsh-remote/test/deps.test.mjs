// 组件自动安装（首次配置装齐，负责人 2026-12-16 要求）的平台映射单测：
// 资产名与 URL 形状以官方发布页为准，锁死契约——改名即测试红，防止静默 404。
// 下载/解压/自检链路依赖网络与真机，不在离线单测范围（失败路径有明确报错与事件留痕）。
import test from "node:test";
import assert from "node:assert/strict";
import { cloudflaredAsset, caddyDownloadUrl } from "../lib/index.mjs";

const CF_BASE = "https://github.com/cloudflare/cloudflared/releases/latest/download";

test("cloudflaredAsset：darwin 发 tgz 包，linux 发裸二进制（官方 release 资产形状）", () => {
  assert.deepEqual(cloudflaredAsset("darwin", "x64"), { url: CF_BASE + "/cloudflared-darwin-amd64.tgz", extract: "tgz" });
  assert.deepEqual(cloudflaredAsset("darwin", "arm64"), { url: CF_BASE + "/cloudflared-darwin-arm64.tgz", extract: "tgz" });
  assert.deepEqual(cloudflaredAsset("linux", "x64"), { url: CF_BASE + "/cloudflared-linux-amd64", extract: "raw" });
  assert.deepEqual(cloudflaredAsset("linux", "arm64"), { url: CF_BASE + "/cloudflared-linux-arm64", extract: "raw" });
});

test("cloudflaredAsset：未知平台/架构 → null（明确报错，绝不瞎猜资产名）", () => {
  assert.equal(cloudflaredAsset("win32", "x64"), null);
  assert.equal(cloudflaredAsset("darwin", "ppc64"), null);
  assert.equal(cloudflaredAsset("sunos", "x64"), null);
});

test("caddyDownloadUrl：caddyserver 官方下载 API 按 os/arch 参数化", () => {
  assert.equal(caddyDownloadUrl("darwin", "x64"), "https://caddyserver.com/api/download?os=darwin&arch=amd64");
  assert.equal(caddyDownloadUrl("darwin", "arm64"), "https://caddyserver.com/api/download?os=darwin&arch=arm64");
  assert.equal(caddyDownloadUrl("linux", "x64"), "https://caddyserver.com/api/download?os=linux&arch=amd64");
});

test("caddyDownloadUrl：非 darwin/linux → null", () => {
  assert.equal(caddyDownloadUrl("win32", "x64"), null);
  assert.equal(caddyDownloadUrl("freebsd", "x64"), null);
});
