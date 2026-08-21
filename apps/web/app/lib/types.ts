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
  sent_at?: string;
  error?: string;
}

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
