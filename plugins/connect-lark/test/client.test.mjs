import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));
const pkgDir = join(here, "..");
const expectedFields = [
  "appId", "appSecretPreview", "domain", "accessMode", "openId", "senderAllowlist", "groupAllowlist",
  "defaultPath", "provider", "model", "reasoningEffort", "permissionPreset",
];

function renderElement(node) {
  if (node === null || node === undefined || typeof node === "boolean") return null;
  if (Array.isArray(node)) return node.map(renderElement).filter(Boolean);
  if (typeof node !== "object") return node;
  if (typeof node.type === "function") return renderElement(node.type(node.props || {}));
  return { ...node, props: { ...(node.props || {}), children: renderElement(node.props?.children) } };
}

function collectText(node, out = []) {
  if (node === null || node === undefined || typeof node === "boolean") return out;
  if (Array.isArray(node)) { for (const item of node) collectText(item, out); return out; }
  if (typeof node === "string" || typeof node === "number") { out.push(String(node)); return out; }
  collectText(node.props?.children, out);
  return out;
}

function collectButtons(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) { for (const item of node) collectButtons(item, out); return out; }
  if (node.type === "button") out.push(node);
  collectButtons(node.props?.children, out);
  return out;
}

function applyMinimal(loaded) {
  // The field definitions are captured when the settings model is constructed,
  // so a field lookup needs one apply() on the same client instance.
  if (loaded.definitions.length > 0) return;
  const ctx = {
    remote: {
      session: { modelCatalog: async () => ({ ok: true, value: { groups: [], failures: [] } }) },
      directoryPicker: { list: async () => ({ ok: true, value: { path: "/tmp" } }) },
      credentials: { set: async () => ({ ok: true }) },
    },
    workspaces: { list: { getSnapshot: () => ({ items: [] }), subscribe: () => () => {} } },
    locale: { bind: () => (key) => key, register: () => () => {} },
    configForms: {
      get: () => ({ getSnapshot: () => ({ value: {} }) }),
      whileServed: (ids, register) => register(new Set(ids)),
    },
    slots: {
      inject: () => () => {},
      register: (options, component) => ({ options, component }),
    },
    effect: (fn) => fn(),
    get(name) { return name === "workspaces" ? this.workspaces : undefined; },
  };
  loaded.exports.apply(ctx);
}

function loadClient() {
  const source = readFileSync(join(pkgDir, "lib/client.js"), "utf8");
  let registration;
  const window = {
    __ModuleLoader__: {
      load(value) { registration = value; },
    },
  };
  const fields = [];
  const edits = [];
  const saved = [];
  const capturedDefinitions = [];
  // Mirror the host semantics: fields are TEXT, parse() validates, and an
  // unparsable stage marks the shell invalid (the host then disables Save).
  class SettingsFormModel {
    constructor(scope, definitions) {
      this.scope = scope;
      this.definitions = definitions;
      this.staged = new Map();
      capturedDefinitions.push(...definitions);
      fields.push(...definitions.map((item) => item.path));
    }
    bind(project) { return { getSnapshot: project }; }
    field(path) {
      const def = this.definitions.find((d) => d.path === path);
      if (this.staged.has(path)) return { path, text: this.staged.get(path) };
      const raw = this.scope?.getSnapshot?.()?.value?.[path];
      const text = def?.format ? def.format(raw) : String(raw ?? "");
      return { path, text };
    }
    plan() {
      const ops = [];
      for (const [path, text] of this.staged) {
        const def = this.definitions.find((d) => d.path === path);
        const parsed = def?.parse ? def.parse(text) : undefined;
        if (!parsed) return { ops: [], invalid: true };
        ops.push({ path, ...parsed });
      }
      return { ops, invalid: false };
    }
    shell() { return { writable: true, invalid: this.plan().invalid, dirty: this.staged.size > 0 }; }
    actions() {
      return {
        save: () => {
          const { ops, invalid } = this.plan();
          if (invalid) return false;
          this.saved.push(...ops);
          return true;
        },
        discard: () => { this.staged.clear(); },
        edit: (path, text) => {
          edits.push([path, text]);
          this.staged.set(path, text);
        },
        resetField: () => {},
      };
    }
    dispose() {}
  }
  const primitives = {
    SettingsFormModel,
    settingsTextField: (path) => ({ path, format: (t) => typeof t === "string" ? t : "" }),
    SettingsForm: ({ children }) => children,
    SettingsValueField: ({ children }) => children,
    // Host shape: Modal renders body + footer (chrome omitted in tests),
    // SettingsSecretField renders label + hint, Button renders a real button element.
    Button: ({ children, ...props }) => ({ type: "button", props: { ...props, children } }),
    Modal: ({ children, footer }) => ({ type: "div", props: { children: [children, footer].filter(Boolean) } }),
    SettingsSecretField: ({ label, hint }) => ({ type: "span", props: { children: [label, hint] } }),
  };
  const sandbox = {
    window,
    fetch: async () => { throw new Error("no directory service in tests"); },
    document: { querySelectorAll: () => globalThis.__dshWorkspaceButtons || [] },
    console,
    require(name) {
      if (name === "react") return {
        createElement: (type, props, ...children) => ({ type, props: { ...(props || {}), children: children.length ? children : (props && props.children) } }),
        useId: () => "test",
        useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
        useMemo: (fn) => fn(),
        useCallback: (fn) => fn,
        useRef: (initial) => ({ current: initial }),
        useEffect: (fn) => { try { fn(); } catch { /* component under test may need a host runtime */ } },
      };
      if (name === "react/jsx-runtime") {
        // 该运行时第三参是 key，不是 children。护栏：出现「有 key 但没有 children」
        // 的元素，几乎必然是把文案当 key 传了（渲染成空提示框的真 bug 形态）。
        const guarded = (make) => (type, props, maybeKey) => {
          if (maybeKey !== undefined && (props === null || props === undefined || props.children === undefined)) {
            throw new Error("jsx(type, props, key) saw no children — a child was likely passed as the key");
          }
          return make(type, props);
        };
        const make = (type, props) => ({ type, props: props || {} });
        return { jsx: guarded(make), jsxs: guarded(make) };
      }
      if (name === "@deepseek-ai/dsh-client-ui-primitives") return primitives;
      if (name === "@deepseek-ai/dsh-client-store") return { createSnapshotStore: (value) => ({ value, getSnapshot: () => value, set(next) { this.value = next; }, subscribe: () => () => {} }) };
      throw new Error("unexpected module " + name);
    },
  };
  vm.runInNewContext(source, sandbox);
  assert.ok(registration, "client module registration missing");
  const exports = registration.factory(sandbox.require);
  return { exports, fields, definitions: capturedDefinitions, edits, saved };
}

test("package exposes a web client configuration page", () => {
  const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  assert.equal(pkg.dsh.client?.platform, "web");
  assert.equal(pkg.exports["./client"], "./lib/client.js");
  assert.match(pkg.scripts.build, /build-client.mjs/);
});

test("loadCatalog: 新 DSH 走 remote.models.catalog，旧 DSH 回退 remote.session.modelCatalog", async () => {
  const { exports } = loadClient();
  const calls = { models: 0, session: 0 };
  const makeCtx = (withModels) => {
    const ctx = {
      remote: {
        models: withModels ? {
          catalog: async () => { calls.models++; return { ok: true, value: { groups: [], failures: [] } }; },
        } : undefined,
        session: {
          modelCatalog: async () => { calls.session++; return { ok: true, value: { groups: [], failures: [] } }; },
        },
        directoryPicker: { list: async () => ({ ok: true, value: { path: "/tmp" } }) },
        credentials: { set: async () => ({ ok: true }) },
      },
      workspaces: { list: { getSnapshot: () => ({ items: [] }), subscribe: () => () => {} } },
      locale: { bind: () => (key) => key, register: () => () => {} },
      configForms: {
        get: () => ({ getSnapshot: () => ({ value: {} }) }),
        whileServed: (ids, register) => register(new Set(ids)),
      },
      slots: {
        inject: (name, register) => { injected = register(); return () => {}; },
        register: (options, component) => ({ options, component }),
      },
      effect: (fn) => fn(),
      // 与宿主同形的软读：remote.models 未挂载时返回 undefined（老版 DSH 语义）。
      get(name) { if (name === "workspaces") return this.workspaces; if (name === "remote.models") return withModels ? this.remote.models : undefined; return undefined; },
    };
    return ctx;
  };
  let injected;

  // 新代（DSH >= 0.2.3-alpha.4）：models 服务存在 → 只走 models.catalog。
  exports.apply(makeCtx(true));
  // 模型构造时会自动 loadCatalog 一次；断言的是 refresh 增量走的 API 通道。
  const baseModels = calls.models, baseSession = calls.session;
  injected.options.inject().refreshCatalog();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls.models - baseModels, 1, "new DSH must use remote.models.catalog");
  assert.equal(calls.session - baseSession, 0, "legacy remote.session.modelCatalog must not be called on new DSH");

  // 旧代（DSH <= 0.2.3-alpha.3）：models 缺席 → 回退 session.modelCatalog。
  calls.models = 0; calls.session = 0;
  exports.apply(makeCtx(false));
  const legacyBaseSession = calls.session;
  injected.options.inject().refreshCatalog();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls.session - legacyBaseSession, 1, "old DSH must fall back to remote.session.modelCatalog");
  assert.equal(calls.models, 0, "absent models service must not be invoked");
});

test("client registers the native bundle config slot and all fields", async () => {
  const { exports, fields, definitions, edits } = loadClient();
  assert.deepEqual(Array.from(exports.inject), ["slots", "locale", "remote", "remote.session", "remote.directoryPicker", "remote.credentials", "workspaces", "configForms"]);

  const calls = { get: [], served: [], slots: [] };
  let workspaceItems = [];
  globalThis.__dshWorkspaceButtons = [{ classList: { contains: () => false }, click() { workspaceItems = [{ workspaceId: "ws-new", path: "/tmp/dsh-workspace", title: "test" }]; } }];
  const ctx = {
    remote: {
      session: { modelCatalog: async () => ({ ok: true, value: { groups: [], failures: [] } }) },
      directoryPicker: {
        list: async () => ({ ok: true, value: { path: "/tmp", home: "/Users/rocky", crumbs: [], entries: [], truncated: false } }),
        createDirectory: async (path, name) => ({ ok: true, value: path + "/" + name }),
      },
      credentials: { set: async () => ({ ok: true }) },
    },
    workspaces: {
      list: { getSnapshot: () => ({ items: workspaceItems }), subscribe: () => () => {} },
      create: async ({ path }) => ({ workspaceId: "ws-test", path }),
    },
    locale: {
      bind: () => (key) => key,
      register: () => () => {},
    },
    configForms: {
      get: (id) => { calls.get.push(id); return { id, getSnapshot: () => ({ value: { appSecretRef: "CONNECT_LARK_APP_SECRET" } }) }; },
      whileServed: (ids, register) => {
        calls.served.push(ids);
        return register(new Set(ids));
      },
    },
    slots: {
      inject: (name, register) => { calls.slots.push({ name, register }); return () => {}; },
      register: (options, component) => ({ options, component }),
    },
    effect: (fn) => fn(),
    get(name) { return name === "workspaces" ? this.workspaces : undefined; },
  };
  exports.apply(ctx);
  assert.deepEqual(Array.from(fields).sort(), [...expectedFields].sort());
  assert.deepEqual(calls.get, ["connect-lark"]);
  assert.deepEqual(calls.served.map((ids) => Array.from(ids)), [["connect-lark"]]);
  const injected = calls.slots.find((call) => call.name === "plugins.bundle.config");
  assert.ok(injected, "plugins.bundle.config not registered");
  const slot = injected.register();
  assert.equal(slot.options.key, "@oh-summy/connect-lark");
  assert.equal(slot.options.name, "plugins.bundle.config");
  const byPath = Object.fromEntries(definitions.map((item) => [item.path, item]));
  assert.ok(byPath.domain, "domain switch field missing");
  const actions = slot.options.inject();
  assert.equal(typeof actions.listDirectory, "function");
  const listing = await actions.listDirectory();
  assert.equal(listing.path, "/tmp");
  await actions.saveSecret("rmU5Dsecret");
  assert.ok(edits.some(([path, value]) => path === "appSecretPreview" && value === "rmU5D"));
  delete globalThis.__dshWorkspaceButtons;
  const source = readFileSync(join(pkgDir, "lib/client.js"), "utf8");
  assert.match(source, /https:\/\/open\.feishu\.cn\/app/);
  assert.doesNotMatch(source, /connect-lark-requireMention|cl-trigger-note/);
});


test("client renders the actual configuration card and domain controls", () => {
  const { exports, edits } = loadClient();
  let injected;
  const ctx = {
    remote: {
      session: { modelCatalog: async () => ({ ok: true, value: { groups: [], failures: [] } }) },
      directoryPicker: { list: async () => ({ ok: true, value: { path: "/tmp" } }) },
      credentials: { set: async () => ({ ok: true }) },
    },
    workspaces: { list: { getSnapshot: () => ({ items: [] }), subscribe: () => () => {} } },
    locale: { bind: () => (key) => key, register: () => () => {} },
    configForms: {
      get: () => ({ getSnapshot: () => ({ value: {} }) }),
      whileServed: (ids, register) => register(new Set(ids)),
    },
    slots: {
      inject: (name, register) => { injected = register(); return () => {}; },
      register: (options, component) => ({ options, component }),
    },
    effect: (fn) => fn(),
    get(name) { return name === "workspaces" ? this.workspaces : undefined; },
  };
  exports.apply(ctx);
  const actions = injected.options.inject();
  const state = actions.hooks.larkSettings.getSnapshot();
  const tree = renderElement(injected.component({
    ...actions,
    useLarkSettings: (selector) => selector(state),
    t: (key) => key,
  }));
  const text = collectText(tree).join(" ");
  assert.match(text, /heroTitle/);
  assert.match(text, /appId/);
  // 权限选择器已全部走字典（t 在测试里返回键名），不再有字典外的中文硬编码。
  assert.match(text, /permissionLabel/);
  assert.doesNotMatch(text, /权限模式/);
  const larkButton = collectButtons(tree).find((button) =>
    button.props.role === "radio" && collectText(button).includes("lark"));
  assert.ok(larkButton, "rendered Lark domain radio button missing");
  larkButton.props.onClick();
  assert.ok(edits.some(([path, value]) => path === "domain" && value === "lark"));
});


test("client renders the access control section with mode and openId controls", () => {
  const { exports } = loadClient();
  let injected;
  const ctx = {
    remote: {
      session: { modelCatalog: async () => ({ ok: true, value: { groups: [], failures: [] } }) },
      directoryPicker: { list: async () => ({ ok: true, value: { path: "/tmp" } }) },
      credentials: { set: async () => ({ ok: true }) },
    },
    workspaces: { list: { getSnapshot: () => ({ items: [] }), subscribe: () => () => {} } },
    locale: { bind: () => (key) => key, register: () => () => {} },
    configForms: {
      get: () => ({ getSnapshot: () => ({ value: {} }) }),
      whileServed: (ids, register) => register(new Set(ids)),
    },
    slots: {
      inject: (name, register) => { injected = register(); return () => {}; },
      register: (options, component) => ({ options, component }),
    },
    effect: (fn) => fn(),
    get(name) { return name === "workspaces" ? this.workspaces : undefined; },
  };
  exports.apply(ctx);
  const actions = injected.options.inject();
  const state = actions.hooks.larkSettings.getSnapshot();
  const tree = renderElement(injected.component({
    ...actions,
    useLarkSettings: (selector) => selector(state),
    t: (key) => key,
  }));
  const text = collectText(tree).join(" ");
  assert.match(text, /accessApp/);
  assert.match(text, /accessList/);
  assert.match(text, /accessAppHint/);
  assert.match(text, /accessAppHint/);
  // restricted mode should be the default selected
  const appBtn = collectButtons(tree).find((b) =>
    b.props.role === "radio" && collectText(b).includes("accessApp"));
  const listBtn = collectButtons(tree).find((b) =>
    b.props.role === "radio" && collectText(b).includes("accessList"));
  assert.ok(appBtn, "app-scope radio should render");
  assert.ok(listBtn, "explicit-list radio should render");
  assert.equal(appBtn.props["aria-checked"], true, "app scope is the default");
  // Switching to the explicit-list mode triggers an edit
  listBtn.props.onClick();
});


test("client list mode shows the unified people-and-groups picker", () => {
  const { exports } = loadClient();
  let injected;
  const ctx = {
    remote: {
      session: { modelCatalog: async () => ({ ok: true, value: { groups: [], failures: [] } }) },
      directoryPicker: { list: async () => ({ ok: true, value: { path: "/tmp" } }) },
      credentials: { set: async () => ({ ok: true }) },
    },
    workspaces: { list: { getSnapshot: () => ({ items: [] }), subscribe: () => () => {} } },
    locale: { bind: () => (key) => key, register: () => () => {} },
    configForms: {
      get: () => ({ getSnapshot: () => ({ value: { accessMode: "list", senderAllowlist: ["ou_a", "ou_b"], groupAllowlist: ["oc_x"] } }) }),
      whileServed: (ids, register) => register(new Set(ids)),
    },
    slots: {
      inject: (name, register) => { injected = register(); return () => {}; },
      register: (options, component) => ({ options, component }),
    },
    effect: (fn) => fn(),
    get(name) { return name === "workspaces" ? this.workspaces : undefined; },
  };
  exports.apply(ctx);
  const actions = injected.options.inject();
  const state = actions.hooks.larkSettings.getSnapshot();
  const tree = renderElement(injected.component({
    ...actions,
    useLarkSettings: (selector) => selector(state),
    t: (key) => key,
  }));
  const text = collectText(tree).join("\n");
  // One search box finds both people and groups; the old separate editors are gone.
  assert.match(text, /pickUser/);
  assert.doesNotMatch(text, /senderAllowlist/);
  assert.doesNotMatch(text, /groupAllowlist/);
});



test("client access mode choices accept the values the UI writes", () => {
  const loaded = loadClient();
  applyMinimal(loaded);
  const { definitions } = loaded;
  const accessMode = definitions.find((item) => item.path === "accessMode");
  assert.ok(accessMode, "accessMode field missing");
  assert.deepEqual([...accessMode.choices].sort(), ["app", "list"]);
  // The values the segmented control writes must parse.
  assert.equal(accessMode.parse("app").value, "app");
  assert.equal(accessMode.parse("list").value, "list");
  // Legacy values map onto the new pair instead of becoming invalid.
  assert.equal(accessMode.parse("open").value, "app");
  assert.equal(accessMode.parse("restricted").value, "list");
});

test("client list fields round-trip arrays through text", () => {
  const loaded = loadClient();
  applyMinimal(loaded);
  const { definitions } = loaded;
  const sender = definitions.find((item) => item.path === "senderAllowlist");
  assert.ok(sender, "senderAllowlist field missing");
  assert.equal(sender.format(["ou_a", "ou_b"]), "ou_a\nou_b");
  const parsed = sender.parse("ou_a\nou_b");
  assert.equal(Array.from(parsed.value).join(","), "ou_a,ou_b");
});

test("client grants access by appending to the list as text", () => {
  const { exports } = loadClient();
  assert.equal(typeof exports.grantToList, "function", "grantToList must be exported");
  // Adding a new person keeps the existing grants.
  assert.equal(exports.grantToList("ou_a\nou_b", "ou_c"), "ou_a\nou_b\nou_c");
  // Adding the same person again does not duplicate.
  assert.equal(exports.grantToList("ou_a\nou_b", "ou_a"), "ou_a\nou_b");
  // An empty list starts fresh.
  assert.equal(exports.grantToList("", "ou_a"), "ou_a");
});

function renderTreeWithPermissionPreset(permissionPreset) {
  const { exports } = loadClient();
  let injected;
  const ctx = {
    remote: {
      session: { modelCatalog: async () => ({ ok: true, value: { groups: [], failures: [] } }) },
      directoryPicker: { list: async () => ({ ok: true, value: { path: "/tmp" } }) },
      credentials: { set: async () => ({ ok: true }) },
    },
    workspaces: { list: { getSnapshot: () => ({ items: [] }), subscribe: () => () => {} } },
    locale: { bind: () => (key) => key, register: () => () => {} },
    configForms: {
      get: () => ({ getSnapshot: () => ({ value: { permissionPreset } }) }),
      whileServed: (ids, register) => register(new Set(ids)),
    },
    slots: {
      inject: (name, register) => { injected = register(); return () => {}; },
      register: (options, component) => ({ options, component }),
    },
    effect: (fn) => fn(),
    get(name) { return name === "workspaces" ? this.workspaces : undefined; },
  };
  exports.apply(ctx);
  const actions = injected.options.inject();
  const state = actions.hooks.larkSettings.getSnapshot();
  const tree = renderElement(injected.component({
    ...actions,
    useLarkSettings: (selector) => selector(state),
    t: (key) => key,
  }));
  // 权限选择器触发器按钮文本 = current.label
  const buttons = collectButtons(tree);
  const trigger = buttons.find((b) => b.props["aria-label"] === "permissionLabel" || b.props["aria-label"] === "权限模式");
  return { triggerTitle: trigger ? collectText(trigger).join(" ") : "", allText: collectText(tree).join(" ") };
}

test("Web PermissionPicker: safe default, explicit follow-dsh, custom preset and trimmed danger display truthfully (#34 review)", () => {
  const safe = renderTreeWithPermissionPreset("");
  assert.match(safe.triggerTitle, /permissionSafeDefault/, "空配置回显安全默认");
  assert.doesNotMatch(safe.allText, /permissionFullAccessDesc/, "安全默认不显示高危警告");

  const follow = renderTreeWithPermissionPreset("follow-dsh");
  assert.match(follow.triggerTitle, /permissionFollow/, "follow-dsh 回显跟随 DSH 而非安全默认");
  assert.match(follow.allText, /permissionFollowDesc/, "follow-dsh 展示保留现有权限的说明");

  const custom = renderTreeWithPermissionPreset("auto");
  assert.match(custom.triggerTitle, /permissionPresetConfigured/, "配置中的宿主自定义预设原样回显，不回落成安全默认");
  assert.match(custom.triggerTitle, /auto/, "回显包含原预设名 auto");

  const dangerSpaced = renderTreeWithPermissionPreset(" danger-full-access ");
  assert.match(dangerSpaced.triggerTitle, /permissionFullAccess/, "带首尾空白的 danger 配置经 trim 后正确回显完全权限");
  assert.match(dangerSpaced.allText, /permissionFullAccessDesc/, "首尾空白配置不得隐藏完全权限的高危警告");
});

test("Web permissionOptions defaults match host-registered presets (no read-only/auto hardcoded) in both src and lib", () => {
  for (const file of ["client-src/client.js", "lib/client.js"]) {
    const src = readFileSync(join(pkgDir, file), "utf8");
    const m = src.match(/function permissionOptions\([^)]*\)\s*\{[\s\S]*?\n\}/);
    assert.ok(m, file + " contains permissionOptions");
    const fnBody = m[0];
    for (const expected of ["permissionSafeDefault", "permissionFollow", "permissionWorkspaceWrite", "permissionFullAccess"]) {
      assert.ok(fnBody.includes(expected), file + " default options include " + expected);
    }
    assert.ok(!fnBody.includes("permissionReadOnly"), file + " must not statically offer unregistered read-only preset");
    assert.ok(!fnBody.includes("permissionAuto"), file + " must not statically offer unregistered auto preset");
  }
});


// ---- Issue #42：目录诊断与 unresolved 的 UI 渲染 ----

function collectLinks(node, out = []) {
  if (node === null || node === undefined || typeof node === "boolean") return out;
  if (Array.isArray(node)) { for (const item of node) collectLinks(item, out); return out; }
  if (typeof node !== "object") return out;
  if (node.type === "a") out.push(node);
  collectLinks(node.props?.children, out);
  return out;
}

test("client zh/en dictionaries stay key-aligned (Issue #42 diagnostic keys)", () => {
  const { exports } = loadClient();
  let registered;
  const ctx = {
    remote: {
      session: { modelCatalog: async () => ({ ok: true, value: { groups: [], failures: [] } }) },
      directoryPicker: { list: async () => ({ ok: true, value: { path: "/tmp" } }) },
      credentials: { set: async () => ({ ok: true }) },
    },
    workspaces: { list: { getSnapshot: () => ({ items: [] }), subscribe: () => () => {} } },
    locale: {
      bind: () => (key) => key,
      register: (ns, dict) => { registered = dict; },
    },
    configForms: {
      get: () => ({ getSnapshot: () => ({ value: {} }) }),
      whileServed: (ids, register) => register(new Set(ids)),
    },
    slots: {
      inject: () => () => {},
      register: (options, component) => ({ options, component }),
    },
    effect: (fn) => fn(),
    get(name) { return name === "workspaces" ? this.workspaces : undefined; },
  };
  exports.apply(ctx);
  assert.ok(registered, "apply must register the locale dictionaries");
  assert.deepEqual(Object.keys(registered.zh).sort(), Object.keys(registered.en).sort(), "zh and en keys must match exactly");
  for (const key of ["directoryDetailLabel", "directoryHelpsLabel", "directoryUnresolvedNote"]) {
    assert.ok(registered.zh[key], "zh dictionary has " + key);
    assert.ok(registered.en[key], "en dictionary has " + key);
  }
  assert.ok(registered.zh.directoryUnresolvedNote.includes("{n}"), "unresolved note carries the {n} placeholder");
  assert.ok(registered.en.directoryUnresolvedNote.includes("{n}"));
});

test("directory diagnostics render the reason and whitelist only official help links (Issue #42)", () => {
  const { exports } = loadClient();
  assert.equal(exports.isOfficialHelpUrl("https://open.feishu.cn/document/help"), true);
  assert.equal(exports.isOfficialHelpUrl("https://open.larksuite.com/document/help"), true);
  assert.equal(exports.isOfficialHelpUrl("javascript:alert(1)"), false);
  assert.equal(exports.isOfficialHelpUrl("https://evil.example.com/doc"), false);
  assert.equal(exports.isOfficialHelpUrl("http://open.feishu.cn/doc"), false);

  const nodes = exports.directoryDiagnosticNodes({
    code: 40004,
    reason: "通讯录数据权限范围（可见部门/人员范围）不足（原始错误：code 40004 no dept authority error）",
    detail: { logId: "log-9", helps: [
      { description: "配置通讯录数据权限", url: "https://open.feishu.cn/document/configure-app-data-permissions" },
      { url: "javascript:alert(1)" },
      { description: "不信任的说明", url: "https://evil.example.com/doc" },
    ] },
  }, (key) => key);
  const text = collectText(nodes).join(" ");
  assert.match(text, /directoryCodeLabel/, "code 标签可见");
  assert.match(text, /directoryLogIdLabel/, "log_id 标签可见");
  assert.match(text, /log-9/, "log_id 值可见");
  assert.match(text, /directoryDetailLabel/);
  assert.match(text, /40004/, "structured reason text is rendered");
  assert.match(text, /directoryHelpsLabel/);
  assert.match(text, /配置通讯录数据权限/);
  // 不信任的 URL 绝不渲染为链接（整个子树里都不得出现）
  assert.equal(collectLinks(nodes).length, 1, "only the whitelisted link is an anchor");
  assert.equal(collectLinks(nodes)[0].props.href, "https://open.feishu.cn/document/configure-app-data-permissions");
  assert.equal(collectLinks(nodes)[0].props.target, "_blank");
  assert.equal(collectLinks(nodes)[0].props.rel, "noreferrer");
  assert.doesNotMatch(text, /javascript:alert(1)/);
  assert.doesNotMatch(text, /evil.example.com/);
});

test("directory unavailable note keeps the generic hint plus the structured reason (Issue #42)", () => {
  const { exports } = loadClient();
  const node = exports.directoryUnavailableNode(
    { reason: "HTTP 403", detail: { helps: [{ url: "https://open.feishu.cn/document/faq" }] } },
    (key) => key,
  );
  const text = collectText(node).join(" ");
  assert.match(text, /directoryUnavailable/, "generic hint stays as the heading");
  assert.match(text, /directoryDetailLabel/);
  assert.match(text, /HTTP 403/);
  assert.match(text, /directoryHelpsLabel/);
  assert.equal(collectLinks(node).length, 1);

  // 无诊断信息时（网络失败等）只剩标题，不编造内容
  const bare = exports.directoryUnavailableNode({ reason: "", detail: null }, (key) => key);
  assert.match(collectText(bare).join(" "), /directoryUnavailable/);
  assert.doesNotMatch(collectText(bare).join(" "), /directoryDetailLabel/);
});

test("unresolved note renders the honest per-count message (Issue #42)", () => {
  const { exports } = loadClient();
  const node = exports.unresolvedNoteNode(3, (key) => key);
  const text = collectText(node).join(" ");
  assert.match(text, /directoryUnresolvedNote/);
  assert.equal(text.includes("{n}"), false, "the {n} placeholder must be substituted");
  // t=k=>k 时键名串里没有 {n}，用真实字典再验一次替换
  const withReal = exports.unresolvedNoteNode(3, (key) => (key === "directoryUnresolvedNote" ? "找到 {n} 条成员记录缺少 open_id" : key));
  assert.match(collectText(withReal).join(" "), /找到 3 条成员记录缺少 open_id/);
});
