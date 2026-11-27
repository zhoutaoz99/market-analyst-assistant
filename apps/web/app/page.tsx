"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { DashboardView } from "./components/DashboardView";
import { SourcesView } from "./components/SourcesView";
import { ArticlesView } from "./components/ArticlesView";
import { TimelineView } from "./components/TimelineView";
import { ReportsView } from "./components/ReportsView";
import { SettingsView } from "./components/SettingsView";
import { AgentView } from "./components/AgentView";

export type ViewName = "dashboard" | "agent" | "sources" | "timeline" | "articles" | "reports" | "settings";

const navigation: Array<{ id: ViewName; label: string; icon: string }> = [
  { id: "dashboard", label: "情报总览", icon: "⌁" },
  { id: "agent", label: "智能报告助手", icon: "✣" },
  { id: "sources", label: "公众号管理", icon: "◫" },
  { id: "timeline", label: "公众号时间线", icon: "⌇" },
  { id: "articles", label: "文章资料库", icon: "◩" },
  { id: "reports", label: "报告中心", icon: "✦" },
  { id: "settings", label: "系统配置", icon: "⚙" },
];

function isViewName(value: string): value is ViewName {
  return navigation.some((item) => item.id === value);
}

export default function ConsolePage() {
  const pathname = usePathname();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [timelineSourceId, setTimelineSourceId] = useState("");
  const pathView = pathname.split("/").filter(Boolean)[0] ?? "dashboard";
  const view: ViewName = isViewName(pathView) ? pathView : "dashboard";
  const current = navigation.find((item) => item.id === view)!;
  const workspaceClass = view === "agent"
    ? "agent-workspace"
    : view === "dashboard" ? "dashboard-workspace" : "";

  useEffect(() => {
    if (view !== "timeline") return;
    setTimelineSourceId(new URLSearchParams(window.location.search).get("source") ?? "");
  }, [pathname, view]);

  function navigate(nextView: ViewName) {
    router.push(`/${nextView}`);
  }

  function openTimeline(sourceId: string) {
    setTimelineSourceId(sourceId);
    router.push(`/timeline?source=${encodeURIComponent(sourceId)}`);
  }

  function changeTimelineSource(sourceId: string) {
    setTimelineSourceId(sourceId);
    window.history.replaceState(null, "", `/timeline?source=${encodeURIComponent(sourceId)}`);
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${menuOpen ? "open" : ""}`}>
        <div className="brand">
          <img className="brand-mark" src="/wec-work-mark.svg" alt="" width={41} height={41} />
          <div><strong>Wec-Work</strong><small>市场分析</small></div>
        </div>
        <nav>
          <p className="nav-caption">工作台</p>
          {navigation.map((item) => (
            <Link
              key={item.id}
              href={`/${item.id}`}
              className={view === item.id ? "active" : ""}
              onClick={() => setMenuOpen(false)}
            >
              <span className="nav-icon">{item.icon}</span>{item.label}
            </Link>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="pulse"><i /> 私有部署</div>
          <small>数据留在你的网络中</small>
        </div>
      </aside>

      <main className={`workspace ${workspaceClass}`}>
        <header className="topbar">
          <button className="menu-button" onClick={() => setMenuOpen((value) => !value)}>☰</button>
          <div>
            <p>Wec-Work 市场分析</p>
            <h1>{current.label}</h1>
          </div>
          <div className="topbar-meta">
            <span className="status-dot" /> 系统运行中
          </div>
        </header>
        <div className="content">
          {view === "dashboard" && <DashboardView onNavigate={navigate} />}
          {view === "agent" && <AgentView />}
          {view === "sources" && <SourcesView onOpenTimeline={openTimeline} />}
          {view === "timeline" && <TimelineView initialSourceId={timelineSourceId} onSourceChange={changeTimelineSource} />}
          {view === "articles" && <ArticlesView />}
          {view === "reports" && <ReportsView />}
          {view === "settings" && <SettingsView />}
        </div>
      </main>
      {menuOpen && <button className="backdrop" aria-label="关闭菜单" onClick={() => setMenuOpen(false)} />}
    </div>
  );
}
