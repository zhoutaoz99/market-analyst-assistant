"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, formatDate, relativeTime } from "../../lib/api";
import { formatPollIntervalPhrase, SOURCE_STATUS_META } from "../../lib/markdown";
import type { AdminSourceItem, DocumentSummary } from "../../lib/types";
import { ArticleReaderDrawer } from "../shared/ArticleReaderDrawer";
import { Drawer } from "../ui/Drawer";
import {
  ArticlesIcon,
  BuildingIcon,
  CloseIcon,
  ExternalIcon,
  GlobeIcon,
  SearchIcon,
  SparkleIcon,
  SyncIcon,
} from "../ui/Icons";
import { Modal } from "../ui/Modal";
import { useToast } from "../ui/ToastProvider";
import { formatOwnerLabel, getSourceTypeMeta, STRATEGY_LABELS } from "./sourceMeta";

interface AdminDocumentsListResponse {
  items: DocumentSummary[];
  total: number;
  next_cursor: string | null;
}

const SUMMARY_STATUS_BADGE: Record<
  DocumentSummary["summary_status"],
  { label: string; tone: "emerald" | "amber" | "crimson" | "neutral" }
> = {
  ready: { label: "AI 摘要", tone: "emerald" },
  pending: { label: "待生成摘要", tone: "neutral" },
  failed: { label: "摘要失败", tone: "amber" },
};

export function AdminSourceInfoDrawer({
  source,
  onClose,
  onOpenArticles,
}: {
  source: AdminSourceItem;
  onClose: () => void;
  onOpenArticles: (source: AdminSourceItem) => void;
}) {
  const isMp2Rss = source.provider === "mp2rss";
  const isMcp = source.provider === "mcp" || source.platform === "web_site";
  const isAutoSync = isMp2Rss || isMcp;
  const typeMeta = getSourceTypeMeta(source);
  const statusMeta = !source.enabled
    ? { label: "已暂停", tone: "neutral" as const }
    : SOURCE_STATUS_META[source.provider_status] ?? {
        label: source.provider_status,
        tone: "amber" as const,
      };
  const profile = source.provider_config ?? null;
  const profileChannels = Array.isArray(profile?.channels) ? profile.channels : [];
  const profileStrategy = Array.isArray(profile?.strategy) ? profile.strategy : [];
  const profileAllowedHosts = Array.isArray(profile?.allowed_hosts) ? profile.allowed_hosts : [];
  const note = source.last_error?.trim() ?? "";
  const avatarColor = source.group_color || (isMcp ? "#4f46e5" : isMp2Rss ? "#0f6e5d" : "#879691");
  const ownerLabel = formatOwnerLabel(source);
  const creatorLabel = source.created_by_display_name
    ? source.created_by_username
      ? `${source.created_by_display_name} (@${source.created_by_username})`
      : source.created_by_display_name
    : source.created_by_username
      ? `@${source.created_by_username}`
      : null;

  return (
    <Drawer ariaLabel={`来源详细信息 · ${source.name}`} size="narrow" onClose={onClose}>
      <header className="reader-head">
        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
          <span className="source-avatar" style={{ background: avatarColor }}>
            {isMcp ? <GlobeIcon width={16} height={16} /> : source.name.slice(0, 1)}
          </span>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
              <h3 style={{ margin: 0, fontSize: 16, color: "var(--ink)" }}>{source.name}</h3>
              <span className={`badge badge-${typeMeta.tone}`} style={{ padding: "0 7px", fontSize: 11.5 }}>
                {typeMeta.label}
              </span>
              <span className="badge badge-neutral" style={{ padding: "0 7px", fontSize: 11 }}>
                只读
              </span>
            </div>
            {isMcp && source.site_url && (
              <span style={{ fontSize: 12, color: "var(--ink-3)", wordBreak: "break-all" }}>
                {source.site_url.replace(/^https?:\/\//, "")}
              </span>
            )}
          </div>
        </div>
        <button
          type="button"
          className="icon-btn"
          onClick={onClose}
          aria-label="关闭来源详细信息"
        >
          <CloseIcon />
        </button>
      </header>

      <div className="modal-body" style={{ flex: 1 }}>
        <section className="source-info-section">
          <h4 className="source-info-section-title">归属空间</h4>
          <div className="source-info-card">
            <div className="source-info-row">
              <span className="source-info-key">工作空间</span>
              <span className="source-info-val">
                <span
                  className={`badge ${source.tenant_type === "team" ? "badge-indigo" : "badge-neutral"}`}
                  style={{ padding: "0 7px", fontSize: 11.5 }}
                >
                  {source.tenant_type === "team" ? "团队空间" : "个人空间"}
                </span>
                <strong>{source.tenant_name}</strong>
                {source.tenant_disabled && (
                  <span className="badge badge-crimson" style={{ padding: "0 7px", fontSize: 11 }}>
                    已停用
                  </span>
                )}
              </span>
            </div>
            {ownerLabel && (
              <div className="source-info-row">
                <span className="source-info-key">空间负责人</span>
                <span className="source-info-val">{ownerLabel}</span>
              </div>
            )}
            {creatorLabel && (
              <div className="source-info-row">
                <span className="source-info-key">添加人</span>
                <span className="source-info-val">{creatorLabel}</span>
              </div>
            )}
          </div>
        </section>

        <section className="source-info-section">
          <h4 className="source-info-section-title">基本信息</h4>
          <div className="source-info-card">
            <div className="source-info-row">
              <span className="source-info-key">来源类型</span>
              <span className="source-info-val">
                <span className={`badge badge-${typeMeta.tone}`} style={{ padding: "0 8px", fontSize: 12 }}>
                  {typeMeta.title}
                </span>
              </span>
            </div>
            <div className="source-info-row">
              <span className="source-info-key">研究分组</span>
              <span className="source-info-val">
                {source.group_name ? (
                  <span className="admin-group-chip">
                    <i style={{ background: source.group_color || "#16a085" }} />
                    <span>{source.group_name}</span>
                  </span>
                ) : (
                  "未分组"
                )}
              </span>
            </div>
            <div className="source-info-row">
              <span className="source-info-key">收录文章</span>
              <span className="source-info-val num">{source.document_count} 篇</span>
            </div>
            {isMcp && source.site_name && source.site_name !== source.name && (
              <div className="source-info-row">
                <span className="source-info-key">识别站名</span>
                <span className="source-info-val">{source.site_name}</span>
              </div>
            )}
            {isMcp && source.site_url && (
              <div className="source-info-row">
                <span className="source-info-key">入口地址</span>
                <span className="source-info-val">
                  <a
                    href={source.site_url}
                    target="_blank"
                    rel="noreferrer"
                    className="source-sync-url-anchor"
                  >
                    <span>{source.site_url}</span>
                    <ExternalIcon width={12} height={12} />
                  </a>
                </span>
              </div>
            )}
            {source.created_at && (
              <div className="source-info-row">
                <span className="source-info-key">接入时间</span>
                <span className="source-info-val num">{formatDate(source.created_at)}</span>
              </div>
            )}
          </div>
        </section>

        {isMcp && (
          <section className="source-info-section">
            <h4 className="source-info-section-title">站点画像与绑定技能</h4>
            <div className="source-info-card">
              <div className="source-info-row">
                <span className="source-info-key">画像状态</span>
                <span className="source-info-val">
                  {source.profile_status === "ready" ? (
                    <span className="badge badge-emerald" style={{ padding: "0 8px", fontSize: 12 }}>
                      已就绪
                    </span>
                  ) : (
                    <span className="badge badge-amber" style={{ padding: "0 8px", fontSize: 12 }}>
                      待探查
                    </span>
                  )}
                  {typeof profile?.profile_version === "number" && (
                    <span className="badge badge-neutral num" style={{ padding: "0 7px", fontSize: 11.5 }}>
                      画像 v{profile.profile_version}
                    </span>
                  )}
                </span>
              </div>

              <div className="source-info-row">
                <span className="source-info-key">绑定技能</span>
                <span className="source-info-val">
                  {source.skill ? (
                    <>
                      <code className="source-info-code">{source.skill}</code>
                      {source.skill_version && (
                        <span className="badge badge-neutral num" style={{ padding: "0 7px", fontSize: 11.5 }}>
                          v{source.skill_version}
                        </span>
                      )}
                      {source.skill_origin && (
                        <span
                          className={`badge ${
                            source.skill_origin === "manual" ? "badge-indigo" : "badge-emerald"
                          }`}
                          style={{ padding: "0 7px", fontSize: 11.5 }}
                        >
                          {source.skill_origin === "manual" ? "人工维护" : "自动生成"}
                        </span>
                      )}
                    </>
                  ) : (
                    <span style={{ color: "var(--ink-3)" }}>尚未绑定（待首次探查生成）</span>
                  )}
                </span>
              </div>

              {profileStrategy.length > 0 && (
                <div className="source-info-row">
                  <span className="source-info-key">采集策略</span>
                  <span className="source-info-val">
                    {profileStrategy.map((item) => (
                      <span
                        key={item}
                        className="badge badge-neutral"
                        style={{ padding: "0 7px", fontSize: 11.5 }}
                      >
                        {STRATEGY_LABELS[item] ?? item}
                      </span>
                    ))}
                  </span>
                </div>
              )}

              {profile?.encoding && (
                <div className="source-info-row">
                  <span className="source-info-key">页面编码</span>
                  <span className="source-info-val">
                    <code className="source-info-code">{profile.encoding}</code>
                  </span>
                </div>
              )}

              {profileAllowedHosts.length > 0 && (
                <div className="source-info-row">
                  <span className="source-info-key">允许域名</span>
                  <span className="source-info-val">
                    {profileAllowedHosts.map((host) => (
                      <code key={host} className="source-info-code">
                        {host}
                      </code>
                    ))}
                  </span>
                </div>
              )}

              {profile?.rss?.url && (
                <div className="source-info-row">
                  <span className="source-info-key">RSS 订阅</span>
                  <span className="source-info-val">
                    <a
                      href={profile.rss.url}
                      target="_blank"
                      rel="noreferrer"
                      className="source-sync-url-anchor"
                    >
                      <span>{profile.rss.url}</span>
                      <ExternalIcon width={11} height={11} />
                    </a>
                  </span>
                </div>
              )}

              {profile?.daily_archive?.url_template && (
                <div className="source-info-row">
                  <span className="source-info-key">日期归档</span>
                  <span className="source-info-val">
                    <code className="source-info-code">{profile.daily_archive.url_template}</code>
                  </span>
                </div>
              )}

              {profile?.rate_limit && (
                <div className="source-info-row">
                  <span className="source-info-key">频率与上限</span>
                  <span className="source-info-val num" style={{ fontSize: 12.5, color: "var(--ink-2)" }}>
                    间隔 ≥{profile.rate_limit.min_interval_ms ?? 1500}ms · 单轮 ≤{profile.rate_limit.max_pages_per_run ?? 20} 页 / ≤{profile.rate_limit.max_details_per_run ?? 50} 篇
                  </span>
                </div>
              )}

              {profileChannels.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingTop: 2 }}>
                  <span className="source-info-key">已识别频道（{profileChannels.length}）</span>
                  <div className="source-info-channels">
                    {profileChannels.map((ch) => (
                      <div key={`${ch.key}:${ch.list_url}`} className="source-info-channel-item">
                        <span style={{ color: "var(--ink)", fontWeight: 500, flexShrink: 0 }}>
                          {ch.name || ch.key}
                        </span>
                        <a
                          href={ch.list_url}
                          target="_blank"
                          rel="noreferrer"
                          className="source-info-channel-url"
                          title={ch.list_url}
                        >
                          {ch.list_url.replace(/^https?:\/\//, "")}
                        </a>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        <section className="source-info-section">
          <h4 className="source-info-section-title">同步与运行状态</h4>
          <div className="source-info-card">
            <div className="source-info-row">
              <span className="source-info-key">当前状态</span>
              <span className="source-info-val">
                <span className={`badge badge-${statusMeta.tone}`}>
                  {statusMeta.tone !== "neutral" && <i className="badge-dot" />}
                  {statusMeta.label}
                </span>
              </span>
            </div>
            {isAutoSync && (
              <div className="source-info-row">
                <span className="source-info-key">计划频率</span>
                <span className="source-info-val">{formatPollIntervalPhrase(source.poll_interval_sec)}</span>
              </div>
            )}
            <div className="source-info-row">
              <span className="source-info-key">最近成功同步</span>
              <span className="source-info-val num">
                {source.last_success_at ? (
                  <>
                    <span>{formatDate(source.last_success_at)}</span>
                    {typeof source.last_sync_created === "number" && (
                      <span
                        className={`badge ${
                          source.last_sync_created > 0 ? "badge-emerald" : "badge-neutral"
                        }`}
                        style={{ padding: "0 7px", fontSize: 11.5 }}
                      >
                        {source.last_sync_created > 0
                          ? `新增 ${source.last_sync_created} 篇`
                          : "无新增"}
                      </span>
                    )}
                  </>
                ) : (
                  "尚未同步"
                )}
              </span>
            </div>
            {isAutoSync && source.enabled && source.next_poll_at && (
              <div className="source-info-row">
                <span className="source-info-key">下次计划同步</span>
                <span className="source-info-val num">{formatDate(source.next_poll_at)}</span>
              </div>
            )}
            {note && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingTop: 2 }}>
                <span className="source-info-key">最近说明 / 诊断</span>
                <div className="source-sync-detail-box neutral" style={{ maxHeight: 160 }}>
                  {note}
                </div>
              </div>
            )}
          </div>
        </section>
      </div>

      <div className="modal-foot">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            onClose();
            onOpenArticles(source);
          }}
        >
          <ArticlesIcon width={14} height={14} />
          <span>查看收录文章（{source.document_count}）</span>
        </button>
        <button type="button" className="btn btn-primary" onClick={onClose}>
          关闭
        </button>
      </div>
    </Drawer>
  );
}

export function AdminSourceSyncDetailModal({
  source,
  onClose,
}: {
  source: AdminSourceItem;
  onClose: () => void;
}) {
  const isMcp = source.provider === "mcp" || source.platform === "web_site";
  const isMp2Rss = source.provider === "mp2rss";
  const isAutoSync = isMcp || isMp2Rss;
  const statusMeta = !source.enabled
    ? { label: "已暂停", tone: "neutral" as const }
    : SOURCE_STATUS_META[source.provider_status] ?? {
        label: source.provider_status,
        tone: "amber" as const,
      };
  const isError = source.provider_status === "degraded" || source.provider_status === "auth_required";
  const isWarn = source.provider_status === "rate_limited";
  const detailText = source.last_error?.trim() ?? "";
  const showErrorTime = Boolean(source.last_error_at && (isError || isWarn));
  const ownerLabel = formatOwnerLabel(source);

  return (
    <Modal
      title={`${source.name} · 同步详情`}
      onClose={onClose}
      wide
      footer={
        <button type="button" className="btn btn-primary" onClick={onClose}>
          关闭
        </button>
      }
    >
      <div className="source-sync-url-row" style={{ marginBottom: 12 }}>
        <span className="source-sync-meta-label">归属空间</span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap", fontSize: 13 }}>
          <span
            className={`badge ${source.tenant_type === "team" ? "badge-indigo" : "badge-neutral"}`}
            style={{ padding: "0 7px", fontSize: 11.5 }}
          >
            {source.tenant_type === "team" ? "团队空间" : "个人空间"}
          </span>
          <strong style={{ color: "var(--ink)" }}>{source.tenant_name}</strong>
          {ownerLabel && <span style={{ color: "var(--ink-3)" }}>({ownerLabel})</span>}
        </span>
      </div>

      <div className="source-sync-meta-grid">
        <div className="source-sync-meta-item">
          <span className="source-sync-meta-label">运行状态</span>
          <div className="source-sync-meta-value">
            <span className={`badge badge-${statusMeta.tone}`}>
              {statusMeta.tone !== "neutral" && <i className="badge-dot" />}
              {statusMeta.label}
            </span>
          </div>
        </div>

        <div className="source-sync-meta-item">
          <span className="source-sync-meta-label">来源类型</span>
          <div className="source-sync-meta-value">
            <span>{isMcp ? "行业网站" : isMp2Rss ? "微信公众号" : "手动来源"}</span>
          </div>
        </div>

        <div className="source-sync-meta-item">
          <span className="source-sync-meta-label">最近成功同步</span>
          <div className="source-sync-meta-value num">
            {source.last_success_at ? (
              <>
                <span>
                  {formatDate(source.last_success_at)}（{relativeTime(source.last_success_at)}）
                </span>
                {typeof source.last_sync_created === "number" && (
                  <span
                    className={`badge ${
                      source.last_sync_created > 0 ? "badge-emerald" : "badge-neutral"
                    }`}
                    style={{ padding: "0 7px", fontSize: 11.5 }}
                  >
                    {source.last_sync_created > 0 ? `新增 ${source.last_sync_created} 篇` : "无新增"}
                  </span>
                )}
              </>
            ) : (
              "尚未同步"
            )}
          </div>
        </div>

        {showErrorTime ? (
          <div className="source-sync-meta-item">
            <span className="source-sync-meta-label">最近异常时间</span>
            <div className="source-sync-meta-value num">
              {formatDate(source.last_error_at)}（{relativeTime(source.last_error_at)}）
            </div>
          </div>
        ) : isAutoSync && source.enabled && source.next_poll_at ? (
          <div className="source-sync-meta-item">
            <span className="source-sync-meta-label">下次计划同步</span>
            <div className="source-sync-meta-value num">{formatDate(source.next_poll_at)}</div>
          </div>
        ) : isAutoSync ? (
          <div className="source-sync-meta-item">
            <span className="source-sync-meta-label">同步频率</span>
            <div className="source-sync-meta-value">{formatPollIntervalPhrase(source.poll_interval_sec)}</div>
          </div>
        ) : null}
      </div>

      {isMcp && source.site_url && (
        <div className="source-sync-url-row">
          <span className="source-sync-meta-label">入口地址</span>
          <a
            href={source.site_url}
            target="_blank"
            rel="noreferrer"
            className="source-sync-url-anchor"
          >
            <span>{source.site_url}</span>
            <ExternalIcon width={12} height={12} />
          </a>
        </div>
      )}

      <div className="source-sync-detail-section">
        <div className="source-sync-detail-head">
          <label className="field-label" style={{ marginBottom: 0 }}>
            {isError || isWarn ? "异常诊断详情" : "最近同步说明"}
          </label>
        </div>
        {detailText ? (
          <div className={`source-sync-detail-box ${isError ? "danger" : isWarn ? "warn" : "neutral"}`}>
            {detailText}
          </div>
        ) : (
          <div className="source-sync-detail-empty">最近一次同步未附带额外说明或异常信息。</div>
        )}
      </div>
    </Modal>
  );
}

export function AdminSourceArticlesDrawer({
  tenantId,
  workspaceName,
  workspaceType,
  ownerLabel,
  source,
  onClose,
}: {
  tenantId: string;
  workspaceName: string;
  workspaceType: "personal" | "team";
  ownerLabel?: string;
  source: AdminSourceItem | null;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const [items, setItems] = useState<DocumentSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [search, setSearch] = useState("");
  const [summaryStatus, setSummaryStatus] = useState<"" | "ready" | "pending" | "failed">("");
  const [readerDocId, setReaderDocId] = useState<string | null>(null);

  const loadDocuments = useCallback(
    async (offset: number, append: boolean) => {
      if (append) setLoadingMore(true);
      else setLoading(true);
      try {
        const params = new URLSearchParams();
        params.set("tenantId", tenantId);
        if (source) params.set("sourceId", source.id);
        if (search.trim()) params.set("search", search.trim());
        if (summaryStatus) params.set("summary_status", summaryStatus);
        params.set("limit", "25");
        params.set("offset", String(offset));

        const res = await api<AdminDocumentsListResponse>(`/v1/admin/sources/documents?${params.toString()}`);
        setItems((prev) => (append ? [...prev, ...(res.items ?? [])] : (res.items ?? [])));
        setTotal(res.total ?? 0);
        setNextCursor(res.next_cursor ?? null);
      } catch (error) {
        toast((error as Error).message, "error");
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [search, source, summaryStatus, tenantId, toast],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => void loadDocuments(0, false), search ? 220 : 0);
    return () => window.clearTimeout(timer);
  }, [loadDocuments, search]);

  const siblingIds = useMemo(() => items.map((doc) => doc.id), [items]);
  const fetchReaderUrl = useCallback(
    (docId: string) =>
      `/v1/admin/sources/documents/${encodeURIComponent(docId)}?tenantId=${encodeURIComponent(tenantId)}`,
    [tenantId],
  );

  const isMcp = source ? source.provider === "mcp" || source.platform === "web_site" : false;
  const typeMeta = source ? getSourceTypeMeta(source) : null;
  const avatarColor = source
    ? source.group_color || (isMcp ? "#4f46e5" : source.provider === "mp2rss" ? "#0f6e5d" : "#879691")
    : "#0f6e5d";

  return (
    <>
      <Drawer
        ariaLabel={source ? `收录文章 · ${source.name}` : `收录文章 · ${workspaceName}`}
        onClose={onClose}
      >
        <header className="reader-head token-drawer-head">
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <span className="source-avatar" style={{ background: avatarColor }}>
              {source ? (
                isMcp ? <GlobeIcon width={16} height={16} /> : source.name.slice(0, 1)
              ) : workspaceType === "team" ? (
                <BuildingIcon width={16} height={16} />
              ) : (
                <ArticlesIcon width={16} height={16} />
              )}
            </span>
            <div style={{ minWidth: 0 }}>
              <h3
                style={{
                  margin: 0,
                  fontSize: 16,
                  color: "var(--ink)",
                  display: "flex",
                  alignItems: "center",
                  gap: 7,
                  flexWrap: "wrap",
                }}
              >
                <span>{source ? `${source.name} · 收录文章` : `${workspaceName} · 收录文章`}</span>
                {typeMeta && (
                  <span className={`badge badge-${typeMeta.tone}`} style={{ padding: "0 7px", fontSize: 11.5 }}>
                    {typeMeta.label}
                  </span>
                )}
                <span className="badge badge-neutral num" style={{ padding: "0 7px", fontSize: 11.5 }}>
                  {total} 篇
                </span>
                <span className="badge badge-indigo" style={{ padding: "0 7px", fontSize: 11 }}>
                  只读
                </span>
              </h3>
              <span style={{ fontSize: 12.5, color: "var(--ink-3)" }}>
                {workspaceType === "team" ? "团队空间" : "个人空间"} · {workspaceName}
                {ownerLabel ? ` · ${ownerLabel}` : ""}
              </span>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭收录文章抽屉">
            <CloseIcon />
          </button>
        </header>

        <div className="admin-articles-toolbar">
          <div className="search-input-wrap" style={{ flex: "1 1 220px", minWidth: 0 }}>
            <SearchIcon />
            <input
              className="input"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索文章标题、正文关键词…"
            />
          </div>
          <select
            className="inline-select"
            aria-label="按摘要状态筛选"
            value={summaryStatus}
            onChange={(event) =>
              setSummaryStatus(event.target.value as "" | "ready" | "pending" | "failed")
            }
          >
            <option value="">全部摘要状态</option>
            <option value="ready">已生成 AI 摘要</option>
            <option value="pending">待生成摘要</option>
            <option value="failed">摘要生成失败</option>
          </select>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={loading}
            onClick={() => void loadDocuments(0, false)}
          >
            <SyncIcon className={loading ? "spin" : ""} width={13} height={13} />
            <span>刷新</span>
          </button>
        </div>

        <div className="modal-body" style={{ flex: 1, padding: "14px 20px 20px" }}>
          {loading ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div className="skeleton-box" style={{ height: 92 }} />
              <div className="skeleton-box" style={{ height: 92 }} />
              <div className="skeleton-box" style={{ height: 92 }} />
            </div>
          ) : items.length === 0 ? (
            <div className="admin-sources-empty">
              <ArticlesIcon width={24} height={24} style={{ opacity: 0.55 }} />
              <strong>{search || summaryStatus ? "没有符合筛选条件的文章" : "暂未收录文章"}</strong>
              <span>
                {search || summaryStatus
                  ? "请尝试清空关键词或切换摘要状态筛选。"
                  : "该订阅源在当前工作空间下尚未同步到可见文章。"}
              </span>
            </div>
          ) : (
            <div className="admin-articles-list">
              {items.map((doc) => {
                const summaryMeta = SUMMARY_STATUS_BADGE[doc.summary_status] ?? SUMMARY_STATUS_BADGE.pending;
                const preview = doc.summary?.trim() || doc.excerpt?.trim() || "";
                const timeText = formatDate(doc.published_at || doc.first_seen_at);
                return (
                  <article key={doc.id} className="admin-article-card">
                    <div className="admin-article-card-head">
                      <button
                        type="button"
                        className="admin-article-title-btn"
                        onClick={() => setReaderDocId(doc.id)}
                      >
                        {doc.title}
                      </button>
                      <div className="admin-article-card-actions">
                        <button
                          type="button"
                          className="btn btn-soft btn-xs"
                          onClick={() => setReaderDocId(doc.id)}
                        >
                          阅读正文
                        </button>
                        <a
                          href={doc.canonical_url}
                          target="_blank"
                          rel="noreferrer"
                          className="icon-btn"
                          title="打开原文链接"
                          aria-label={`打开《${doc.title}》原文`}
                        >
                          <ExternalIcon width={14} height={14} />
                        </a>
                      </div>
                    </div>

                    <div className="admin-article-meta">
                      {!source && (
                        <span className="admin-article-source-tag">
                          {doc.group_name && (
                            <i style={{ background: doc.group_color || "#16a085" }} />
                          )}
                          <span>{doc.source_name}</span>
                        </span>
                      )}
                      {doc.author && <span>作者：{doc.author}</span>}
                      <span className="num">{timeText}</span>
                      <span
                        className={`badge badge-${summaryMeta.tone}`}
                        style={{ padding: "0 7px", fontSize: 11 }}
                      >
                        {doc.summary_status === "ready" && <SparkleIcon width={11} height={11} />}
                        <span>{summaryMeta.label}</span>
                      </span>
                    </div>

                    {preview && <p className="admin-article-preview">{preview}</p>}
                  </article>
                );
              })}

              {nextCursor && (
                <div style={{ display: "flex", justifyContent: "center", paddingTop: 6 }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={loadingMore}
                    onClick={() => void loadDocuments(Number(nextCursor), true)}
                  >
                    {loadingMore
                      ? "加载中…"
                      : `加载更多（已显示 ${items.length} / ${total} 篇）`}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </Drawer>

      {readerDocId && (
        <ArticleReaderDrawer
          documentId={readerDocId}
          siblingIds={siblingIds}
          fetchUrl={fetchReaderUrl}
          readOnly
          contextBadge={`只读 · ${workspaceName}`}
          onSelectDocument={(id) => setReaderDocId(id)}
          onClose={() => setReaderDocId(null)}
        />
      )}
    </>
  );
}
