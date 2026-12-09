import type {
  ReportPromptEntryConfig,
  ReportPromptProfile,
  ReportPromptTemplate,
} from "../reports/report-prompt-templates";
import type { ReportType } from "../reports/reports.types";

export interface LlmSettings {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxDocuments: number;
}

export interface Mp2RssSettings {
  baseUrl: string;
  feedKey: string;
  pollIntervalSec: number;
}

export type WeComSendMode = "file" | "markdown";

export type MicrosoftMailCloud = "global" | "china";

export interface MicrosoftMailSettings {
  enabled: boolean;
  cloud: MicrosoftMailCloud;
  tenantId: string;
  clientId: string;
  clientSecret: string;
  secretExpiresOn: string;
  redirectUri: string;
  expectedSenderEmail: string;
  saveToSentItems: boolean;
  connectedEmail: string;
  connectedDisplayName: string;
  connectedAt: string;
  connectedByUserId: string;
  tokenJson: string;
  tokenExpiresAt: string;
  lastRefreshedAt: string;
  lastError: string;
  lastErrorAt: string;
}

export interface MicrosoftMailPublicView {
  enabled: boolean;
  cloud: MicrosoftMailCloud;
  tenantId: string;
  clientId: string;
  clientSecret: string;
  hasClientSecret: boolean;
  secretExpiresOn: string;
  secretExpired: boolean;
  redirectUri: string;
  expectedSenderEmail: string;
  saveToSentItems: boolean;
  connected: boolean;
  connectedEmail: string;
  connectedDisplayName: string;
  connectedAt: string;
  tokenExpiresAt: string;
  lastRefreshedAt: string;
  lastError: string;
  lastErrorAt: string;
  ready: boolean;
  scopes: string;
}

export interface MicrosoftMailChannelSummary {
  enabled: boolean;
  configured: boolean;
  connected: boolean;
  ready: boolean;
  secretExpired: boolean;
  connectedEmail: string;
  connectedDisplayName: string;
  lastError: string;
}

export interface DeliverySettings {
  webhookUrl: string;
  webhookBearerToken: string;
  wecomBotId: string;
  wecomBotSecret: string;
  wecomDefaultChatId: string;
  wecomSendMode: WeComSendMode;
}

export type ReportPromptSettings = Record<ReportType, string>;

export interface ReportPromptSettingsView {
  profiles: ReportPromptProfile[];
  templates: ReportPromptTemplate[];
  defaults: ReportPromptSettings;
  prompts: ReportPromptSettings;
  effective: ReportPromptSettings;
  customized: Record<ReportType, boolean>;
  configs: Record<ReportType, ReportPromptEntryConfig>;
}

export type OidcTokenAuthMethod = "client_secret_basic" | "client_secret_post" | "none";

export interface OidcSettings {
  enabled: boolean;
  issuer: string;
  clientId: string;
  clientSecret: string;
  isPublic: boolean;
  tokenEndpointAuthMethod: OidcTokenAuthMethod;
  redirectUri: string;
  postLogoutRedirectUri: string;
  scopes: string;
  allowJit: boolean;
  requireEmployeeNo: boolean;
  adminEmployeeNos: string[];
  localLoginEnabled: boolean;
  sessionTtlHours: number;
  buttonLabel: string;
  autoRedirect: boolean;
}


