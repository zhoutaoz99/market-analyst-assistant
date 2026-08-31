"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { api, relativeTime, streamApi } from "../lib/api";
import { Group, RssSubscription, Source } from "../lib/types";

interface SyncResult {
  status: "success" | "rate_limited";
  created: number;
  updated: number;
  duplicated: number;
  ignored?: number;
  summarized?: number;
  summary_failed?: number;
  message?: string;
}

interface DeleteSourceResult {
  deleted: true;
  deleted_documents: number;
  provider_deleted: boolean | null;
}

type RssProgressStage = "validating" | "discovering" | "fetching" | "ingesting" | "summarizing";

interface RssProgressState {
  stage: RssProgressStage;
  completed: number;
  total: number;
}

interface RssCreateResult {
  initial_sync: SyncResult | { status: "failed"; message: string };
}

type RssCreateStreamEvent =
  | { type: "connected" }
  | ({ type: "progress" } & RssProgressState)
  | { type: "done"; source: RssCreateResult }
  | { type: "error"; message: string };

function syncCounts(result: SyncResult) {
  const counts = `新增 ${result.created}，更新 ${result.updated}，去重 ${result.duplicated}`;
  const ignored = result.ignored ? `，保留已删除 ${result.ignored}` : "";
  const summaries = result.summarized ? `，生成摘要 ${result.summarized}` : "";
  const failed = result.summary_failed ? `，摘要失败 ${result.summary_failed}` : "";
  return `${counts}${ignored}${summaries}${failed}`;
}

const statusLabels: Record<string, string> = {
  active: "同步正常",
  manual: "手动来源",
  syncing: "采集中",
  rate_limited: "微信限流",
  auth_required: "需要授权",
  degraded: "同步异常",
};

export function SourcesView({ onOpenTimeline }: { onOpenTimeline?: (sourceId: string) => void }) {
  const [groups, setGroups] = useState<Group[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [rssSubscriptions, setRssSubscriptions] = useState<RssSubscription[]>([]);
  const [selectedGroup, setSelectedGroup] = useState("");
  const [groupName, setGroupName] = useState("");
  const [rssUrl, setRssUrl] = useState("");
  const [rssName, setRssName] = useState("");
  const [showGroupForm, setShowGroupForm] = useState(false);
  const [busy, setBusy] = useState("");
  const [rssProgress, setRssProgress] = useState<RssProgressState | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [message, setMessage] = useState<{ type: "ok" | "warning" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [nextGroups, nextSources, nextRssSubscriptions] = await Promise.all([
        api<Group[]>("/v1/groups"),
        api<Source[]>("/v1/sources"),
        api<RssSubscription[]>("/v1/sources/rss"),
      ]);
      setGroups(nextGroups); setSources(nextSources); setRssSubscriptions(nextRssSubscriptions);
    } catch (error) { setMessage({ type: "error", text: (error as Error).message }); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (![...sources, ...rssSubscriptions].some((source) => source.provider_status === "syncing")) return;
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [load, rssSubscriptions, sources]);

  async function createGroup(event: FormEvent) {
    event.preventDefault();
    if (!groupName.trim()) return;
    try {
      await api("/v1/groups", { method: "POST", body: JSON.stringify({ name: groupName, color: "#178f7a" }) });
      setGroupName(""); setShowGroupForm(false); await load();
      setMessage({ type: "ok", text: "分组已创建。" });
    } catch (error) { setMessage({ type: "error", text: (error as Error).message }); }
  }

  async function addRssSource(event: FormEvent) {
    event.preventDefault();
    if (!rssUrl.trim()) return;
    setBusy("add-rss"); setMessage(null);
    setRssProgress({ stage: "validating", completed: 0, total: 1 });
    try {
      let createdSource: RssCreateResult | undefined;
      await streamApi<RssCreateStreamEvent>("/v1/sources/rss/stream", {
        method: "POST",
        body: JSON.stringify({
          feedUrl: rssUrl.trim(),
          name: rssName.trim() || undefined,
          groupId: selectedGroup || undefined,
          pollIntervalSec: 300,
        }),
      }, (streamEvent) => {
        if (streamEvent.type === "progress") setRssProgress(streamEvent);
        if (streamEvent.type === "done") createdSource = streamEvent.source;
        if (streamEvent.type === "error") throw new Error(streamEvent.message);
      });
      if (!createdSource) throw new Error("RSS 添加流程意外中断，请检查订阅列表后重试");
      setRssUrl(""); setRssName("");
      const initialSync = createdSource.initial_sync;
      if (initialSync.status === "failed") {
        setMessage({ type: "warning", text: `RSS 订阅已添加，但首次同步失败：${initialSync.message}。可在订阅列表中重试。` });
      } else {
        const counts = syncCounts(initialSync);
        setMessage(initialSync.status === "rate_limited"
          ? { type: "warning", text: `RSS 订阅已添加并同步缓存（${counts}），但微信正在限流。` }
          : { type: "ok", text: `RSS 订阅已添加，首次同步完成：${counts}。` });
      }
      await load();
    } catch (error) { setMessage({ type: "error", text: (error as Error).message }); }
    finally { setBusy(""); setRssProgress(null); }
  }

  async function patchSource(id: string, body: Record<string, unknown>) {
    try { await api(`/v1/sources/${id}`, { method: "PATCH", body: JSON.stringify(body) }); await load(); }
    catch (error) { setMessage({ type: "error", text: (error as Error).message }); }
  }

  async function deleteSource(source: Source) {
    const isRssSubscription = source.provider === "rss";
    const deleteTarget = isRssSubscription ? `订阅「${source.name}」` : `来源「${source.name}」`;
    const articleWarning = !isRssSubscription && source.document_count
      ? `，并永久删除其下 ${source.document_count} 篇本地文章`
      : "";
    if (!window.confirm(`确定删除${deleteTarget}${articleWarning}吗？`)) return;

    setBusy(`${source.id}:delete`); setMessage(null);
    try {
      const result = await api<DeleteSourceResult>(`/v1/sources/${source.id}`, { method: "DELETE" });
      setMessage({
        type: "ok",
        text: `已删除${deleteTarget}${result.deleted_documents ? `及 ${result.deleted_documents} 篇文章` : ""}。`,
      });
      await load();
    } catch (error) {
      setMessage({ type: "error", text: (error as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function syncSource(source: Source) {
    setBusy(`${source.id}:latest`); setMessage(null);
    setSources((current) => current.map((item) => item.id === source.id
      ? { ...item, provider_status: "syncing", last_error: undefined }
      : item));
    setRssSubscriptions((current) => current.map((item) => item.id === source.id
      ? { ...item, provider_status: "syncing", last_error: undefined }
      : item));
    try {
      const result = await api<SyncResult>(`/v1/sources/${source.id}/sync`, { method: "POST" });
      const counts = syncCounts(result);
      setMessage(result.status === "rate_limited"
        ? { type: "warning", text: `${source.name} 已同步缓存（${counts}），但微信正在限流，已冷却 2 小时。` }
        : { type: "ok", text: `${source.name} 同步完成：${counts}。` });
    } catch (error) { setMessage({ type: "error", text: (error as Error).message }); }
    finally { setBusy(""); await load(); }
  }

  return (
    <div className="page-stack">
      <section className="section-intro">
        <div><p className="eyebrow">SOURCE REGISTRY</p><h2>按研究主题组织公众号</h2><p>分组用于文章筛选和报告范围；每个来源独立错峰同步。</p></div>
        <button
          className="secondary"
          onClick={() => {
            if (showGroupForm) setGroupName("");
            setShowGroupForm((value) => !value);
          }}
        >{showGroupForm ? "取消新建" : "＋ 新建分组"}</button>
      </section>

      {message && <div className={`notice ${message.type}`}>{message.text}<button onClick={() => setMessage(null)}>×</button></div>}

      {showGroupForm && (
        <form className="inline-form panel" onSubmit={createGroup}>
          <label><span>分组名称</span><input autoFocus value={groupName} onChange={(event) => setGroupName(event.target.value)} placeholder="例如：半导体产业链" /></label>
          <button className="secondary" type="button" onClick={() => { setGroupName(""); setShowGroupForm(false); }}>取消</button>
          <button className="primary" type="submit">创建分组</button>
        </form>
      )}

      <section className="group-ribbon">
        <div className="group-chip all"><i />全部来源 <b>{sources.length}</b></div>
        {groups.map((group) => <div className="group-chip" key={group.id}><i style={{ background: group.color }} />{group.name}<b>{group.source_count}</b></div>)}
      </section>

      <section className="panel add-source-panel rss-source-panel">
        <div className="panel-heading">
          <div><p className="eyebrow">RSS DISCOVERY</p><h3>添加聚合 RSS 订阅</h3></div>
          <span className="step-badge">item.author 作为公众号名称</span>
        </div>
        <form className="rss-source-form" onSubmit={addRssSource} aria-busy={busy === "add-rss"}>
          <label><span>聚合 RSS 地址</span><input type="url" required disabled={busy === "add-rss"} value={rssUrl} onChange={(event) => setRssUrl(event.target.value)} placeholder="https://example.com/api/rss/all?token=..." /></label>
          <label><span>订阅名称（可选）</span><input disabled={busy === "add-rss"} value={rssName} onChange={(event) => setRssName(event.target.value)} placeholder="仅用于标识该聚合订阅" /></label>
          <label><span>归入分组</span><select disabled={busy === "add-rss"} value={selectedGroup} onChange={(event) => setSelectedGroup(event.target.value)}><option value="">未分组</option>{groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label>
          <button className="primary" disabled={busy === "add-rss"}>{busy === "add-rss" && rssProgress ? `添加中 ${rssProgressView(rssProgress).percent}%` : "添加 RSS 订阅"}</button>
        </form>
        {busy === "add-rss" && rssProgress && <RssImportProgress progress={rssProgress} />}
        <p className="rss-source-help">只支持聚合 Feed。每个 item 的 author 用作公众号名称和匹配键；RSS 正文不会入库，系统会重新访问微信原文并沿用现有解析、去重和摘要流程。</p>
      </section>

      <section className="panel table-panel">
        <div className="panel-heading"><div><p className="eyebrow">RSS MANAGEMENT</p><h3>RSS 订阅管理</h3></div><span>{rssSubscriptions.filter((item) => item.enabled).length} 个启用</span></div>
        <div className="data-table rss-management-table">
          <div className="table-head"><span>订阅</span><span>聚合地址</span><span>分组</span><span>频率</span><span>公众号 / 文章</span><span>最近同步</span><span>状态</span><span>操作</span></div>
          {rssSubscriptions.map((subscription) => {
            const syncingHere = busy.startsWith(`${subscription.id}:`);
            const nextPollAt = subscription.next_poll_at ? new Date(subscription.next_poll_at).getTime() : 0;
            const coolingDown = subscription.provider_status === "rate_limited" && nextPollAt > now;
            return <div className="table-row" key={subscription.id}>
              <span className="source-cell rss-name"><i style={{ background: subscription.group_color ?? "#477c70" }}>R</i><b>{subscription.name}</b></span>
              <span className="rss-url" title={redactFeedUrl(subscription.provider_source_id)}>{redactFeedUrl(subscription.provider_source_id)}</span>
              <span className="rss-field rss-group" data-label="分组"><select value={subscription.group_id ?? ""} onChange={(event) => void patchSource(subscription.id, { groupId: event.target.value || null })}><option value="">未分组</option>{groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select></span>
              <span className="rss-field rss-interval" data-label="同步频率"><select value={subscription.poll_interval_sec} onChange={(event) => void patchSource(subscription.id, { pollIntervalSec: Number(event.target.value) })}><option value={300}>5 分钟</option><option value={900}>15 分钟</option><option value={1800}>30 分钟</option><option value={3600}>1 小时</option><option value={21600}>6 小时</option><option value={86400}>每天</option></select></span>
              <span className="rss-field rss-stats" data-label="公众号 / 文章"><b>{subscription.source_count}</b> / {subscription.document_count}</span>
              <span className="rss-field rss-time" data-label="最近同步">{relativeTime(subscription.last_success_at)}</span>
              <span className="rss-status"><button className={`status-pill ${subscription.provider_status === "active" && subscription.enabled ? "active" : subscription.provider_status === "syncing" ? "syncing" : "warning"}`} title={subscription.last_error}>{subscription.enabled ? statusLabels[subscription.provider_status] ?? subscription.provider_status : "已暂停"}</button></span>
              <span className="row-actions rss-actions">
                <button onClick={() => void syncSource(subscription)} disabled={Boolean(busy) || coolingDown}>{syncingHere ? "处理中" : coolingDown ? "冷却中" : "同步"}</button>
                <button className="danger-action" onClick={() => void deleteSource(subscription)} disabled={Boolean(busy)}>删除</button>
              </span>
            </div>;
          })}
          {!rssSubscriptions.length && <div className="table-empty">还没有聚合 RSS 订阅。</div>}
        </div>
      </section>

      <section className="panel table-panel">
        <div className="panel-heading"><div><p className="eyebrow">MONITORING</p><h3>已管理公众号</h3></div><span>{sources.filter((item) => item.enabled).length} 个启用</span></div>
        <div className="data-table source-table">
          <div className="table-head"><span>公众号</span><span>分组</span><span>文章</span><span>最近同步</span><span>状态</span><span>操作</span></div>
          {sources.map((source) => {
            return <div className="table-row" key={source.id}>
              <span className="source-cell"><i style={{ background: source.group_color ?? "#bac2bf" }}>{source.name.slice(0, 1)}</i><b>{source.name}</b></span>
              <span><select value={source.group_id ?? ""} onChange={(event) => void patchSource(source.id, { groupId: event.target.value || null })}><option value="">未分组</option>{groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select></span>
              <span>{source.document_count}</span>
              <span>{relativeTime(source.last_success_at)}</span>
              <span><button className={`status-pill ${source.enabled ? "active" : "warning"}`}>{source.enabled ? "正常" : "已暂停"}</button></span>
              <span className="row-actions">
                <button onClick={() => onOpenTimeline?.(source.id)}>时间线</button>
                <button className="danger-action" onClick={() => void deleteSource(source)} disabled={Boolean(busy)}>删除来源</button>
              </span>
            </div>
          })}
          {!sources.length && <div className="table-empty">还没有公众号。请从上方添加 RSS / Atom 订阅。</div>}
        </div>
      </section>
    </div>
  );
}

function RssImportProgress({ progress }: { progress: RssProgressState }) {
  const view = rssProgressView(progress);
  return <div className="rss-import-progress" aria-live="polite">
    <div className="rss-progress-copy"><span className="live-pulse" /><b>{view.label}</b><span>{view.detail}</span><strong>{view.percent}%</strong></div>
    <div
      className="rss-progress-track"
      role="progressbar"
      aria-label="RSS 订阅添加进度"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={view.percent}
    ><i style={{ width: `${view.percent}%` }} /></div>
    <small>文章较多时抓取与摘要需要一些时间，请保持当前页面打开。</small>
  </div>;
}

function rssProgressView(progress: RssProgressState) {
  const ratio = progress.total > 0 ? Math.min(1, progress.completed / progress.total) : 0;
  switch (progress.stage) {
    case "validating":
      return {
        percent: progress.completed ? 8 : 3,
        label: progress.completed ? "RSS 验证通过" : "正在验证 RSS 地址与聚合格式",
        detail: progress.completed ? "准备首次同步" : "",
      };
    case "discovering":
      return { percent: 10, label: "正在读取 Feed 文章列表", detail: "" };
    case "fetching":
      return {
        percent: Math.round(10 + ratio * 50),
        label: "正在抓取微信原文",
        detail: `${progress.completed} / ${progress.total} 篇`,
      };
    case "ingesting":
      return {
        percent: Math.round(60 + ratio * 20),
        label: "正在去重并写入文章",
        detail: `${progress.completed} / ${progress.total} 篇`,
      };
    case "summarizing":
      return {
        percent: progress.total ? Math.round(80 + ratio * 20) : 100,
        label: progress.total ? "正在生成文章摘要" : "无需生成新摘要",
        detail: progress.total ? `${progress.completed} / ${progress.total} 篇` : "即将完成",
      };
  }
}

function redactFeedUrl(value: string) {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}${url.search ? "?•••" : ""}`;
  } catch {
    return value;
  }
}
