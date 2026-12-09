"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, relativeTime } from "../../lib/api";
import { copyTextToClipboard } from "../../lib/markdown";
import type {
  AdminCreateServiceTokenResult,
  AdminRevealServiceTokenResult,
  AdminServiceTokensListResponse,
  CreateServiceTokenResult,
  RevealServiceTokenResult,
  ServiceTokenItem,
  ServiceTokenScope,
  ServiceTokenUsageResult,
  TenantRole,
} from "../../lib/types";
import { useConfirm } from "../ui/ConfirmDialog";
import { AlertIcon, CopyIcon, EditIcon, HistoryIcon, KeyIcon, PlusIcon, SyncIcon, TrashIcon } from "../ui/Icons";
import { Modal } from "../ui/Modal";
import { useToast } from "../ui/ToastProvider";

export interface RevealedTokenState {
  id: string;
  name: string;
  token: string;
  token_prefix: string;
  expires_at: string | null;
  rotated_from_id?: string;
  fromReveal?: boolean;
  revealIntent?: "token" | "connector_json";
  targetContextLabel?: string;
}

export interface WorkspaceTokenTarget {
  mode: "self" | "admin";
  tenantId: string | null;
  userId?: string;
  workspaceName: string;
  workspaceType?: "personal" | "team";
  ownerLabel?: string;
  defaultTokenNameHint?: string;
  disabledReason?: string | null;
  uninitializedPersonalHint?: boolean;
}

export const CONNECTOR_PLACEHOLDER_TOKEN = "mcp_请替换为刚创建的服务令牌";
export const CONNECTOR_PLACEHOLDER_VALUE = "__placeholder__";

export const TENANT_ROLE_LABELS: Record<TenantRole, string> = {
  owner: "所有者",
  admin: "管理员",
  editor: "编辑",
  viewer: "只读",
};

export function formatTokenExpiryDate(value: string | null): string {
  if (!value) return "不限时";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function resolveMcpEndpointHint(siteOrigin: string): string {
  if (!siteOrigin || siteOrigin.includes("localhost:3030") || siteOrigin.includes("127.0.0.1:3030")) {
    return "http://127.0.0.1:3031/v1/mcp";
  }
  return `${siteOrigin.replace(/\/$/, "")}/backend/v1/mcp`;
}

export function buildOctopConnectorJson(endpoint: string, bearerToken: string) {
  return JSON.stringify(
    {
      "market-analyst": {
        transport: "streamable_http",
        url: endpoint,
        headers: {
          Authorization: `Bearer ${bearerToken}`,
        },
        display_name: "市场情报数据源",
        enabled: true,
      },
    },
    null,
    2,
  );
}

export const SCOPE_META: Array<{
  code: ServiceTokenScope;
  label: string;
  desc: string;
}> = [
  { code: "sources:read", label: "读取来源与查重", desc: "list_sources、get_source、check_known_urls" },
  { code: "sources:profile", label: "写回站点画像", desc: "update_source_profile（首次探查/改版写回）" },
  { code: "sync:claim", label: "同步状态与错误回报", desc: "start_source_sync、complete_source_sync、report_source_error" },
  { code: "documents:write", label: "文章批量入库", desc: "ingest_articles（写入本空间私有文档库）" },
  { code: "documents:read", label: "检索与读正文", desc: "search_documents、get_document（可选只读）" },
  { code: "documents:delete", label: "删除文章（高危）", desc: "delete_document、delete_documents（按 ID 单条/批量删除本空间私有文档；务必在数字员工侧设为需人工审批）" },
];

export const SCOPE_PRESETS: Array<{ label: string; scopes: ServiceTokenScope[] }> = [
  {
    label: "数字员工采集（推荐）",
    scopes: ["sources:read", "sources:profile", "sync:claim", "documents:write"],
  },
  {
    label: "只读巡检",
    scopes: ["sources:read", "documents:read"],
  },
  {
    label: "人工补录",
    scopes: ["documents:write"],
  },
];

export const DEFAULT_EXPIRY_DAYS = 0;

export const EXPIRY_OPTIONS = [
  { value: 0, label: "不限时（默认）" },
  { value: 30, label: "30 天" },
  { value: 90, label: "90 天" },
  { value: 180, label: "180 天" },
  { value: 365, label: "365 天" },
];

export const SCOPE_LABEL_MAP = new Map<ServiceTokenScope, string>(
  SCOPE_META.map((item) => [item.code, item.label]),
);

export const AUTO_APPROVE_TOOLS =
  "list_sources, get_source, update_source_profile, check_known_urls, ingest_articles, start_source_sync, complete_source_sync, report_source_error";

export async function copyRevealedTokenSecret<T extends RevealServiceTokenResult>({
  revealPath,
  buildText,
  onFallbackReveal,
  successMessage,
  fallbackMessage,
  toast,
}: {
  revealPath: string;
  buildText: (revealed: T) => string;
  onFallbackReveal: (revealed: T) => void;
  successMessage: string;
  fallbackMessage: string;
  toast: (message: string, tone?: "ok" | "warn" | "error") => void;
}) {
  let revealed: T | null = null;
  let apiError: unknown = null;
  const revealPromise = api<T>(revealPath, { method: "POST" }).then(
    (res) => {
      revealed = res;
      return res;
    },
    (err) => {
      apiError = err;
      throw err;
    },
  );
  void revealPromise.catch(() => {});

  let copied = false;
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      const textBlobPromise = revealPromise.then(
        (res) => new Blob([buildText(res)], { type: "text/plain" }),
      );
      void textBlobPromise.catch(() => {});
      const clipboardItem = new ClipboardItem({ "text/plain": textBlobPromise });
      await navigator.clipboard.write([clipboardItem]);
      copied = true;
    } catch {
      // Fall back below after awaiting revealPromise
    }
  }

  const resolved = revealed ?? (await revealPromise);
  if (apiError) throw apiError;

  if (!copied) {
    try {
      await copyTextToClipboard(buildText(resolved));
      copied = true;
    } catch {
      onFallbackReveal(resolved);
      toast(fallbackMessage, "warn");
      return;
    }
  }

  toast(successMessage);
}

export function ServiceTokenRevealModal({
  revealedToken,
  mcpEndpointHint,
  onCopy,
  onClose,
}: {
  revealedToken: RevealedTokenState;
  mcpEndpointHint: string;
  onCopy: (text: string, label: string) => void;
  onClose: () => void;
}) {
  return (
    <Modal
      title={
        revealedToken.rotated_from_id
          ? "新服务令牌已生成（旧令牌已移除）"
          : revealedToken.fromReveal && revealedToken.revealIntent === "connector_json"
            ? `Octop 连接 JSON · ${revealedToken.name}`
            : revealedToken.fromReveal
              ? `服务令牌明文 · ${revealedToken.name}`
              : "服务令牌已创建"
      }
      onClose={onClose}
      footer={(
        <>
          <button
            type="button"
            className={revealedToken.revealIntent === "connector_json" ? "btn btn-primary" : "btn btn-secondary"}
            onClick={() =>
              onCopy(
                buildOctopConnectorJson(mcpEndpointHint, revealedToken.token),
                "含令牌的 Octop MCP 连接 JSON",
              )
            }
          >
            <CopyIcon width={14} height={14} />
            <span>复制 Octop 连接 JSON</span>
          </button>
          <button
            type="button"
            className={revealedToken.revealIntent === "connector_json" ? "btn btn-secondary" : "btn btn-primary"}
            onClick={onClose}
          >
            完成
          </button>
        </>
      )}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {revealedToken.targetContextLabel && (
          <div className="token-target-banner">
            <strong>归属目标：</strong>
            <span>{revealedToken.targetContextLabel}</span>
          </div>
        )}

        <div className="inline-alert info" style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
          <AlertIcon width={16} height={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <span>
            请妥善保管该令牌，勿提交至代码仓库或公开渠道；后续也可在令牌列表中点击「复制」随时重新获取当前有效令牌。
          </span>
        </div>

        {revealedToken.revealIntent === "connector_json" && (
          <div>
            <label className="field-label">Octop 连接 JSON（含完整服务令牌）</label>
            <pre className="token-code-block">
              {buildOctopConnectorJson(mcpEndpointHint, revealedToken.token)}
            </pre>
          </div>
        )}

        <div>
          <label className="field-label">令牌明文（{revealedToken.name}）</label>
          <div className="token-secret-box">
            <code>{revealedToken.token}</code>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onCopy(revealedToken.token, "服务令牌明文")}
            >
              <CopyIcon width={14} height={14} />
              <span>复制令牌</span>
            </button>
          </div>
          <small className="field-hint">
            前缀：<code>{revealedToken.token_prefix}</code> ·{" "}
            {revealedToken.expires_at
              ? `有效期至 ${formatTokenExpiryDate(revealedToken.expires_at)}`
              : "有效期：不限时"}
          </small>
        </div>
      </div>
    </Modal>
  );
}

export function ServiceTokenUsageModal({
  targetName,
  targetSubLabel,
  loading,
  data,
  onClose,
}: {
  targetName: string;
  targetSubLabel?: string;
  loading: boolean;
  data: ServiceTokenUsageResult | null;
  onClose: () => void;
}) {
  return (
    <Modal
      title={`调用统计 · ${targetName}`}
      wide
      onClose={onClose}
      footer={(
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          关闭
        </button>
      )}
    >
      {targetSubLabel && (
        <div className="token-target-banner" style={{ marginBottom: 4 }}>
          <strong>所属空间：</strong>
          <span>{targetSubLabel}</span>
        </div>
      )}
      {loading ? (
        <div className="skeleton-box" style={{ height: 120 }} />
      ) : data ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, fontSize: 13.5, color: "var(--ink-2)" }}>
            <span>
              统计周期：最近 <strong className="num">{data.window_days}</strong> 天
            </span>
            <span>
              累计调用：<strong className="num" style={{ color: "var(--ink)" }}>{data.total_calls}</strong> 次
            </span>
          </div>
          {data.by_tool_status.length > 0 ? (
            <div className="data-table-wrap">
              <table className="modern-table">
                <thead>
                  <tr>
                    <th>工具</th>
                    <th>状态</th>
                    <th>次数</th>
                    <th>平均耗时</th>
                    <th>最近调用</th>
                  </tr>
                </thead>
                <tbody>
                  {data.by_tool_status.map((row) => (
                    <tr key={`${row.tool_name}:${row.status}`}>
                      <td><code>{row.tool_name}</code></td>
                      <td>
                        <span className={`badge badge-${row.status === "success" ? "emerald" : row.status === "rate_limited" ? "amber" : "crimson"}`}>
                          {row.status}
                        </span>
                      </td>
                      <td className="num">{row.call_count}</td>
                      <td className="num">{row.avg_duration_ms} ms</td>
                      <td style={{ whiteSpace: "nowrap", color: "var(--ink-3)" }}>
                        {row.last_called_at ? relativeTime(row.last_called_at) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div style={{ padding: "24px 0", textAlign: "center", color: "var(--ink-3)", fontSize: 13.5 }}>
              最近 30 天暂无 MCP 调用记录。
            </div>
          )}
        </div>
      ) : (
        <div style={{ padding: "24px 0", textAlign: "center", color: "var(--ink-3)", fontSize: 13.5 }}>
          暂无统计数据
        </div>
      )}
    </Modal>
  );
}

export function ServiceTokenWorkspacePanel({
  target,
  siteOrigin,
  embedded = false,
  onCopy,
  onActiveCountChange,
  onTokensMutated,
}: {
  target: WorkspaceTokenTarget;
  siteOrigin: string;
  embedded?: boolean;
  onCopy: (text: string, label: string) => void;
  onActiveCountChange?: (activeCount: number) => void;
  onTokensMutated?: (info?: { createdTenantId?: string; personalTenantCreated?: boolean }) => void;
}) {
  const { toast } = useToast();
  const { confirm } = useConfirm();

  const [tokens, setTokens] = useState<ServiceTokenItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const loadSeqRef = useRef(0);

  // Create modal
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<ServiceTokenScope[]>([...SCOPE_PRESETS[0].scopes]);
  const [expiresInDays, setExpiresInDays] = useState(DEFAULT_EXPIRY_DAYS);

  // Edit scopes modal
  const [editScopesTarget, setEditScopesTarget] = useState<ServiceTokenItem | null>(null);
  const [editScopes, setEditScopes] = useState<ServiceTokenScope[]>([]);

  // Secret reveal modal
  const [revealedToken, setRevealedToken] = useState<RevealedTokenState | null>(null);

  // Connector JSON target token
  const [selectedConnectorTokenId, setSelectedConnectorTokenId] = useState<string>("");

  // Usage modal
  const [usageTarget, setUsageTarget] = useState<ServiceTokenItem | null>(null);
  const [usageData, setUsageData] = useState<ServiceTokenUsageResult | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);

  const targetContextLabel = useMemo(() => {
    if (target.mode !== "admin") return undefined;
    const typeTag = target.workspaceType === "team" ? "团队空间" : "个人空间";
    return target.ownerLabel
      ? `${typeTag} · ${target.workspaceName}（${target.ownerLabel}）`
      : `${typeTag} · ${target.workspaceName}`;
  }, [target.mode, target.ownerLabel, target.workspaceName, target.workspaceType]);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    try {
      if (target.mode === "self") {
        const res = await api<{ items: ServiceTokenItem[] }>("/v1/service-tokens");
        if (seq !== loadSeqRef.current) return;
        const items = res.items ?? [];
        setTokens(items);
        onActiveCountChange?.(items.filter((item) => item.status === "active").length);
      } else {
        const params = new URLSearchParams();
        if (target.tenantId) {
          params.set("tenantId", target.tenantId);
          if (target.userId) params.set("userId", target.userId);
        } else if (target.userId) {
          params.set("userId", target.userId);
        } else {
          setTokens([]);
          setLoading(false);
          return;
        }
        const res = await api<AdminServiceTokensListResponse>(
          `/v1/admin/service-tokens?${params.toString()}`,
        );
        if (seq !== loadSeqRef.current) return;
        const items = res.items ?? [];
        setTokens(items);
        onActiveCountChange?.(items.filter((item) => item.status === "active").length);
      }
    } catch (error) {
      if (seq !== loadSeqRef.current) return;
      toast((error as Error).message, "error");
      setTokens([]);
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [onActiveCountChange, target.mode, target.tenantId, target.userId, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const activeCount = useMemo(
    () => tokens.filter((item) => item.status === "active").length,
    [tokens],
  );

  const copyableTokens = useMemo(
    () => tokens.filter((item) => item.status === "active" && item.can_copy !== false),
    [tokens],
  );

  const effectiveConnectorTokenId = useMemo(() => {
    if (selectedConnectorTokenId === CONNECTOR_PLACEHOLDER_VALUE) {
      return CONNECTOR_PLACEHOLDER_VALUE;
    }
    if (
      selectedConnectorTokenId &&
      copyableTokens.some((item) => item.id === selectedConnectorTokenId)
    ) {
      return selectedConnectorTokenId;
    }
    return copyableTokens[0]?.id ?? CONNECTOR_PLACEHOLDER_VALUE;
  }, [copyableTokens, selectedConnectorTokenId]);

  const selectedConnectorToken = useMemo(
    () =>
      effectiveConnectorTokenId === CONNECTOR_PLACEHOLDER_VALUE
        ? null
        : (copyableTokens.find((item) => item.id === effectiveConnectorTokenId) ?? null),
    [copyableTokens, effectiveConnectorTokenId],
  );

  const mcpEndpointHint = useMemo(() => resolveMcpEndpointHint(siteOrigin), [siteOrigin]);

  const octopConnectorTemplateJson = useMemo(
    () => buildOctopConnectorJson(mcpEndpointHint, CONNECTOR_PLACEHOLDER_TOKEN),
    [mcpEndpointHint],
  );

  const octopConnectorPreviewJson = useMemo(() => {
    const bearerToken = selectedConnectorToken
      ? `${selectedConnectorToken.token_prefix}…（复制时自动填入完整令牌）`
      : CONNECTOR_PLACEHOLDER_TOKEN;
    return buildOctopConnectorJson(mcpEndpointHint, bearerToken);
  }, [mcpEndpointHint, selectedConnectorToken]);

  function toggleScope(code: ServiceTokenScope) {
    setScopes((curr) =>
      curr.includes(code) ? curr.filter((item) => item !== code) : [...curr, code],
    );
  }

  function toggleEditScope(code: ServiceTokenScope) {
    setEditScopes((curr) =>
      curr.includes(code) ? curr.filter((item) => item !== code) : [...curr, code],
    );
  }

  function openEditScopesModal(item: ServiceTokenItem) {
    setEditScopesTarget(item);
    setEditScopes([...item.scopes]);
  }

  async function handleUpdateScopes(event: FormEvent) {
    event.preventDefault();
    if (!editScopesTarget) return;
    if (editScopes.length === 0) {
      toast("请至少勾选一个 scope 权限", "error");
      return;
    }
    const tokenId = editScopesTarget.id;
    const tokenName = editScopesTarget.name;
    setBusy(`scopes:${tokenId}`);
    try {
      const path =
        target.mode === "admin"
          ? `/v1/admin/service-tokens/${tokenId}/scopes`
          : `/v1/service-tokens/${tokenId}/scopes`;
      await api<ServiceTokenItem>(path, {
        method: "PATCH",
        body: JSON.stringify({ scopes: editScopes }),
      });
      setEditScopesTarget(null);
      toast(`已更新「${tokenName}」的权限范围，立即生效`, "ok");
      await load();
      onTokensMutated?.();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  function openCreateModal() {
    setName(target.defaultTokenNameHint ?? "");
    setScopes([...SCOPE_PRESETS[0].scopes]);
    setExpiresInDays(DEFAULT_EXPIRY_DAYS);
    setCreateOpen(true);
  }

  async function handleCreate(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      toast("请输入服务令牌名称", "error");
      return;
    }
    if (scopes.length === 0) {
      toast("请至少勾选一个 scope 权限", "error");
      return;
    }
    setBusy("create");
    try {
      if (target.mode === "self") {
        const created = await api<CreateServiceTokenResult>("/v1/service-tokens", {
          method: "POST",
          body: JSON.stringify({
            name: trimmed,
            scopes,
            expiresInDays: expiresInDays === 0 ? null : expiresInDays,
          }),
        });
        setCreateOpen(false);
        setName("");
        setScopes([...SCOPE_PRESETS[0].scopes]);
        setExpiresInDays(DEFAULT_EXPIRY_DAYS);
        setRevealedToken(created);
        setSelectedConnectorTokenId(created.id);
        toast("服务令牌已创建，可直接复制使用");
        await load();
        onTokensMutated?.();
      } else {
        const created = await api<AdminCreateServiceTokenResult>("/v1/admin/service-tokens", {
          method: "POST",
          body: JSON.stringify({
            ...(target.tenantId ? { tenantId: target.tenantId } : { userId: target.userId }),
            name: trimmed,
            scopes,
            expiresInDays: expiresInDays === 0 ? null : expiresInDays,
          }),
        });
        setCreateOpen(false);
        setName("");
        setScopes([...SCOPE_PRESETS[0].scopes]);
        setExpiresInDays(DEFAULT_EXPIRY_DAYS);
        setRevealedToken({
          ...created,
          targetContextLabel: `${created.tenant_type === "team" ? "团队空间" : "个人空间"} · ${created.tenant_name}${
            created.owner_display_name
              ? `（${created.owner_display_name}${created.owner_employee_no ? ` · ${created.owner_employee_no}` : ""}）`
              : ""
          }`,
        });
        setSelectedConnectorTokenId(created.id);
        toast(
          created.personal_tenant_created
            ? `已自动初始化「${created.tenant_name}」并创建服务令牌`
            : `已为「${created.tenant_name}」创建服务令牌`,
        );
        onTokensMutated?.({
          createdTenantId: created.tenant_id,
          personalTenantCreated: created.personal_tenant_created,
        });
        await load();
      }
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function handleRotate(item: ServiceTokenItem) {
    const expiryHint = item.expires_at ? "沿用原有效期时长" : "不限时";
    const ok = await confirm({
      title: `轮换服务令牌「${item.name}」`,
      description: `将生成一把具备相同权限（${expiryHint}）的新令牌，并立即移除旧令牌 ${item.token_prefix}…。请确认可立即同步更新 Octop 连接配置。`,
      confirmLabel: "确认轮换",
    });
    if (!ok) return;

    setBusy(`rotate:${item.id}`);
    try {
      const path =
        target.mode === "admin"
          ? `/v1/admin/service-tokens/${item.id}/rotate`
          : `/v1/service-tokens/${item.id}/rotate`;
      const rotated = await api<CreateServiceTokenResult | AdminCreateServiceTokenResult>(path, {
        method: "POST",
      });
      setRevealedToken({
        ...rotated,
        targetContextLabel,
      });
      setSelectedConnectorTokenId(rotated.id);
      toast("令牌已轮换，旧令牌已移除，请同步更新 Octop 连接配置");
      await load();
      onTokensMutated?.();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function handleDelete(item: ServiceTokenItem) {
    const ok = await confirm({
      title: `删除服务令牌「${item.name}」`,
      description: `删除后令牌 ${item.token_prefix}… 将立即失效并从列表中永久移除，使用该令牌的数字员工将停止认证。`,
      danger: true,
      confirmLabel: "确认删除",
    });
    if (!ok) return;

    setBusy(`delete:${item.id}`);
    try {
      const path =
        target.mode === "admin"
          ? `/v1/admin/service-tokens/${item.id}`
          : `/v1/service-tokens/${item.id}`;
      await api(path, { method: "DELETE" });
      toast(`已删除令牌「${item.name}」`, "warn");
      await load();
      onTokensMutated?.();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function handleCopyExisting(item: ServiceTokenItem) {
    setBusy(`copy:${item.id}`);
    try {
      const revealPath =
        target.mode === "admin"
          ? `/v1/admin/service-tokens/${item.id}/reveal`
          : `/v1/service-tokens/${item.id}/reveal`;
      await copyRevealedTokenSecret<RevealServiceTokenResult | AdminRevealServiceTokenResult>({
        revealPath,
        buildText: (revealed) => revealed.token,
        onFallbackReveal: (revealed) =>
          setRevealedToken({
            ...revealed,
            fromReveal: true,
            revealIntent: "token",
            targetContextLabel,
          }),
        successMessage: `已复制服务令牌「${item.name}」`,
        fallbackMessage: "浏览器拦截了自动复制，请在弹窗中点击「复制令牌」",
        toast,
      });
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function handleCopyConnectorJson() {
    if (selectedConnectorToken) {
      setBusy("copy-connector-json");
      try {
        const revealPath =
          target.mode === "admin"
            ? `/v1/admin/service-tokens/${selectedConnectorToken.id}/reveal`
            : `/v1/service-tokens/${selectedConnectorToken.id}/reveal`;
        await copyRevealedTokenSecret<RevealServiceTokenResult | AdminRevealServiceTokenResult>({
          revealPath,
          buildText: (revealed) => buildOctopConnectorJson(mcpEndpointHint, revealed.token),
          onFallbackReveal: (revealed) =>
            setRevealedToken({
              ...revealed,
              fromReveal: true,
              revealIntent: "connector_json",
              targetContextLabel,
            }),
          successMessage: `已复制含服务令牌「${selectedConnectorToken.name}」的连接 JSON`,
          fallbackMessage: "浏览器拦截了自动复制，请在弹窗中点击「复制 Octop 连接 JSON」",
          toast,
        });
      } catch (error) {
        toast((error as Error).message, "error");
      } finally {
        setBusy("");
      }
      return;
    }

    try {
      await copyTextToClipboard(octopConnectorTemplateJson);
      if (copyableTokens.length > 0) {
        toast("已复制连接 JSON 模板（不含令牌）");
      } else if (activeCount > 0) {
        toast("已复制连接 JSON 模板（现有旧版令牌无加密副本，轮换后即可一并复制）", "warn");
      } else {
        toast("已复制连接 JSON 模板（请先创建服务令牌后再一并复制）");
      }
    } catch {
      toast("浏览器拒绝访问剪贴板，请手动复制", "error");
    }
  }

  async function openUsage(item: ServiceTokenItem) {
    setUsageTarget(item);
    setUsageData(null);
    setUsageLoading(true);
    try {
      const path =
        target.mode === "admin"
          ? `/v1/admin/service-tokens/${item.id}/usage`
          : `/v1/service-tokens/${item.id}/usage`;
      const stats = await api<ServiceTokenUsageResult>(path);
      setUsageData(stats);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setUsageLoading(false);
    }
  }

  const createDisabled = Boolean(busy) || activeCount >= 20 || Boolean(target.disabledReason);

  return (
    <>
      <div className={embedded ? "token-embedded-section" : "settings-section"}>
        <div className="token-workspace-bar">
          <div className="token-workspace-bar-title">
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <h4 style={{ margin: 0, fontSize: 14.5, color: "var(--ink)" }}>
                {target.workspaceName}
              </h4>
              {target.workspaceType && (
                <span className={`badge ${target.workspaceType === "team" ? "badge-indigo" : "badge-neutral"}`}>
                  {target.workspaceType === "team" ? "团队空间" : "个人空间"}
                </span>
              )}
              <span className="badge badge-neutral num">{activeCount} / 20 有效</span>
            </div>
            <p style={{ margin: "3px 0 0", fontSize: 12.5, color: "var(--ink-3)" }}>
              {target.mode === "admin"
                ? "平台管理员代配模式：签发的令牌仅绑定该工作空间的数据与来源，每次创建/复制/轮换/删除均写入审计日志。"
                : "鉴权使用 SHA-256 哈希，有效令牌同时以 AES-256-GCM 加密保存以便创建后随时复制（每次复制均写入审计日志）。"}
            </p>
          </div>
          <div className="token-workspace-bar-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={createDisabled}
              title={target.disabledReason ?? undefined}
              onClick={openCreateModal}
            >
              <PlusIcon width={14} height={14} />
              <span>{target.mode === "admin" ? "为其创建服务令牌" : "创建服务令牌"}</span>
            </button>
          </div>
        </div>

        {target.disabledReason && (
          <div className="inline-alert warn" style={{ marginBottom: 12, display: "flex", alignItems: "flex-start", gap: 8 }}>
            <AlertIcon width={15} height={15} style={{ flexShrink: 0, marginTop: 2 }} />
            <span>{target.disabledReason}（仍可查看调用统计或删除已有令牌）</span>
          </div>
        )}

        {target.uninitializedPersonalHint && !target.disabledReason && (
          <div className="inline-alert info" style={{ marginBottom: 12, display: "flex", alignItems: "flex-start", gap: 8 }}>
            <AlertIcon width={15} height={15} style={{ flexShrink: 0, marginTop: 2 }} />
            <span>
              该用户尚未首次登录，个人工作空间尚未初始化；点击「为其创建服务令牌」时，系统将自动为其初始化个人工作空间并签发令牌，用户首次登录后即可直接使用。
            </span>
          </div>
        )}

        <div className="data-table-wrap">
          {loading ? (
            <div style={{ padding: "8px 0" }}>
              <div className="skeleton-box" style={{ height: 120 }} />
            </div>
          ) : tokens.length > 0 ? (
            <table className="modern-table">
              <thead>
                <tr>
                  <th>名称与前缀</th>
                  <th>权限范围（Scopes）</th>
                  <th>最近使用</th>
                  <th>过期时间</th>
                  <th>状态</th>
                  <th style={{ textAlign: "right" }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {tokens.map((item) => {
                  const statusTone =
                    item.status === "active"
                      ? "emerald"
                      : item.status === "expired"
                        ? "amber"
                        : "neutral";
                  const statusLabel =
                    item.status === "active"
                      ? "有效"
                      : item.status === "expired"
                        ? "已过期"
                        : "已吊销";
                  return (
                    <tr key={item.id}>
                      <td>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <KeyIcon width={15} height={15} style={{ color: "var(--primary)", flexShrink: 0 }} />
                          <div style={{ minWidth: 0 }}>
                            <strong style={{ color: "var(--ink)", display: "block" }}>{item.name}</strong>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                              <code className="token-prefix-code">{item.token_prefix}…</code>
                              {item.created_by_display_name && (
                                <small style={{ fontSize: 11.5, color: "var(--ink-3)" }}>
                                  · {item.created_by_is_admin ? "管理员" : "创建人"} {item.created_by_display_name}
                                </small>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <div className="token-scope-tags">
                          {item.scopes.map((scope) => (
                            <span
                              key={scope}
                              className="badge badge-neutral"
                              title={SCOPE_LABEL_MAP.get(scope) ?? scope}
                              style={{ fontSize: 11.5, padding: "1px 7px" }}
                            >
                              {scope}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td style={{ color: "var(--ink-2)", whiteSpace: "nowrap" }}>
                        {item.last_used_at ? relativeTime(item.last_used_at) : "尚未使用"}
                      </td>
                      <td className="num" style={{ color: "var(--ink-2)", whiteSpace: "nowrap" }}>
                        {formatTokenExpiryDate(item.expires_at)}
                      </td>
                      <td>
                        <span className={`badge badge-${statusTone}`}>
                          {statusTone !== "neutral" && <i className="badge-dot" />}
                          {statusLabel}
                        </span>
                      </td>
                      <td>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 4, whiteSpace: "nowrap" }}>
                          {item.status === "active" && (
                            <button
                              type="button"
                              className="btn btn-soft btn-sm"
                              disabled={Boolean(busy) || item.can_copy === false}
                              title={
                                item.can_copy === false
                                  ? "该令牌创建于旧版本且未保存加密副本，请使用「轮换」生成可复制的新令牌"
                                  : "复制完整服务令牌（将写入审计日志）"
                              }
                              onClick={() => void handleCopyExisting(item)}
                            >
                              <CopyIcon width={13} height={13} />
                              <span>{busy === `copy:${item.id}` ? "复制中…" : "复制"}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={Boolean(busy)}
                            onClick={() => void openUsage(item)}
                          >
                            <HistoryIcon width={13} height={13} />
                            <span>统计</span>
                          </button>
                          {item.status === "active" && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              disabled={Boolean(busy) || Boolean(target.disabledReason)}
                              title={target.disabledReason ?? "修改此令牌的权限范围（无需更换令牌，保存后立即生效）"}
                              onClick={() => openEditScopesModal(item)}
                            >
                              <EditIcon width={13} height={13} />
                              <span>权限</span>
                            </button>
                          )}
                          {item.status === "active" && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              disabled={Boolean(busy) || Boolean(target.disabledReason)}
                              title={target.disabledReason ?? undefined}
                              onClick={() => void handleRotate(item)}
                            >
                              <SyncIcon width={13} height={13} className={busy === `rotate:${item.id}` ? "spin" : ""} />
                              <span>轮换</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className="icon-btn danger"
                            disabled={Boolean(busy)}
                            title="删除令牌"
                            aria-label={`删除 ${item.name}`}
                            onClick={() => void handleDelete(item)}
                          >
                            <TrashIcon />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <div style={{ padding: "28px 16px", textAlign: "center", color: "var(--ink-3)" }}>
              <strong style={{ display: "block", fontSize: 14.5, color: "var(--ink)", marginBottom: 6 }}>
                {target.mode === "admin"
                  ? `「${target.workspaceName}」尚未配置 MCP 服务令牌`
                  : "当前工作空间尚未创建 MCP 服务令牌"}
              </strong>
              <span>
                {target.disabledReason
                  ? target.disabledReason
                  : "点击右上角「创建服务令牌」，将生成的明文或连接 JSON 配置到 Octop 数字员工的自定义 MCP 连接中即可接入网站数据源。"}
              </span>
            </div>
          )}
        </div>
      </div>

      <div className={embedded ? "token-embedded-section" : "settings-section"}>
        <div className="settings-section-head token-connector-head">
          <div className="token-connector-intro">
            <h4>
              Octop 数字员工接入参考
              {target.mode === "admin" && (
                <span className="badge badge-neutral" style={{ marginLeft: 8, fontWeight: 500 }}>
                  {target.workspaceName}
                </span>
              )}
            </h4>
            <p>
              在 Octop / wec-work「连接器 → 自定义 MCP → JSON 模式」直接粘贴下方配置（若直接调用 <code>PUT /api/connectors/custom-mcp</code> 接口，请再外包一层 <code>{"{\"servers\": ...}"}</code>），并将 8 个核心采集 MCP 工具设为自动允许。
            </p>
          </div>
          <div className="token-connector-actions">
            {copyableTokens.length > 0 && (
              <select
                className="inline-select token-connector-select"
                aria-label="选择要嵌入连接 JSON 的服务令牌"
                title={
                  selectedConnectorToken
                    ? `复制连接 JSON 时将自动填入「${selectedConnectorToken.name}」的完整服务令牌`
                    : "当前仅复制含占位符的连接 JSON 模板"
                }
                value={effectiveConnectorTokenId}
                disabled={Boolean(busy)}
                onChange={(event) => setSelectedConnectorTokenId(event.target.value)}
              >
                {copyableTokens.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}（{item.token_prefix}…）
                  </option>
                ))}
                <option value={CONNECTOR_PLACEHOLDER_VALUE}>仅占位符（不含令牌）</option>
              </select>
            )}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={Boolean(busy)}
              title={
                selectedConnectorToken
                  ? `复制包含服务令牌「${selectedConnectorToken.name}」的完整连接 JSON（将写入审计日志）`
                  : "复制含占位符的连接 JSON 模板"
              }
              onClick={() => void handleCopyConnectorJson()}
            >
              <CopyIcon width={14} height={14} />
              <span>{busy === "copy-connector-json" ? "复制中…" : "复制连接 JSON"}</span>
            </button>
          </div>
        </div>

        <pre className="token-code-block">{octopConnectorPreviewJson}</pre>

        {!loading && activeCount > 0 && copyableTokens.length === 0 && (
          <small className="field-hint" style={{ display: "block", marginTop: 8 }}>
            当前有效令牌未保存加密副本，在上方列表「轮换」后即可随连接 JSON 一并复制完整令牌。
          </small>
        )}

        <div className="token-hint-row">
          <span>
            <strong>MCP 端点：</strong>
            <code>{mcpEndpointHint}</code>
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => onCopy(mcpEndpointHint, " MCP 端点地址")}
          >
            <CopyIcon width={13} height={13} />
            <span>复制端点</span>
          </button>
        </div>
        <small className="field-hint" style={{ display: "block", marginTop: 6 }}>
          自动审批工具清单：<code style={{ overflowWrap: "anywhere" }}>{AUTO_APPROVE_TOOLS}</code>
        </small>
      </div>

      {/* Create Service Token Modal */}
      {createOpen && (
        <Modal
          title={
            target.mode === "admin"
              ? `为「${target.workspaceName}」创建 MCP 服务令牌`
              : "创建 MCP 服务令牌"
          }
          onClose={() => setCreateOpen(false)}
          footer={(
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setCreateOpen(false)}>
                取消
              </button>
              <button
                type="submit"
                form="create-service-token-form"
                className="btn btn-primary"
                disabled={busy === "create"}
              >
                {busy === "create" ? "创建中…" : "生成服务令牌"}
              </button>
            </>
          )}
        >
          <form
            id="create-service-token-form"
            onSubmit={(event) => void handleCreate(event)}
            style={{ display: "flex", flexDirection: "column", gap: 14 }}
          >
            {targetContextLabel && (
              <div className="token-target-banner">
                <strong>目标空间：</strong>
                <span>{targetContextLabel}</span>
              </div>
            )}

            <div>
              <label className="field-label" htmlFor="st-name">令牌名称</label>
              <input
                id="st-name"
                className="input"
                maxLength={64}
                required
                autoFocus
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={
                  target.defaultTokenNameHint
                    ? `例如：${target.defaultTokenNameHint}`
                    : "例如：octop-source-collector"
                }
              />
              <small className="field-hint">用于区分不同数字员工或用途（最多 64 字符）。</small>
            </div>

            <div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
                <label className="field-label" style={{ margin: 0 }}>权限范围（Scopes）</label>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {SCOPE_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      className="btn btn-soft btn-sm"
                      style={{ height: 26, padding: "0 9px", fontSize: 12 }}
                      onClick={() => setScopes([...preset.scopes])}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="token-scope-grid">
                {SCOPE_META.map((item) => {
                  const checked = scopes.includes(item.code);
                  return (
                    <label key={item.code} className={`token-scope-option ${checked ? "selected" : ""}`}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleScope(item.code)}
                      />
                      <div>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <strong>{item.label}</strong>
                          <code>{item.code}</code>
                        </div>
                        <small>{item.desc}</small>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="field-label" htmlFor="st-expiry">有效期</label>
              <select
                id="st-expiry"
                className="select"
                value={expiresInDays}
                onChange={(event) => setExpiresInDays(Number(event.target.value))}
              >
                {EXPIRY_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <small className="field-hint">
                {expiresInDays === 0
                  ? "默认不限时，持续有效直至手动轮换或删除；建议定期轮换以降低泄露风险。"
                  : "过期后不可续期，到期前可通过「轮换」平滑切换。"}
              </small>
            </div>
          </form>
        </Modal>
      )}

      {/* Edit Scopes Modal */}
      {editScopesTarget && (
        <Modal
          title={`修改权限范围 · ${editScopesTarget.name}`}
          onClose={() => {
            if (!busy) setEditScopesTarget(null);
          }}
          footer={(
            <>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={Boolean(busy)}
                onClick={() => setEditScopesTarget(null)}
              >
                取消
              </button>
              <button
                type="submit"
                form="edit-service-token-scopes-form"
                className="btn btn-primary"
                disabled={Boolean(busy) || editScopes.length === 0}
              >
                {busy === `scopes:${editScopesTarget.id}` ? "保存中…" : "保存权限"}
              </button>
            </>
          )}
        >
          <form
            id="edit-service-token-scopes-form"
            onSubmit={handleUpdateScopes}
            style={{ display: "flex", flexDirection: "column", gap: 16 }}
          >
            <div className="token-target-banner">
              <strong>当前令牌：</strong>
              <span>
                {editScopesTarget.name}（<code>{editScopesTarget.token_prefix}…</code>）
                {targetContextLabel ? ` · ${targetContextLabel}` : ""}
              </span>
            </div>

            <div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
                <label className="field-label" style={{ margin: 0 }}>权限范围（Scopes）</label>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {SCOPE_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      className="btn btn-soft btn-sm"
                      style={{ height: 26, padding: "0 9px", fontSize: 12 }}
                      onClick={() => setEditScopes([...preset.scopes])}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="token-scope-grid">
                {SCOPE_META.map((item) => {
                  const checked = editScopes.includes(item.code);
                  return (
                    <label key={item.code} className={`token-scope-option ${checked ? "selected" : ""}`}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleEditScope(item.code)}
                      />
                      <div>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <strong>{item.label}</strong>
                          <code>{item.code}</code>
                        </div>
                        <small>{item.desc}</small>
                      </div>
                    </label>
                  );
                })}
              </div>
              <small className="field-hint" style={{ display: "block", marginTop: 8 }}>
                保存后立即生效，无需更换 Bearer 令牌；新增或移除工具权限后，请在 Octop 数字员工侧刷新 MCP 工具列表。
                {editScopes.includes("documents:delete")
                  ? " 已勾选高危删除权限：请务必在数字员工工具设置中将 delete_document / delete_documents 设为「需人工审批」。"
                  : ""}
              </small>
            </div>
          </form>
        </Modal>
      )}

      {/* Secret Reveal Modal */}
      {revealedToken && (
        <ServiceTokenRevealModal
          revealedToken={revealedToken}
          mcpEndpointHint={mcpEndpointHint}
          onCopy={onCopy}
          onClose={() => setRevealedToken(null)}
        />
      )}

      {/* Usage Stats Modal */}
      {usageTarget && (
        <ServiceTokenUsageModal
          targetName={usageTarget.name}
          targetSubLabel={targetContextLabel}
          loading={usageLoading}
          data={usageData}
          onClose={() => setUsageTarget(null)}
        />
      )}
    </>
  );
}
