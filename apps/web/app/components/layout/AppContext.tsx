"use client";

import { createContext, useContext } from "react";
import type { DeliveryConfig, LlmConfig, Mp2RssConfig, ViewName } from "../../lib/types";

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
  loaded: boolean;
  mp2rss?: Mp2RssConfig;
  llm?: LlmConfig;
  delivery?: DeliveryConfig;
}

export interface AppContextValue {
  view: ViewName;
  health: ShellHealthSummary;
  dataVersion: number;
  pendingAgentPrompt: string;
  consumeAgentPrompt: () => string;
  sendPromptToAgent: (prompt: string) => void;
  openArticleReader: (documentId: string, siblingIds?: string[]) => void;
  openImportDrawer: () => void;
  openCommandPalette: () => void;
  navigate: (view: ViewName, query?: Record<string, string | undefined>) => void;
  refreshShell: () => void;
  bumpDataVersion: () => void;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useAppShell() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useAppShell must be used inside AppShell");
  return ctx;
}
