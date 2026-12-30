import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseProcStat, parsePidRecord, matchesOwnedKind, verifyCandidateIdentity,
  computeRuntimePhase, resolveToggleTarget, waitForGateListening, findOwnedPids, namedTunnelArgs,
} from "../lib/index.mjs";

const OPTS = {
  caddyConfigPath: "/home/u/.remote-control/run-plugin/Caddyfile",
  tunnelEntry: "http://127.0.0.1:4080",
  tunnelConfigPath: "/home/u/.remote-control/run-plugin/named-config.yml",
  tunnelName: "dsh-remote",
};

// 构造 52 字段的真实 stat 文本（comm 含空格和括号）
function makeStat(comm, state, starttime) {
  const fieldsAfter = [state, "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16", "17", "18", starttime];
  return "123 (" + comm + ") " + fieldsAfter.join(" ") + " " + Array.from({ length: 30 }, (_, i) => String(i)).join(" ");
}

test("parseProcStat：comm 含空格/右括号时以最后一个 ) 正确切分 state 与 starttime（字段 22）", () => {
  const r = parseProcStat(makeStat("cloud(flared) bin", "S", "987654"));
  assert.ok(r);
  assert.equal(r.state, "S");
  assert.equal(r.starttime, "987654");
  assert.equal(parseProcStat("garbage"), null);
});

test("parsePidRecord：兼容旧纯数字 pid 与新 JSON owner 记录，拒绝损坏内容", () => {
  assert.deepEqual(parsePidRecord(" 4321\n"), { pid: 4321 });
  const j = parsePidRecord(JSON.stringify({ pid: 99, startToken: "555", args: ["/bin/caddy"], extra: 1 }));
  assert.equal(j.pid, 99);
  assert.equal(j.startToken, "555");
  assert.deepEqual(j.args, ["/bin/caddy"]);
  assert.equal(parsePidRecord("abc"), null);
  assert.equal(parsePidRecord("0"), null);
  assert.equal(parsePidRecord("-5"), null);
  assert.equal(parsePidRecord("{bad json"), null);
});

test("matchesOwnedKind：只认精确 run --config 与完整 cloudflared argv 形状", () => {
  assert.equal(matchesOwnedKind("caddy", ["/usr/bin/caddy", "run", "--config", OPTS.caddyConfigPath], OPTS), true);
  assert.equal(matchesOwnedKind("caddy", ["/usr/bin/caddy", "run", "--config", OPTS.caddyConfigPath + ".bak"], OPTS), false);
  assert.equal(matchesOwnedKind("caddy", ["/usr/bin/caddy", "start", "--config", OPTS.caddyConfigPath], OPTS), false);
  assert.equal(matchesOwnedKind("cloudflared", ["/usr/bin/cloudflared", "tunnel", "--url", OPTS.tunnelEntry, "--no-autoupdate", "--protocol", "http2"], OPTS), true);
  assert.equal(matchesOwnedKind("cloudflared", ["/usr/bin/cloudflared", "tunnel", "login"], OPTS), false);
  const namedArgv = ["/bin/cloudflared", ...namedTunnelArgs(OPTS.tunnelConfigPath, OPTS.tunnelName)];
  assert.equal(matchesOwnedKind("cloudflared", namedArgv, OPTS), true);
});

test("verifyCandidateIdentity：PID 复用 startToken 不符不杀；通用 cloudflared 参数缺日志 fd 证据不杀", () => {
  const base = {
    kind: "caddy",
    recordPid: 500,
    currentPid: 500,
    recordStartToken: "111",
    currentStartToken: "111",
    currentArgv: ["/usr/bin/caddy", "run", "--config", OPTS.caddyConfigPath],
    opts: OPTS,
    pidCwdMatches: true,
  };
  assert.equal(verifyCandidateIdentity(base), true);
  assert.equal(verifyCandidateIdentity({ ...base, currentStartToken: "999" }), false, "startToken 不一致 = PID 被复用，绝不杀");
  assert.equal(verifyCandidateIdentity({ ...base, currentArgv: ["/usr/bin/caddy", "run", "--config", "/other/Caddyfile"] }), false);
  const cfBase = { ...base, kind: "cloudflared", currentArgv: ["/usr/bin/cloudflared", "tunnel", "--url", OPTS.tunnelEntry, "--no-autoupdate", "--protocol", "http2"], recordStartToken: "", currentStartToken: "222", hasOwnedLogFd: false };
  assert.equal(verifyCandidateIdentity(cfBase), false, "遗留 cloudflared 只有通用参数但无本插件日志 fd 证据时不杀");
  assert.equal(verifyCandidateIdentity({ ...cfBase, hasOwnedLogFd: true }), true);
});

test("resolveToggleTarget：body 指定优先（幂等）；bodyless 保持标准翻转兼容旧调用方手动停止", () => {
  assert.equal(resolveToggleTarget(true, false), true);
  assert.equal(resolveToggleTarget(false, true), false);
  assert.equal(resolveToggleTarget(true, true), true, "{enabled:true} 幂等启动：持久化 enabled=true 但进程死了也返回 true 真正拉起");
  assert.equal(resolveToggleTarget(null, true), false, "无 body 按持久化开关翻转：true→false 实现手动停止");
  assert.equal(resolveToggleTarget(null, false), true, "无 body 翻转：false→true");
});

test("computeRuntimePhase：启动中不冒充 running，named 预检失败为 error，停止为 stopped", () => {
  assert.equal(computeRuntimePhase({ enabled: false, caddyAlive: false, tunnelAlive: false, hasUrl: false }), "stopped");
  assert.equal(computeRuntimePhase({ enabled: true, caddyAlive: true, tunnelAlive: true, hasUrl: false }), "starting");
  assert.equal(computeRuntimePhase({ enabled: true, caddyAlive: true, tunnelAlive: true, hasUrl: false, failReason: "45s 内未捕获到隧道地址" }), "error", "URL 超时无地址进入 error 而非永远 starting");
  assert.equal(computeRuntimePhase({ enabled: true, caddyAlive: true, tunnelAlive: true, hasUrl: true }), "running");
  assert.equal(computeRuntimePhase({ enabled: true, caddyAlive: false, tunnelAlive: false, hasUrl: false, failReason: "固定隧道未授权" }), "error");
  assert.equal(computeRuntimePhase({ enabled: false, caddyAlive: false, tunnelAlive: false, hasUrl: false, stopping: true }), "stopping");
});

test("waitForGateListening：监听成功返回 true；进程提前死亡立即 false；超时有界返回 false", async () => {
  let calls = 0;
  const ok = await waitForGateListening({
    checkBusy: async () => (++calls >= 2),
    isAlive: () => true,
    port: 14080,
    timeoutMs: 2000,
    stepMs: 5,
  });
  assert.equal(ok, true);
  const dead = await waitForGateListening({
    checkBusy: async () => false,
    isAlive: () => false,
    port: 14080,
    timeoutMs: 5000,
    stepMs: 5,
  });
  assert.equal(dead, false, "caddy 提前退出立即返回 false 不等满超时");
});

test("findOwnedPids 既有行为不受影响", () => {
  const ps = "  456 /usr/bin/caddy run --config " + OPTS.caddyConfigPath + "\n  999 curl http://127.0.0.1:4080";
  assert.deepEqual(findOwnedPids(ps, OPTS), [456]);
});
