import { DateTime } from "luxon";
import {
  MicrosoftMailChannelSummary,
  MicrosoftMailCloud,
  MicrosoftMailPublicView,
  MicrosoftMailSettings,
} from "./settings.types";

export interface StoredMicrosoftMailToken {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
  scope?: string;
  obtained_at?: number;
}

export interface MicrosoftCloudEndpoints {
  authBase: string;
  graphBase: string;
  scopes: string;
}

export function getMicrosoftCloudEndpoints(cloud: MicrosoftMailCloud): MicrosoftCloudEndpoints {
  if (cloud === "china") {
    return {
      authBase: "https://login.chinacloudapi.cn",
      graphBase: "https://microsoftgraph.chinacloudapi.cn",
      scopes:
        "offline_access https://microsoftgraph.chinacloudapi.cn/User.Read https://microsoftgraph.chinacloudapi.cn/Mail.Send",
    };
  }
  return {
    authBase: "https://login.microsoftonline.com",
    graphBase: "https://graph.microsoft.com",
    scopes: "offline_access User.Read Mail.Send",
  };
}

export function parseStoredMicrosoftToken(tokenJson: string | null | undefined): StoredMicrosoftMailToken | null {
  if (!tokenJson?.trim()) return null;
  try {
    const parsed = JSON.parse(tokenJson) as StoredMicrosoftMailToken;
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Matches wecare-wm convention: secret_expires_on (YYYY-MM-DD) expires at 00:00 Asia/Shanghai.
 */
export function isMicrosoftSecretExpired(secretExpiresOn: string | null | undefined, nowDate?: string): boolean {
  const trimmed = secretExpiresOn?.trim() || "";
  if (!trimmed || !/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const today = nowDate ?? DateTime.now().setZone("Asia/Shanghai").toISODate() ?? "";
  if (!today) return false;
  return today >= trimmed;
}

export function isMicrosoftMailConfigured(settings: MicrosoftMailSettings): boolean {
  return Boolean(
    settings.tenantId.trim() &&
      settings.clientId.trim() &&
      settings.clientSecret.trim(),
  );
}

export function isMicrosoftMailConnected(settings: MicrosoftMailSettings): boolean {
  const token = parseStoredMicrosoftToken(settings.tokenJson);
  return Boolean(settings.connectedEmail.trim() && token?.refresh_token);
}

export function isMicrosoftMailReady(settings: MicrosoftMailSettings, nowDate?: string): boolean {
  return Boolean(
    settings.enabled &&
      isMicrosoftMailConfigured(settings) &&
      !isMicrosoftSecretExpired(settings.secretExpiresOn, nowDate) &&
      isMicrosoftMailConnected(settings),
  );
}

export function buildMicrosoftMailPublicView(
  settings: MicrosoftMailSettings,
  nowDate?: string,
): MicrosoftMailPublicView {
  const endpoints = getMicrosoftCloudEndpoints(settings.cloud);
  const secretExpired = isMicrosoftSecretExpired(settings.secretExpiresOn, nowDate);
  const connected = isMicrosoftMailConnected(settings);
  const ready = isMicrosoftMailReady(settings, nowDate);
  return {
    enabled: Boolean(settings.enabled),
    cloud: settings.cloud === "china" ? "china" : "global",
    tenantId: settings.tenantId,
    clientId: settings.clientId,
    clientSecret: "",
    hasClientSecret: Boolean(settings.clientSecret),
    secretExpiresOn: settings.secretExpiresOn,
    secretExpired,
    redirectUri: settings.redirectUri,
    expectedSenderEmail: settings.expectedSenderEmail,
    saveToSentItems: Boolean(settings.saveToSentItems),
    connected,
    connectedEmail: settings.connectedEmail,
    connectedDisplayName: settings.connectedDisplayName,
    connectedAt: settings.connectedAt,
    tokenExpiresAt: settings.tokenExpiresAt,
    lastRefreshedAt: settings.lastRefreshedAt,
    lastError: settings.lastError,
    lastErrorAt: settings.lastErrorAt,
    ready,
    scopes: endpoints.scopes,
  };
}

export function buildMicrosoftMailChannelSummary(
  settings: MicrosoftMailSettings,
  nowDate?: string,
): MicrosoftMailChannelSummary {
  const configured = isMicrosoftMailConfigured(settings);
  const connected = isMicrosoftMailConnected(settings);
  const secretExpired = isMicrosoftSecretExpired(settings.secretExpiresOn, nowDate);
  const ready = isMicrosoftMailReady(settings, nowDate);
  return {
    enabled: Boolean(settings.enabled),
    configured,
    connected,
    ready,
    secretExpired,
    connectedEmail: settings.connectedEmail,
    connectedDisplayName: settings.connectedDisplayName,
    lastError: settings.lastError,
  };
}
