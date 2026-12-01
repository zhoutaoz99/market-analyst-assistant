"use client";

import { useEffect, useRef, useState } from "react";
import type { ViewName } from "../../lib/types";
import { MenuIcon, PlusIcon, SearchIcon } from "../ui/Icons";
import { ALL_NAV_ITEMS } from "./Sidebar";
import { SystemHealthPopover } from "./SystemHealthPopover";
import type { ShellHealthSummary } from "./AppContext";

export function Topbar({
  view,
  isAdmin,
  canImport,
  canConfigureSettings,
  health,
  onOpenMobileNav,
  onOpenCmd,
  onOpenImport,
  onNavigate,
  onRefreshHealth,
}: {
  view: ViewName;
  isAdmin: boolean;
  canImport: boolean;
  canConfigureSettings: boolean;
  health: ShellHealthSummary;
  onOpenMobileNav: () => void;
  onOpenCmd: () => void;
  onOpenImport: () => void;
  onNavigate: (view: ViewName) => void;
  onRefreshHealth: () => void;
}) {
  const [healthOpen, setHealthOpen] = useState(false);
  const popRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!healthOpen) return;
    const onDocClick = (event: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(event.target as Node)) {
        setHealthOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setHealthOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [healthOpen]);

  const current = ALL_NAV_ITEMS.find((item) => item.id === view) ?? ALL_NAV_ITEMS[0];
  const dynamicSubtitle =
    view === "dashboard" && health.loaded
      ? `近 24h 新增 ${health.new24h} 篇行业文章 · ${health.groupCount} 个研究分组`
      : view === "settings" && !isAdmin
        ? "配置报告邮件（SMTP）与群机器人 Webhook 投递通道"
        : current.subtitle;

  const missingCore = health.loaded && (!health.mp2rssConfigured || !health.llmConfigured);
  const hasAttention = health.providerAlerts > 0 || missingCore;
  const pillText = !health.loaded
    ? "状态检测中"
    : health.providerAlerts > 0
      ? `${health.providerAlerts} 项待关注`
      : missingCore
        ? "待完成配置"
        : "系统运行正常";

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="icon-btn mobile-menu-btn"
          onClick={onOpenMobileNav}
          aria-label="打开导航菜单"
        >
          <MenuIcon />
        </button>
        <div className="topbar-title">
          <h1>{current.label}</h1>
          <span>{dynamicSubtitle}</span>
        </div>
      </div>

      <button type="button" className="cmd-trigger" onClick={onOpenCmd}>
        <SearchIcon width={15} height={15} />
        <span>搜索文章、公众号、报告或跳转页面…</span>
        <kbd>⌘K</kbd>
      </button>

      <div className="topbar-right" ref={popRef}>
        <button
          type="button"
          className="health-pill"
          onClick={() => setHealthOpen((curr) => !curr)}
          aria-expanded={healthOpen}
        >
          <span className={hasAttention ? "health-dot-warn" : "health-dot-ok"} />
          <span className="health-pill-text">{pillText}</span>
        </button>

        {canImport && (
          <button type="button" className="btn btn-primary btn-sm topbar-import-btn" onClick={onOpenImport}>
            <PlusIcon width={14} height={14} />
            <span>快捷导入</span>
          </button>
        )}

        {healthOpen && (
          <SystemHealthPopover
            health={health}
            isAdmin={isAdmin}
            canConfigureSettings={canConfigureSettings}
            onNavigate={onNavigate}
            onRefresh={onRefreshHealth}
            onClose={() => setHealthOpen(false)}
          />
        )}
      </div>
    </header>
  );
}
