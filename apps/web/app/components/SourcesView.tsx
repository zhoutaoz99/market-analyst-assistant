"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { api, relativeTime } from "../lib/api";
import { Group, Source } from "../lib/types";

interface SyncResult {
  status: "success" | "rate_limited";
  discovered: number;
  created: number;
  updated: number;
  duplicated: number;
  ignored?: number;
  summarized?: number;
  summary_failed?: number;
  message?: string;
}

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
  rate_limited: "接口限流",
  auth_required: "需要授权",
  degraded: "同步异常",
};

export function SourcesView({ onOpenTimeline }: { onOpenTimeline?: (sourceId: string) => void }) {
  const [groups, setGroups] = useState<Group[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [selectedGroup, setSelectedGroup] = useState("");
  const [pollIntervalSec, setPollIntervalSec] = useState(1800);
  const [groupName, setGroupName] = useState("");
  const [articleUrl, setArticleUrl] = useState("");
  const [showGroupForm, setShowGroupForm] = useState(false);
  const [busy, setBusy] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [message, setMessage] = useState<{ type: "ok" | "warning" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [nextGroups, nextSources] = await Promise.all([
        api<Group[]>("/v1/groups"),
        api<Source[]>("/v1/sources"),
      ]);
      setGroups(nextGroups);
      setSources(nextSources);
    } catch (error) {
      setMessage({ type: "error", text: (error as Error).message });
    }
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

  async function createGroup(event: FormEvent) {
    event.preventDefault();
    if (!groupName.trim()) return;
    try {
      await api("/v1/groups", { method: "POST", body: JSON.stringify({ name: groupName, color: "#178f7a" }) });
      setGroupName("");
      setShowGroupForm(false);
      await load();
      setMessage({ type: "ok", text: "分组已创建。" });
    } catch (error) {
      setMessage({ type: "error", text: (error as Error).message });
    }
  }

  async function addMp2RssSource(event: FormEvent) {
    event.preventDefault();
    if (!articleUrl.trim()) return;
    setBusy("add-mp2rss");
    setMessage(null);
    try {
      const created = await api<CreateMp2RssResult>("/v1/sources/mp2rss", {
        method: "POST",
        body: JSON.stringify({
          articleUrl: articleUrl.trim(),
          groupId: selectedGroup || undefined,
          pollIntervalSec,
        }),
      });
      setArticleUrl("");
      const actionNote = created.action === "linked"
        ? `已将现有来源「${created.name}」绑定至 Mp2RSS 订阅。`
        : `已登记订阅「${created.name}」。`;
      setMessage({
        type: "ok",
        text: `${actionNote}Mp2RSS 仅收录后续新发布的文章，通常发文后 2–3 小时内可同步。`,
      });
      await load();
    } catch (error) {
      setMessage({ type: "error", text: (error as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function syncRemoteSubscriptions() {
    setBusy("sync-subscriptions");
    setMessage(null);
    try {
      const result = await api<SyncSubscriptionsResult>("/v1/sources/mp2rss/sync-subscriptions", {
        method: "POST",
        body: JSON.stringify({
          groupId: selectedGroup || undefined,
          pollIntervalSec,
        }),
      });
      setMessage({
        type: "ok",
        text: result.total
          ? `已从 Mp2RSS 同步 ${result.total} 个公众号订阅：新增 ${result.created}，关联已有 ${result.linked}，更新 ${result.updated}。`
          : "当前 Mp2RSS 账户暂无已订阅的公众号。",
      });
      await load();
    } catch (error) {
      setMessage({ type: "error", text: (error as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function patchSource(id: string, body: Record<string, unknown>) {
    try {
      await api(`/v1/sources/${id}`, { method: "PATCH", body: JSON.stringify(body) });
      await load();
    } catch (error) {
      setMessage({ type: "error", text: (error as Error).message });
    }
  }

  async function deleteSource(source: Source) {
    const isMp2Rss = source.provider === "mp2rss";
    const remoteNote = isMp2Rss ? "将同时在 Mp2RSS 取消订阅" : "";
    const articleWarning = source.document_count
      ? `永久删除其下 ${source.document_count} 篇本地文章`
      : "";
    const detail = [remoteNote, articleWarning].filter(Boolean).join("，并");
    if (!window.confirm(`确定删除${isMp2Rss ? "公众号" : "来源"}「${source.name}」吗？${detail ? `${detail}。` : ""}`)) return;

    setBusy(`${source.id}:delete`);
    setMessage(null);
    try {
      const result = await api<DeleteSourceResult>(`/v1/sources/${source.id}`, { method: "DELETE" });
      const deletedParts = [
        result.provider_deleted ? "已在 Mp2RSS 取消订阅" : "",
        result.deleted_documents ? `删除 ${result.deleted_documents} 篇本地文章` : "",
      ].filter(Boolean).join("，");
      setMessage({
        type: "ok",
        text: `已删除「${source.name}」${deletedParts ? `（${deletedParts}）` : ""}。`,
      });
      await load();
    } catch (error) {
      setMessage({ type: "error", text: (error as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function syncSource(source: Source) {
    setBusy(`${source.id}:latest`);
    setMessage(null);
    setSources((current) => current.map((item) => item.id === source.id
      ? { ...item, provider_status: "syncing", last_error: undefined }
      : item));
    try {
      const result = await api<SyncResult>(`/v1/sources/${source.id}/sync`, { method: "POST" });
      if (!result.discovered) {
        setMessage({ type: "ok", text: `${source.name} 同步完成：暂未发现新文章。` });
      } else {
        const counts = syncCounts(result);
        setMessage(result.status === "rate_limited"
          ? { type: "warning", text: `${source.name} 已同步（${counts}），但触发了接口限流。` }
          : { type: "ok", text: `${source.name} 同步完成：${counts}。` });
      }
    } catch (error) {
      setMessage({ type: "error", text: (error as Error).message });
    } finally {
      setBusy("");
      await load();
    }
  }

  async function syncHistory(source: Source, range: "week" | "month") {
    setBusy(`${source.id}:history`);
    setMessage(null);
    setSources((current) => current.map((item) => item.id === source.id
      ? { ...item, provider_status: "syncing", last_error: undefined }
      : item));
    try {
      const result = await api<SyncResult>(`/v1/sources/${source.id}/history-sync`, {
        method: "POST",
        body: JSON.stringify({ range }),
      });
      const label = range === "week" ? "近 7 天" : "近 30 天";
      setMessage({
        type: "ok",
        text: result.discovered
          ? `${source.name} ${label}历史同步完成：${syncCounts(result)}。`
          : `${source.name} ${label}内暂无可同步的历史文章。`,
      });
    } catch (error) {
      setMessage({ type: "error", text: (error as Error).message });
    } finally {
      setBusy("");
      await load();
    }
  }

  return (
    <div className="page-stack">
      <section className="section-intro">
        <div>
          <p className="eyebrow">SOURCE REGISTRY</p>
          <h2>按研究主题组织公众号</h2>
          <p>通过 Mp2RSS 统一管理微信公众号订阅，自动拉取结构化正文并按分组归档。</p>
        </div>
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

      <section className="panel add-source-panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">MP2RSS SUBSCRIPTION</p>
            <h3>添加公众号订阅</h3>
          </div>
          <button
            type="button"
            className="secondary compact-action"
            disabled={Boolean(busy)}
            onClick={() => void syncRemoteSubscriptions()}
          >{busy === "sync-subscriptions" ? "同步中…" : "从 Mp2RSS 同步订阅"}</button>
        </div>
        <form className="mp2rss-source-form" onSubmit={addMp2RssSource} aria-busy={busy === "add-mp2rss"}>
          <label>
            <span>公众号文章链接</span>
            <input
              type="url"
              required
              disabled={Boolean(busy)}
              value={articleUrl}
              onChange={(event) => setArticleUrl(event.target.value)}
              placeholder="https://mp.weixin.qq.com/s/..."
            />
          </label>
          <label>
            <span>归入分组</span>
            <select disabled={Boolean(busy)} value={selectedGroup} onChange={(event) => setSelectedGroup(event.target.value)}>
              <option value="">未分组</option>
              {groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
            </select>
          </label>
          <label>
            <span>同步频率</span>
            <select disabled={Boolean(busy)} value={pollIntervalSec} onChange={(event) => setPollIntervalSec(Number(event.target.value))}>
              <option value={300}>5 分钟</option>
              <option value={900}>15 分钟</option>
              <option value={1800}>30 分钟</option>
              <option value={3600}>1 小时</option>
              <option value={21600}>6 小时</option>
              <option value={86400}>每天</option>
            </select>
          </label>
          <button className="primary" disabled={Boolean(busy)}>
            {busy === "add-mp2rss" ? "订阅中…" : "添加订阅"}
          </button>
        </form>
        <p className="mp2rss-source-help">
          粘贴任意一篇目标公众号文章链接，系统将调用 Mp2RSS 登记整号订阅（仅登记订阅，不抓取该示例文章）。请先在「设置」页配置 Feed 密钥；Mp2RSS 首次订阅仅收录后续新文章，历史文章请在文章资料库手动批量导入。
        </p>
      </section>

      <section className="panel table-panel">
        <div className="panel-heading">
          <div><p className="eyebrow">MONITORING</p><h3>已管理公众号</h3></div>
          <span>{sources.filter((item) => item.provider === "mp2rss" && item.enabled).length} 个自动订阅启用</span>
        </div>
        <div className="data-table source-table">
          <div className="table-head">
            <span>公众号</span>
            <span>分组</span>
            <span>频率</span>
            <span>文章</span>
            <span>最近同步</span>
            <span>状态</span>
            <span>操作</span>
          </div>
          {sources.map((source) => {
            const isMp2Rss = source.provider === "mp2rss";
            const syncingHere = busy.startsWith(`${source.id}:`);
            const nextPollAt = source.next_poll_at ? new Date(source.next_poll_at).getTime() : 0;
            const coolingDown = source.provider_status === "rate_limited" && nextPollAt > now;
            const statusTone = !source.enabled
              ? "warning"
              : source.provider_status === "active" || source.provider_status === "manual"
                ? "active"
                : source.provider_status === "syncing"
                  ? "syncing"
                  : "warning";

            return (
              <div className="table-row" key={source.id}>
                <span className="source-cell">
                  <i style={{ background: source.group_color ?? (isMp2Rss ? "#477c70" : "#bac2bf") }}>{source.name.slice(0, 1)}</i>
                  <span className="source-name-wrap">
                    <b>{source.name}</b>
                    <small className={`source-kind-badge ${isMp2Rss ? "mp2rss" : "manual"}`}>
                      {isMp2Rss ? "Mp2RSS" : "手动"}
                    </small>
                  </span>
                </span>
                <span>
                  <select
                    value={source.group_id ?? ""}
                    onChange={(event) => void patchSource(source.id, { groupId: event.target.value || null })}
                  >
                    <option value="">未分组</option>
                    {groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
                  </select>
                </span>
                <span>
                  {isMp2Rss ? (
                    <select
                      value={source.poll_interval_sec}
                      onChange={(event) => void patchSource(source.id, { pollIntervalSec: Number(event.target.value) })}
                    >
                      <option value={300}>5 分钟</option>
                      <option value={900}>15 分钟</option>
                      <option value={1800}>30 分钟</option>
                      <option value={3600}>1 小时</option>
                      <option value={21600}>6 小时</option>
                      <option value={86400}>每天</option>
                    </select>
                  ) : <span className="manual-source-hint">—</span>}
                </span>
                <span>{source.document_count}</span>
                <span>{isMp2Rss ? relativeTime(source.last_success_at) : "手动导入"}</span>
                <span>
                  <button
                    type="button"
                    className={`status-pill ${statusTone}`}
                    title={source.last_error || (isMp2Rss ? (source.enabled ? "点击暂停自动同步" : "点击恢复自动同步") : "手动导入来源")}
                    disabled={!isMp2Rss || Boolean(busy)}
                    onClick={() => isMp2Rss && void patchSource(source.id, { enabled: !source.enabled })}
                  >
                    {source.enabled ? statusLabels[source.provider_status] ?? source.provider_status : "已暂停"}
                  </button>
                </span>
                <span className="row-actions">
                  {isMp2Rss && (
                    <>
                      <button
                        type="button"
                        onClick={() => void syncSource(source)}
                        disabled={Boolean(busy) || coolingDown}
                      >{syncingHere ? "处理中" : coolingDown ? "冷却中" : "同步"}</button>
                      <select
                        aria-label={`${source.name} 历史同步`}
                        className="history-sync-select"
                        value=""
                        disabled={Boolean(busy) || coolingDown}
                        onChange={(event) => {
                          const range = event.target.value as "" | "week" | "month";
                          if (range) void syncHistory(source, range);
                        }}
                      >
                        <option value="">历史</option>
                        <option value="week">近 7 天</option>
                        <option value="month">近 30 天</option>
                      </select>
                    </>
                  )}
                  <button type="button" onClick={() => onOpenTimeline?.(source.id)}>时间线</button>
                  <button type="button" className="danger-action" onClick={() => void deleteSource(source)} disabled={Boolean(busy)}>删除</button>
                </span>
              </div>
            );
          })}
          {!sources.length && <div className="table-empty">还没有公众号。请先在「设置」页配置 Mp2RSS Feed 密钥，然后从上方添加或同步订阅。</div>}
        </div>
      </section>
    </div>
  );
}
