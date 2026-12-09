export type SettingsSectionId =
  | "mp2rss"
  | "llm"
  | "microsoft-mail"
  | "prompts"
  | "delivery"
  | "tokens"
  | "oidc";

export interface TestResultState {
  ok: boolean;
  message: string;
  latencyMs?: number;
  warnings?: string[];
}
