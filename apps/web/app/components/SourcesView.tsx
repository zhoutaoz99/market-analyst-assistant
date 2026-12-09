"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, formatDate, relativeTime } from "../lib/api";
import {
  copyTextToClipboard,
  DEFAULT_MP2RSS_POLL_INTERVAL_SEC,
  formatPollIntervalPhrase,
  GROUP_COLOR_SWATCHES,
  MP2RSS_POLL_INTERVAL_OPTIONS,
  SOURCE_STATUS_META,
} from "../lib/markdown";
import type { AdminSourceTargetsResponse, Group, Mp2RssConfig, Source } from "../lib/types";
import { useAppShell } from "./layout/AppContext";
import { AdminSourcesMode, AdminSourcesSection } from "./sources/AdminSourcesSection";
import { useConfirm } from "./ui/ConfirmDialog";
import {
  AlertIcon,
  CloseIcon,
  CopyIcon,
  EditIcon,
  ExternalIcon,
  GlobeIcon,
  InfoIcon,
  PlusIcon,
  SearchIcon,
  ShieldIcon,
  SyncIcon,
  TrashIcon,
} from "./ui/Icons";
import { Drawer } from "./ui/Drawer";
import { Modal } from "./ui/Modal";
import { useToast } from "./ui/ToastProvider";

interface SyncResult {
  status: "success" | "rate_limited" | "queued_for_mcp";
  discovered: number;
  created: number;
  updated: number;
  duplicated: number;
  ignored?: number;
  summarized?: number;
  summary_failed?: number;
  message?: string;
}

const WEB_POLL_INTERVAL_OPTIONS = [
  { value: 900, label: "每 15 分钟" },
  { value: 1800, label: "每 30 分钟（推荐）" },
  { value: 3600, label: "每 1 小时" },
  { value: 7200, label: "每 2 小时" },
  { value: 21600, label: "每 6 小时" },
  { value: 43200, label: "每 12 小时" },
  { value: 86400, label: "每 24 小时" },
];

interface SyncSubscriptionsResult {
  total: number;
  created: number;
  linked: number;
  updated: number;
}

interface CreateMp2RssResult extends Source {
  action?: "created" | "linked" | "updated";
}

interface DeleteSourceResult {
  deleted: true;
  deleted_documents: number;
  provider_deleted: boolean | null;
}

interface ResetSourceResult {
  reset: true;
  id: string;
  name: string;
  cleared_documents: number;
  reset_sync_state: boolean;
  reset_profile: boolean;
  shared_with_other_tenants: boolean;
}

interface BatchResetSourcesResult {
  total: number;
  succeeded: number;
  failed: number;
  cleared_documents: number;
  reset_profile_count: number;
  results: Array<
    | {
        id: string;
        ok: true;
        name: string;
        cleared_documents: number;
        reset_sync_state: boolean;
        reset_profile: boolean;
        shared_with_other_tenants: boolean;
      }
    | { id: string; ok: false; error: string }
  >;
}

interface BatchDeleteSourcesResult {
  total: number;
  succeeded: number;
  failed: number;
  deleted_documents: number;
  provider_deleted_count: number;
  results: Array<
    | { id: string; ok: true; name: string; deleted_documents: number; provider_deleted: boolean | null }
    | { id: string; ok: false; error: string }
  >;
}

type SourceSortField = "name" | "type";
type SourceSortDirection = "asc" | "desc";

const SOURCE_COLLATOR = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

function getSourceTypeMeta(source: Source): {
  key: "mp2rss" | "mcp" | "manual";
  label: string;
  title: string;
  tone: "emerald" | "indigo" | "neutral";
} {
  if (source.provider === "mcp" || source.platform === "web_site") {
    return {
      key: "mcp",
      label: "网站",
      title: "行业网站",
      tone: "indigo",
    };
  }
  if (source.provider === "mp2rss") {
    return {
      key: "mp2rss",
      label: "公众号",
      title: "微信公众号（Mp2RSS）",
      tone: "emerald",
    };
  }
  return {
    key: "manual",
    label: "手动",
    title: "手动导入来源",
    tone: "neutral",
  };
}

const STRATEGY_LABELS: Record<string, string> = {
  rss: "RSS 订阅",
  list: "频道列表",
  daily_archive: "日期归档",
  browser: "浏览器渲染",
};

function SortArrows({ active, direction }: { active: boolean; direction: SourceSortDirection }) {
  return (
    <span className="table-sort-arrows" aria-hidden="true">
      <svg viewBox="0 0 8 5" fill="currentColor" className={active && direction === "asc" ? "is-lit" : undefined}>
        <path d="M4 0L7.5 4.5H0.5L4 0Z" />
      </svg>
      <svg viewBox="0 0 8 5" fill="currentColor" className={active && direction === "desc" ? "is-lit" : undefined}>
        <path d="M4 5L0.5 0.5H7.5L4 5Z" />
      </svg>
    </span>
  );
}

function syncCounts(result: SyncResult) {
  const counts = `新增 ${result.created}，更新 ${result.updated}，去重 ${result.duplicated}`;
  const ignored = result.ignored ? `，保留已删除 ${result.ignored}` : "";
  const summaries = result.summarized ? `，生成摘要 ${result.summarized}` : "";
  const failed = result.summary_failed ? `，摘要失败 ${result.summary_failed}` : "";
  return `${counts}${ignored}${summaries}${failed}`;
}

export function SourcesView({ onOpenTimeline }: { onOpenTimeline?: (sourceId: string) => void }) {
  const { navigate, refreshShell, dataVersion, hasPermission, health, isPlatformAdmin, currentTenant } = useAppShell();
  const { toast } = useToast();
  const { confirm } = useConfirm();
  const canReadSources = hasPermission("sources:read");
  const canWriteSources = hasPermission("sources:write");
  const canManageTokens = hasPermission("tokens:manage");

  const [adminView, setAdminView] = useState<"current" | AdminSourcesMode>(() =>
    canReadSources ? "current" : isPlatformAdmin ? "users" : "current",
  );
  const [adminDeepLink, setAdminDeepLink] = useState<{ userId?: string; tenantId?: string }>({});
  const [adminStats, setAdminStats] = useState<AdminSourceTargetsResponse["stats"] | null>(null);

  const [groups, setGroups] = useState<Group[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [groupFilter, setGroupFilter] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [sortField, setSortField] = useState<SourceSortField | null>(null);
  const [sortDirection, setSortDirection] = useState<SourceSortDirection>("asc");
  const [busy, setBusy] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [globalPollIntervalSec, setGlobalPollIntervalSec] = useState(
    () => health.mp2rssPollIntervalSec || DEFAULT_MP2RSS_POLL_INTERVAL_SEC,
  );

  // Modals & batch selection
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [addTab, setAddTab] = useState<"mp2rss" | "web">("mp2rss");
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [detailSourceId, setDetailSourceId] = useState<string | null>(null);
  const [infoSourceId, setInfoSourceId] = useState<string | null>(null);
  const [resetSourceId, setResetSourceId] = useState<string | null>(null);
  const [resetProfile, setResetProfile] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchResetModalOpen, setBatchResetModalOpen] = useState(false);
  const [batchResetProfile, setBatchResetProfile] = useState(false);
  const [batchDeleteModalOpen, setBatchDeleteModalOpen] = useState(false);
  const selectAllRef = useRef<HTMLInputElement | null>(null);

  // Add subscription form
  const [articleUrl, setArticleUrl] = useState("");
  const [newSourceGroup, setNewSourceGroup] = useState("");
  const [webSiteUrl, setWebSiteUrl] = useState("");
  const [webSiteName, setWebSiteName] = useState("");
  const [webPollIntervalSec, setWebPollIntervalSec] = useState(1800);

  // Group manager form
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupColor, setNewGroupColor] = useState(GROUP_COLOR_SWATCHES[0]);
  const [editingGroupId, setEditingGroupId] = useState("");
  const [editingGroupName, setEditingGroupName] = useState("");
  const [editingGroupColor, setEditingGroupColor] = useState(GROUP_COLOR_SWATCHES[0]);

  const load = useCallback(async () => {
    if (!canReadSources) {
      setLoading(false);
      return true;
    }
    try {
      const [nextGroups, nextSources] = await Promise.all([
        api<Group[]>("/v1/groups"),
        api<Source[]>("/v1/sources"),
      ]);
      setGroups(nextGroups);
      setSources(nextSources);
      setNow(Date.now());
      return true;
    } catch (error) {
      toast((error as Error).message, "error");
      return false;
    } finally {
      setLoading(false);
    }
  }, [canReadSources, toast]);

  async function handleRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const ok = await load();
      if (ok) {
        refreshShell();
        toast("已刷新订阅源列表");
      }
    } finally {
      setRefreshing(false);
    }
  }

  useEffect(() => {
    void load();
  }, [load, dataVersion]);

  // Read URL deep-link parameters & preload platform-wide source counters for platform admins
  useEffect(() => {
    if (!isPlatformAdmin) {
      setAdminView("current");
      return;
    }
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const viewParam = params.get("view");
      const userIdParam = params.get("userId")?.trim() || undefined;
      const tenantIdParam = params.get("tenantId")?.trim() || undefined;
      if (userIdParam || tenantIdParam) {
        setAdminDeepLink({ userId: userIdParam, tenantId: tenantIdParam });
      }
      if (viewParam === "users" || viewParam === "overview") {
        setAdminView(viewParam);
      } else if (userIdParam || tenantIdParam) {
        setAdminView("users");
      } else if (!canReadSources) {
        setAdminView("users");
      }
    }

    let cancelled = false;
    api<AdminSourceTargetsResponse>("/v1/admin/sources/targets")
      .then((res) => {
        if (!cancelled) setAdminStats(res.stats);
      })
      .catch(() => {
        // non-blocking badge count preload
      });
    return () => {
      cancelled = true;
    };
  }, [canReadSources, isPlatformAdmin]);

  const selectAdminView = useCallback((next: "current" | AdminSourcesMode) => {
    setAdminView(next);
    if (typeof window !== "undefined") {
      const targetUrl = next === "current" ? "/sources" : `/sources?view=${next}`;
      window.history.replaceState(null, "", targetUrl);
    }
  }, []);

  useEffect(() => {
    if (health.loaded && health.mp2rssPollIntervalSec > 0) {
      setGlobalPollIntervalSec(health.mp2rssPollIntervalSec);
    }
  }, [health.loaded, health.mp2rssPollIntervalSec]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!sources.some((source) => source.provider_status === "syncing")) return;
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [load, sources]);

  const filteredSources = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matched = sources.filter((source) => {
      if (groupFilter === "ungrouped" && source.group_id) return false;
      if (groupFilter !== "all" && groupFilter !== "ungrouped" && source.group_id !== groupFilter) return false;
      if (q) {
        const nameHit = source.name.toLowerCase().includes(q);
        const siteNameHit = (source.site_name ?? "").toLowerCase().includes(q);
        const urlHit = (source.site_url ?? "").toLowerCase().includes(q);
        const skillHit = (source.skill ?? "").toLowerCase().includes(q);
        const typeHit = getSourceTypeMeta(source).label.toLowerCase().includes(q);
        if (!nameHit && !siteNameHit && !urlHit && !skillHit && !typeHit) return false;
      }
      return true;
    });

    if (!sortField) return matched;

    const factor = sortDirection === "asc" ? 1 : -1;
    return [...matched].sort((a, b) => {
      if (sortField === "name") {
        const nameDiff = SOURCE_COLLATOR.compare(a.name, b.name);
        if (nameDiff !== 0) return nameDiff * factor;
        return a.id.localeCompare(b.id) * factor;
      }
      const typeDiff = SOURCE_COLLATOR.compare(getSourceTypeMeta(a).label, getSourceTypeMeta(b).label);
      if (typeDiff !== 0) return typeDiff * factor;
      const nameTie = SOURCE_COLLATOR.compare(a.name, b.name);
      if (nameTie !== 0) return nameTie;
      return a.id.localeCompare(b.id);
    });
  }, [groupFilter, search, sortDirection, sortField, sources]);

  function toggleSort(field: SourceSortField) {
    if (sortField !== field) {
      setSortField(field);
      setSortDirection("asc");
      return;
    }
    if (sortDirection === "asc") {
      setSortDirection("desc");
      return;
    }
    setSortField(null);
    setSortDirection("asc");
  }

  const ungroupedCount = useMemo(() => sources.filter((s) => !s.group_id).length, [sources]);

  const detailSource = useMemo(
    () => (detailSourceId ? sources.find((s) => s.id === detailSourceId) ?? null : null),
    [detailSourceId, sources],
  );

  const infoSource = useMemo(
    () => (infoSourceId ? sources.find((s) => s.id === infoSourceId) ?? null : null),
    [infoSourceId, sources],
  );

  const resetTarget = useMemo(
    () => (resetSourceId ? sources.find((s) => s.id === resetSourceId) ?? null : null),
    [resetSourceId, sources],
  );

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const selectedSources = useMemo(
    () => sources.filter((source) => selectedIdSet.has(source.id)),
    [selectedIdSet, sources],
  );

  const visibleSelectedCount = useMemo(
    () => filteredSources.filter((source) => selectedIdSet.has(source.id)).length,
    [filteredSources, selectedIdSet],
  );

  const allVisibleSelected = filteredSources.length > 0 && visibleSelectedCount === filteredSources.length;
  const someVisibleSelected = visibleSelectedCount > 0 && !allVisibleSelected;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  useEffect(() => {
    const existingIds = new Set(sources.map((item) => item.id));
    setSelectedIds((prev) => {
      const next = prev.filter((id) => existingIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [sources]);

  function toggleSelectSource(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }

  function toggleSelectAllVisible() {
    const visibleIds = filteredSources.map((item) => item.id);
    if (!visibleIds.length) return;
    if (allVisibleSelected) {
      const visibleSet = new Set(visibleIds);
      setSelectedIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
    }
  }

  async function handleCopySyncDetail(text: string) {
    try {
      await copyTextToClipboard(text);
      toast("已复制同步详情");
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  async function addMp2RssSource(event: FormEvent) {
    event.preventDefault();
    if (!articleUrl.trim()) return;
    setBusy("add-mp2rss");
    try {
      const created = await api<CreateMp2RssResult>("/v1/sources/mp2rss", {
        method: "POST",
        body: JSON.stringify({
          articleUrl: articleUrl.trim(),
          groupId: newSourceGroup || undefined,
        }),
      });
      setArticleUrl("");
      setAddModalOpen(false);
      const note =
        created.action === "linked"
          ? `已将现有来源「${created.name}」绑定至 Mp2RSS 订阅`
          : `已登记订阅「${created.name}」，后续新文将自动同步`;
      toast(note);
      await load();
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function addWebSource(event: FormEvent) {
    event.preventDefault();
    if (!webSiteUrl.trim()) return;
    setBusy("add-web");
    try {
      const created = await api<Source>("/v1/sources/web", {
        method: "POST",
        body: JSON.stringify({
          siteUrl: webSiteUrl.trim(),
          name: webSiteName.trim() || undefined,
          groupId: newSourceGroup || undefined,
          pollIntervalSec: webPollIntervalSec,
        }),
      });
      setWebSiteUrl("");
      setWebSiteName("");
      setWebPollIntervalSec(1800);
      setAddModalOpen(false);
      toast(`已登记网站来源「${created.name}」，等待数字员工首次探查与同步`);
      await load();
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function syncRemoteSubscriptions() {
    setBusy("sync-subscriptions");
    try {
      const result = await api<SyncSubscriptionsResult>("/v1/sources/mp2rss/sync-subscriptions", {
        method: "POST",
        body: JSON.stringify({
          groupId: groupFilter !== "all" && groupFilter !== "ungrouped" ? groupFilter : undefined,
        }),
      });
      toast(
        result.total
          ? `已同步 ${result.total} 个公众号订阅：新增 ${result.created}，关联 ${result.linked}，更新 ${result.updated}`
          : "当前 Mp2RSS 账户暂无已订阅的公众号",
      );
      await load();
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function updateGlobalPollInterval(nextSec: number) {
    if (!isPlatformAdmin || nextSec === globalPollIntervalSec) return;
    const prevSec = globalPollIntervalSec;
    setGlobalPollIntervalSec(nextSec);
    setBusy("poll-interval");
    try {
      const updated = await api<Mp2RssConfig>("/v1/settings/mp2rss/poll-interval", {
        method: "PATCH",
        body: JSON.stringify({ pollIntervalSec: nextSec }),
      });
      const effectiveSec = updated.pollIntervalSec || nextSec;
      setGlobalPollIntervalSec(effectiveSec);
      toast(`已将全部公众号自动同步频率调整为「${formatPollIntervalPhrase(effectiveSec)}」`);
      await load();
      refreshShell();
    } catch (error) {
      setGlobalPollIntervalSec(prevSec);
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function patchSource(source: Source, body: Record<string, unknown>, successMsg?: string) {
    try {
      await api(`/v1/sources/${source.id}`, { method: "PATCH", body: JSON.stringify(body) });
      await load();
      refreshShell();
      if (successMsg) toast(successMsg);
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  async function deleteSource(source: Source) {
    const isMp2Rss = source.provider === "mp2rss";
    const isMcp = source.provider === "mcp";
    const remoteNote = isMp2Rss
      ? "若无其他空间订阅，将同时在 Mp2RSS 取消订阅"
      : isMcp
        ? "仅删除当前工作空间的该网站来源配置，不影响其他工作空间"
        : "";
    const articleWarning = source.document_count ? `永久删除其下 ${source.document_count} 篇本地文章` : "";
    const detail = [remoteNote, articleWarning].filter(Boolean).join("，并");

    const ok = await confirm({
      title: `删除${isMp2Rss ? "公众号" : isMcp ? "网站来源" : "来源"}「${source.name}」`,
      description: `确定删除「${source.name}」吗？${detail ? `${detail}，此操作无法撤销。` : "此操作无法撤销。"}`,
      danger: true,
    });
    if (!ok) return;

    setBusy(`${source.id}:delete`);
    try {
      const result = await api<DeleteSourceResult>(`/v1/sources/${source.id}`, { method: "DELETE" });
      const deletedParts = [
        result.provider_deleted ? "已在 Mp2RSS 取消订阅" : "",
        result.deleted_documents ? `删除 ${result.deleted_documents} 篇文章` : "",
      ]
        .filter(Boolean)
        .join("，");
      toast(`已删除「${source.name}」${deletedParts ? `（${deletedParts}）` : ""}`, "warn");
      await load();
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function confirmResetSource(source: Source) {
    const isMcp = source.provider === "mcp";
    setBusy(`${source.id}:reset`);
    try {
      const result = await api<ResetSourceResult>(`/v1/sources/${source.id}/reset`, {
        method: "POST",
        body: JSON.stringify({ resetProfile: isMcp && resetProfile }),
      });
      setResetSourceId(null);
      setResetProfile(false);
      if (detailSourceId === source.id) {
        setDetailSourceId(null);
      }
      if (result.shared_with_other_tenants) {
        toast(
          `已清空「${source.name}」在当前空间的 ${result.cleared_documents} 篇文章（该来源与其他空间共享，全局同步状态未重置）`,
          "warn",
        );
      } else {
        const docText = result.cleared_documents ? `清空 ${result.cleared_documents} 篇文章并` : "";
        const profileText = result.reset_profile ? "与站点画像" : "";
        toast(`已${docText}重置「${source.name}」的同步状态${profileText}`);
      }
      await load();
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function confirmBatchReset() {
    if (!selectedSources.length) return;
    const targetIds = selectedSources.map((item) => item.id);
    const hasMcp = selectedSources.some((item) => item.provider === "mcp");
    setBusy("batch:reset");
    try {
      const res = await api<BatchResetSourcesResult>("/v1/sources/batch/reset", {
        method: "POST",
        body: JSON.stringify({
          ids: targetIds,
          resetProfile: hasMcp && batchResetProfile,
        }),
      });
      setBatchResetModalOpen(false);
      setBatchResetProfile(false);

      const succeededIds = new Set(res.results.filter((r) => r.ok).map((r) => r.id));
      setSelectedIds((prev) => prev.filter((id) => !succeededIds.has(id)));
      if (detailSourceId && succeededIds.has(detailSourceId)) {
        setDetailSourceId(null);
      }

      const firstError = res.results.find((r): r is { id: string; ok: false; error: string } => !r.ok)?.error;
      if (res.failed === 0) {
        const docText = res.cleared_documents ? `清空 ${res.cleared_documents} 篇文章` : "";
        const profileText = res.reset_profile_count ? `重置 ${res.reset_profile_count} 个网站画像` : "";
        const extra = [docText, profileText].filter(Boolean).join("，");
        toast(`已批量清空 ${res.succeeded} 个来源${extra ? `（${extra}）` : ""}`);
      } else if (res.succeeded > 0) {
        toast(
          `已清空 ${res.succeeded} 个来源，${res.failed} 个失败${firstError ? `（${firstError}）` : ""}`,
          "warn",
        );
      } else {
        toast(firstError || "批量清空失败", "error");
      }

      await load();
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function confirmBatchDelete() {
    if (!selectedSources.length) return;
    const targetIds = selectedSources.map((item) => item.id);
    setBusy("batch:delete");
    try {
      const res = await api<BatchDeleteSourcesResult>("/v1/sources/batch/delete", {
        method: "POST",
        body: JSON.stringify({ ids: targetIds }),
      });
      setBatchDeleteModalOpen(false);

      const succeededIds = new Set(res.results.filter((r) => r.ok).map((r) => r.id));
      setSelectedIds((prev) => prev.filter((id) => !succeededIds.has(id)));
      if (detailSourceId && succeededIds.has(detailSourceId)) {
        setDetailSourceId(null);
      }
      if (infoSourceId && succeededIds.has(infoSourceId)) {
        setInfoSourceId(null);
      }
      if (resetSourceId && succeededIds.has(resetSourceId)) {
        setResetSourceId(null);
      }

      const firstError = res.results.find((r): r is { id: string; ok: false; error: string } => !r.ok)?.error;
      if (res.failed === 0) {
        const parts = [
          res.provider_deleted_count ? `已在 Mp2RSS 取消订阅 ${res.provider_deleted_count} 个公众号` : "",
          res.deleted_documents ? `删除 ${res.deleted_documents} 篇文章` : "",
        ]
          .filter(Boolean)
          .join("，");
        toast(`已批量删除 ${res.succeeded} 个来源${parts ? `（${parts}）` : ""}`, "warn");
      } else if (res.succeeded > 0) {
        toast(
          `已删除 ${res.succeeded} 个来源，${res.failed} 个失败${firstError ? `（${firstError}）` : ""}`,
          "warn",
        );
      } else {
        toast(firstError || "批量删除失败", "error");
      }

      await load();
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function syncSource(source: Source) {
    const isMcp = source.provider === "mcp";
    setBusy(`${source.id}:latest`);
    if (!isMcp) {
      setSources((current) =>
        current.map((item) =>
          item.id === source.id ? { ...item, provider_status: "syncing", last_error: undefined } : item,
        ),
      );
    }
    try {
      const result = await api<SyncResult>(`/v1/sources/${source.id}/sync`, { method: "POST" });
      if (result.status === "queued_for_mcp") {
        toast(result.message || `已将「${source.name}」标记为待采集，将在数字员工下次轮询时优先处理`);
      } else if (!result.discovered) {
        toast(`「${source.name}」已是最新，暂未发现新文章`);
      } else {
        const counts = syncCounts(result);
        toast(
          result.status === "rate_limited"
            ? `「${source.name}」已同步（${counts}），但触发了接口限流`
            : `「${source.name}」同步完成：${counts}`,
          result.status === "rate_limited" ? "warn" : "ok",
        );
      }
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
      await load();
      refreshShell();
    }
  }

  async function handleCreateGroup(event: FormEvent) {
    event.preventDefault();
    if (!newGroupName.trim()) return;
    setBusy("create-group");
    try {
      await api("/v1/groups", {
        method: "POST",
        body: JSON.stringify({ name: newGroupName.trim(), color: newGroupColor }),
      });
      setNewGroupName("");
      toast("研究分组已创建");
      await load();
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function handleSaveGroupEdit(groupId: string) {
    if (!editingGroupName.trim()) return;
    setBusy(`edit-group:${groupId}`);
    try {
      await api(`/v1/groups/${groupId}`, {
        method: "PATCH",
        body: JSON.stringify({ name: editingGroupName.trim(), color: editingGroupColor }),
      });
      setEditingGroupId("");
      toast("分组设置已更新");
      await load();
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  async function handleDeleteGroup(group: Group) {
    const ok = await confirm({
      title: `删除分组「${group.name}」`,
      description: `删除分组不会删除其下的订阅源与文章，归属该分组的 ${group.source_count} 个来源将转为「未分组」。`,
      danger: true,
      confirmLabel: "确认删除分组",
    });
    if (!ok) return;

    setBusy(`del-group:${group.id}`);
    try {
      await api(`/v1/groups/${group.id}`, { method: "DELETE" });
      if (groupFilter === group.id) setGroupFilter("all");
      toast(`已删除分组「${group.name}」`, "warn");
      await load();
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setBusy("");
    }
  }

  const enabledMp2RssCount = sources.filter((item) => item.provider === "mp2rss" && item.enabled).length;
  const enabledMcpCount = sources.filter((item) => item.provider === "mcp" && item.enabled).length;
  const enabledAutoSyncCount = enabledMp2RssCount + enabledMcpCount;
  const hasCustomGlobalInterval = !MP2RSS_POLL_INTERVAL_OPTIONS.some(
    (option) => option.value === globalPollIntervalSec,
  );
  const hasBulkSelection = canWriteSources && selectedSources.length > 0;

  const isAdminInspectMode = isPlatformAdmin && adminView !== "current";

  return (
    <div className="container">
      <div className="page-header">
        <div>
          <h2>订阅源管理</h2>
          <p>
            {isAdminInspectMode
              ? "平台管理员只读视角：跨空间查看各用户个人空间与团队空间的公众号、行业网站订阅、运行状态与收录文章。"
              : "统一管理微信公众号（Mp2RSS）与行业网站（MCP 数字员工）来源，支持按研究主题分组治理。"}
          </p>
        </div>
        {!isAdminInspectMode && canWriteSources && (
          <div className="page-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={Boolean(busy)}
              onClick={() => void syncRemoteSubscriptions()}
            >
              <SyncIcon className={busy === "sync-subscriptions" ? "spin" : ""} />
              <span>{busy === "sync-subscriptions" ? "同步中…" : "同步 Mp2RSS"}</span>
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setAddTab("web");
                setAddModalOpen(true);
              }}
            >
              <GlobeIcon width={15} height={15} />
              <span>添加网站来源</span>
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setAddTab("mp2rss");
                setAddModalOpen(true);
              }}
            >
              <PlusIcon />
              <span>添加公众号</span>
            </button>
          </div>
        )}
        {isAdminInspectMode && (
          <span className="badge badge-indigo" style={{ padding: "5px 12px", fontSize: 12.5 }}>
            <ShieldIcon width={14} height={14} />
            <span>平台管理员 · 只读查看</span>
          </span>
        )}
      </div>

      {isPlatformAdmin && (
        <div className="sources-admin-mode-bar">
          <div className="segmented token-admin-segmented" role="tablist" aria-label="订阅源查看视角">
            {canReadSources && (
              <button
                type="button"
                role="tab"
                aria-selected={adminView === "current"}
                className={adminView === "current" ? "active" : ""}
                onClick={() => selectAdminView("current")}
              >
                当前空间
              </button>
            )}
            <button
              type="button"
              role="tab"
              aria-selected={adminView === "users"}
              className={adminView === "users" ? "active" : ""}
              onClick={() => selectAdminView("users")}
            >
              按用户 / 空间查看
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={adminView === "overview"}
              className={adminView === "overview" ? "active" : ""}
              onClick={() => selectAdminView("overview")}
            >
              全平台总览{adminStats ? ` (${adminStats.total_subscriptions})` : ""}
            </button>
          </div>

          <div className="sources-admin-mode-hint">
            {isAdminInspectMode ? (
              <span>
                支持查看任意用户及团队空间的订阅源、研究分组、站点画像与收录文章正文
              </span>
            ) : (
              <span>
                当前管理空间：<strong>{currentTenant?.name ?? "默认工作空间"}</strong>
                {adminStats && adminStats.alert_subscriptions > 0 && (
                  <>
                    {" "}
                    ·{" "}
                    <button
                      type="button"
                      className="admin-inline-alert-link num"
                      onClick={() => selectAdminView("overview")}
                    >
                      全平台 {adminStats.alert_subscriptions} 个来源异常/限流
                    </button>
                  </>
                )}
              </span>
            )}
          </div>
        </div>
      )}

      {isAdminInspectMode ? (
        <AdminSourcesSection
          mode={adminView}
          initialTargetUserId={adminDeepLink.userId}
          initialTargetTenantId={adminDeepLink.tenantId}
          onSwitchMode={(next) => selectAdminView(next)}
          onStatsLoaded={setAdminStats}
        />
      ) : (
        <>
          <div className="group-filter-bar">
        <div className="pill-row">
          <button
            type="button"
            className={`filter-pill ${groupFilter === "all" ? "active" : ""}`}
            onClick={() => setGroupFilter("all")}
          >
            <span>全部来源</span>
            <b className="num">{sources.length}</b>
          </button>
          {groups.map((group) => (
            <button
              key={group.id}
              type="button"
              className={`filter-pill ${groupFilter === group.id ? "active" : ""}`}
              onClick={() => setGroupFilter(group.id)}
            >
              <i style={{ background: group.color }} />
              <span>{group.name}</span>
              <b className="num">{group.source_count}</b>
            </button>
          ))}
          {ungroupedCount > 0 && (
            <button
              type="button"
              className={`filter-pill ${groupFilter === "ungrouped" ? "active" : ""}`}
              onClick={() => setGroupFilter("ungrouped")}
            >
              <i style={{ background: "#95a39e" }} />
              <span>未分组</span>
              <b className="num">{ungroupedCount}</b>
            </button>
          )}
        </div>

        {canWriteSources && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setGroupModalOpen(true)}>
            <EditIcon />
            <span>管理分组</span>
          </button>
        )}
      </div>

      <section className="card">
        <div className={`toolbar-row ${hasBulkSelection ? "has-bulk-selection" : ""}`}>
          <div className="search-input-wrap" aria-hidden={hasBulkSelection || undefined}>
            <SearchIcon />
            <input
              className="input"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索来源名称或网址…"
            />
          </div>
          <div className="sources-toolbar-meta" aria-hidden={hasBulkSelection || undefined}>
            <div className="sources-global-sync">
              <label htmlFor="global-sync-interval">公众号同步频率</label>
              {isPlatformAdmin ? (
                <select
                  id="global-sync-interval"
                  className="inline-select"
                  aria-label="公众号同步频率"
                  disabled={busy === "poll-interval"}
                  value={globalPollIntervalSec}
                  onChange={(event) => void updateGlobalPollInterval(Number(event.target.value))}
                >
                  {hasCustomGlobalInterval && (
                    <option value={globalPollIntervalSec}>
                      {formatPollIntervalPhrase(globalPollIntervalSec)}
                    </option>
                  )}
                  {MP2RSS_POLL_INTERVAL_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="badge badge-neutral" title="由平台超级管理员统一设置">
                  {formatPollIntervalPhrase(globalPollIntervalSec)}
                </span>
              )}
            </div>
            <span className="sources-toolbar-divider" aria-hidden="true" />
            <div className="sources-toolbar-right">
              <span className="sources-toolbar-count">
                共 <strong className="num" style={{ color: "var(--ink)" }}>{filteredSources.length}</strong> 个来源 ·{" "}
                <span className="num">{enabledAutoSyncCount}</span> 个自动采集启用
                {enabledMcpCount > 0 ? (
                  <>
                    （含 <span className="num">{enabledMcpCount}</span> 个网站）
                  </>
                ) : null}
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-sm sources-refresh-btn"
                disabled={loading || refreshing}
                aria-busy={refreshing}
                aria-label={refreshing ? "正在刷新订阅源列表" : "刷新订阅源列表"}
                title="刷新订阅源列表与状态"
                onClick={() => void handleRefresh()}
              >
                <SyncIcon className={refreshing ? "spin" : ""} />
                <span>刷新</span>
              </button>
            </div>
          </div>

          {hasBulkSelection && (
            <div className="sources-bulk-bar" role="region" aria-label="批量操作">
              <div className="sources-bulk-info">
                <span className="sources-bulk-count">
                  已选择 <span className="num">{selectedSources.length}</span> 个来源
                </span>
                <span className="sources-bulk-sub">
                  共 <span className="num">{selectedSources.reduce((sum, item) => sum + item.document_count, 0)}</span> 篇文章
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={Boolean(busy)}
                  onClick={() => setSelectedIds([])}
                >
                  取消选择
                </button>
              </div>
              <div className="sources-bulk-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={Boolean(busy)}
                  onClick={() => {
                    setBatchResetProfile(false);
                    setBatchResetModalOpen(true);
                  }}
                >
                  <span>
                    批量清空（<span className="num">{selectedSources.length}</span>）
                  </span>
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={Boolean(busy)}
                  onClick={() => setBatchDeleteModalOpen(true)}
                >
                  <TrashIcon width={14} height={14} />
                  <span>
                    批量删除（<span className="num">{selectedSources.length}</span>）
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="data-table-wrap">
          {loading ? (
            <div style={{ padding: 20 }}>
              <div className="skeleton-box" style={{ height: 180 }} />
            </div>
          ) : filteredSources.length > 0 ? (
            <table className="modern-table">
              <thead>
                <tr>
                  {canWriteSources && (
                    <th className="source-check-col">
                      <input
                        ref={selectAllRef}
                        type="checkbox"
                        className="source-check-input"
                        checked={allVisibleSelected}
                        disabled={Boolean(busy)}
                        aria-label="全选当前列表来源"
                        onChange={toggleSelectAllVisible}
                      />
                    </th>
                  )}
                  <th aria-sort={sortField === "name" ? (sortDirection === "asc" ? "ascending" : "descending") : "none"}>
                    <button
                      type="button"
                      className={`table-sort-btn ${sortField === "name" ? "is-active" : ""}`}
                      title={
                        sortField !== "name"
                          ? "点击按来源名称升序排序"
                          : sortDirection === "asc"
                            ? "当前按来源名称升序，点击切换降序"
                            : "当前按来源名称降序，点击恢复默认排序"
                      }
                      onClick={() => toggleSort("name")}
                    >
                      <span>来源名称</span>
                      <SortArrows active={sortField === "name"} direction={sortDirection} />
                    </button>
                  </th>
                  <th aria-sort={sortField === "type" ? (sortDirection === "asc" ? "ascending" : "descending") : "none"}>
                    <button
                      type="button"
                      className={`table-sort-btn ${sortField === "type" ? "is-active" : ""}`}
                      title={
                        sortField !== "type"
                          ? "点击按来源类型升序排序"
                          : sortDirection === "asc"
                            ? "当前按来源类型升序，点击切换降序"
                            : "当前按来源类型降序，点击恢复默认排序"
                      }
                      onClick={() => toggleSort("type")}
                    >
                      <span>来源类型</span>
                      <SortArrows active={sortField === "type"} direction={sortDirection} />
                    </button>
                  </th>
                  <th>研究分组</th>
                  <th>收录文章</th>
                  <th>最近同步</th>
                  <th>运行状态</th>
                  <th style={{ textAlign: "right" }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredSources.map((source) => {
                  const isMp2Rss = source.provider === "mp2rss";
                  const isMcp = source.provider === "mcp";
                  const isAutoSync = isMp2Rss || isMcp;
                  const syncingHere = busy.startsWith(`${source.id}:`);
                  const isSyncing = syncingHere || source.provider_status === "syncing";
                  const nextPollAt = source.next_poll_at ? new Date(source.next_poll_at).getTime() : 0;
                  const coolingDown = source.provider_status === "rate_limited" && nextPollAt > now;
                  const meta = !source.enabled
                    ? { label: "已暂停", tone: "neutral" as const }
                    : SOURCE_STATUS_META[source.provider_status] ?? {
                        label: source.provider_status,
                        tone: "amber" as const,
                      };
                  const avatarColor = source.group_color || (isMcp ? "#4f46e5" : isMp2Rss ? "#0f6e5d" : "#879691");
                  const syncDetail = source.last_error?.trim() ?? "";
                  const isErrorStatus =
                    source.provider_status === "degraded" || source.provider_status === "auth_required";
                  const isWarningStatus = source.provider_status === "rate_limited";
                  const detailBtnTone =
                    !syncDetail || !source.enabled || source.provider_status === "syncing"
                      ? ""
                      : isErrorStatus
                        ? "danger"
                        : "warn";

                  const isSelected = selectedIdSet.has(source.id);
                  const typeMeta = getSourceTypeMeta(source);

                  return (
                    <tr key={source.id} className={isSelected ? "is-selected" : undefined}>
                      {canWriteSources && (
                        <td className="source-check-col">
                          <input
                            type="checkbox"
                            className="source-check-input"
                            checked={isSelected}
                            disabled={Boolean(busy)}
                            aria-label={`选择 ${source.name}`}
                            onChange={() => toggleSelectSource(source.id)}
                          />
                        </td>
                      )}
                      <td>
                        <div className="source-identity">
                          <span className="source-avatar" style={{ background: avatarColor }}>
                            {isMcp ? <GlobeIcon width={16} height={16} /> : source.name.slice(0, 1)}
                          </span>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                              <button
                                type="button"
                                className="source-name-trigger"
                                title="查看来源详细信息"
                                onClick={() => setInfoSourceId(source.id)}
                              >
                                {source.name}
                              </button>
                              {isMcp && source.profile_status === "pending" && (
                                <span
                                  className="badge badge-amber"
                                  style={{ padding: "0 7px", fontSize: 11.5 }}
                                  title="等待数字员工首次同步探查并生成站点技能"
                                >
                                  待探查
                                </span>
                              )}
                            </div>
                            {isMcp && source.site_url && (
                              <a
                                href={source.site_url}
                                target="_blank"
                                rel="noreferrer"
                                className="source-url-link"
                              >
                                <span>{source.site_url.replace(/^https?:\/\//, "")}</span>
                                <ExternalIcon width={11} height={11} />
                              </a>
                            )}
                          </div>
                        </div>
                      </td>

                      <td style={{ whiteSpace: "nowrap" }}>
                        <span
                          className={`badge badge-${typeMeta.tone}`}
                          style={{ padding: "0 8px", fontSize: 12 }}
                          title={typeMeta.title}
                        >
                          {typeMeta.label}
                        </span>
                      </td>

                      <td>
                        <select
                          className="inline-select"
                          aria-label={`${source.name} 分组`}
                          disabled={!canWriteSources}
                          value={source.group_id ?? ""}
                          onChange={(event) => {
                            const nextGroupId = event.target.value || null;
                            const nextGroupName = groups.find((g) => g.id === nextGroupId)?.name ?? "未分组";
                            void patchSource(
                              source,
                              { groupId: nextGroupId },
                              `已将「${source.name}」移至「${nextGroupName}」`,
                            );
                          }}
                        >
                          <option value="">未分组</option>
                          {groups.map((group) => (
                            <option key={group.id} value={group.id}>
                              {group.name}
                            </option>
                          ))}
                        </select>
                      </td>

                      <td>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm num"
                          style={{ padding: "0 6px", color: "var(--primary)" }}
                          onClick={() => navigate("articles", { source: source.id })}
                        >
                          {source.document_count} 篇
                        </button>
                      </td>

                      <td style={{ color: "var(--ink-2)", whiteSpace: "nowrap" }}>
                        {isAutoSync ? (
                          <div className="source-last-sync-cell">
                            <span
                              className="num"
                              title={source.last_success_at ? formatDate(source.last_success_at) : undefined}
                            >
                              {relativeTime(source.last_success_at)}
                            </span>
                            {source.last_success_at && typeof source.last_sync_created === "number" && (
                              <span
                                className={`source-sync-delta num ${
                                  source.last_sync_created > 0 ? "positive" : "zero"
                                }`}
                                title={`最新一次成功同步新增 ${source.last_sync_created} 篇文章`}
                              >
                                {source.last_sync_created > 0
                                  ? `新增 ${source.last_sync_created} 篇`
                                  : "无新增"}
                              </span>
                            )}
                          </div>
                        ) : (
                          "手动导入"
                        )}
                      </td>

                      <td>
                        <div className="source-status-cell">
                          {isAutoSync && !source.enabled && canWriteSources ? (
                            <button
                              type="button"
                              style={{ border: 0, background: "transparent", padding: 0 }}
                              disabled={Boolean(busy)}
                              title="点击恢复自动采集"
                              onClick={() =>
                                void patchSource(
                                  source,
                                  { enabled: true },
                                  `已恢复「${source.name}」自动采集`,
                                )
                              }
                            >
                              <span className={`badge badge-${meta.tone}`}>
                                {meta.label}
                              </span>
                            </button>
                          ) : (
                            <span className={`badge badge-${meta.tone}`}>
                              {meta.tone !== "neutral" && <i className="badge-dot" />}
                              {meta.label}
                            </span>
                          )}
                          {syncDetail && (
                            <button
                              type="button"
                              className={`source-detail-btn ${detailBtnTone}`}
                              title="查看最近同步详情"
                              aria-label={`查看 ${source.name} 的同步详情`}
                              onClick={() => setDetailSourceId(source.id)}
                            >
                              {source.enabled && (isErrorStatus || isWarningStatus) ? (
                                <AlertIcon width={12} height={12} />
                              ) : (
                                <InfoIcon width={12} height={12} />
                              )}
                              <span>详情</span>
                            </button>
                          )}
                        </div>
                      </td>

                      <td>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 4, whiteSpace: "nowrap" }}>
                          {isAutoSync && canWriteSources && (
                            <button
                              type="button"
                              className="btn btn-soft btn-sm"
                              disabled={Boolean(busy) || coolingDown || isSyncing}
                              title={isMcp ? "重置到期时间，通知数字员工下次轮询优先采集" : "立即拉取最新文章"}
                              onClick={() => void syncSource(source)}
                            >
                              {isSyncing
                                ? isMcp
                                  ? "采集中"
                                  : "同步中"
                                : coolingDown
                                  ? "冷却中"
                                  : isMcp
                                    ? "立即采集"
                                    : "同步"}
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            title="查看来源详细信息与采集配置"
                            onClick={() => setInfoSourceId(source.id)}
                          >
                            详情
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => onOpenTimeline?.(source.id)}
                          >
                            时间线
                          </button>
                          {canWriteSources && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              disabled={Boolean(busy) || (!isMcp && source.provider_status === "syncing")}
                              title="清空该来源已收录的文章并重置同步状态"
                              onClick={() => {
                                setResetProfile(false);
                                setResetSourceId(source.id);
                              }}
                            >
                              清空
                            </button>
                          )}
                          {canWriteSources && (
                            <button
                              type="button"
                              className="icon-btn danger"
                              disabled={Boolean(busy)}
                              title="移除来源"
                              aria-label={`移除 ${source.name}`}
                              onClick={() => void deleteSource(source)}
                            >
                              <TrashIcon />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <div style={{ padding: "48px 24px", textAlign: "center", color: "var(--ink-3)" }}>
              <strong style={{ display: "block", fontSize: 15, color: "var(--ink)", marginBottom: 6 }}>
                {sources.length ? "当前筛选条件下暂无来源" : "还没有已登记的订阅源"}
              </strong>
              <span>
                {sources.length
                  ? "尝试切换顶部分组或清空搜索关键词。"
                  : "可点击右上角「添加公众号」通过 Mp2RSS 订阅，或点击「添加网站来源」接入由 Octop 数字员工采集的行业网站。"}
              </span>
            </div>
          )}
        </div>
      </section>

      {/* Add Source Modal (WeChat MP / MCP Web Site) */}
      {addModalOpen && (
        <Modal
          title={addTab === "web" ? "添加网站来源（MCP 数字员工）" : "添加公众号订阅"}
          onClose={() => setAddModalOpen(false)}
          footer={(
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setAddModalOpen(false)}>
                取消
              </button>
              <button
                type="submit"
                form={addTab === "web" ? "add-web-source-form" : "add-mp2rss-form"}
                className="btn btn-primary"
                disabled={busy === "add-mp2rss" || busy === "add-web"}
              >
                {addTab === "web"
                  ? busy === "add-web"
                    ? "登记中…"
                    : "确认添加网站"
                  : busy === "add-mp2rss"
                    ? "登记中…"
                    : "确认添加订阅"}
              </button>
            </>
          )}
        >
          <div className="modal-tabs" role="tablist" aria-label="来源类型">
            <button
              type="button"
              role="tab"
              aria-selected={addTab === "mp2rss"}
              className={`modal-tab ${addTab === "mp2rss" ? "active" : ""}`}
              onClick={() => setAddTab("mp2rss")}
            >
              微信公众号（Mp2RSS）
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={addTab === "web"}
              className={`modal-tab ${addTab === "web" ? "active" : ""}`}
              onClick={() => setAddTab("web")}
            >
              行业网站（MCP 数字员工）
            </button>
          </div>

          {addTab === "mp2rss" ? (
            <form
              id="add-mp2rss-form"
              onSubmit={(event) => void addMp2RssSource(event)}
              style={{ display: "flex", flexDirection: "column", gap: 14 }}
            >
              <div>
                <label className="field-label" htmlFor="add-source-url">
                  任意一篇该公众号的文章链接
                </label>
                <input
                  id="add-source-url"
                  className="input"
                  type="url"
                  required
                  autoFocus
                  disabled={busy === "add-mp2rss"}
                  value={articleUrl}
                  onChange={(event) => setArticleUrl(event.target.value)}
                  placeholder="https://mp.weixin.qq.com/s/..."
                />
                <small className="field-hint">
                  系统将调用 Mp2RSS 识别并登记整号订阅（不抓取该示例文章）。Mp2RSS 首次订阅仅收录后续新文章，通常发文后 2–3 小时内可同步；历史文章可前往「文章资料库」点击「批量导入文章」补录。
                </small>
              </div>

              <div>
                <label className="field-label" htmlFor="add-source-group">归入研究分组</label>
                <select
                  id="add-source-group"
                  className="select"
                  value={newSourceGroup}
                  onChange={(event) => setNewSourceGroup(event.target.value)}
                >
                  <option value="">未分组</option>
                  {groups.map((group) => (
                    <option key={group.id} value={group.id}>
                      {group.name}
                    </option>
                  ))}
                </select>
                <small className="field-hint">
                  新订阅将按当前公众号全局同步频率（{formatPollIntervalPhrase(globalPollIntervalSec)}）自动检查更新。
                </small>
              </div>
            </form>
          ) : (
            <form
              id="add-web-source-form"
              onSubmit={(event) => void addWebSource(event)}
              style={{ display: "flex", flexDirection: "column", gap: 14 }}
            >
              <div>
                <label className="field-label" htmlFor="add-web-url">
                  网站或栏目入口 URL
                </label>
                <input
                  id="add-web-url"
                  className="input"
                  type="url"
                  required
                  autoFocus
                  disabled={busy === "add-web"}
                  value={webSiteUrl}
                  onChange={(event) => setWebSiteUrl(event.target.value)}
                  placeholder="https://news.foodmate.net/ 或 https://news.foodmate.net/yujing/"
                />
                <small className="field-hint">
                  支持按整站或细分栏目路径分别登记，归属当前工作空间独占。首次采集时数字员工会自动探查 RSS/列表结构并写回站点画像。
                </small>
              </div>

              <div>
                <label className="field-label" htmlFor="add-web-name">来源显示名称（可选）</label>
                <input
                  id="add-web-name"
                  className="input"
                  maxLength={64}
                  disabled={busy === "add-web"}
                  value={webSiteName}
                  onChange={(event) => setWebSiteName(event.target.value)}
                  placeholder="留空则探查后自动识别，如：食品伙伴网"
                />
                <small className="field-hint">
                  留空时探查前暂以域名占位，数字员工完成站点探查后会自动更新为网站实际显示名称（默认中文名）；若手动填写则优先保留你的自定义名称。
                </small>
              </div>

              <div className="form-grid-2">
                <div>
                  <label className="field-label" htmlFor="add-web-group">归入研究分组</label>
                  <select
                    id="add-web-group"
                    className="select"
                    value={newSourceGroup}
                    onChange={(event) => setNewSourceGroup(event.target.value)}
                  >
                    <option value="">未分组</option>
                    {groups.map((group) => (
                      <option key={group.id} value={group.id}>
                        {group.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="field-label" htmlFor="add-web-interval">计划采集频率</label>
                  <select
                    id="add-web-interval"
                    className="select"
                    value={webPollIntervalSec}
                    onChange={(event) => setWebPollIntervalSec(Number(event.target.value))}
                  >
                    {WEB_POLL_INTERVAL_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {canManageTokens && (
                <div className="inline-alert info" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <span>需在「系统配置 → MCP 服务令牌」签发令牌并配置到本空间 Octop 数字员工。</span>
                  <button
                    type="button"
                    className="btn btn-soft btn-sm"
                    onClick={() => {
                      setAddModalOpen(false);
                      navigate("settings", { tab: "tokens" });
                    }}
                  >
                    去管理服务令牌 →
                  </button>
                </div>
              )}
            </form>
          )}
        </Modal>
      )}

      {/* Group Manager Modal */}
      {groupModalOpen && (
        <Modal
          title="管理研究分组"
          onClose={() => {
            setGroupModalOpen(false);
            setEditingGroupId("");
          }}
          footer={(
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setGroupModalOpen(false);
                setEditingGroupId("");
              }}
            >
              完成
            </button>
          )}
        >
          <form onSubmit={(event) => void handleCreateGroup(event)} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                className="input"
                value={newGroupName}
                onChange={(event) => setNewGroupName(event.target.value)}
                placeholder="输入新研究分组名称，例如：半导体产业链…"
              />
              <button type="submit" className="btn btn-primary" disabled={busy === "create-group" || !newGroupName.trim()}>
                创建
              </button>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{ fontSize: 12.5, color: "var(--ink-3)" }}>分组色标：</span>
              <div className="color-swatches">
                {GROUP_COLOR_SWATCHES.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    className={`color-swatch ${newGroupColor === hex ? "selected" : ""}`}
                    style={{ background: hex }}
                    aria-label={`选择颜色 ${hex}`}
                    onClick={() => setNewGroupColor(hex)}
                  />
                ))}
              </div>
            </div>
          </form>

          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 4 }}>
            {groups.map((group) => (
              <div
                key={group.id}
                style={{
                  padding: "10px 12px",
                  border: "1px solid var(--border)",
                  borderRadius: 9,
                  background: "var(--surface-subtle)",
                }}
              >
                {editingGroupId === group.id ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <div style={{ display: "flex", gap: 8 }}>
                      <input
                        className="input"
                        value={editingGroupName}
                        onChange={(event) => setEditingGroupName(event.target.value)}
                        autoFocus
                      />
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={busy === `edit-group:${group.id}`}
                        onClick={() => void handleSaveGroupEdit(group.id)}
                      >
                        保存
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => setEditingGroupId("")}
                      >
                        取消
                      </button>
                    </div>
                    <div className="color-swatches">
                      {GROUP_COLOR_SWATCHES.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          className={`color-swatch ${editingGroupColor === hex ? "selected" : ""}`}
                          style={{ background: hex }}
                          onClick={() => setEditingGroupColor(hex)}
                        />
                      ))}
                    </div>
                  </div>
                ) : (
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <span style={{ width: 12, height: 12, borderRadius: "50%", background: group.color }} />
                      <strong>{group.name}</strong>
                      <span className="badge badge-neutral num">{group.source_count} 个来源</span>
                    </div>
                    <div style={{ display: "flex", gap: 4 }}>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          setEditingGroupId(group.id);
                          setEditingGroupName(group.name);
                          setEditingGroupColor(group.color || GROUP_COLOR_SWATCHES[0]);
                        }}
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger-ghost btn-sm"
                        disabled={Boolean(busy)}
                        onClick={() => void handleDeleteGroup(group)}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
            {!groups.length && (
              <div style={{ textAlign: "center", padding: "16px 0", fontSize: 13, color: "var(--ink-3)" }}>
                暂未创建分组
              </div>
            )}
          </div>
        </Modal>
      )}

      {/* Sync Details Modal */}
      {detailSource && (() => {
        const isDetailMp2Rss = detailSource.provider === "mp2rss";
        const isDetailMcp = detailSource.provider === "mcp";
        const isDetailAutoSync = isDetailMp2Rss || isDetailMcp;
        const detailMeta = !detailSource.enabled
          ? { label: "已暂停", tone: "neutral" as const }
          : SOURCE_STATUS_META[detailSource.provider_status] ?? {
              label: detailSource.provider_status,
              tone: "amber" as const,
            };
        const detailText = detailSource.last_error?.trim() ?? "";
        const isDetailError =
          detailSource.enabled &&
          (detailSource.provider_status === "degraded" || detailSource.provider_status === "auth_required");
        const isDetailWarn =
          detailSource.enabled &&
          detailSource.provider_status !== "syncing" &&
          (detailSource.provider_status === "rate_limited" ||
            (detailSource.provider_status === "active" && Boolean(detailText)));
        const showErrorTime =
          Boolean(detailSource.last_error_at) &&
          detailSource.provider_status !== "active" &&
          detailSource.provider_status !== "syncing";

        return (
          <Modal
            title={`同步详情 · ${detailSource.name}`}
            wide
            onClose={() => setDetailSourceId(null)}
            footer={(
              <>
                {detailText && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => void handleCopySyncDetail(detailText)}
                  >
                    <CopyIcon width={14} height={14} />
                    <span>复制详情</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setDetailSourceId(null)}
                >
                  关闭
                </button>
              </>
            )}
          >
            <div className="source-sync-meta-grid">
              <div className="source-sync-meta-item">
                <span className="source-sync-meta-label">运行状态</span>
                <div className="source-sync-meta-value">
                  <span className={`badge badge-${detailMeta.tone}`}>
                    {detailMeta.tone !== "neutral" && <i className="badge-dot" />}
                    {detailMeta.label}
                  </span>
                </div>
              </div>

              <div className="source-sync-meta-item">
                <span className="source-sync-meta-label">来源类型</span>
                <div className="source-sync-meta-value">
                  <span>{isDetailMcp ? "行业网站" : isDetailMp2Rss ? "微信公众号" : "手动来源"}</span>
                </div>
              </div>

              <div className="source-sync-meta-item">
                <span className="source-sync-meta-label">最近成功同步</span>
                <div className="source-sync-meta-value num">
                  {detailSource.last_success_at ? (
                    <>
                      <span>
                        {formatDate(detailSource.last_success_at)}（{relativeTime(detailSource.last_success_at)}）
                      </span>
                      {typeof detailSource.last_sync_created === "number" && (
                        <span
                          className={`badge ${
                            detailSource.last_sync_created > 0 ? "badge-emerald" : "badge-neutral"
                          }`}
                          style={{ padding: "0 7px", fontSize: 11.5 }}
                        >
                          {detailSource.last_sync_created > 0
                            ? `新增 ${detailSource.last_sync_created} 篇`
                            : "无新增"}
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
                    {formatDate(detailSource.last_error_at)}（{relativeTime(detailSource.last_error_at)}）
                  </div>
                </div>
              ) : isDetailAutoSync && detailSource.enabled && detailSource.next_poll_at ? (
                <div className="source-sync-meta-item">
                  <span className="source-sync-meta-label">下次计划同步</span>
                  <div className="source-sync-meta-value num">
                    {formatDate(detailSource.next_poll_at)}
                  </div>
                </div>
              ) : isDetailAutoSync ? (
                <div className="source-sync-meta-item">
                  <span className="source-sync-meta-label">同步频率</span>
                  <div className="source-sync-meta-value">
                    {formatPollIntervalPhrase(detailSource.poll_interval_sec)}
                  </div>
                </div>
              ) : null}
            </div>

            {isDetailMcp && detailSource.site_name && detailSource.site_name !== detailSource.name && (
              <div className="source-sync-url-row">
                <span className="source-sync-meta-label">识别站名</span>
                <span style={{ fontSize: 13, color: "var(--ink)", fontWeight: 500 }}>
                  {detailSource.site_name}
                </span>
              </div>
            )}

            {isDetailMcp && detailSource.site_url && (
              <div className="source-sync-url-row">
                <span className="source-sync-meta-label">入口地址</span>
                <a
                  href={detailSource.site_url}
                  target="_blank"
                  rel="noreferrer"
                  className="source-sync-url-anchor"
                >
                  <span>{detailSource.site_url}</span>
                  <ExternalIcon width={12} height={12} />
                </a>
              </div>
            )}

            <div className="source-sync-detail-section">
              <div className="source-sync-detail-head">
                <label className="field-label" style={{ marginBottom: 0 }}>
                  {isDetailError || detailSource.provider_status === "rate_limited"
                    ? "异常诊断详情"
                    : "最近同步说明"}
                </label>
              </div>
              {detailText ? (
                <div
                  className={`source-sync-detail-box ${
                    isDetailError ? "danger" : isDetailWarn ? "warn" : "neutral"
                  }`}
                >
                  {detailText}
                </div>
              ) : (
                <div className="source-sync-detail-empty">
                  最近一次同步未附带额外说明或异常信息。
                </div>
              )}
            </div>
          </Modal>
        );
      })()}

      {/* Dedicated Source Information Drawer */}
      {infoSource && (() => {
        const isInfoMp2Rss = infoSource.provider === "mp2rss";
        const isInfoMcp = infoSource.provider === "mcp" || infoSource.platform === "web_site";
        const isInfoAutoSync = isInfoMp2Rss || isInfoMcp;
        const infoTypeMeta = getSourceTypeMeta(infoSource);
        const infoStatusMeta = !infoSource.enabled
          ? { label: "已暂停", tone: "neutral" as const }
          : SOURCE_STATUS_META[infoSource.provider_status] ?? {
              label: infoSource.provider_status,
              tone: "amber" as const,
            };
        const profile = infoSource.provider_config ?? null;
        const profileChannels = Array.isArray(profile?.channels) ? profile.channels : [];
        const profileStrategy = Array.isArray(profile?.strategy) ? profile.strategy : [];
        const profileAllowedHosts = Array.isArray(profile?.allowed_hosts) ? profile.allowed_hosts : [];
        const infoNote = infoSource.last_error?.trim() ?? "";
        const avatarColor = infoSource.group_color || (isInfoMcp ? "#4f46e5" : isInfoMp2Rss ? "#0f6e5d" : "#879691");

        return (
          <Drawer ariaLabel={`来源详细信息 · ${infoSource.name}`} size="narrow" onClose={() => setInfoSourceId(null)}>
            <header className="reader-head">
              <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                <span className="source-avatar" style={{ background: avatarColor }}>
                  {isInfoMcp ? <GlobeIcon width={16} height={16} /> : infoSource.name.slice(0, 1)}
                </span>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                    <h3 style={{ margin: 0, fontSize: 16, color: "var(--ink)" }}>{infoSource.name}</h3>
                    <span className={`badge badge-${infoTypeMeta.tone}`} style={{ padding: "0 7px", fontSize: 11.5 }}>
                      {infoTypeMeta.label}
                    </span>
                  </div>
                  {isInfoMcp && infoSource.site_url && (
                    <span style={{ fontSize: 12, color: "var(--ink-3)", wordBreak: "break-all" }}>
                      {infoSource.site_url.replace(/^https?:\/\//, "")}
                    </span>
                  )}
                </div>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setInfoSourceId(null)}
                aria-label="关闭来源详细信息"
              >
                <CloseIcon />
              </button>
            </header>

            <div className="modal-body" style={{ flex: 1 }}>
              <section className="source-info-section">
                <h4 className="source-info-section-title">基本信息</h4>
                <div className="source-info-card">
                  <div className="source-info-row">
                    <span className="source-info-key">来源类型</span>
                    <span className="source-info-val">
                      <span className={`badge badge-${infoTypeMeta.tone}`} style={{ padding: "0 8px", fontSize: 12 }}>
                        {infoTypeMeta.label}
                      </span>
                    </span>
                  </div>
                  <div className="source-info-row">
                    <span className="source-info-key">研究分组</span>
                    <span className="source-info-val">{infoSource.group_name || "未分组"}</span>
                  </div>
                  <div className="source-info-row">
                    <span className="source-info-key">收录文章</span>
                    <span className="source-info-val num">{infoSource.document_count} 篇</span>
                  </div>
                  {isInfoMcp && infoSource.site_name && infoSource.site_name !== infoSource.name && (
                    <div className="source-info-row">
                      <span className="source-info-key">识别站名</span>
                      <span className="source-info-val">{infoSource.site_name}</span>
                    </div>
                  )}
                  {isInfoMcp && infoSource.site_url && (
                    <div className="source-info-row">
                      <span className="source-info-key">入口地址</span>
                      <span className="source-info-val">
                        <a
                          href={infoSource.site_url}
                          target="_blank"
                          rel="noreferrer"
                          className="source-sync-url-anchor"
                        >
                          <span>{infoSource.site_url}</span>
                          <ExternalIcon width={12} height={12} />
                        </a>
                      </span>
                    </div>
                  )}
                  {infoSource.created_at && (
                    <div className="source-info-row">
                      <span className="source-info-key">接入时间</span>
                      <span className="source-info-val num">{formatDate(infoSource.created_at)}</span>
                    </div>
                  )}
                </div>
              </section>

              {isInfoMcp && (
                <section className="source-info-section">
                  <h4 className="source-info-section-title">站点画像与绑定技能</h4>
                  <div className="source-info-card">
                    <div className="source-info-row">
                      <span className="source-info-key">画像状态</span>
                      <span className="source-info-val">
                        {infoSource.profile_status === "ready" ? (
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
                        {infoSource.skill ? (
                          <>
                            <code className="source-info-code">{infoSource.skill}</code>
                            {infoSource.skill_version && (
                              <span className="badge badge-neutral num" style={{ padding: "0 7px", fontSize: 11.5 }}>
                                v{infoSource.skill_version}
                              </span>
                            )}
                            {infoSource.skill_origin && (
                              <span
                                className={`badge ${
                                  infoSource.skill_origin === "manual" ? "badge-indigo" : "badge-emerald"
                                }`}
                                style={{ padding: "0 7px", fontSize: 11.5 }}
                              >
                                {infoSource.skill_origin === "manual" ? "人工维护" : "自动生成"}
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
                      <span className={`badge badge-${infoStatusMeta.tone}`}>
                        {infoStatusMeta.tone !== "neutral" && <i className="badge-dot" />}
                        {infoStatusMeta.label}
                      </span>
                    </span>
                  </div>
                  {isInfoAutoSync && (
                    <div className="source-info-row">
                      <span className="source-info-key">计划频率</span>
                      <span className="source-info-val">{formatPollIntervalPhrase(infoSource.poll_interval_sec)}</span>
                    </div>
                  )}
                  <div className="source-info-row">
                    <span className="source-info-key">最近成功同步</span>
                    <span className="source-info-val num">
                      {infoSource.last_success_at ? (
                        <>
                          <span>{formatDate(infoSource.last_success_at)}</span>
                          {typeof infoSource.last_sync_created === "number" && (
                            <span
                              className={`badge ${
                                infoSource.last_sync_created > 0 ? "badge-emerald" : "badge-neutral"
                              }`}
                              style={{ padding: "0 7px", fontSize: 11.5 }}
                            >
                              {infoSource.last_sync_created > 0
                                ? `新增 ${infoSource.last_sync_created} 篇`
                                : "无新增"}
                            </span>
                          )}
                        </>
                      ) : (
                        "尚未同步"
                      )}
                    </span>
                  </div>
                  {isInfoAutoSync && infoSource.enabled && infoSource.next_poll_at && (
                    <div className="source-info-row">
                      <span className="source-info-key">下次计划同步</span>
                      <span className="source-info-val num">{formatDate(infoSource.next_poll_at)}</span>
                    </div>
                  )}
                  {infoNote && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingTop: 2 }}>
                      <span className="source-info-key">最近说明 / 诊断</span>
                      <div className="source-sync-detail-box neutral" style={{ maxHeight: 160 }}>
                        {infoNote}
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
                  const id = infoSource.id;
                  setInfoSourceId(null);
                  navigate("articles", { source: id });
                }}
              >
                查看文章
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  const id = infoSource.id;
                  setInfoSourceId(null);
                  onOpenTimeline?.(id);
                }}
              >
                查看时间线
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setInfoSourceId(null)}>
                关闭
              </button>
            </div>
          </Drawer>
        );
      })()}

      {/* Reset Source Data & State Modal */}
      {resetTarget && (() => {
        const isResetMcp = resetTarget.provider === "mcp";
        const isResetMp2Rss = resetTarget.provider === "mp2rss";
        const isResetBusy = busy === `${resetTarget.id}:reset`;
        const canResetProfile =
          isResetMcp && (resetTarget.profile_status === "ready" || Boolean(resetTarget.skill));

        return (
          <Modal
            title={`清空「${resetTarget.name}」的数据与状态`}
            dangerTitle
            onClose={() => {
              if (isResetBusy) return;
              setResetSourceId(null);
              setResetProfile(false);
            }}
            footer={(
              <>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={isResetBusy}
                  onClick={() => {
                    setResetSourceId(null);
                    setResetProfile(false);
                  }}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={isResetBusy}
                  onClick={() => void confirmResetSource(resetTarget)}
                >
                  {isResetBusy ? "清空中…" : "确认清空"}
                </button>
              </>
            )}
          >
            <p className="source-reset-lead">
              此操作将<strong>保留订阅源本身与分组配置</strong>，但会永久清空以下内容且无法撤销：
            </p>
            <ul className="source-reset-list">
              <li>
                删除其下 <strong className="num">{resetTarget.document_count}</strong> 篇已收录文章，以及历史去重回执与删除墓碑记录；
              </li>
              <li>
                重置最近同步时间、最新新增条数、同步游标与异常/限流状态，恢复为初始待采集状态。
              </li>
            </ul>

            {isResetMp2Rss && (
              <p className="source-reset-note">
                若该公众号同时被其他工作空间订阅，为避免影响他人，将仅清空当前空间的文章视图，不重置共享的全局同步状态。
              </p>
            )}

            {canResetProfile && (
              <label className="source-reset-checkbox">
                <input
                  type="checkbox"
                  checked={resetProfile}
                  disabled={isResetBusy}
                  onChange={(event) => setResetProfile(event.target.checked)}
                />
                <div>
                  <strong>同时重置站点画像与技能绑定</strong>
                  <small>
                    勾选后将清空已探查的频道/选择器配置、技能绑定
                    {resetTarget.skill ? `（${resetTarget.skill}）` : ""}
                    及自动识别的网站名称，恢复为「待探查」状态。
                  </small>
                </div>
              </label>
            )}
          </Modal>
        );
      })()}

      {/* Batch Reset Sources Confirmation Modal */}
      {batchResetModalOpen && selectedSources.length > 0 && (() => {
        const isBatchBusy = busy === "batch:reset";
        const totalDocs = selectedSources.reduce((sum, item) => sum + item.document_count, 0);
        const mcpTargets = selectedSources.filter((item) => item.provider === "mcp");
        const mp2rssTargets = selectedSources.filter((item) => item.provider === "mp2rss");
        const syncingMp2RssTargets = mp2rssTargets.filter((item) => item.provider_status === "syncing");

        return (
          <Modal
            title={`批量清空 ${selectedSources.length} 个订阅源`}
            onClose={() => {
              if (isBatchBusy) return;
              setBatchResetModalOpen(false);
              setBatchResetProfile(false);
            }}
            footer={(
              <>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={isBatchBusy}
                  onClick={() => {
                    setBatchResetModalOpen(false);
                    setBatchResetProfile(false);
                  }}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={isBatchBusy}
                  onClick={() => void confirmBatchReset()}
                >
                  {isBatchBusy ? "批量清空中…" : `确认清空（${selectedSources.length} 个）`}
                </button>
              </>
            )}
          >
            <p className="source-reset-lead">
              此操作将<strong>保留所选订阅源本身与分组配置</strong>，但会永久清空以下内容且无法撤销：
            </p>
            <ul className="source-reset-list">
              <li>
                删除所选 <strong className="num">{selectedSources.length}</strong> 个来源下共{" "}
                <strong className="num">{totalDocs}</strong> 篇已收录文章，以及历史去重回执与删除墓碑记录；
              </li>
              <li>
                重置最近同步时间、最新新增条数、同步游标与异常/限流状态，恢复为初始待采集状态。
              </li>
            </ul>

            <div className="source-bulk-target-list" aria-label="将要清空的订阅源">
              {selectedSources.map((item) => {
                const isItemMcp = item.provider === "mcp";
                const isItemSyncing = !isItemMcp && item.provider_status === "syncing";
                return (
                  <div key={item.id} className="source-bulk-target-item">
                    <span className="source-bulk-target-name" title={item.name}>{item.name}</span>
                    <span className="source-bulk-target-meta">
                      {isItemSyncing && <span className="badge badge-amber" style={{ padding: "0 6px", fontSize: 11 }}>同步中</span>}
                      <span className="num">{item.document_count} 篇</span>
                    </span>
                  </div>
                );
              })}
            </div>

            {syncingMp2RssTargets.length > 0 && (
              <div className="inline-alert warn">
                <span>
                  其中 <strong className="num">{syncingMp2RssTargets.length}</strong> 个公众号正在同步中，执行时将被跳过，其余来源不受影响。
                </span>
              </div>
            )}

            {mcpTargets.length > 0 && (
              <label className="source-reset-checkbox">
                <input
                  type="checkbox"
                  checked={batchResetProfile}
                  disabled={isBatchBusy}
                  onChange={(event) => setBatchResetProfile(event.target.checked)}
                />
                <div>
                  <strong>同时重置站点画像与技能绑定</strong>
                  <small>
                    仅对所选的 <span className="num">{mcpTargets.length}</span> 个网站来源生效：清空已探查的频道/选择器配置、技能绑定及自动识别的网站名称，恢复为「待探查」状态。
                  </small>
                </div>
              </label>
            )}
          </Modal>
        );
      })()}

      {/* Batch Delete Sources Confirmation Modal */}
      {batchDeleteModalOpen && selectedSources.length > 0 && (() => {
        const isBatchBusy = busy === "batch:delete";
        const totalDocs = selectedSources.reduce((sum, item) => sum + item.document_count, 0);
        const mp2rssCount = selectedSources.filter((item) => item.provider === "mp2rss").length;
        const mcpCount = selectedSources.filter((item) => item.provider === "mcp").length;

        return (
          <Modal
            title={`批量删除 ${selectedSources.length} 个订阅源`}
            onClose={() => {
              if (isBatchBusy) return;
              setBatchDeleteModalOpen(false);
            }}
            footer={(
              <>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={isBatchBusy}
                  onClick={() => setBatchDeleteModalOpen(false)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={isBatchBusy}
                  onClick={() => void confirmBatchDelete()}
                >
                  {isBatchBusy ? "批量删除中…" : `确认删除（${selectedSources.length} 个）`}
                </button>
              </>
            )}
          >
            <p className="source-reset-lead">
              确定永久删除以下 <strong className="num">{selectedSources.length}</strong> 个订阅源吗？此操作无法撤销：
            </p>
            <ul className="source-reset-list">
              <li>
                永久移除所选来源订阅配置，并删除其下共 <strong className="num">{totalDocs}</strong> 篇本地文章；
              </li>
              {mp2rssCount > 0 && (
                <li>
                  包含 <strong className="num">{mp2rssCount}</strong> 个公众号：若无其他工作空间订阅，将同时在 Mp2RSS 取消订阅；
                </li>
              )}
              {mcpCount > 0 && (
                <li>
                  包含 <strong className="num">{mcpCount}</strong> 个网站来源：仅删除当前工作空间的来源配置，不影响其他空间。
                </li>
              )}
            </ul>

            <div className="source-bulk-target-list" aria-label="将要删除的订阅源">
              {selectedSources.map((item) => (
                <div key={item.id} className="source-bulk-target-item">
                  <span className="source-bulk-target-name" title={item.name}>{item.name}</span>
                  <span className="source-bulk-target-meta">
                    <span>{item.provider === "mcp" ? "网站" : item.provider === "mp2rss" ? "公众号" : "手动"}</span>
                    <span className="num">{item.document_count} 篇</span>
                  </span>
                </div>
              ))}
            </div>
          </Modal>
        );
      })()}
        </>
      )}
    </div>
  );
}
