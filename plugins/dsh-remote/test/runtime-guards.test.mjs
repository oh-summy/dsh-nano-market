// PR #98 行为回归测试（终审 S2 要求的"打真实编译产物"测试）：
// 以子进程运行 test/fixtures/runtime-harness.mjs（改端口隔离 + 临时 HOME + 硬安全护栏），
// 对 lib/index.mjs 做真实 HTTP / 真实子进程 / 真实故障注入验证。改回旧逻辑时这些测试会真实变红。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const HARNESS = path.join(here, "fixtures", "runtime-harness.mjs");

function runHarness(mode, timeoutMs = 75000) {
  return new Promise((resolve, reject) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "rt-behavior-"));
    const child = spawn(process.execPath, [HARNESS], {
      env: {
        ...process.env,
        RT_MODE: mode,
        RT_HOME: home,
        RT_GATE_PORT: "24081",
        RT_LOGIN_PORT: "24082",
        RT_FEISHU_PORT: "24083",
      },
      cwd: home,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => { out += c; });
    child.stderr.on("data", (c) => { err += c; });
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* 已退出 */ } }, timeoutMs);
    child.on("exit", (code) => {
      clearTimeout(timer);
      const marker = out.indexOf("RT_RESULT:");
      if (marker < 0) {
        const tail = err.slice(-600);
        fs.rmSync(home, { recursive: true, force: true });
        return reject(new Error("no RT_RESULT exit=" + code + " stderr_tail=" + tail));
      }
      const line = out.slice(marker + "RT_RESULT:".length).split("\n")[0];
      let summary;
      try { summary = JSON.parse(line); } catch (e) {
        fs.rmSync(home, { recursive: true, force: true });
        return reject(new Error("bad RT_RESULT JSON: " + e.message + " raw=" + line.slice(0, 300)));
      }
      fs.rmSync(home, { recursive: true, force: true });
      resolve({ summary, code, stderrTail: err.slice(-600) });
    });
  });
}

test("#91/#90 行为：cf-login 缺组件返回 400 不崩宿主；url 写盘 EISDIR 故障下轮询与 API 仍存活", async () => {
  const { summary } = await runHarness("guards");
  assert.equal(summary.error, undefined, "harness 内部错误: " + (summary.error || ""));
  assert.equal(summary.cfLoginStatus, 400, "缺失 cloudflared 时 cf-login 应 400");
  assert.equal(summary.aliveAfterCfLogin, true, "cf-login 后宿主进程必须存活（旧代码 ENOENT error 打挂）");
  assert.equal(summary.toggleStatus, 200);
  assert.equal(summary.urlCaptured, true, "URL 已捕获");
  assert.equal(summary.stateStatus, 200, "写 url 故障下 /rc-api/state 仍 200");
  assert.equal(summary.stateRunning, true, "running 仅在双进程存活且有 URL 时为 true");
  assert.equal(summary.aliveAfterUrlFail, true, "url 写盘 EISDIR 下宿主必须存活（旧代码 uncaughtException exit(1)）");
  assert.deepEqual(summary.crashes, [], "不得有任何 uncaughtException: " + JSON.stringify(summary.crashes));
  assert.deepEqual(summary.rejections, []);
});

test("#93 行为：30 条慢请求体并发登录只放行 5 次尝试，其余 25 次 429 锁定（旧代码 30×401）", async () => {
  const { summary } = await runHarness("slow-login");
  assert.equal(summary.error, undefined, "harness 内部错误: " + (summary.error || ""));
  assert.equal(summary.c401, 5, "恰好 5 次密码比较 401");
  assert.equal(summary.c429, 25, "其余 25 次并发全部 429 锁定");
  assert.deepEqual(summary.crashes, []);
});

test("#94 行为：隧道退避窗口内切 named，旧 quick 重拉定时器被清除不复活（旧代码会拉起第二个）", async () => {
  const { summary } = await runHarness("mode-switch");
  assert.equal(summary.error, undefined, "harness 内部错误: " + (summary.error || ""));
  assert.equal(summary.configStatus, 200);
  assert.equal(summary.cfSpawns, 1, "越过原 5s 退避点后 quick 假二进制只被拉起过 1 次");
  assert.equal(summary.settingsTunnelMode, "named", "模式已持久化为 named");
  assert.equal(summary.tunnelModeApi, "named");
  assert.ok(summary.events.join(" ").includes("固定隧道未能启动"), "切换后走 named 预检分支（预检失败有事件）");
  assert.deepEqual(summary.crashes, []);
});

test("#33/S3-B1 行为：隧道死亡后幂等重启绝不回收本代 caddy、无重复拉起、running/phase 如实", async () => {
  const { summary } = await runHarness("self-reap");
  assert.equal(summary.error, undefined, "harness 内部错误: " + (summary.error || ""));
  assert.equal(summary.urlFileWritten, true);
  assert.equal(summary.toggle2Status, 200);
  assert.equal(summary.caddySpawns, 1, "本代 caddy 绝不被误回收重拉（旧代码 reapOrphans 会杀掉它）");
  assert.equal(summary.reapedOwnCaddy, false, "事件里不得出现回收本代 caddy");
  assert.equal(summary.caddyDownEvent, false, "不得自造密码门故障事件");
  assert.equal(summary.cfSpawns, 2, "隧道恰好重启一次（初始 + 自愈）");
  assert.equal(summary.stateRunning, true, "自愈后 running 如实为 true（caddy+cloudflared+URL 齐备）");
  assert.equal(summary.statePhase, "running");
  assert.deepEqual(summary.crashes, []);
});
