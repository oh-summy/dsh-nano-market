// 固定隧道（named 模式）单测：纯函数契约 + 孤儿识别的 named argv 形状。
// 直接 import 构建产物 lib/index.mjs——与运行时同一份实现（与 fault-policy 同策略）。
// quick 模式的一切行为不在本文件（fault-policy 已覆盖）；这里只锁 named 的新表面。
import test from "node:test";
import assert from "node:assert/strict";
import {
  isValidHostname,
  sanitizeTunnelName,
  parseTunnelList,
  extractLoginUrl,
  logHasRegisteredConnection,
  renderNamedConfig,
  namedTunnelArgs,
  findOwnedPids,
} from "../lib/index.mjs";

// ---------- 接入域名校验 ----------

test("isValidHostname：常规接入域名合法（含多级子域与数字开头 label）", () => {
  assert.equal(isValidHostname("pc.30gmcyt.com"), true);
  assert.equal(isValidHostname("dsh.home.example.io"), true);
  assert.equal(isValidHostname("123.example.cn"), true);
  // 大小写不是错误：入口统一小写化是调用方的职责，校验只拒绝结构性非法
  assert.equal(isValidHostname("PC.Example.COM"), true);
});

test("isValidHostname：结构非法一律拒绝（防注入进 config 文件与 argv）", () => {
  assert.equal(isValidHostname(""), false);
  assert.equal(isValidHostname("localhost"), false); // 单 label：没有可托管 zone 的域
  assert.equal(isValidHostname("pc.example.com/pc"), false); // 路径不是域名
  assert.equal(isValidHostname("pc.example.com:443"), false); // 端口不是域名
  assert.equal(isValidHostname("https://pc.example.com"), false);
  assert.equal(isValidHostname("-bad.example.com"), false); // label 以连字符开头
  assert.equal(isValidHostname("bad-.example.com"), false); // label 以连字符结尾
  assert.equal(isValidHostname("a".repeat(64) + ".example.com"), false); // 单 label 超 63
  assert.equal(isValidHostname(("a".repeat(50) + ".") .repeat(6) + "com"), false); // 总长超 253
});

// ---------- 隧道名清洗 ----------

test("sanitizeTunnelName：只留 cloudflared 允许的字符并截到 64", () => {
  assert.equal(sanitizeTunnelName("dsh-remote"), "dsh-remote");
  assert.equal(sanitizeTunnelName("  my_tunnel_01 "), "my_tunnel_01");
  assert.equal(sanitizeTunnelName("bad name; echo /"), "badnameecho"); // 空格/分号被剥（-/_ 是合法字符，保留）
  assert.equal(sanitizeTunnelName("bad; name -rf /"), "badname-rf");
  assert.equal(sanitizeTunnelName("x".repeat(100)).length, 64);
  assert.equal(sanitizeTunnelName(""), "");
});

// ---------- tunnel list 解析 ----------

test("parseTunnelList：真实 cloudflared --output json 形状可解析", () => {
  const stdout = JSON.stringify([
    { id: "27c9105c-c4a7-44c1-9630-2f109bfa36bb", name: "dsh-pc", created_at: "2026-12-16T14:53:50Z", connections: [] },
    { id: "e26d3878-d99c-4d02-9d30-98e081635332", name: "xray", connections: ["c"] },
  ]);
  const list = parseTunnelList(stdout);
  assert.equal(list.length, 2);
  assert.deepEqual(list[0], { id: "27c9105c-c4a7-44c1-9630-2f109bfa36bb", name: "dsh-pc" });
});

test("parseTunnelList：坏输出绝不抛——空串/非 JSON/非数组/缺字段全部落到空数组", () => {
  assert.deepEqual(parseTunnelList(""), []);
  assert.deepEqual(parseTunnelList("not json"), []);
  assert.deepEqual(parseTunnelList('{"id":"x"}'), []); // 对象不是数组
  assert.deepEqual(parseTunnelList(JSON.stringify([{ name: "no-id" }, null, "str"])), []);
});

// ---------- 授权链接捕获 ----------

test("extractLoginUrl：cloudflared tunnel login 的真实输出格式可捕获", () => {
  const log = [
    "A browser window should have opened at the following URL:",
    "",
    "https://dash.cloudflare.com/argotunnel?aud=&callback=https%3A%2F%2Flogin.cloudflareaccess.org%2FNdO3dIxJixyZeDnvI8dHXaPuO5hAe1niXLhIhQTdzwU%3D",
    "",
    "If the browser failed to open, please visit the URL above directly in your browser.",
  ].join("\n");
  assert.equal(
    extractLoginUrl(log),
    "https://dash.cloudflare.com/argotunnel?aud=&callback=https%3A%2F%2Flogin.cloudflareaccess.org%2FNdO3dIxJixyZeDnvI8dHXaPuO5hAe1niXLhIhQTdzwU%3D",
  );
});

test("extractLoginUrl：没有链接（还在等待授权）返回空串", () => {
  assert.equal(extractLoginUrl("2026-12-16T14:50:46Z INF Waiting for login..."), "");
  assert.equal(extractLoginUrl(""), "");
});

// ---------- named 模式的「地址已就绪」判据 ----------

test("logHasRegisteredConnection：Registered tunnel connection 行即为就绪", () => {
  const line = "2026-12-16T14:54:38Z INF Registered tunnel connection connIndex=0 connection=3aeeed94-7931-455c-a44a-ba12a970d733 event=0 ip=198.18.0.44 location=sjc01 protocol=http2";
  assert.equal(logHasRegisteredConnection(line), true);
  assert.equal(logHasRegisteredConnection("2026-12-16T14:11:24Z ERR Error unmarshaling QuickTunnel response: error code: 1015"), false);
  assert.equal(logHasRegisteredConnection(""), false);
});

// ---------- config 文件与 argv 形状 ----------

test("renderNamedConfig：插件自有 config 指向 Caddy 门，兜底 404；绝不出现用户 config 路径", () => {
  const yaml = renderNamedConfig("27c9105c-c4a7-44c1-9630-2f109bfa36bb", "/Users/demo/.cloudflared/27c9105c-c4a7-44c1-9630-2f109bfa36bb.json", "pc.example.com");
  assert.match(yaml, /^tunnel: 27c9105c-c4a7-44c1-9630-2f109bfa36bb\n/);
  assert.match(yaml, /credentials-file: \/Users\/demo\/\.cloudflared\/27c9105c-c4a7-44c1-9630-2f109bfa36bb\.json\n/);
  assert.match(yaml, /- hostname: pc\.example\.com\n\s+service: http:\/\/127\.0\.0\.1:4080\n/);
  assert.match(yaml, /- service: http_status:404\n$/);
});

test("namedTunnelArgs：argv 形状固定（它同时是孤儿识别的依据，改形状必须两处同步）", () => {
  assert.deepEqual(
    namedTunnelArgs("/h/.remote-control/run-plugin/cloudflared-named.yml", "dsh-remote"),
    ["tunnel", "--config", "/h/.remote-control/run-plugin/cloudflared-named.yml", "--no-autoupdate", "--protocol", "http2", "run", "dsh-remote"],
  );
});

// ---------- 孤儿识别（named 形状 + 绝不误杀） ----------

const OPTS = {
  caddyConfigPath: "/h/.remote-control/run-plugin/Caddyfile",
  tunnelEntry: "http://127.0.0.1:4080",
  tunnelConfigPath: "/h/.remote-control/run-plugin/cloudflared-named.yml",
  tunnelName: "dsh-remote",
};

function psLine(pid, cmd) {
  return `${pid} ${cmd}`;
}

test("findOwnedPids：named 形状精确命中", () => {
  const out = [
    psLine(101, "/usr/local/bin/cloudflared tunnel --config /h/.remote-control/run-plugin/cloudflared-named.yml --no-autoupdate --protocol http2 run dsh-remote"),
  ].join("\n");
  assert.deepEqual(findOwnedPids(out, OPTS), [101]);
});

test("findOwnedPids：quick 形状在传了 named 选项后仍然命中（两模式并存期互相不误杀）", () => {
  const out = psLine(102, "/usr/local/bin/cloudflared tunnel --url http://127.0.0.1:4080 --no-autoupdate --protocol http2");
  assert.deepEqual(findOwnedPids(out, OPTS), [102]);
});

test("findOwnedPids：用户自己的 cloudflared 进程绝不误杀", () => {
  const out = [
    // 用户手动起的别的隧道（config 路径/隧道名不同）
    psLine(201, "/usr/local/bin/cloudflared tunnel --config /Users/demo/.cloudflared/config.yml --no-autoupdate run xray"),
    // 用户跟着官方文档手敲的同款 named 形状但隧道名不同
    psLine(202, "/usr/local/bin/cloudflared tunnel --config /h/.remote-control/run-plugin/cloudflared-named.yml --no-autoupdate --protocol http2 run xray"),
    // 用户手动 cloudflared tunnel login（插件无权杀）
    psLine(203, "/usr/local/bin/cloudflared tunnel login"),
    // 参数顺序不同 = 不同形状
    psLine(204, "/usr/local/bin/cloudflared tunnel run dsh-remote"),
  ].join("\n");
  assert.deepEqual(findOwnedPids(out, OPTS), []);
});

test("findOwnedPids：不传 named 选项时保持旧行为（named 进程不匹配 quick 形状）", () => {
  const legacy = { caddyConfigPath: OPTS.caddyConfigPath, tunnelEntry: OPTS.tunnelEntry };
  const out = psLine(101, "/usr/local/bin/cloudflared tunnel --config /h/.remote-control/run-plugin/cloudflared-named.yml --no-autoupdate --protocol http2 run dsh-remote");
  assert.deepEqual(findOwnedPids(out, legacy), []);
});
