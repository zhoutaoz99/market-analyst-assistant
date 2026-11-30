"use client";

import { createContext, useContext } from "react";
import type {
  AuthSessionInfo,
  AuthUser,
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
  llmConfigured: boolean;
  llmModel: string;
  deliveryConfigured: boolean;
  oidcEnabled: boolean;
  loaded: boolean;
}

export interface AppContextValue {
  view: ViewName;
  user: AuthUser;
  session: AuthSessionInfo;
  isAdmin: boolean;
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
