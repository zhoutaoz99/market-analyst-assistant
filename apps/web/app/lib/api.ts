export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export const UNAUTHORIZED_EVENT = "maa:unauthorized";
export const TENANT_REVOKED_EVENT = "maa:tenant-revoked";
const ACTIVE_TENANT_STORAGE_KEY = "wec-work:active-tenant-id";

let activeTenantIdMemory: string | null = null;

export function getActiveTenantId(): string | null {
  if (activeTenantIdMemory) return activeTenantIdMemory;
  if (typeof window === "undefined") return null;
  try {
    const stored = window.sessionStorage.getItem(ACTIVE_TENANT_STORAGE_KEY);
    if (stored) {
      activeTenantIdMemory = stored;
      return stored;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function setActiveTenantId(tenantId: string | null) {
  activeTenantIdMemory = tenantId;
  if (typeof window === "undefined") return;
  try {
    if (tenantId) {
      window.sessionStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, tenantId);
    } else {
      window.sessionStorage.removeItem(ACTIVE_TENANT_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

function buildTenantHeaders(): Record<string, string> {
  const tenantId = getActiveTenantId();
  return tenantId ? { "X-Tenant-Id": tenantId } : {};
}

function notifyTenantRevokedIfNeeded(body: Record<string, unknown> | null) {
  if (typeof window === "undefined") return;
  if (body?.code === "TENANT_ACCESS_REVOKED") {
    setActiveTenantId(null);
    window.dispatchEvent(new CustomEvent(TENANT_REVOKED_EVENT));
  }
}

function notifyUnauthorizedIfNeeded(path: string) {
  if (typeof window === "undefined") return;
  if (
    path.startsWith("/v1/auth/me") ||
    path.startsWith("/v1/auth/login") ||
    path.startsWith("/v1/auth/setup") ||
    path.startsWith("/v1/auth/status")
  ) {
    return;
  }
  window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT));
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const attempts = method === "GET" || method === "HEAD" ? 2 : 1;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(`/backend${path}`, {
        ...init,
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
          ...buildTenantHeaders(),
          ...(init?.headers ?? {}),
        },
        cache: "no-store",
      });
      const text = await response.text();

      if (!response.ok && response.status >= 500 && attempt + 1 < attempts) {
        await retryDelay();
        continue;
      }

      if (response.status === 401) {
        notifyUnauthorizedIfNeeded(path);
      }

      let body: Record<string, unknown> | null = null;
      if (text) {
        try {
          body = JSON.parse(text) as Record<string, unknown>;
        } catch {
          const plainMessage = text.trim().slice(0, 500);
          if (!response.ok) throw new ApiError(plainMessage || `请求失败 (${response.status})`, response.status);
          throw new ApiError("服务端返回了无法解析的响应", response.status);
        }
      }
      if (!response.ok) {
        if (response.status === 403) {
          notifyTenantRevokedIfNeeded(body);
        }
        const rawMessage = body?.message;
        const message = Array.isArray(rawMessage) ? rawMessage.join("；") : rawMessage;
        throw new ApiError(
          typeof message === "string" && message ? message : `请求失败 (${response.status})`,
          response.status,
          typeof body?.code === "string" ? body.code : undefined,
        );
      }
      return body as T;
    } catch (error) {
      if (attempt + 1 >= attempts || !(error instanceof TypeError)) throw error;
      await retryDelay();
    }
  }

  throw new Error("请求失败");
}

export async function streamApi<T>(
  path: string,
  init: RequestInit,
  onEvent: (event: T) => void,
) {
  const response = await fetch(`/backend${path}`, {
    ...init,
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      "X-Requested-With": "fetch",
      ...buildTenantHeaders(),
      ...(init.headers ?? {}),
    },
    cache: "no-store",
  });
  if (!response.ok) {
    if (response.status === 401) {
      notifyUnauthorizedIfNeeded(path);
    }
    const text = await response.text();
    let message = "";
    let body: Record<string, unknown> | null = null;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
      const rawMessage = body.message;
      message = Array.isArray(rawMessage) ? rawMessage.join("；") : typeof rawMessage === "string" ? rawMessage : "";
    } catch { /* fall back to the plain response body */ }
    if (response.status === 403) {
      notifyTenantRevokedIfNeeded(body);
    }
    throw new ApiError(
      message || text.trim().slice(0, 500) || `请求失败 (${response.status})`,
      response.status,
      typeof body?.code === "string" ? body.code : undefined,
    );
  }
  if (!response.body) throw new Error("浏览器不支持读取流式响应");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim()) onEvent(JSON.parse(line) as T);
    }
    if (done) break;
  }
  if (buffer.trim()) onEvent(JSON.parse(buffer) as T);
}

function retryDelay() {
  return new Promise<void>((resolve) => window.setTimeout(resolve, 300));
}

export function formatDate(value?: string | null, withTime = true) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  }).format(new Date(value));
}

export function relativeTime(value?: string | null) {
  if (!value) return "尚未同步";
  const delta = Date.now() - new Date(value).getTime();
  const minutes = Math.max(0, Math.floor(delta / 60000));
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时前`;
  return `${Math.floor(minutes / 1440)} 天前`;
}
