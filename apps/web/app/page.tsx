"use client";

import { useState } from "react";
import { DashboardView } from "./components/DashboardView";
import { SourcesView } from "./components/SourcesView";
import { ArticlesView } from "./components/ArticlesView";
import { TimelineView } from "./components/TimelineView";
import { ReportsView } from "./components/ReportsView";
import { SettingsView } from "./components/SettingsView";

export type ViewName = "dashboard" | "sources" | "timeline" | "articles" | "reports" | "settings";

const navigation: Array<{ id: ViewName; label: string; icon: string }> = [
  { id: "dashboard", label: "情报总览", icon: "⌁" },
  { id: "sources", label: "公众号管理", icon: "◫" },
  { id: "timeline", label: "公众号时间线", icon: "⌇" },
  { id: "articles", label: "文章资料库", icon: "◩" },
  { id: "reports", label: "报告中心", icon: "✦" },
  { id: "settings", label: "系统配置", icon: "⚙" },
];

export default function ConsolePage() {
  const [view, setView] = useState<ViewName>("dashboard");
  const [menuOpen, setMenuOpen] = useState(false);
  const [timelineSourceId, setTimelineSourceId] = useState("");
  const current = navigation.find((item) => item.id === view)!;

  return (
    <div className="app-shell">
      <aside className={`sidebar ${menuOpen ? "open" : ""}`}>
        <div className="brand">
          <div className="brand-mark"><span /></div>
          <div><strong>澄明</strong><small>Market Intelligence</small></div>
        </div>
        <nav>
          <p className="nav-caption">工作台</p>
          {navigation.map((item) => (
            <button
              key={item.id}
              className={view === item.id ? "active" : ""}
              onClick={() => { setView(item.id); setMenuOpen(false); }}
            >
              <span className="nav-icon">{item.icon}</span>{item.label}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="pulse"><i /> 私有部署</div>
          <small>数据留在你的网络中</small>
        </div>
      </aside>

      <main className="workspace">
        <header className="topbar">
          <button className="menu-button" onClick={() => setMenuOpen((value) => !value)}>☰</button>
          <div>
            <p>市场分析助手</p>
            <h1>{current.label}</h1>
          </div>
          <div className="topbar-meta">
            <span className="status-dot" /> 系统运行中
          </div>
        </header>
        <div className="content">
          {view === "dashboard" && <DashboardView onNavigate={setView} />}
          {view === "sources" && <SourcesView onOpenTimeline={(sourceId) => { setTimelineSourceId(sourceId); setView("timeline"); }} />}
          {view === "timeline" && <TimelineView initialSourceId={timelineSourceId} onSourceChange={setTimelineSourceId} />}
          {view === "articles" && <ArticlesView />}
          {view === "reports" && <ReportsView />}
          {view === "settings" && <SettingsView />}
        </div>
      </main>
      {menuOpen && <button className="backdrop" aria-label="关闭菜单" onClick={() => setMenuOpen(false)} />}
    </div>
  );
}
