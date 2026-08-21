"use client";

import { useEffect, useState } from "react";
import { api, formatDate } from "../lib/api";
import type { ViewName } from "../page";

interface DashboardData {
  summary: {
    group_count: number;
    source_count: number;
    document_count: number;
    new_24h: number;
    reports_this_month: number;
    provider_alerts: number;
  };
  recentDocuments: Array<{
    id: string; title: string; source_name: string; group_name?: string;
    group_color?: string; published_at?: string;
  }>;
  alerts: Array<{ id: string; name: string; status: string; last_error?: string }>;
  sevenDayActivity: Array<{ day: string; count: number }>;
}

export function DashboardView({ onNavigate }: { onNavigate: (view: ViewName) => void }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    Promise.all([
      api<Omit<DashboardData, "summary"> & { summary: Omit<DashboardData["summary"], "reports_this_month"> }>("/v1/dashboard"),
      api<{ items: Array<{ created_at: string }> }>("/v1/reports?limit=200").catch(() => ({ items: [] })),
    ]).then(([dashboard, reportResult]) => {
      const month = new Date().toISOString().slice(0, 7);
      setData({ ...dashboard, summary: {
        ...dashboard.summary,
        reports_this_month: reportResult.items.filter((item) => item.created_at.startsWith(month)).length,
      }});
    }).catch((err: Error) => setError(err.message));
  }, []);

  if (error) return <div className="empty-state"><b>无法读取数据</b><p>{error}</p></div>;
  if (!data) return <div className="loading-grid"><i /><i /><i /></div>;

  const stats = [
    { label: "监控公众号", value: data.summary.source_count, detail: `${data.summary.group_count} 个分组`, tone: "teal" },
    { label: "文章总量", value: data.summary.document_count, detail: `近 24h 新增 ${data.summary.new_24h}`, tone: "blue" },
    { label: "本月报告", value: data.summary.reports_this_month, detail: "日报、周报与月报", tone: "gold" },
    { label: "待处理异常", value: data.summary.provider_alerts, detail: data.summary.provider_alerts ? "需要检查授权" : "所有来源正常", tone: "rose" },
  ];
  const activityByDay = new Map(data.sevenDayActivity.map((item) => [item.day, item.count]));
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date();
    date.setDate(date.getDate() - (6 - index));
    const key = date.toISOString().slice(0, 10);
    return { key, label: `${date.getMonth() + 1}/${date.getDate()}`, count: activityByDay.get(key) ?? 0 };
  });
  const peak = Math.max(...days.map((item) => item.count), 1);

  return (
    <div className="page-stack">
      <section className="welcome-panel">
        <div>
          <p className="eyebrow">GOOD INTELLIGENCE STARTS WITH CLEAN SIGNALS</p>
          <h2>从信息噪声里，<br /><em>看见真正的变化。</em></h2>
          <p>公众号文章已被整理为统一情报源。Agent 会按计划生成有依据、可追溯的市场摘要。</p>
        </div>
        <button className="primary" onClick={() => onNavigate("reports")}>生成一份报告 <span>→</span></button>
      </section>

      <section className="stats-grid">
        {stats.map((stat) => (
          <article className={`stat-card ${stat.tone}`} key={stat.label}>
            <div className="stat-orbit" />
            <p>{stat.label}</p><strong>{stat.value}</strong><small>{stat.detail}</small>
          </article>
        ))}
      </section>

      <section className="dashboard-grid">
        <article className="panel activity-panel">
          <div className="panel-heading"><div><p className="eyebrow">INGESTION</p><h3>近七日文章发现</h3></div><span>篇 / 日</span></div>
          <div className="bars">
            {days.map((day) => (
              <div className="bar-cell" key={day.key}>
                <b>{day.count || ""}</b>
                <i style={{ height: `${Math.max(7, (day.count / peak) * 100)}%` }} />
                <small>{day.label}</small>
              </div>
            ))}
          </div>
        </article>

        <article className="panel recent-panel">
          <div className="panel-heading"><div><p className="eyebrow">LATEST SIGNALS</p><h3>最近入库</h3></div><button className="text-button" onClick={() => onNavigate("articles")}>查看全部</button></div>
          {data.recentDocuments.length ? data.recentDocuments.slice(0, 5).map((document) => (
            <div className="recent-row" key={document.id}>
              <i style={{ background: document.group_color ?? "#9da6a3" }} />
              <div><b>{document.title}</b><small>{document.source_name} · {formatDate(document.published_at)}</small></div>
            </div>
          )) : <div className="mini-empty">同步公众号后，最新文章会出现在这里。</div>}
        </article>
      </section>

      {data.alerts.length > 0 && (
        <section className="alert-strip">
          <b>数据源需要关注</b>
          <span>{data.alerts.map((item) => `${item.name}（${item.status}）`).join("、")}</span>
          <button onClick={() => onNavigate("sources")}>立即处理</button>
        </section>
      )}
    </div>
  );
}
