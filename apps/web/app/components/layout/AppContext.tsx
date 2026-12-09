"use client";

import { createContext, useContext } from "react";
import type {
  AuthSessionInfo,
  AuthUser,
  PermissionDefinition,
  TenantInfo,
  TenantMembership,
  TenantPermission,
  TenantRole,
  TenantSummary,
  ViewName,
} from "../../lib/types";

export interface ShellHealthSummary {
  sourceCount: number;
  documentCount: number;
  new24h: number;
  groupCount: number;
  reportCount: number;
  providerAlerts: number;
  mp2rssConfigured: boolean;
  mp2rssPollIntervalSec: number;
  llmConfigured: boolean;
  llmModel: string;
  microsoftMailConfigured: boolean;
  microsoftMailEmail: string;
  deliveryConfigured: boolean;
  oidcEnabled: boolean;
  loaded: boolean;
}

export interface AppContextValue {
  view: ViewName;
  user: AuthUser;
  session: AuthSessionInfo;
  isAdmin: boolean;
  isPlatformAdmin: boolean;
  currentTenant: TenantInfo | null;
  membership: TenantMembership | null;
  tenants: TenantSummary[];
  permissions: TenantPermission[];
  permissionDefinitions: PermissionDefinition[];
  roleDefaults: Record<TenantRole, TenantPermission[]>;
  hasPermission: (permission: TenantPermission) => boolean;
  switchTenant: (tenantId: string) => Promise<void>;
  createTeamTenant: (name: string) => Promise<void>;
  canGlobalLogout: boolean;
  health: ShellHealthSummary;
  dataVersion: number;
  pendingAgentPrompt: string;
  consumeAgentPrompt: () => string;
  sendPromptToAgent: (prompt: string) => void;
  openArticleReader: (documentId: string, siblingIds?: string[]) => void;
  openImportDrawer: () => void;
  openCommandPalette: () => void;
  openChangePassword: () => void;
  navigate: (view: ViewName, query?: Record<string, string | undefined>) => void;
  refreshShell: () => void;
  refreshAuth: () => Promise<void>;
  logout: (mode: "local" | "global") => Promise<void>;
  bumpDataVersion: () => void;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useAppShell() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useAppShell must be used inside AppShell");
  return ctx;
}
