"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  api,
  setActiveTenantId,
  TENANT_REVOKED_EVENT,
  UNAUTHORIZED_EVENT,
} from "../../lib/api";
import type {
  AuthMeResponse,
  DashboardData,
  Report,
  SystemReadiness,
  TenantInfo,
  TenantMembership,
  TenantPermission,
  TenantSummary,
  ViewName,
} from "../../lib/types";
import { AgentView } from "../AgentView";
import { ArticlesView } from "../ArticlesView";
import { DashboardView } from "../DashboardView";
import { ReportsView } from "../ReportsView";
import { SettingsView } from "../SettingsView";
import { SourcesView } from "../SourcesView";
import { TenantMembersView } from "../TenantMembersView";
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
import { ALL_NAV_ITEMS, canAccessNavItem, Sidebar } from "./Sidebar";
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
  mp2rssPollIntervalSec: 1800,
  llmConfigured: false,
  llmModel: "",
  microsoftMailConfigured: false,
  microsoftMailEmail: "",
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
  const tenantRevokedBusyRef = useRef(false);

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
      setActiveTenantId(me.currentTenant?.id ?? null);
      setAuthState(me);
      setAuthLoading(false);
    } catch {
      setActiveTenantId(null);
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
      setActiveTenantId(null);
      setAuthState(null);
      redirectToLogin();
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [redirectToLogin]);

  useEffect(() => {
    const onTenantRevoked = () => {
      if (tenantRevokedBusyRef.current) return;
      tenantRevokedBusyRef.current = true;
      toast("当前工作空间权限已变更，已自动切换回可用空间", "error");
      void refreshAuth().finally(() => {
        window.setTimeout(() => {
          tenantRevokedBusyRef.current = false;
        }, 600);
      });
    };
    window.addEventListener(TENANT_REVOKED_EVENT, onTenantRevoked);
    return () => window.removeEventListener(TENANT_REVOKED_EVENT, onTenantRevoked);
  }, [refreshAuth, toast]);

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

  const isPlatformAdmin = Boolean(authState?.user.isPlatformAdmin || authState?.user.role === "admin");
  const isAdmin = isPlatformAdmin;
  const canGlobalLogout = Boolean(authState?.capabilities.canGlobalLogout);
  const permissions = useMemo<TenantPermission[]>(
    () => authState?.permissions ?? [],
    [authState?.permissions],
  );
  const permissionSet = useMemo(() => new Set<TenantPermission>(permissions), [permissions]);
  const hasPermission = useCallback(
    (permission: TenantPermission) => permissionSet.has(permission),
    [permissionSet],
  );
  const canReadDashboard = permissionSet.has("dashboard:read");
  const canReadReports = permissionSet.has("reports:read");
  const canImport = permissionSet.has("documents:import");
  const canConfigureSettings =
    isPlatformAdmin || permissionSet.has("settings:manage") || permissionSet.has("tokens:manage");

  const refreshShell = useCallback(() => {
    Promise.all([
      canReadDashboard ? api<DashboardData>("/v1/dashboard").catch(() => null) : Promise.resolve(null),
      canReadReports
        ? api<{ items: Array<{ id: string }> }>("/v1/reports?limit=200").catch(() => ({ items: [] }))
        : Promise.resolve({ items: [] }),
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
        mp2rssPollIntervalSec: readiness?.mp2rssPollIntervalSec ?? 1800,
        llmConfigured: Boolean(readiness?.llmConfigured),
        llmModel: readiness?.llmModel ?? "",
        microsoftMailConfigured: Boolean(readiness?.microsoftMailConfigured),
        microsoftMailEmail: readiness?.microsoftMailEmail ?? "",
        deliveryConfigured: Boolean(readiness?.deliveryConfigured),
        oidcEnabled: Boolean(readiness?.oidcEnabled),
        loaded: true,
      });
    });
  }, [canReadDashboard, canReadReports]);

  useEffect(() => {
    if (authState?.user) {
      refreshShell();
    }
  }, [authState?.user.id, authState?.currentTenant?.id, refreshShell]);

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

  const applyTenantSwitchResult = useCallback(
    (res: {
      currentTenant: TenantInfo;
      membership: TenantMembership;
      permissions: TenantPermission[];
      tenants: TenantSummary[];
    }) => {
      setActiveTenantId(res.currentTenant.id);
      setAuthState((curr) =>
        curr
          ? {
              ...curr,
              session: { ...curr.session, activeTenantId: res.currentTenant.id },
              currentTenant: res.currentTenant,
              membership: res.membership,
              permissions: res.permissions,
              tenants: res.tenants,
            }
          : curr,
      );
      setTimelineSourceId("");
      setArticlesQuery({ group: "", source: "" });
      setAgentReportId("");
      setReaderState(null);
      setCmdReport(null);
      setImportOpen(false);
      setHealth(INITIAL_HEALTH);
      setDataVersion((v) => v + 1);

      const nextPermSet = new Set<TenantPermission>(res.permissions);
      const currentNav = ALL_NAV_ITEMS.find((item) => item.id === view);
      if (currentNav && !canAccessNavItem(currentNav, isPlatformAdmin, (p) => nextPermSet.has(p))) {
        router.push("/dashboard");
      }
    },
    [isPlatformAdmin, router, view],
  );

  const switchTenant = useCallback(
    async (tenantId: string) => {
      try {
        const res = await api<{
          currentTenant: TenantInfo;
          membership: TenantMembership;
          permissions: TenantPermission[];
          tenants: TenantSummary[];
        }>("/v1/tenants/switch", {
          method: "POST",
          body: JSON.stringify({ tenantId }),
        });
        applyTenantSwitchResult(res);
        toast(`已切换至工作空间「${res.currentTenant.name}」`);
      } catch (error) {
        toast((error as Error).message, "error");
        throw error;
      }
    },
    [applyTenantSwitchResult, toast],
  );

  const createTeamTenant = useCallback(
    async (name: string) => {
      try {
        const res = await api<{
          currentTenant: TenantInfo;
          membership: TenantMembership;
          permissions: TenantPermission[];
          tenants: TenantSummary[];
        }>("/v1/tenants", {
          method: "POST",
          body: JSON.stringify({ name }),
        });
        applyTenantSwitchResult(res);
        toast(`已创建并切换至团队工作空间「${res.currentTenant.name}」`);
      } catch (error) {
        toast((error as Error).message, "error");
        throw error;
      }
    },
    [applyTenantSwitchResult, toast],
  );

  const logout = useCallback(
    async (mode: "local" | "global") => {
      try {
        const res = await api<{ ok: boolean; mode: string; redirectUrl: string }>("/v1/auth/logout", {
          method: "POST",
          body: JSON.stringify({ mode }),
        });
        setActiveTenantId(null);
        setAuthState(null);
        if (mode === "global" && /^https?:\/\//i.test(res.redirectUrl)) {
          window.location.assign(res.redirectUrl);
          return;
        }
        toast(mode === "global" ? "已退出所有 wec-work 系统" : "已退出市场情报分析台");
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

  const contextValue = useMemo(
    () =>
      authState
        ? {
            view,
            user: authState.user,
            session: authState.session,
            isAdmin,
            isPlatformAdmin,
            currentTenant: authState.currentTenant ?? null,
            membership: authState.membership ?? null,
            tenants: authState.tenants ?? [],
            permissions,
            permissionDefinitions: authState.permissionDefinitions ?? [],
            roleDefaults: authState.roleDefaults,
            hasPermission,
            switchTenant,
            createTeamTenant,
            canGlobalLogout,
            health,
            dataVersion,
            pendingAgentPrompt,
            consumeAgentPrompt,
            sendPromptToAgent,
            openArticleReader,
            openImportDrawer: () => {
              if (!canImport) {
                toast("当前工作空间权限不支持导入文章", "error");
                return;
              }
              setImportOpen(true);
            },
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
      canImport,
      consumeAgentPrompt,
      createTeamTenant,
      dataVersion,
      hasPermission,
      health,
      isAdmin,
      isPlatformAdmin,
      logout,
      navigate,
      openArticleReader,
      pendingAgentPrompt,
      permissions,
      refreshAuth,
      refreshShell,
      sendPromptToAgent,
      switchTenant,
      toast,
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

  const currentNavItem = ALL_NAV_ITEMS.find((item) => item.id === view);
  const isRestrictedView = Boolean(
    currentNavItem && !canAccessNavItem(currentNavItem, isPlatformAdmin, hasPermission),
  );
  const tenantKey = authState.currentTenant?.id ?? "default";

  return (
    <AppContext.Provider value={contextValue}>
      <div className="app-frame">
        <Sidebar
          activeView={view}
          collapsed={collapsed}
          mobileOpen={mobileNavOpen}
          isPlatformAdmin={isPlatformAdmin}
          user={authState.user}
          session={authState.session}
          currentTenant={authState.currentTenant ?? null}
          membership={authState.membership ?? null}
          tenants={authState.tenants ?? []}
          hasPermission={hasPermission}
          canGlobalLogout={canGlobalLogout}
          onToggleCollapse={toggleCollapse}
          onCloseMobile={() => setMobileNavOpen(false)}
          onSelectView={(nextView) => {
            if (nextView === "articles") setArticlesQuery({ group: "", source: "" });
            if (nextView === "agent") setAgentReportId("");
          }}
          onSwitchTenant={switchTenant}
          onCreateTeamTenant={createTeamTenant}
          onOpenChangePassword={() => setPasswordModalOpen(true)}
          onNavigate={(next) => navigate(next)}
          onLogout={logout}
          health={health}
        />

        <main className="workspace">
          <Topbar
            view={view}
            isAdmin={isPlatformAdmin}
            canConfigureSettings={canConfigureSettings}
            health={health}
            onOpenMobileNav={() => setMobileNavOpen(true)}
            onOpenCmd={() => setCmdOpen(true)}
            onNavigate={(next) => navigate(next)}
            onRefreshHealth={refreshShell}
          />

          <div className={`main-scroll ${view === "agent" ? "agent-mode" : ""}`}>
            {isRestrictedView ? (
              <div className="container">
                <div className="empty-state forbidden-card">
                  <div className="forbidden-icon">
                    <ShieldIcon width={24} height={24} />
                  </div>
                  <strong>
                    {view === "users" ? "仅平台超级管理员可访问此页面" : "当前工作空间无访问权限"}
                  </strong>
                  <p>
                    {view === "users"
                      ? `当前登录账号「${authState.user.displayName}」非平台超级管理员，无权访问平台级用户与全局认证审计。`
                      : `当前在工作空间「${authState.currentTenant?.name ?? "默认工作空间"}」中的权限不包含「${currentNavItem?.label ?? view}」。如需开通，请联系该空间管理员调整成员权限，或在左上角切换至其他工作空间。`}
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
                {view === "dashboard" && <DashboardView key={tenantKey} />}
                {view === "agent" && <AgentView key={tenantKey} initialReportId={agentReportId} />}
                {view === "sources" && (
                  <SourcesView key={tenantKey} onOpenTimeline={openTimeline} />
                )}
                {view === "timeline" && (
                  <TimelineView
                    key={tenantKey}
                    initialSourceId={timelineSourceId}
                    onSourceChange={changeTimelineSource}
                  />
                )}
                {view === "articles" && (
                  <ArticlesView
                    key={tenantKey}
                    initialGroupId={articlesQuery.group}
                    initialSourceId={articlesQuery.source}
                  />
                )}
                {view === "reports" && <ReportsView key={tenantKey} />}
                {view === "members" && <TenantMembersView key={tenantKey} />}
                {view === "settings" && <SettingsView key={tenantKey} />}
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
