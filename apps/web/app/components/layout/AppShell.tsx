"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api";
import type {
  DashboardData,
  DeliveryConfig,
  LlmConfig,
  Mp2RssConfig,
  Report,
  ViewName,
} from "../../lib/types";
import { AgentView } from "../AgentView";
import { ArticlesView } from "../ArticlesView";
import { DashboardView } from "../DashboardView";
import { ReportsView } from "../ReportsView";
import { SettingsView } from "../SettingsView";
import { SourcesView } from "../SourcesView";
import { TimelineView } from "../TimelineView";
import { ArticleReaderDrawer } from "../shared/ArticleReaderDrawer";
import { BatchImportDrawer } from "../shared/BatchImportDrawer";
import { ReportDetailDrawer } from "../shared/ReportDetailDrawer";
import { AppContext, type ShellHealthSummary } from "./AppContext";
import { CommandPalette } from "./CommandPalette";
import { ALL_NAV_ITEMS, Sidebar } from "./Sidebar";
import { Topbar } from "./Topbar";

const SIDEBAR_STORAGE_KEY = "wec-work:sidebar-collapsed";

const INITIAL_HEALTH: ShellHealthSummary = {
  sourceCount: 0,
  documentCount: 0,
  new24h: 0,
  groupCount: 0,
  reportCount: 0,
  providerAlerts: 0,
  mp2rssConfigured: false,
  llmConfigured: false,
  llmModel: "",
  deliveryConfigured: false,
  loaded: false,
};

function isViewName(value: string): value is ViewName {
  return ALL_NAV_ITEMS.some((item) => item.id === value);
}

export function AppShell() {
  const pathname = usePathname();
  const router = useRouter();

  const pathView = pathname.split("/").filter(Boolean)[0] ?? "dashboard";
  const view: ViewName = isViewName(pathView) ? pathView : "dashboard";

  const [collapsed, setCollapsed] = useState(false);
  const [health, setHealth] = useState<ShellHealthSummary>(INITIAL_HEALTH);
  const [dataVersion, setDataVersion] = useState(0);

  // URL-synced page initial filters
  const [timelineSourceId, setTimelineSourceId] = useState("");
  const [articlesQuery, setArticlesQuery] = useState<{ group: string; source: string }>({
    group: "",
    source: "",
  });
  const [agentReportId, setAgentReportId] = useState("");

  // Cross-page agent handoff prompt
  const [pendingAgentPrompt, setPendingAgentPrompt] = useState("");
  const pendingPromptRef = useRef("");

  // Global overlays
  const [readerState, setReaderState] = useState<{ id: string; siblingIds: string[] } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdReport, setCmdReport] = useState<Report | null>(null);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
      if (saved === "1") setCollapsed(true);
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleCollapse = useCallback(() => {
    setCollapsed((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const refreshShell = useCallback(() => {
    Promise.all([
      api<DashboardData>("/v1/dashboard").catch(() => null),
      api<{ items: Array<{ id: string }> }>("/v1/reports?limit=200").catch(() => ({ items: [] })),
      api<Mp2RssConfig>("/v1/settings/mp2rss").catch(() => null),
      api<LlmConfig>("/v1/settings/llm").catch(() => null),
      api<DeliveryConfig>("/v1/settings/delivery").catch(() => null),
    ]).then(([dash, reportRes, mp2rss, llm, delivery]) => {
      setHealth({
        sourceCount: dash?.summary.total_source_count ?? dash?.summary.source_count ?? 0,
        documentCount: dash?.summary.document_count ?? 0,
        new24h: dash?.summary.new_24h ?? 0,
        groupCount: dash?.summary.group_count ?? 0,
        reportCount: reportRes.items.length,
        providerAlerts: dash?.summary.provider_alerts ?? 0,
        mp2rssConfigured: Boolean(mp2rss?.hasFeedKey),
        llmConfigured: Boolean(llm?.hasApiKey),
        llmModel: llm?.model ?? "",
        deliveryConfigured: Boolean(delivery?.smtpHost || delivery?.webhookUrl),
        loaded: true,
        mp2rss: mp2rss ?? undefined,
        llm: llm ?? undefined,
        delivery: delivery ?? undefined,
      });
    });
  }, []);

  useEffect(() => {
    refreshShell();
  }, [refreshShell]);

  // Sync URL search params when pathname changes
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (view === "timeline") {
      setTimelineSourceId(params.get("source") ?? "");
    } else if (view === "articles") {
      setArticlesQuery({
        group: params.get("group") ?? "",
        source: params.get("source") ?? "",
      });
    } else if (view === "agent") {
      setAgentReportId(params.get("report") ?? "");
    }
  }, [pathname, view]);

  // Global ⌘K / Ctrl+K shortcut
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCmdOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const navigate = useCallback(
    (nextView: ViewName, query?: Record<string, string | undefined>) => {
      const params = new URLSearchParams();
      if (query) {
        for (const [k, v] of Object.entries(query)) {
          if (v) params.set(k, v);
        }
      }
      if (nextView === "timeline") {
        setTimelineSourceId(query?.source ?? "");
      } else if (nextView === "articles") {
        setArticlesQuery({ group: query?.group ?? "", source: query?.source ?? "" });
      } else if (nextView === "agent") {
        setAgentReportId(query?.report ?? "");
      }
      const qs = params.toString();
      router.push(qs ? `/${nextView}?${qs}` : `/${nextView}`);
    },
    [router],
  );

  const openTimeline = useCallback(
    (sourceId: string) => {
      navigate("timeline", { source: sourceId });
    },
    [navigate],
  );

  const changeTimelineSource = useCallback((sourceId: string) => {
    setTimelineSourceId(sourceId);
    window.history.replaceState(null, "", `/timeline?source=${encodeURIComponent(sourceId)}`);
  }, []);

  const sendPromptToAgent = useCallback(
    (prompt: string) => {
      pendingPromptRef.current = prompt;
      setPendingAgentPrompt(prompt);
      router.push("/agent");
    },
    [router],
  );

  const consumeAgentPrompt = useCallback(() => {
    const text = pendingPromptRef.current;
    pendingPromptRef.current = "";
    setPendingAgentPrompt("");
    return text;
  }, []);

  const openArticleReader = useCallback((documentId: string, siblingIds: string[] = []) => {
    setReaderState({ id: documentId, siblingIds });
  }, []);

  const bumpDataVersion = useCallback(() => {
    setDataVersion((v) => v + 1);
  }, []);

  const contextValue = useMemo(
    () => ({
      view,
      health,
      dataVersion,
      pendingAgentPrompt,
      consumeAgentPrompt,
      sendPromptToAgent,
      openArticleReader,
      openImportDrawer: () => setImportOpen(true),
      openCommandPalette: () => setCmdOpen(true),
      navigate,
      refreshShell,
      bumpDataVersion,
    }),
    [
      bumpDataVersion,
      consumeAgentPrompt,
      dataVersion,
      health,
      navigate,
      openArticleReader,
      pendingAgentPrompt,
      refreshShell,
      sendPromptToAgent,
      view,
    ],
  );

  return (
    <AppContext.Provider value={contextValue}>
      <div className="app-frame">
        <Sidebar
          activeView={view}
          collapsed={collapsed}
          onToggleCollapse={toggleCollapse}
          onSelectView={(nextView) => {
            if (nextView === "articles") setArticlesQuery({ group: "", source: "" });
            if (nextView === "agent") setAgentReportId("");
          }}
          health={health}
        />

        <main className="workspace">
          <Topbar
            view={view}
            health={health}
            onOpenCmd={() => setCmdOpen(true)}
            onOpenImport={() => setImportOpen(true)}
            onNavigate={(next) => navigate(next)}
            onRefreshHealth={refreshShell}
          />

          <div className={`main-scroll ${view === "agent" ? "agent-mode" : ""}`}>
            {view === "dashboard" && <DashboardView />}
            {view === "agent" && <AgentView initialReportId={agentReportId} />}
            {view === "sources" && <SourcesView onOpenTimeline={openTimeline} />}
            {view === "timeline" && (
              <TimelineView
                initialSourceId={timelineSourceId}
                onSourceChange={changeTimelineSource}
              />
            )}
            {view === "articles" && (
              <ArticlesView
                initialGroupId={articlesQuery.group}
                initialSourceId={articlesQuery.source}
              />
            )}
            {view === "reports" && <ReportsView />}
            {view === "settings" && <SettingsView />}
          </div>
        </main>

        {readerState && (
          <ArticleReaderDrawer
            documentId={readerState.id}
            siblingIds={readerState.siblingIds}
            onSelectDocument={(id) =>
              setReaderState((curr) => (curr ? { ...curr, id } : { id, siblingIds: [] }))
            }
            onClose={() => setReaderState(null)}
          />
        )}

        {importOpen && <BatchImportDrawer onClose={() => setImportOpen(false)} />}

        {cmdOpen && (
          <CommandPalette
            onClose={() => setCmdOpen(false)}
            onOpenReport={(report) => setCmdReport(report)}
          />
        )}

        {cmdReport && (
          <ReportDetailDrawer
            report={cmdReport}
            onClose={() => setCmdReport(null)}
            onUpdated={refreshShell}
            onDeleted={() => {
              setCmdReport(null);
              refreshShell();
            }}
          />
        )}
      </div>
    </AppContext.Provider>
  );
}
