"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../../lib/api";
import type { DocumentSummary, Report, Source } from "../../lib/types";
import { useAppShell } from "./AppContext";
import { ALL_NAV_ITEMS, canAccessNavItem } from "./Sidebar";
import { registerEscapeHandler } from "../ui/overlayStack";
import {
  ArticlesIcon,
  PlusIcon,
  ReportsIcon,
  SearchIcon,
  SourcesIcon,
  SparkleIcon,
} from "../ui/Icons";

interface CommandEntry {
  id: string;
  section: string;
  label: string;
  tag: string;
  icon: React.ReactNode;
  run: () => void;
}

export function CommandPalette({
  onClose,
  onOpenReport,
}: {
  onClose: () => void;
  onOpenReport: (report: Report) => void;
}) {
  const { navigate, openArticleReader, openImportDrawer, isPlatformAdmin, hasPermission } = useAppShell();

  const [query, setQuery] = useState("");
  const [docs, setDocs] = useState<DocumentSummary[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [focusIdx, setFocusIdx] = useState(0);

  useEffect(() => {
    Promise.all([
      api<{ items: DocumentSummary[] }>("/v1/documents?limit=8").catch(() => ({ items: [] })),
      api<{ items: Report[] }>("/v1/reports?limit=8").catch(() => ({ items: [] })),
      api<Source[]>("/v1/sources").catch(() => []),
    ]).then(([docRes, reportRes, sourceList]) => {
      setDocs(docRes.items);
      setReports(reportRes.items);
      setSources(sourceList);
    });
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) return;
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ limit: "8", search: trimmed });
      api<{ items: DocumentSummary[] }>(`/v1/documents?${params}`)
        .then((res) => setDocs(res.items))
        .catch(() => undefined);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [query]);

  const entries = useMemo<CommandEntry[]>(() => {
    const q = query.trim().toLowerCase();
    const list: CommandEntry[] = [];

    const quickActions: CommandEntry[] = [
      ...(hasPermission("agent:use")
        ? [
            {
              id: "act-agent",
              section: "快捷操作",
              label: "发起新的 AI 市场专题分析",
              tag: "智能助手",
              icon: <SparkleIcon />,
              run: () => navigate("agent"),
            },
          ]
        : []),
      ...(hasPermission("documents:import")
        ? [
            {
              id: "act-import",
              section: "快捷操作",
              label: "批量导入公众号历史文章 URL",
              tag: "快捷导入",
              icon: <PlusIcon />,
              run: () => openImportDrawer(),
            },
          ]
        : []),
      ...ALL_NAV_ITEMS.filter((item) => canAccessNavItem(item, isPlatformAdmin, hasPermission)).map((item) => {
        const Icon = item.icon;
        const subtitle =
          item.id === "settings" && !isPlatformAdmin
            ? "配置当前空间的报告企业微信私聊、邮件（SMTP）与 Webhook 投递通道"
            : item.subtitle;
        return {
          id: `nav-${item.id}`,
          section: "页面跳转",
          label: `${item.label} — ${subtitle}`,
          tag: "页面",
          icon: <Icon />,
          run: () => navigate(item.id),
        };
      }),
    ];

    for (const act of quickActions) {
      if (!q || act.label.toLowerCase().includes(q) || act.tag.toLowerCase().includes(q)) {
        list.push(act);
      }
    }

    const matchingSources = sources
      .filter((s) => !q || s.name.toLowerCase().includes(q) || (s.group_name ?? "").toLowerCase().includes(q))
      .slice(0, 4);
    for (const src of matchingSources) {
      list.push({
        id: `src-${src.id}`,
        section: "公众号时间线",
        label: src.name,
        tag: `${src.document_count} 篇`,
        icon: <SourcesIcon />,
        run: () => navigate("timeline", { source: src.id }),
      });
    }

    const matchingDocs = docs
      .filter(
        (d) =>
          !q ||
          d.title.toLowerCase().includes(q) ||
          d.source_name.toLowerCase().includes(q) ||
          (d.summary ?? "").toLowerCase().includes(q),
      )
      .slice(0, 5);
    for (const doc of matchingDocs) {
      list.push({
        id: `doc-${doc.id}`,
        section: "文章资料库",
        label: doc.title,
        tag: doc.source_name,
        icon: <ArticlesIcon />,
        run: () => openArticleReader(doc.id, matchingDocs.map((d) => d.id)),
      });
    }

    const matchingReports = reports
      .filter((r) => !q || r.title.toLowerCase().includes(q))
      .slice(0, 4);
    for (const rep of matchingReports) {
      list.push({
        id: `rep-${rep.id}`,
        section: "报告归档",
        label: rep.title,
        tag: rep.report_type === "daily" ? "日报" : rep.report_type === "weekly" ? "周报" : "月报",
        icon: <ReportsIcon />,
        run: () => onOpenReport(rep),
      });
    }

    return list;
  }, [docs, hasPermission, isPlatformAdmin, navigate, onOpenReport, openArticleReader, openImportDrawer, query, reports, sources]);

  useEffect(() => {
    setFocusIdx(0);
  }, [query]);

  useEffect(() => registerEscapeHandler(onClose), [onClose]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setFocusIdx((idx) => (entries.length ? (idx + 1) % entries.length : 0));
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setFocusIdx((idx) => (entries.length ? (idx - 1 + entries.length) % entries.length : 0));
      } else if (event.key === "Enter" && entries[focusIdx]) {
        event.preventDefault();
        onClose();
        entries[focusIdx].run();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [entries, focusIdx, onClose]);

  if (typeof document === "undefined") return null;

  let lastSection = "";

  return createPortal(
    <div
      className="overlay cmd-mode"
      role="dialog"
      aria-modal="true"
      aria-label="全局命令搜索面板"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="cmd-panel">
        <div className="cmd-input-row">
          <SearchIcon style={{ color: "var(--ink-3)" }} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索文章、公众号、报告，或快速跳转功能…"
            autoFocus
          />
          <kbd>ESC</kbd>
        </div>

        <div className="cmd-results">
          {entries.length > 0 ? (
            entries.map((entry, idx) => {
              const showSection = entry.section !== lastSection;
              lastSection = entry.section;
              return (
                <div key={entry.id}>
                  {showSection && <div className="cmd-section-label">{entry.section}</div>}
                  <button
                    type="button"
                    className={`cmd-item ${idx === focusIdx ? "focused" : ""}`}
                    onMouseEnter={() => setFocusIdx(idx)}
                    onClick={() => {
                      onClose();
                      entry.run();
                    }}
                  >
                    <span className="cmd-item-main">
                      <span style={{ color: "var(--ink-3)", display: "inline-flex" }}>{entry.icon}</span>
                      <span className="cmd-item-title">{entry.label}</span>
                    </span>
                    <span className="badge badge-neutral">{entry.tag}</span>
                  </button>
                </div>
              );
            })
          ) : (
            <div style={{ padding: "28px 16px", textAlign: "center", fontSize: 13.5, color: "var(--ink-3)" }}>
              未找到匹配「{query}」的页面或情报记录
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
