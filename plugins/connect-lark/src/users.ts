// @oh-summy/connect-lark — 授权用户目录。
//
// 用途：配置页要能按姓名挑人（而不是让人手抄 open_id），并默认选上租户管理员。
// 数据来源：飞书通讯录 contact/v3/users/find_by_department（应用的通讯录可见范围内）。
// 没有通讯录权限时接口会失败——那时配置页降级为手填 open_id，功能不中断。
// Issue #42：失败时保留飞书的结构化诊断（code/msg/log_id/permission_violations/helps），
// 不再把错误压扁成一句泛泛提示；匹配到记录却缺 open_id 的条目计入 unresolvedCount，
// 如实上报而不是静默丢弃或伪装成「无权限」。

export interface DirectoryUser {
  /** 显示名 */
  name: string;
  /** open_id（授权时写进配置的 id） */
  openId: string;
  /** 是否租户管理员（默认授权对象） */
  isManager: boolean;
  /** 邮箱（可选，便于同名区分） */
  email?: string;
  /** 头像 URL（可选） */
  avatar?: string;
}

export interface DirectoryChat {
  /** 群名 */
  name: string;
  /** chat_id（授权时写进配置的 id） */
  chatId: string;
  /** 头像 URL（可选） */
  avatar?: string;
}

/** helps[] 里的一条官方帮助链接（URL 已过官方域名白名单）。 */
export interface DirectoryHelpLink {
  /** 链接说明（可能为空） */
  description?: string;
  /** 官方文档 URL */
  url: string;
}

/** 飞书错误的结构化诊断（在可读 reason 之外保留原始细节）。 */
export interface DirectoryErrorDetail {
  /** 飞书原始 msg */
  msg?: string;
  /** 飞书 log_id（提工单时用得上） */
  logId?: string;
  /** 缺失的权限 scope（来自 permission_violations，兼容字符串/对象两种形态） */
  permissionViolations?: string[];
  /** 官方帮助链接（仅保留官方域名的 URL） */
  helps?: DirectoryHelpLink[];
}

/** formatDirectoryReason 的产物：可读原因 + 可选的结构化诊断。 */
export interface DirectoryDiagnostic {
  /** 可读原因（分类提示或原文保留，不编造） */
  reason: string;
  /** 飞书错误码 */
  code?: number;
  /** 结构化诊断 */
  detail?: DirectoryErrorDetail;
}

/** 通讯录 + 群聊：配置页用同一个搜索框找人和群。 */
export interface Directory {
  ok: boolean;
  users: DirectoryUser[];
  chats: DirectoryChat[];
  /** 第一个租户管理员（没有则为 undefined） */
  manager?: DirectoryUser;
  /** 失败原因（权限不足、超时等） */
  reason?: string;
  /** 飞书错误码（失败时尽量保留，Issue #42） */
  code?: number;
  /** 结构化诊断（失败时尽量保留，Issue #42） */
  detail?: DirectoryErrorDetail;
  /** 匹配到记录但缺少 open_id 的成员数（查询成功但不可授权，Issue #42） */
  unresolvedCount?: number;
}

export interface DirectoryResult {
  ok: boolean;
  users: DirectoryUser[];
  /** 第一个租户管理员（没有则为 undefined） */
  manager?: DirectoryUser;
  /** 失败原因（权限不足、超时等） */
  reason?: string;
  /** 飞书错误码（失败时尽量保留，Issue #42） */
  code?: number;
  /** 结构化诊断（失败时尽量保留，Issue #42） */
  detail?: DirectoryErrorDetail;
  /** 匹配到记录但缺少 open_id 的成员数（查询成功但不可授权，Issue #42） */
  unresolvedCount?: number;
}

/** 官方文档域名白名单：只有这些前缀的 URL 才渲染为可点击链接（防 javascript: XSS）。 */
export const DIRECTORY_HELP_URL_PREFIXES = ["https://open.feishu.cn/", "https://open.larksuite.com/"];

/** 飞书该接口的 page_size 上限是 50，超过就 400。 */
const PAGE_SIZE = 50;
/** 最多翻几页：通讯录很大时不至于把整本拉下来。 */
const MAX_PAGES = 4;

/** 典型的通讯录权限错误码（不武断映射：只有出现它们或显式 violations 才走权限分类）。 */
const PERMISSION_DENIED_CODES = new Set([99991672, 99991679]);

interface FetchLike {
  (url: string, init?: { method?: string; headers?: Record<string, string> }): Promise<{
    ok: boolean;
    status: number;
    text(): Promise<string>;
  }>;
}

function firstString(source: unknown, keys: string[]): string {
  if (!source || typeof source !== "object") return "";
  const record = source as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value) return value;
  }
  return "";
}

/** permission_violations[] 项：兼容字符串或含 scope/action 字段的对象。 */
function normalizeViolations(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      const text = item.trim();
      if (text) out.push(text);
      continue;
    }
    if (item && typeof item === "object") {
      const scope = firstString(item, ["scope", "name", "permission"]);
      const action = firstString(item, ["action", "op", "type"]);
      const text = [scope, action].filter(Boolean).join(":");
      if (text) out.push(text);
    }
  }
  return out;
}

/** helps[] 项：兼容 {url|link, description|text} 对象与纯字符串 URL；只保留官方域名。 */
function normalizeHelps(raw: unknown): DirectoryHelpLink[] {
  if (!Array.isArray(raw)) return [];
  const out: DirectoryHelpLink[] = [];
  for (const item of raw) {
    let url = "";
    let description = "";
    if (typeof item === "string") {
      url = item;
    } else if (item && typeof item === "object") {
      url = firstString(item, ["url", "link"]);
      description = firstString(item, ["description", "text", "msg"]);
    }
    url = url.trim();
    if (!url) continue;
    if (!DIRECTORY_HELP_URL_PREFIXES.some((prefix) => url.startsWith(prefix))) continue;
    out.push({ url, ...(description ? { description } : {}) });
  }
  return out;
}

/** 40004 + no dept authority 的官方口径：不是缺某个 API scope，而是数据权限范围不够。 */
const DEPT_AUTHORITY_HINT =
  "通讯录数据权限范围（可见部门/人员范围）不足：目标部门不在应用的通讯录数据权限范围内；" +
  "若需覆盖全员请在飞书后台调整通讯录权限范围并发布版本/通过审核生效";

/** 显式权限错误的口径：列缺失 scope，且说明列表接口接受多种权限组合。 */
const SCOPE_HINT =
  "缺少通讯录 API 权限：列表接口支持多种通讯录只读权限组合（不一定是单一 scope），" +
  "请在飞书后台为应用开通以下缺失的权限并通过审核";

/**
 * 把飞书错误结构整理成可读 reason + 结构化 detail（Issue #42，SDK/raw 两路径共用）。
 *
 * 兼容三种输入：
 *   - 直接的飞书 body / SDK 返回：{ code, msg, error: { message, log_id, permission_violations, helps } }
 *   - Axios 风格抛错：err.response.data 才是飞书 body；
 *   - 普通Error（网络失败等）：保留 message。
 * 未知结构保留原文（msg / Error message / fallback），不编造原因、不武断归因。
 */
export function formatDirectoryReason(input: unknown, fallback = "directory request failed"): DirectoryDiagnostic {
  let payload: unknown = input;
  // 先解包 Axios 风格错误（err.response.data 才是飞书 body），再处理普通 Error——
  // 顺序反了会把 error.response 丢掉、只剩 "Request failed with status code ..."（Issue #42）。
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const nested = (payload as Record<string, unknown>).response;
    if (nested && typeof nested === "object" && (nested as Record<string, unknown>).data !== undefined) {
      payload = (nested as Record<string, unknown>).data;
    }
  }
  if (payload instanceof Error) payload = { message: payload.message };
  const record = payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : undefined;
  const code = typeof record?.code === "number" ? record.code : undefined;
  const errorObj = record?.error && typeof record.error === "object"
    ? record.error as Record<string, unknown>
    : undefined;
  const msg = firstString(record, ["msg", "message"]) || firstString(errorObj, ["message"]);
  const logId = firstString(errorObj, ["log_id", "logId"]) || firstString(record, ["log_id", "logId"]);
  const violations = normalizeViolations(errorObj?.permission_violations ?? record?.permission_violations);
  const helps = normalizeHelps(errorObj?.helps ?? record?.helps);
  const detail: DirectoryErrorDetail = {
    ...(msg ? { msg } : {}),
    ...(logId ? { logId } : {}),
    ...(violations.length > 0 ? { permissionViolations: violations } : {}),
    ...(helps.length > 0 ? { helps } : {}),
  };
  const original = [code !== undefined ? "code " + code : "", msg].filter(Boolean).join(" ");

  let reason: string;
  if (code === 40004 && /no dept authority/i.test([msg, firstString(errorObj, ["message"])].join(" "))) {
    // 官方口径：40004 + no dept authority = 数据权限范围不足，不是缺某个 API scope。
    reason = DEPT_AUTHORITY_HINT + (original ? "（原始错误：" + original + "）" : "");
  } else if (violations.length > 0 || (code !== undefined && PERMISSION_DENIED_CODES.has(code))) {
    reason = SCOPE_HINT + (violations.length > 0 ? "：" + violations.join("、") : "")
      + (original ? "（原始错误：" + original + "）" : "");
  } else if (msg) {
    reason = msg;
  } else if (record) {
    // 有结构但没有可读字段：不编造，退回 fallback。
    reason = fallback;
  } else {
    // 完全未知的结构（纯字符串等）：原文保留。
    reason = String(payload ?? "") || fallback;
  }
  return {
    reason,
    ...(code !== undefined ? { code } : {}),
    ...(Object.keys(detail).length > 0 ? { detail } : {}),
  };
}

/** 全部条目缺 open_id 时的如实说明（不是权限/网络失败，不该伪装成 unavailable）。 */
export function describeUnresolvedUsers(count: number): string {
  return "查询成功，但有 " + String(count) + " 个成员记录缺少 open_id"
    + "（可能缺用户 ID 字段权限、数据范围不含或已离职）——可在后台核对通讯录字段权限，或手填 open_id";
}

/** 把诊断里的可选字段平铺进返回对象（保持 reason 之外不破坏既有使用方）。 */
function diagnosticFields(result: { code?: number; detail?: DirectoryErrorDetail }): { code?: number; detail?: DirectoryErrorDetail } {
  const fields: { code?: number; detail?: DirectoryErrorDetail } = {};
  if (result.code !== undefined) fields.code = result.code;
  if (result.detail) fields.detail = result.detail;
  return fields;
}

/**
 * 拉取可授权用户列表。
 *
 * @param token - 飞书 tenant_access_token
 * @param fetchImpl - 注入的 fetch，便于测试
 * @param timeoutMs - 单次请求超时
 * @returns 用户列表与管理员；失败时 ok=false 且带原因（含结构化诊断）
 */
export async function listDirectoryUsers(
  token: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  timeoutMs = 8000,
): Promise<DirectoryResult> {
  const url = "https://open.feishu.cn/open-apis/contact/v3/users/find_by_department"
    + "?user_id_type=open_id&department_id=0&page_size=" + String(PAGE_SIZE);
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Authorization: "Bearer " + token },
    });
    const body = await response.text();
    let parsed: any;
    try { parsed = JSON.parse(body); } catch { parsed = undefined; }
    if (!response.ok || !parsed || parsed.code !== 0) {
      const diagnostic = formatDirectoryReason(
        parsed ?? { message: "HTTP " + String(response.status) },
        "HTTP " + String(response.status),
      );
      // 99992402 之类基本都是权限范围问题，客户端据此降级；诊断细节原样透传（Issue #42）。
      return { ok: false, users: [], reason: diagnostic.reason, ...diagnosticFields(diagnostic) };
    }
    const users: DirectoryUser[] = [];
    let unresolvedCount = 0;
    for (const item of parsed?.data?.items ?? []) {
      if (!item?.open_id) {
        // 匹配到了记录但缺 open_id：计入 unresolved，不静默丢弃（Issue #42）。
        unresolvedCount += 1;
        continue;
      }
      const avatar = item.avatar;
      const avatarUrl = typeof avatar === "object" && avatar !== null
        ? String((avatar as Record<string, unknown>).avatar_240 ?? (avatar as Record<string, unknown>).avatar_640 ?? "")
        : typeof avatar === "string" ? avatar : "";
      users.push({
        name: String(item.name ?? item.en_name ?? item.open_id),
        openId: String(item.open_id),
        isManager: item.is_tenant_manager === true,
        ...(item.email ? { email: String(item.email) } : {}),
        ...(avatarUrl ? { avatar: avatarUrl } : {}),
      });
    }
    const manager = users.find((user) => user.isManager);
    if (users.length === 0 && unresolvedCount > 0) {
      // 全部条目缺 open_id：查询本身成功了，不能伪装成「无权限/网络失败」。
      return {
        ok: true,
        users: [],
        unresolvedCount,
        reason: describeUnresolvedUsers(unresolvedCount),
        ...(manager ? { manager } : {}),
      };
    }
    return {
      ok: true,
      users,
      ...(unresolvedCount > 0 ? { unresolvedCount } : {}),
      ...(manager ? { manager } : {}),
    };
  } catch (error) {
    const diagnostic = formatDirectoryReason(error, "directory request failed");
    return { ok: false, users: [], reason: diagnostic.reason, ...diagnosticFields(diagnostic) };
  }
}


/**
 * 通过飞书 SDK 拉取可授权用户（SDK 自带 token 缓存，调用方无需持密钥）。
 *
 * @param client - 飞书 SDK 客户端（通常是 channel.rawClient）
 * @returns 用户列表与租户管理员；失败时 ok=false 且带原因（含结构化诊断）
 */
export async function fetchDirectoryUsers(client: DirectoryClient): Promise<DirectoryResult> {
  const users: DirectoryUser[] = [];
  let manager: DirectoryUser | undefined;
  let diagnostic: DirectoryDiagnostic = { reason: "directory unavailable" };
  let unresolvedCount = 0;
  try {
    let pageToken = "";
    for (let page = 0; page < MAX_PAGES; page++) {
      const response = await client.contact.v3.user.findByDepartment({
        params: {
          user_id_type: "open_id",
          department_id: "0",
          page_size: PAGE_SIZE,
          // Without the token every round re-reads page one, so people repeat
          // and anyone past the first page is never seen.
          ...(pageToken ? { page_token: pageToken } : {}),
        },
      });
      if (response?.code !== 0) {
        // Issue #42：保留 code/msg/error 里的结构化诊断，而不是只留 response.msg。
        diagnostic = formatDirectoryReason(response, diagnostic.reason);
        break;
      }
      const items = response?.data?.items ?? [];
      for (const item of items) {
        if (!item?.open_id) {
          // 匹配到了记录但缺 open_id：计入 unresolved，不静默丢弃（Issue #42）。
          unresolvedCount += 1;
          continue;
        }
        const user: DirectoryUser = {
          name: String(item.name ?? item.en_name ?? item.open_id),
          openId: String(item.open_id),
          isManager: item.is_tenant_manager === true,
          ...(item.email ? { email: String(item.email) } : {}),
        };
        users.push(user);
        if (user.isManager && !manager) manager = user;
      }
      if (!response?.data?.has_more) break;
      pageToken = String(response?.data?.page_token ?? "");
      if (!pageToken) break;
    }
    if (users.length === 0) {
      if (unresolvedCount > 0) {
        // 全部条目缺 open_id：查询本身成功了，不能伪装成「无权限/网络失败」。
        return {
          ok: true,
          users: [],
          unresolvedCount,
          reason: describeUnresolvedUsers(unresolvedCount),
          ...(manager ? { manager } : {}),
        };
      }
      // 可能是权限范围问题（99992402 等），也可能是真的没有可见用户；诊断细节原样透传。
      return { ok: false, users: [], reason: diagnostic.reason, ...diagnosticFields(diagnostic) };
    }
    return {
      ok: true,
      users,
      ...(unresolvedCount > 0 ? { unresolvedCount } : {}),
      ...(manager ? { manager } : {}),
    };
  } catch (error) {
    const failed = formatDirectoryReason(error, "directory request failed");
    return { ok: false, users: [], reason: failed.reason, ...diagnosticFields(failed) };
  }
}

/** 飞书 SDK 客户端里我们用到的最小形状（通讯录 + 群聊）。 */
export interface DirectoryClient {
  contact: {
    v3: {
      user: {
        findByDepartment(payload: {
          params: { user_id_type: string; department_id: string; page_size: number; page_token?: string };
        }): Promise<{
          code?: number;
          msg?: string;
          error?: unknown;
          data?: { items?: Array<Record<string, unknown>>; has_more?: boolean; page_token?: string };
        }>;
      };
    };
  };
  im?: {
    v1?: {
      chat?: {
        list(payload?: { params?: { page_size?: number; page_token?: string } }): Promise<{
          code?: number;
          msg?: string;
          data?: { items?: Array<Record<string, unknown>>; has_more?: boolean; page_token?: string };
        }>;
      };
    };
  };
}

/**
 * 列出机器人所在的群（im/v1/chats）。机器人没被拉进任何群时返回空数组，
 * 这不是错误：群目录只是给配置页多一个「按群名搜索」的入口。
 */
export async function fetchDirectoryChats(client: DirectoryClient): Promise<DirectoryChat[]> {
  const list = client.im?.v1?.chat?.list;
  if (typeof list !== "function") return [];
  try {
    const response = await list.call(client.im?.v1?.chat, { params: { page_size: 50 } });
    if (response?.code !== 0) return [];
    const chats: DirectoryChat[] = [];
    for (const item of response?.data?.items ?? []) {
      const chatId = item.chat_id;
      if (!chatId) continue;
      const avatar = item.avatar;
      const avatarUrl = typeof avatar === "object" && avatar !== null
        ? String((avatar as Record<string, unknown>).avatar_240 ?? (avatar as Record<string, unknown>).avatar_640 ?? "")
        : typeof avatar === "string" ? avatar : "";
      chats.push({
        name: String(item.name ?? chatId),
        chatId: String(chatId),
        ...(avatarUrl ? { avatar: avatarUrl } : {}),
      });
    }
    return chats;
  } catch {
    return [];
  }
}

/**
 * 一次拿到人和群：配置页用同一个搜索框找人、找群。
 *
 * @param client - 飞书 SDK 客户端（通常是 channel.rawClient）
 * @returns 通讯录 + 群聊目录；失败时 ok=false 且带原因（含结构化诊断）
 */
export async function fetchDirectory(client: DirectoryClient): Promise<Directory> {
  const users = await fetchDirectoryUsers(client);
  if (!users.ok) {
    return {
      ok: false,
      users: [],
      chats: [],
      reason: users.reason,
      ...diagnosticFields(users),
    };
  }
  const chats = await fetchDirectoryChats(client);
  return {
    ok: true,
    users: users.users,
    chats,
    ...(users.manager ? { manager: users.manager } : {}),
    ...(users.unresolvedCount !== undefined ? { unresolvedCount: users.unresolvedCount } : {}),
    ...(users.reason ? { reason: users.reason } : {}),
  };
}
