"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, formatDate } from "../lib/api";
import { SOURCE_STATUS_META } from "../lib/markdown";
import type { DashboardData, Report } from "../lib/types";
import { useAppShell } from "./layout/AppContext";
import {
  AlertIcon,
  ArticlesIcon,
  CloseIcon,
  PlusIcon,
  ReportsIcon,
  SourcesIcon,
  SparkleIcon,
} from "./ui/Icons";

function greetingPrefix() {
  const hour = new Date().getHours();
  if (hour < 12) return "上午好";
  if (hour < 18) return "下午好";
  return "晚上好";
}

export function DashboardView() {
  const {
    health,
    isPlatformAdmin,
    currentTenant,
    hasPermission,
    dataVersion,
    navigate,
    openArticleReader,
    openImportDrawer,
    sendPromptToAgent,
  } = useAppShell();
  const canImport = hasPermission("documents:import");
  const canUseAgent = hasPermission("agent:use");
  const canReadReports = hasPermission("reports:read");
  const canWriteSources = hasPermission("sources:write");

  const [data, setData] = useState<DashboardData | null>(null);
  const [monthReports, setMonthReports] = useState<{
    total: number;
    daily: number;
    weekly: number;
    monthly: number;
    other: number;
  }>({
    total: 0,
    daily: 0,
    weekly: 0,
    monthly: 0,
    other: 0,
  });
  const [chartGroupId, setChartGroupId] = useState<string>("all");
  const [alertDismissed, setAlertDismissed] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const [dashboard, reportResult] = await Promise.all([
        api<DashboardData>("/v1/dashboard"),
        canReadReports
          ? api<{ items: Report[] }>("/v1/reports?limit=200").catch(() => ({ items: [] }))
          : Promise.resolve({ items: [] as Report[] }),
      ]);
      const monthPrefix = new Date().toISOString().slice(0, 7);
      const thisMonth = reportResult.items.filter((item) => item.created_at.startsWith(monthPrefix));
      setMonthReports({
        total: thisMonth.length,
        daily: thisMonth.filter((item) => item.report_type === "daily").length,
        weekly: thisMonth.filter((item) => item.report_type === "weekly").length,
        monthly: thisMonth.filter((item) => item.report_type === "monthly").length,
        other: thisMonth.filter(
          (item) => item.report_type === "quarterly" || item.report_type === "yearly",
        ).length,
      });
      setData(dashboard);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [canReadReports]);

  useEffect(() => {
    void load();
  }, [load, dataVersion]);

  const topChartGroups = useMemo(() => {
    return (data?.groupActivity ?? []).slice(0, 2);
  }, [data]);

  const chartDays = useMemo(() => {
    const map = new Map<string, number>();
    if (chartGroupId === "all") {
      for (const row of data?.sevenDayActivity ?? []) {
        map.set(row.day, row.count);
      }
    } else {
      for (const row of data?.sevenDayByGroup ?? []) {
        if (row.group_id === chartGroupId) {
          map.set(row.day, row.count);
        }
      }
    }
    return Array.from({ length: 7 }, (_, index) => {
      const date = new Date();
      date.setDate(date.getDate() - (6 - index));
      const key = date.toISOString().slice(0, 10);
      return {
        key,
        label: `${date.getMonth() + 1}/${date.getDate()}`,
        count: map.get(key) ?? 0,
      };
    });
  }, [chartGroupId, data]);

  if (error) {
    return (
      <div className="container">
        <div className="empty-state">
          <strong>无法读取总览数据</strong>
          <p>{error}</p>
          <div className="empty-actions">
            <button type="button" className="btn btn-primary" onClick={() => void load()}>
              重新加载
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="container">
        <div className="skeleton-grid">
          <div className="skeleton-box" />
          <div className="skeleton-box" />
          <div className="skeleton-box" />
        </div>
        <div className="skeleton-box" style={{ height: 320 }} />
      </div>
    );
  }

  const totalSources = data.summary.total_source_count ?? data.summary.source_count;
  const mp2rssEnabled = data.summary.mp2rss_enabled_count ?? data.summary.source_count;
  const summaryCoverage =
    data.summary.document_count > 0 && data.summary.summary_ready_count !== undefined
      ? `${((data.summary.summary_ready_count / data.summary.document_count) * 100).toFixed(1)}%`
      : "—";
  const healthPct =
    totalSources > 0
      ? Math.max(0, Math.round(((totalSources - data.summary.provider_alerts) / totalSources) * 100))
      : 100;

  const peak = Math.max(...chartDays.map((item) => item.count), 1);
  const groupList = data.groupActivity ?? [];
  const maxGroupCount = Math.max(...groupList.map((item) => item.count), 1);
  const recentDocs = data.recentDocuments.slice(0, 5);
  const recentSiblingIds = recentDocs.map((doc) => doc.id);
  const needsOnboarding = health.loaded && (!health.mp2rssConfigured || !health.llmConfigured || totalSources === 0);

  return (
    <div className="container">
      <div className="page-header">
        <div>
          <h2>
            {greetingPrefix()}，近 24 小时捕获 {data.summary.new_24h} 条新情报
          </h2>
          <p>
            {currentTenant ? `「${currentTenant.name}」` : "当前工作空间"}共沉淀{" "}
            {data.summary.document_count.toLocaleString("zh-CN")} 篇标准化文章，覆盖{" "}
            {data.summary.group_count} 个研究分组与 {totalSources} 个公众号来源。
          </p>
        </div>
        {(canImport || canUseAgent) && (
          <div className="page-actions">
            {canImport && (
              <button type="button" className="btn btn-secondary" onClick={openImportDrawer}>
                <PlusIcon />
                <span>批量导入文章</span>
              </button>
            )}
            {canUseAgent && (
              <button type="button" className="btn btn-primary" onClick={() => navigate("agent")}>
                <SparkleIcon />
                <span>发起 AI 专题分析</span>
              </button>
            )}
          </div>
        )}
      </div>

      {needsOnboarding && (
        <div className="brief-strip onboarding">
          <SparkleIcon style={{ color: "var(--primary)" }} />
          <span className="brief-text">
            <strong>快速启动引导：</strong>
            {!health.mp2rssConfigured || !health.llmConfigured
              ? isPlatformAdmin
                ? "请先前往「系统配置」填入 Mp2RSS Feed 密钥与大语言模型 API Key，再添加订阅公众号。"
                : "系统核心数据源或大语言模型尚未就绪，请联系平台超级管理员完成「系统配置」。"
              : "核心配置已就绪，请前往「公众号订阅」添加目标公众号或点击右上角批量导入历史文章。"}
          </span>
          {!health.mp2rssConfigured || !health.llmConfigured ? (
            isPlatformAdmin && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => navigate("settings")}
              >
                前往系统配置 →
              </button>
            )
          ) : (
            canWriteSources && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => navigate("sources")}
              >
                去添加公众号 →
              </button>
            )
          )}
        </div>
      )}

      {data.alerts.length > 0 && !alertDismissed && (
        <div className="brief-strip">
          <AlertIcon style={{ color: "var(--amber)" }} />
          <span className="brief-text">
            <strong>数据源状态提醒：</strong>
            {data.alerts
              .map((item) => {
                const label = SOURCE_STATUS_META[item.status]?.label ?? item.status;
                return `「${item.name}」（${label}）`;
              })
              .join("、")}
            {data.alerts[0]?.last_error ? ` · ${data.alerts[0].last_error}` : ""}
          </span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => navigate("sources")}>
            查看处理
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="暂时忽略提醒"
            onClick={() => setAlertDismissed(true)}
          >
            <CloseIcon />
          </button>
        </div>
      )}

      <section className="kpi-grid">
        <button type="button" className="kpi-card" onClick={() => navigate("sources")}>
          <div className="kpi-top">
            <span>监控公众号</span>
            <span className="kpi-icon" style={{ background: "var(--primary-soft)", color: "var(--primary)" }}>
              <SourcesIcon />
            </span>
          </div>
          <div className="kpi-value-row">
            <strong className="kpi-value num">{totalSources}</strong>
            <span className="badge badge-emerald num">{mp2rssEnabled} 自动启用</span>
          </div>
          <span className="kpi-sub">归属 {data.summary.group_count} 个研究主题分组</span>
        </button>

        <button type="button" className="kpi-card" onClick={() => navigate("articles")}>
          <div className="kpi-top">
            <span>沉淀文章总量</span>
            <span className="kpi-icon" style={{ background: "var(--indigo-bg)", color: "var(--indigo)" }}>
              <ArticlesIcon />
            </span>
          </div>
          <div className="kpi-value-row">
            <strong className="kpi-value num">{data.summary.document_count.toLocaleString("zh-CN")}</strong>
            <span className="badge badge-emerald num">24h +{data.summary.new_24h}</span>
          </div>
          <span className="kpi-sub">AI 摘要覆盖率 {summaryCoverage}</span>
        </button>

        <button type="button" className="kpi-card" onClick={() => navigate("reports")}>
          <div className="kpi-top">
            <span>本月生成报告</span>
            <span className="kpi-icon" style={{ background: "var(--amber-bg)", color: "var(--amber)" }}>
              <ReportsIcon />
            </span>
          </div>
          <div className="kpi-value-row">
            <strong className="kpi-value num">{monthReports.total}</strong>
            <span className="badge badge-neutral num">
              {data.summary.active_schedule_count ?? 0} 计划运行中
            </span>
          </div>
          <span className="kpi-sub">
            日报 {monthReports.daily} · 周报 {monthReports.weekly} · 月报 {monthReports.monthly}
            {monthReports.other > 0 ? ` · 季/年报 ${monthReports.other}` : ""}
          </span>
        </button>

        <button type="button" className="kpi-card" onClick={() => navigate("sources")}>
          <div className="kpi-top">
            <span>数据源健康度</span>
            <span
              className="kpi-icon"
              style={{
                background: data.summary.provider_alerts > 0 ? "var(--crimson-bg)" : "var(--emerald-bg)",
                color: data.summary.provider_alerts > 0 ? "var(--crimson)" : "var(--emerald)",
              }}
            >
              <AlertIcon />
            </span>
          </div>
          <div className="kpi-value-row">
            <strong className="kpi-value num">{healthPct}%</strong>
            <span className={`badge ${data.summary.provider_alerts > 0 ? "badge-amber" : "badge-emerald"}`}>
              {data.summary.provider_alerts > 0 ? `${data.summary.provider_alerts} 项异常` : "全部正常"}
            </span>
          </div>
          <span className="kpi-sub">
            {data.summary.provider_alerts > 0 ? "点击前往公众号订阅排查" : "所有自动订阅运行正常"}
          </span>
        </button>
      </section>

      <section className="dash-grid">
        <div className="dash-left">
          <article className="card">
            <div className="card-head">
              <div>
                <h3>近 7 日文章发现趋势</h3>
                <p>按日统计自动同步与手动补录的去重文章篇数</p>
              </div>
              <div className="chart-tabs">
                <button
                  type="button"
                  className={`chart-tab ${chartGroupId === "all" ? "active" : ""}`}
                  onClick={() => setChartGroupId("all")}
                >
                  全部
                </button>
                {topChartGroups.map((group) => (
                  <button
                    key={group.id}
                    type="button"
                    className={`chart-tab ${chartGroupId === group.id ? "active" : ""}`}
                    onClick={() => setChartGroupId(group.id)}
                  >
                    {group.name.length > 5 ? `${group.name.slice(0, 5)}…` : group.name}
                  </button>
                ))}
              </div>
            </div>
            <div className="card-body">
              <div className="chart-area">
                {chartDays.map((day) => (
                  <button
                    key={day.key}
                    type="button"
                    className={`chart-col ${day.count > 0 && day.count === peak ? "peak" : ""}`}
                    title={`${day.key}：入库 ${day.count} 篇`}
                    onClick={() => navigate("articles", chartGroupId !== "all" ? { group: chartGroupId } : undefined)}
                  >
                    <span className="chart-val num">{day.count || ""}</span>
                    <div className="chart-bar-wrap">
                      <div
                        className={`chart-bar ${day.count === 0 ? "empty" : ""}`}
                        style={{ height: day.count > 0 ? `${Math.max(10, Math.round((day.count / peak) * 100))}%` : "6px" }}
                      />
                    </div>
                    <span className="chart-day num">{day.label}</span>
                  </button>
                ))}
              </div>
            </div>
          </article>

          <article className="card">
            <div className="card-head">
              <div>
                <h3>研究分组近 7 日活跃度</h3>
                <p>点击任意分组可直接下钻至文章资料库查看</p>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate("sources")}>
                管理分组 →
              </button>
            </div>
            <div className="card-body">
              {groupList.length > 0 ? (
                <div className="group-bars">
                  {groupList.map((group) => (
                    <button
                      key={group.id}
                      type="button"
                      className="group-bar-item"
                      onClick={() => navigate("articles", { group: group.id })}
                    >
                      <span className="group-bar-name">
                        <i style={{ background: group.color || "#0f6e5d" }} />
                        <span>{group.name}</span>
                      </span>
                      <div className="group-track">
                        <div
                          className="group-fill"
                          style={{
                            width: `${group.count > 0 ? Math.max(6, Math.round((group.count / maxGroupCount) * 100)) : 0}%`,
                            background: group.color || "#0f6e5d",
                          }}
                        />
                      </div>
                      <span className="group-bar-count num">{group.count} 篇</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div style={{ textAlign: "center", padding: "18px 0", color: "var(--ink-3)", fontSize: 13.5 }}>
                  暂未创建研究分组，可在「公众号订阅」按行业主题组织来源。
                </div>
              )}
            </div>
          </article>
        </div>

        <article className="card">
          <div className="card-head">
            <div>
              <h3>最新入库情报</h3>
              <p>点击任意条目直接打开沉浸阅读抽屉</p>
            </div>
            <button type="button" className="btn btn-soft btn-sm" onClick={() => navigate("articles")}>
              查看全部 →
            </button>
          </div>
          {recentDocs.length > 0 ? (
            <div className="signal-list">
              {recentDocs.map((doc) => {
                const color = doc.group_color || "#0f6e5d";
                return (
                  <div
                    key={doc.id}
                    className="signal-item"
                    onClick={() => openArticleReader(doc.id, recentSiblingIds)}
                  >
                    <div className="signal-accent" style={{ background: color }} />
                    <div className="signal-main">
                      <div className="signal-meta">
                        <span className="badge" style={{ background: `${color}1a`, color }}>
                          {doc.group_name ?? "未分组"}
                        </span>
                        <span>{doc.source_name}</span>
                        <span>·</span>
                        <span className="num">{formatDate(doc.published_at || doc.first_seen_at)}</span>
                      </div>
                      <h4 className="signal-title">{doc.title}</h4>
                      <p className="signal-summary">
                        {doc.summary ||
                          (doc.summary_status === "failed"
                            ? "AI 摘要暂未生成成功，可在阅读抽屉或重新同步后重试。"
                            : "正文已标准化入库，等待模型自动提取核心摘要。")}
                      </p>
                      <div className="signal-actions">
                        {canUseAgent && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            onClick={(event) => {
                              event.stopPropagation();
                              sendPromptToAgent(
                                `请基于文章《${doc.title}》（来源：${doc.source_name}），结合近期同主题文章分析核心信号与潜在影响。`,
                              );
                            }}
                          >
                            <SparkleIcon width={13} height={13} />
                            <span>交给 AI 分析</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs"
                          onClick={(event) => {
                            event.stopPropagation();
                            openArticleReader(doc.id, recentSiblingIds);
                          }}
                        >
                          阅读全文 →
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div style={{ padding: "48px 24px", textAlign: "center", color: "var(--ink-3)", fontSize: 13.5 }}>
              同步公众号或批量导入历史文章后，最新市场情报会立即出现在这里。
            </div>
          )}
        </article>
      </section>
    </div>
  );
}
