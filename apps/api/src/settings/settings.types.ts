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

export interface DeliverySettings {
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPassword: string;
  mailFrom: string;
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


