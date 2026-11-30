"use client";

import Link from "next/link";
import type { ViewName } from "../../lib/types";
import {
  AgentIcon,
  ArticlesIcon,
  DashboardIcon,
  PanelLeftIcon,
  ReportsIcon,
  SettingsIcon,
  SourcesIcon,
  TimelineIcon,
} from "../ui/Icons";
import type { ShellHealthSummary } from "./AppContext";

interface NavItemConfig {
  id: ViewName;
  label: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: (health: ShellHealthSummary) => string | undefined;
  showDot?: boolean;
}

export const NAV_GROUPS: Array<{ label: string; items: NavItemConfig[] }> = [
  {
    label: "洞察与分析",
    items: [
      {
        id: "dashboard",
        label: "情报总览",
        subtitle: "每日市场信号、趋势与来源健康总览",
        icon: DashboardIcon,
      },
      {
        id: "agent",
        label: "智能报告助手",
        subtitle: "多轮检索与研报精修工作台",
        icon: AgentIcon,
        badge: () => "AI",
      },
    ],
  },
  {
    label: "情报资产",
    items: [
      {
        id: "sources",
        label: "公众号订阅",
        subtitle: "按研究主题管理自动同步与分组",
        icon: SourcesIcon,
        badge: (h) => (h.loaded ? String(h.sourceCount) : undefined),
      },
      {
        id: "timeline",
        label: "公众号时间线",
        subtitle: "单号按发布时间脉络追踪核心观点",
        icon: TimelineIcon,
      },
      {
        id: "reports",
        label: "报告中心",
        subtitle: "结构化研报归档与定时推送计划",
        icon: ReportsIcon,
        badge: (h) => (h.loaded && h.reportCount > 0 ? String(h.reportCount) : undefined),
      },
      {
        id: "articles",
        label: "文章资料库",
        subtitle: "全文检索、AI 摘要与沉浸式阅读",
        icon: ArticlesIcon,
        badge: (h) => (h.loaded ? h.documentCount.toLocaleString("zh-CN") : undefined),
      },
    ],
  },
  {
    label: "系统",
    items: [
      {
        id: "settings",
        label: "系统配置",
        subtitle: "加密管理数据源、大模型与投递通道",
        icon: SettingsIcon,
        showDot: true,
      },
    ],
  },
];

export const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((group) => group.items);

export function Sidebar({
  activeView,
  collapsed,
  onToggleCollapse,
  onSelectView,
  health,
}: {
  activeView: ViewName;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onSelectView: (view: ViewName) => void;
  health: ShellHealthSummary;
}) {
  const configReady = health.mp2rssConfigured && health.llmConfigured;

  return (
    <aside className={`sidebar ${collapsed ? "collapsed" : ""}`}>
      <div className="sidebar-head">
        <button
          type="button"
          className="brand-mark-btn"
          onClick={collapsed ? onToggleCollapse : undefined}
          title={collapsed ? "展开侧边栏" : "Wec-Work 市场情报分析台"}
        >
          <img
            className="brand-mark-img"
            src="/wec-work-mark.svg"
            alt="Wec-Work"
            width={32}
            height={32}
          />
          <div className="brand-text">
            <strong>Wec-Work</strong>
            <small>市场情报分析台</small>
          </div>
        </button>
        <button
          type="button"
          className="icon-btn collapse-btn"
          onClick={onToggleCollapse}
          title="收起侧边栏"
          aria-label="收起侧边栏"
        >
          <PanelLeftIcon />
        </button>
      </div>

      <nav className="sidebar-nav" aria-label="主导航">
        {NAV_GROUPS.map((group) => (
          <div key={group.label}>
            <div className="nav-group-label">{group.label}</div>
            <div className="nav-list">
              {group.items.map((item) => {
                const Icon = item.icon;
                const badgeText = item.badge?.(health);
                return (
                  <Link
                    key={item.id}
                    href={`/${item.id}`}
                    className={`nav-item ${activeView === item.id ? "active" : ""}`}
                    title={item.label}
                    onClick={() => onSelectView(item.id)}
                  >
                    <Icon />
                    <span className="nav-label">{item.label}</span>
                    {badgeText && <span className="nav-badge">{badgeText}</span>}
                    {item.showDot && health.loaded && (
                      <span
                        className={`nav-dot ${configReady ? "" : "warn"}`}
                        title={configReady ? "核心配置已就绪" : "请完善 Mp2RSS 或 LLM 配置"}
                      />
                    )}
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="sidebar-foot">
        <div
          className="deploy-pill"
          onClick={collapsed ? onToggleCollapse : undefined}
          title={collapsed ? "展开侧边栏" : "私有化节点 · 数据留在你的本地网络中"}
        >
          <span className="pulse-dot" />
          <div className="sidebar-foot-text">
            <strong>私有化节点运行中</strong>
            <small>数据留在你的本地网络</small>
          </div>
        </div>
      </div>
    </aside>
  );
}
