"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { api, UNAUTHORIZED_EVENT } from "../../lib/api";
import type {
  AuthMeResponse,
  DashboardData,
  Report,
  SystemReadiness,
  ViewName,
} from "../../lib/types";
import { AgentView } from "../AgentView";
import { ArticlesView } from "../ArticlesView";
import { DashboardView } from "../DashboardView";
import { ReportsView } from "../ReportsView";
import { SettingsView } from "../SettingsView";
import { SourcesView } from "../SourcesView";
import { TimelineView } from "../TimelineView";
import { UsersView } from "../UsersView";
import { ArticleReaderDrawer } from "../shared/ArticleReaderDrawer";
import { BatchImportDrawer } from "../shared/BatchImportDrawer";
import { ReportDetailDrawer } from "../shared/ReportDetailDrawer";
import { ShieldIcon } from "../ui/Icons";
import { Modal } from "../ui/Modal";
import { useToast } from "../ui/ToastProvider";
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
  oidcEnabled: false,
  loaded: false,
};

function isViewName(value: string): value is ViewName {
  return ALL_NAV_ITEMS.some((item) => item.id === value);
}

export function AppShell() {
  const pathname = usePathname();
  const router = useRouter();
  const { toast } = useToast();

  const pathView = pathname.split("/").filter(Boolean)[0] ?? "dashboard";
  const view: ViewName = isViewName(pathView) ? pathView : "dashboard";

  const [authState, setAuthState] = useState<AuthMeResponse | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const redirectingRef = useRef(false);

  const [collapsed, setCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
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

  // Change own password modal
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordForm, setPasswordForm] = useState({
    currentPassword: "",
    newPassword: "",
    confirmPassword: "",
  });

  const redirectToLogin = useCallback(() => {
    if (redirectingRef.current) return;
    redirectingRef.current = true;
    const currentPath =
      typeof window !== "undefined"
        ? `${window.location.pathname}${window.location.search}`
        : pathname;
    const target =
      currentPath && currentPath !== "/" && !currentPath.startsWith("/login")
        ? `/login?return_to=${encodeURIComponent(currentPath)}`
        : "/login";
    router.replace(target);
  }, [pathname, router]);

  const refreshAuth = useCallback(async () => {
    try {
      const me = await api<AuthMeResponse>("/v1/auth/me");
      redirectingRef.current = false;
      setAuthState(me);
      setAuthLoading(false);
    } catch {
      setAuthState(null);
      setAuthLoading(false);
      redirectToLogin();
    }
  }, [redirectToLogin]);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  useEffect(() => {
    const onUnauthorized = () => {
      setAuthState(null);
      redirectToLogin();
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [redirectToLogin]);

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
      api<SystemReadiness>("/v1/system/readiness").catch(() => null),
    ]).then(([dash, reportRes, readiness]) => {
      setHealth({
        sourceCount: dash?.summary.total_source_count ?? dash?.summary.source_count ?? 0,
        documentCount: dash?.summary.document_count ?? 0,
        new24h: dash?.summary.new_24h ?? 0,
        groupCount: dash?.summary.group_count ?? 0,
        reportCount: reportRes.items.length,
        providerAlerts: dash?.summary.provider_alerts ?? 0,
        mp2rssConfigured: Boolean(readiness?.mp2rssConfigured),
        llmConfigured: Boolean(readiness?.llmConfigured),
        llmModel: readiness?.llmModel ?? "",
        deliveryConfigured: Boolean(readiness?.deliveryConfigured),
        oidcEnabled: Boolean(readiness?.oidcEnabled),
        loaded: true,
      });
    });
  }, []);

  useEffect(() => {
    if (authState?.user) {
      refreshShell();
    }
  }, [authState?.user, refreshShell]);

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

  const logout = useCallback(
    async (mode: "local" | "global") => {
      try {
        const res = await api<{ ok: boolean; mode: string; redirectUrl: string }>("/v1/auth/logout", {
          method: "POST",
          body: JSON.stringify({ mode }),
        });
        setAuthState(null);
        if (mode === "global" && /^https?:\/\//i.test(res.redirectUrl)) {
          window.location.assign(res.redirectUrl);
          return;
        }
        toast(mode === "global" ? "已退出登录" : "已退出当前应用会话");
        router.replace(res.redirectUrl || "/login?logged_out=1");
      } catch (error) {
        toast((error as Error).message, "error");
      }
    },
    [router, toast],
  );

  async function submitChangePassword(event: FormEvent) {
    event.preventDefault();
    if (passwordForm.newPassword.length < 8) {
      toast("新密码至少需要 8 位字符", "error");
      return;
    }
    if (passwordForm.newPassword !== passwordForm.confirmPassword) {
      toast("两次输入的新密码不一致", "error");
      return;
    }
    setPasswordBusy(true);
    try {
      await api("/v1/auth/change-password", {
        method: "POST",
        body: JSON.stringify({
          currentPassword: passwordForm.currentPassword || undefined,
          newPassword: passwordForm.newPassword,
        }),
      });
      toast("本地登录密码已更新，其他设备会话已自动失效");
      setPasswordModalOpen(false);
      setPasswordForm({ currentPassword: "", newPassword: "", confirmPassword: "" });
      await refreshAuth();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setPasswordBusy(false);
    }
  }

  const isAdmin = authState?.user.role === "admin";
  const canGlobalLogout = Boolean(authState?.capabilities.canGlobalLogout);

  const contextValue = useMemo(
    () =>
      authState
        ? {
            view,
            user: authState.user,
            session: authState.session,
            isAdmin,
            canGlobalLogout,
            health,
            dataVersion,
            pendingAgentPrompt,
            consumeAgentPrompt,
            sendPromptToAgent,
            openArticleReader,
            openImportDrawer: () => setImportOpen(true),
            openCommandPalette: () => setCmdOpen(true),
            openChangePassword: () => setPasswordModalOpen(true),
            navigate,
            refreshShell,
            refreshAuth,
            logout,
            bumpDataVersion,
          }
        : null,
    [
      authState,
      bumpDataVersion,
      canGlobalLogout,
      consumeAgentPrompt,
      dataVersion,
      health,
      isAdmin,
      logout,
      navigate,
      openArticleReader,
      pendingAgentPrompt,
      refreshAuth,
      refreshShell,
      sendPromptToAgent,
      view,
    ],
  );

  if (authLoading || !authState || !contextValue) {
    return (
      <div className="auth-page">
        <div className="auth-card" style={{ maxWidth: 380, textAlign: "center" }}>
          <img
            src="/wec-work-mark.svg"
            alt="Wec-Work"
            width={40}
            height={40}
            style={{ margin: "0 auto 12px", borderRadius: 10 }}
          />
          <strong style={{ display: "block", fontSize: 16, color: "var(--ink)" }}>
            正在验证登录状态…
          </strong>
          <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--ink-3)" }}>
            即将进入 Wec-Work 市场情报分析台
          </p>
        </div>
      </div>
    );
  }

  const isAdminRestrictedView = (view === "settings" || view === "users") && !isAdmin;

  return (
    <AppContext.Provider value={contextValue}>
      <div className="app-frame">
        <Sidebar
          activeView={view}
          collapsed={collapsed}
          mobileOpen={mobileNavOpen}
          isAdmin={isAdmin}
          user={authState.user}
          session={authState.session}
          canGlobalLogout={canGlobalLogout}
          onToggleCollapse={toggleCollapse}
          onCloseMobile={() => setMobileNavOpen(false)}
          onSelectView={(nextView) => {
            if (nextView === "articles") setArticlesQuery({ group: "", source: "" });
            if (nextView === "agent") setAgentReportId("");
          }}
          onOpenChangePassword={() => setPasswordModalOpen(true)}
          onNavigate={(next) => navigate(next)}
          onLogout={logout}
          health={health}
        />

        <main className="workspace">
          <Topbar
            view={view}
            isAdmin={isAdmin}
            health={health}
            onOpenMobileNav={() => setMobileNavOpen(true)}
            onOpenCmd={() => setCmdOpen(true)}
            onOpenImport={() => setImportOpen(true)}
            onNavigate={(next) => navigate(next)}
            onRefreshHealth={refreshShell}
          />

          <div className={`main-scroll ${view === "agent" ? "agent-mode" : ""}`}>
            {isAdminRestrictedView ? (
              <div className="container">
                <div className="empty-state forbidden-card">
                  <div className="forbidden-icon">
                    <ShieldIcon width={24} height={24} />
                  </div>
                  <strong>仅管理员可访问此页面</strong>
                  <p>
                    当前登录账号「{authState.user.displayName}」角色为普通成员，无权查看或修改系统配置与用户权限。如需调整数据源、模型、投递或 wec-work 统一认证配置，请联系系统管理员。
                  </p>
                  <div className="empty-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => navigate("dashboard")}
                    >
                      返回情报总览
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <>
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
                {view === "users" && <UsersView />}
              </>
            )}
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

        {passwordModalOpen && (
          <Modal
            title={authState.user.hasPassword ? "修改本地登录密码" : "设置本地备用密码"}
            onClose={() => setPasswordModalOpen(false)}
            footer={
              <>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setPasswordModalOpen(false)}
                >
                  取消
                </button>
                <button
                  type="submit"
                  form="change-own-password-form"
                  className="btn btn-primary"
                  disabled={passwordBusy}
                >
                  {passwordBusy ? "保存中…" : "保存密码"}
                </button>
              </>
            }
          >
            <form
              id="change-own-password-form"
              className="auth-form"
              onSubmit={(event) => void submitChangePassword(event)}
            >
              {authState.user.hasPassword && (
                <div>
                  <label className="field-label" htmlFor="own-current-pwd">当前密码</label>
                  <input
                    id="own-current-pwd"
                    className="input"
                    type="password"
                    required
                    value={passwordForm.currentPassword}
                    onChange={(e) =>
                      setPasswordForm({ ...passwordForm, currentPassword: e.target.value })
                    }
                    autoComplete="current-password"
                  />
                </div>
              )}
              <div>
                <label className="field-label" htmlFor="own-new-pwd">新密码（至少 8 位）</label>
                <input
                  id="own-new-pwd"
                  className="input"
                  type="password"
                  required
                  minLength={8}
                  value={passwordForm.newPassword}
                  onChange={(e) =>
                    setPasswordForm({ ...passwordForm, newPassword: e.target.value })
                  }
                  autoComplete="new-password"
                />
              </div>
              <div>
                <label className="field-label" htmlFor="own-confirm-pwd">确认新密码</label>
                <input
                  id="own-confirm-pwd"
                  className="input"
                  type="password"
                  required
                  minLength={8}
                  value={passwordForm.confirmPassword}
                  onChange={(e) =>
                    setPasswordForm({ ...passwordForm, confirmPassword: e.target.value })
                  }
                  autoComplete="new-password"
                />
              </div>
            </form>
          </Modal>
        )}
      </div>
    </AppContext.Provider>
  );
}
