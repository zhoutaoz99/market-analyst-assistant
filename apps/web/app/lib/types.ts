export interface Group {
  id: string;
  name: string;
  description: string;
  color: string;
  source_count: number;
}

export interface Source {
  id: string;
  name: string;
  group_id?: string;
  group_name?: string;
  group_color?: string;
  enabled: boolean;
  poll_interval_sec: number;
  provider?: string;
  provider_source_id: string;
  provider_status: string;
  next_poll_at?: string;
  last_success_at?: string;
  last_error?: string;
  document_count: number;
}

export interface RssSubscription extends Source {
  source_count: number;
}

export interface DocumentSummary {
  id: string;
  source_id?: string;
  title: string;
  author?: string;
  source_name: string;
  group_name?: string;
  group_color?: string;
  canonical_url: string;
  published_at?: string;
  first_seen_at: string;
  excerpt?: string;
  summary?: string;
  summary_status: "pending" | "ready" | "failed";
  summary_model?: string;
  summary_generated_at?: string;
  summary_error?: string;
  content_version: number;
}

export interface TimelineSource {
  id: string;
  name: string;
  platform: string;
  group_id?: string;
  group_name?: string;
  group_color?: string;
  document_count: number;
}

export type ReportType = "daily" | "weekly" | "monthly";

export interface Report {
  id: string;
  title: string;
  report_type: ReportType;
  content_markdown: string;
  status: string;
  document_count: number;
  source_count: number;
  model?: string;
  created_at: string;
  updated_at?: string;
  sent_at?: string;
  error?: string;
}

export interface AgentToolEvent {
  callId?: string;
  name: string;
  ok: boolean;
  label: string;
  input?: Record<string, unknown>;
  summary?: string;
}

export interface AgentProcess {
  statuses: string[];
  thoughts: Array<{ turn: number; content: string }>;
  tools: AgentToolEvent[];
}

export interface AgentMessage {
  id: string;
  role: "user" | "assistant" | "tool";
  content: string;
  tool_name?: string;
  created_at: string;
  metadata?: {
    report_id?: string;
    report_title?: string;
    tool_events?: AgentToolEvent[];
    tool_calls?: unknown[];
    reasoning_content?: string;
    process?: AgentProcess;
    model?: string;
  };
}

export interface AgentConversationSummary {
  id: string;
  title: string;
  message_count: number;
  last_message?: string;
  created_at: string;
  updated_at: string;
}

export interface AgentConversation extends AgentConversationSummary {
  messages: AgentMessage[];
  active_report: Report | null;
}

export type AgentStreamEvent =
  | { type: "connected" }
  | { type: "status"; message: string }
  | { type: "assistant_start"; turn: number }
  | { type: "assistant_delta"; delta: string }
  | { type: "assistant_reasoning_delta"; delta: string }
  | {
      type: "tool_start";
      callId: string;
      name: string;
      label: string;
      input: Record<string, unknown>;
    }
  | {
      type: "tool_result";
      callId: string;
      name: string;
      label: string;
      ok: boolean;
      summary: string;
    }
  | { type: "done"; conversation: AgentConversation }
  | { type: "error"; message: string };

export interface ReportSchedule {
  id: string;
  name: string;
  report_type: ReportType;
  group_ids: string[];
  timezone: string;
  send_time: string;
  week_day: number;
  month_day: number;
  channels: string[];
  recipients: string[];
  enabled: boolean;
  last_run_at?: string;
}
