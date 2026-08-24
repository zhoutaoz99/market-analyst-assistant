"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { api, relativeTime } from "../lib/api";
import { Group, Source } from "../lib/types";

interface SearchResult {
  providerSourceId: string;
  name: string;
  description?: string;
  avatarUrl?: string;
}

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
  provider_warning?: string;
}

type HistorySyncRange = "week" | "month";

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
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [selected, setSelected] = useState<SearchResult | null>(null);
  const [linkingSource, setLinkingSource] = useState<Source | null>(null);
  const [selectedGroup, setSelectedGroup] = useState("");
  const [groupName, setGroupName] = useState("");
  const [rssUrl, setRssUrl] = useState("");
  const [rssName, setRssName] = useState("");
  const [showGroupForm, setShowGroupForm] = useState(false);
  const [busy, setBusy] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [message, setMessage] = useState<{ type: "ok" | "warning" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [nextGroups, nextSources] = await Promise.all([
        api<Group[]>("/v1/groups"), api<Source[]>("/v1/sources"),
      ]);
      setGroups(nextGroups); setSources(nextSources);
    } catch (error) { setMessage({ type: "error", text: (error as Error).message }); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!sources.some((source) => source.provider_status === "syncing")) return;
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [load, sources]);

  async function searchWeRss(keyword: string) {
    if (!keyword.trim()) return;
    setBusy("search"); setMessage(null); setSelected(null);
    try {
      const items = await api<SearchResult[]>(`/v1/providers/werss/search?q=${encodeURIComponent(keyword)}`);
      setResults(items);
      if (!items.length) setMessage({
        type: "error",
        text: "未找到匹配的公众号。请检查名称或关键词；若 WeRSS 尚未完成微信扫码授权，请先在 WeRSS 管理端完成授权。",
      });
    } catch (error) { setMessage({ type: "error", text: (error as Error).message }); }
    finally { setBusy(""); }
  }

  async function search(event: FormEvent) {
    event.preventDefault();
    await searchWeRss(query);
  }

  async function beginLinking(source: Source) {
    setLinkingSource(source);
    setQuery(source.name);
    setResults([]);
    setSelected(null);
    setMessage(null);
    window.setTimeout(() => document.getElementById("source-link-panel")?.scrollIntoView({ behavior: "smooth" }), 0);
    await searchWeRss(source.name);
  }

  function cancelLinking() {
    setLinkingSource(null);
    setQuery("");
    setResults([]);
    setSelected(null);
  }

  async function addSource() {
    if (!selected) return;
    setBusy(linkingSource ? "link" : "add");
    try {
      if (linkingSource) {
        await api(`/v1/sources/${linkingSource.id}/bindings/werss`, {
          method: "POST",
          body: JSON.stringify({
            providerSourceId: selected.providerSourceId,
            description: selected.description,
            avatarUrl: selected.avatarUrl,
          }),
        });
      } else {
        await api("/v1/sources", { method: "POST", body: JSON.stringify({
          name: selected.name, providerSourceId: selected.providerSourceId,
          description: selected.description, avatarUrl: selected.avatarUrl,
          groupId: selectedGroup || undefined, pollIntervalSec: 3600,
        }) });
      }
      const completedLink = linkingSource;
      setResults([]); setSelected(null); setQuery("");
      setLinkingSource(null);
      setMessage({
        type: "ok",
        text: completedLink
          ? `已将「${completedLink.name}」关联到 WeRSS，原有 ${completedLink.document_count} 篇文章已保留，调度器将自动开始同步。`
          : `已添加「${selected.name}」，调度器将自动同步文章。`,
      });
      await load();
    } catch (error) { setMessage({ type: "error", text: (error as Error).message }); }
    finally { setBusy(""); }
  }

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
    try {
      await api("/v1/sources/rss", {
        method: "POST",
        body: JSON.stringify({
          feedUrl: rssUrl.trim(),
          name: rssName.trim() || undefined,
          groupId: selectedGroup || undefined,
          pollIntervalSec: 3600,
        }),
      });
      setRssUrl(""); setRssName("");
      setMessage({ type: "ok", text: "RSS 订阅已添加；系统只读取文章原链接，并通过现有微信文章解析链路入库。" });
      await load();
    } catch (error) { setMessage({ type: "error", text: (error as Error).message }); }
    finally { setBusy(""); }
  }

  async function patchSource(id: string, body: Record<string, unknown>) {
    try { await api(`/v1/sources/${id}`, { method: "PATCH", body: JSON.stringify(body) }); await load(); }
    catch (error) { setMessage({ type: "error", text: (error as Error).message }); }
  }

  async function deleteSource(source: Source) {
    const deleteTarget = source.provider ? `订阅「${source.name}」` : `来源「${source.name}」`;
    const articleWarning = source.document_count
      ? `，并永久删除其下 ${source.document_count} 篇本地文章`
      : "";
    const providerWarning = source.provider ? "\n\n该公众号也会从 WeRSS 中取消订阅。" : "";
    if (!window.confirm(`确定删除${deleteTarget}${articleWarning}吗？${providerWarning}`)) return;

    setBusy(`${source.id}:delete`); setMessage(null);
    try {
      const result = await api<DeleteSourceResult>(`/v1/sources/${source.id}`, { method: "DELETE" });
      setMessage({
        type: result.provider_warning ? "warning" : "ok",
        text: result.provider_warning
          ? `已删除本地${deleteTarget}${result.deleted_documents ? `及 ${result.deleted_documents} 篇文章` : ""}；${result.provider_warning}，请稍后在 WeRSS 管理端清理。`
          : `已删除${deleteTarget}${result.deleted_documents ? `及 ${result.deleted_documents} 篇文章` : ""}。`,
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
    try {
      const result = await api<SyncResult>(`/v1/sources/${source.id}/sync`, { method: "POST" });
      const counts = syncCounts(result);
      setMessage(result.status === "rate_limited"
        ? { type: "warning", text: `${source.name} 已同步缓存（${counts}），但微信正在限流，已冷却 2 小时。` }
        : { type: "ok", text: `${source.name} 同步完成：${counts}。` });
    } catch (error) { setMessage({ type: "error", text: (error as Error).message }); }
    finally { setBusy(""); await load(); }
  }

  async function syncHistory(source: Source, range: HistorySyncRange) {
    const rangeLabel = range === "week" ? "近一周" : "近一个月";
    setBusy(`${source.id}:history`);
    setMessage({ type: "warning", text: `${source.name} 正在同步${rangeLabel}数据，历史采集可能需要数分钟。` });
    setSources((current) => current.map((item) => item.id === source.id
      ? { ...item, provider_status: "syncing", last_error: undefined }
      : item));
    try {
      const result = await api<SyncResult>(`/v1/sources/${source.id}/history-sync`, {
        method: "POST",
        body: JSON.stringify({ range }),
      });
      const counts = syncCounts(result);
      setMessage(result.status === "rate_limited"
        ? { type: "warning", text: `${source.name} 已导入现有历史缓存（${counts}），但微信正在限流，已冷却 2 小时。` }
        : { type: "ok", text: `${source.name} ${rangeLabel}历史同步完成：${counts}。` });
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
          <div><p className="eyebrow">RSS DISCOVERY</p><h3>通过 RSS 订阅公众号</h3></div>
          <span className="step-badge">RSS 仅用于发现原文链接</span>
        </div>
        <form className="rss-source-form" onSubmit={addRssSource}>
          <label><span>RSS / Atom 地址</span><input type="url" required value={rssUrl} onChange={(event) => setRssUrl(event.target.value)} placeholder="https://example.com/api/rss/公众号ID" /></label>
          <label><span>显示名称（可选）</span><input value={rssName} onChange={(event) => setRssName(event.target.value)} placeholder="默认使用 Feed 标题" /></label>
          <label><span>归入分组</span><select value={selectedGroup} onChange={(event) => setSelectedGroup(event.target.value)}><option value="">未分组</option>{groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label>
          <button className="primary" disabled={busy === "add-rss"}>{busy === "add-rss" ? "验证并添加中…" : "添加 RSS 订阅"}</button>
        </form>
        <p className="rss-source-help">可为每个公众号填写不同 RSS 地址，也可使用聚合 Feed。RSS 正文不会入库；系统会重新访问每条微信原文并沿用当前解析、去重和摘要流程。</p>
      </section>

      <section className="panel add-source-panel" id="source-link-panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">{linkingSource ? "LINK SUBSCRIPTION" : "ADD SOURCE"}</p>
            <h3>{linkingSource ? `将「${linkingSource.name}」关联到 WeRSS` : "从 WeRSS 添加公众号"}</h3>
          </div>
          {linkingSource
            ? <button className="secondary compact-action" type="button" onClick={cancelLinking}>取消关联</button>
            : <span className="step-badge">扫码授权需在 localhost:8001 完成</span>}
        </div>
        <form className="source-search" onSubmit={search}>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="输入公众号名称或关键词" />
          <button className="primary" disabled={busy === "search"}>{busy === "search" ? "搜索中…" : "搜索公众号"}</button>
        </form>
        {results.length > 0 && (
          <div className="search-results">
            <div className="search-results-head">
              <span>找到 {results.length} 个公众号</span>
              <button type="button" onClick={() => { setResults([]); setSelected(null); }}>收起结果</button>
            </div>
            {results.map((item) => (
              <button key={item.providerSourceId} className={selected?.providerSourceId === item.providerSourceId ? "selected" : ""} onClick={() => setSelected(item)}>
                <span className="avatar">{item.avatarUrl ? <img src={item.avatarUrl} alt="" /> : item.name.slice(0, 1)}</span>
                <span><b>{item.name}</b><small>{item.description || item.providerSourceId}</small></span><i>✓</i>
              </button>
            ))}
            {selected && (
              <div className="selection-action">
                {linkingSource
                  ? <p className="link-source-note">将保留该来源现有文章和分组，只增加 WeRSS 自动同步能力。</p>
                  : <label><span>归入分组</span><select value={selectedGroup} onChange={(event) => setSelectedGroup(event.target.value)}><option value="">未分组</option>{groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label>}
                <button className="primary" onClick={addSource} disabled={busy === "add" || busy === "link"}>{linkingSource ? "确认关联" : "确认添加"}</button>
              </div>
            )}
          </div>
        )}
      </section>

      <section className="panel table-panel">
        <div className="panel-heading"><div><p className="eyebrow">MONITORING</p><h3>已管理公众号</h3></div><span>{sources.filter((item) => item.enabled).length} 个启用</span></div>
        <div className="data-table source-table">
          <div className="table-head"><span>公众号</span><span>分组</span><span>文章</span><span>最近同步</span><span>状态</span><span>操作</span></div>
          {sources.map((source) => {
            const manualOnly = !source.provider;
            const nextPollAt = source.next_poll_at ? new Date(source.next_poll_at).getTime() : 0;
            const initialCollectionPending = source.provider_status === "syncing" && (!nextPollAt || nextPollAt > now);
            const coolingDown = source.provider_status === "rate_limited" && nextPollAt > now;
            const syncingHere = busy.startsWith(`${source.id}:`);
            const historySyncing = busy === `${source.id}:history`;
            return <div className="table-row" key={source.id}>
              <span className="source-cell"><i style={{ background: source.group_color ?? "#bac2bf" }}>{source.name.slice(0, 1)}</i><b>{source.name}</b></span>
              <span><select value={source.group_id ?? ""} onChange={(event) => void patchSource(source.id, { groupId: event.target.value || null })}><option value="">未分组</option>{groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select></span>
              <span>{source.document_count}</span>
              <span>{manualOnly ? "按 URL 导入" : relativeTime(source.last_success_at)}</span>
              <span><button className={`status-pill ${(source.provider_status === "active" || manualOnly) && source.enabled ? "active" : source.provider_status === "syncing" ? "syncing" : "warning"}`} title={source.last_error}>{source.enabled ? statusLabels[source.provider_status] ?? source.provider_status : "已暂停"}</button></span>
              <span className="row-actions">
                <button onClick={() => onOpenTimeline?.(source.id)}>时间线</button>
                {manualOnly ? <>
                  <button onClick={() => void beginLinking(source)} disabled={Boolean(busy)}>关联订阅</button>
                  <button className="danger-action" onClick={() => void deleteSource(source)} disabled={Boolean(busy)}>删除来源</button>
                </> : <>
                  <button onClick={() => void syncSource(source)} disabled={Boolean(busy) || initialCollectionPending || coolingDown}>{(syncingHere && !historySyncing) || initialCollectionPending ? "采集中" : coolingDown ? "冷却中" : source.provider_status === "syncing" ? "检查结果" : "同步"}</button>
                  <select
                    className="history-sync-select"
                    aria-label={`同步 ${source.name} 的历史数据`}
                    value=""
                    disabled={Boolean(busy) || initialCollectionPending || coolingDown}
                    onChange={(event) => void syncHistory(source, event.target.value as HistorySyncRange)}
                  >
                    <option value="" disabled>{historySyncing ? "历史采集中" : "历史同步"}</option>
                    <option value="week">近一周</option>
                    <option value="month">近一个月</option>
                  </select>
                  <button onClick={() => void patchSource(source.id, { enabled: !source.enabled })}>{source.enabled ? "暂停" : "启用"}</button>
                  <button className="danger-action" onClick={() => void deleteSource(source)} disabled={Boolean(busy)}>删除订阅</button>
                </>}
              </span>
            </div>
          })}
          {!sources.length && <div className="table-empty">还没有公众号。请先在 WeRSS 扫码授权，然后从上方搜索添加。</div>}
        </div>
      </section>
    </div>
  );
}
