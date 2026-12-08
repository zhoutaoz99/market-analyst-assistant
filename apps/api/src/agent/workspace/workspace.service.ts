import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { ReportPromptProfile } from "../../reports/report-prompt-templates";
import { REPORT_TYPE_LABELS, REPORT_TYPES, ReportType } from "../../reports/reports.types";
import { BUILTIN_AGENT_SKILLS } from "./skills.registry";
import { sanitizeWorkspaceSegment, WorkspacePathGuard } from "./workspace-guard";

export interface WorkspacePrepareOptions {
  tenantId: string;
  conversationId: string;
  canWriteReports: boolean;
  currentTimeLabel: string;
  activeReport?: { id: string; title: string } | null;
  customReportPrompts?: Partial<Record<ReportType, string>>;
  reportPromptProfiles?: ReportPromptProfile[];
}

export interface WorkspaceSession {
  rootDir: string;
  bridgeDir: string;
  guard: WorkspacePathGuard;
}

const DEFAULT_WORKSPACE_TTL_MS = Math.max(Number(process.env.AGENT_WORKSPACE_TTL_HOURS ?? 24), 1) * 3600_000;
const CLEANUP_INTERVAL_MS = 30 * 60_000;

export function resolveDefaultBridgeRoot(): string {
  const configured = process.env.AGENT_BRIDGE_ROOT?.trim();
  if (configured) return configured;
  const uidSuffix = typeof process.getuid === "function" ? `-${process.getuid()}` : "";
  const baseTmp =
    process.platform !== "win32" && Buffer.byteLength(os.tmpdir(), "utf8") > 40
      ? "/tmp"
      : os.tmpdir();
  return path.join(baseTmp, `wec-brg${uidSuffix}`);
}

/**
 * Generates a short deterministic per-session bridge directory so Unix Domain Socket
 * paths always stay well below Linux's 108-byte (107 + NUL) `sun_path` kernel limit.
 */
export function buildShortBridgeDir(
  bridgeRoot: string,
  tenantId: string,
  conversationId: string,
): string {
  const safeTenant = sanitizeWorkspaceSegment(tenantId, "tenant");
  const safeConv = sanitizeWorkspaceSegment(conversationId, "chat");
  const digest = createHash("sha256")
    .update(`${safeTenant}:${safeConv}`)
    .digest("hex")
    .slice(0, 16);
  return path.join(bridgeRoot, digest);
}

@Injectable()
export class WorkspaceService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkspaceService.name);
  private readonly baseRoot: string;
  private readonly bridgeRoot: string;
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.baseRoot =
      process.env.AGENT_WORKSPACE_ROOT?.trim() ||
      (process.platform === "darwin"
        ? path.join(os.homedir(), ".cache", "wec-work-agent-workspaces")
        : path.join(os.tmpdir(), "wec-work-agent-workspaces"));
    this.bridgeRoot = resolveDefaultBridgeRoot();
  }

  onModuleInit() {
    if (process.env.JEST_WORKER_ID) return;
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpiredWorkspaces().catch((error) => {
        this.logger.warn(`Failed to clean expired agent workspaces: ${error instanceof Error ? error.message : String(error)}`);
      });
    }, CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref();
  }

  onModuleDestroy() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  getWorkspaceDir(tenantId: string, conversationId: string): string {
    const safeTenant = sanitizeWorkspaceSegment(tenantId, "tenant");
    const safeConv = sanitizeWorkspaceSegment(conversationId, "chat");
    return path.join(this.baseRoot, safeTenant, safeConv);
  }

  getBridgeDir(tenantId: string, conversationId: string): string {
    return buildShortBridgeDir(this.bridgeRoot, tenantId, conversationId);
  }

  async ensureWorkspace(options: WorkspacePrepareOptions): Promise<WorkspaceSession> {
    const rootDir = this.getWorkspaceDir(options.tenantId, options.conversationId);
    const bridgeDir = this.getBridgeDir(options.tenantId, options.conversationId);
    await fs.mkdir(this.bridgeRoot, { recursive: true, mode: 0o700 });
    await Promise.all([
      fs.mkdir(rootDir, { recursive: true, mode: 0o700 }),
      fs.mkdir(bridgeDir, { recursive: true, mode: 0o700 }),
    ]);
    await Promise.all([
      fs.mkdir(path.join(rootDir, "meta"), { recursive: true }),
      fs.mkdir(path.join(rootDir, "articles"), { recursive: true }),
      fs.mkdir(path.join(rootDir, "reports"), { recursive: true }),
      fs.mkdir(path.join(rootDir, "scratch"), { recursive: true }),
      ...BUILTIN_AGENT_SKILLS.map((skill) =>
        fs.mkdir(path.dirname(path.join(rootDir, skill.relativePath)), { recursive: true }),
      ),
    ]);

    await Promise.all([
      ...BUILTIN_AGENT_SKILLS.map((skill) => {
        const content =
          skill.id === "report-writing"
            ? appendCustomReportPromptsToSkill(
                skill.content,
                options.customReportPrompts,
                options.reportPromptProfiles,
              )
            : skill.content;
        return fs.writeFile(path.join(rootDir, skill.relativePath), content, "utf8");
      }),
      fs.writeFile(
        path.join(rootDir, "WORKSPACE.md"),
        renderWorkspaceGuide(options),
        "utf8",
      ),
    ]);

    const now = new Date();
    await fs.utimes(rootDir, now, now).catch(() => undefined);

    return {
      rootDir,
      bridgeDir,
      guard: new WorkspacePathGuard(rootDir),
    };
  }

  /**
   * Clears transient working files when a user retries or edits a previous message,
   * so stale drafts or search results from the rewound branch do not leak.
   * Preserves directory inodes so live container bind mounts stay attached.
   */
  async resetTransientFiles(tenantId: string, conversationId: string): Promise<void> {
    const rootDir = this.getWorkspaceDir(tenantId, conversationId);
    try {
      await fs.access(rootDir);
    } catch {
      return;
    }
    await Promise.all([
      emptyDirectory(path.join(rootDir, "articles")),
      emptyDirectory(path.join(rootDir, "scratch")),
      fs.mkdir(path.join(rootDir, "reports"), { recursive: true }),
      fs.rm(path.join(rootDir, "reports", "draft.md"), { force: true }),
    ]);
  }

  async removeWorkspace(tenantId: string, conversationId: string): Promise<void> {
    const rootDir = this.getWorkspaceDir(tenantId, conversationId);
    const bridgeDir = this.getBridgeDir(tenantId, conversationId);
    await Promise.all([
      fs.rm(rootDir, { recursive: true, force: true }),
      fs.rm(bridgeDir, { recursive: true, force: true }),
    ]);
  }

  async cleanupExpiredWorkspaces(ttlMs = DEFAULT_WORKSPACE_TTL_MS): Promise<number> {
    let removed = 0;
    const cutoff = Date.now() - ttlMs;
    let tenantDirs;
    try {
      tenantDirs = await fs.readdir(this.baseRoot, { withFileTypes: true });
    } catch {
      return 0;
    }
    for (const tenantEntry of tenantDirs) {
      if (!tenantEntry.isDirectory() || tenantEntry.name === ".bridges") continue;
      const tenantPath = path.join(this.baseRoot, tenantEntry.name);
      let convDirs;
      try {
        convDirs = await fs.readdir(tenantPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const convEntry of convDirs) {
        if (!convEntry.isDirectory()) continue;
        const convPath = path.join(tenantPath, convEntry.name);
        try {
          const stat = await fs.stat(convPath);
          if (stat.mtimeMs < cutoff) {
            await fs.rm(convPath, { recursive: true, force: true });
            await Promise.all([
              fs.rm(this.getBridgeDir(tenantEntry.name, convEntry.name), {
                recursive: true,
                force: true,
              }),
              fs.rm(path.join(this.baseRoot, ".bridges", tenantEntry.name, convEntry.name), {
                recursive: true,
                force: true,
              }),
            ]).catch(() => undefined);
            removed += 1;
          }
        } catch {
          // ignore
        }
      }
    }
    return removed;
  }
}

async function emptyDirectory(dirPath: string): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true });
  const entries = await fs.readdir(dirPath);
  await Promise.all(
    entries.map((entry) => fs.rm(path.join(dirPath, entry), { recursive: true, force: true })),
  );
}

function appendCustomReportPromptsToSkill(
  baseContent: string,
  customReportPrompts?: Partial<Record<ReportType, string>>,
  reportPromptProfiles?: ReportPromptProfile[],
): string {
  const sections: string[] = [];
  for (const profile of reportPromptProfiles ?? []) {
    const prompt = profile.renderedPrompt?.trim();
    if (!prompt) continue;
    sections.push(
      `### ${profile.name}（${REPORT_TYPE_LABELS[profile.reportType]} / ${profile.reportType}）\n${prompt}`,
    );
  }
  if (!sections.length && customReportPrompts) {
    for (const type of REPORT_TYPES) {
      const prompt = customReportPrompts[type]?.trim();
      if (!prompt) continue;
      sections.push(`### ${REPORT_TYPE_LABELS[type]}（${type}）\n${prompt}`);
    }
  }
  if (!sections.length) return baseContent;
  return `${baseContent.trimEnd()}

## 5. 当前工作空间自定义报告系统提示词
若用户未在本次对话中另行指定报告侧重方向或章节结构，撰写对应报告时应优先遵循以下工作空间配置的报告系统提示词：

${sections.join("\n\n")}
`;
}

function renderWorkspaceGuide(options: WorkspacePrepareOptions): string {
  const skillList = BUILTIN_AGENT_SKILLS.map(
    (skill) => `- \`${skill.relativePath}\`：${skill.summary}`,
  ).join("\n");
  const activeReportLine = options.activeReport
    ? `- 当前会话关联报告：\`${options.activeReport.id}\`（《${options.activeReport.title}》）`
    : "- 当前会话暂无关联报告";

  return `# Wec-Work 会话工作区

- 当前时间（Asia/Shanghai）：${options.currentTimeLabel}
- 报告写入权限：${options.canWriteReports ? "允许创建与编辑报告" : "只读权限（仅支持检索与问答，不能创建/编辑报告）"}
${activeReportLine}

## 目录结构
- \`skills/\`（只读）：按需阅读的操作手册与报告规范
- \`meta/\`（只读）：\`intel groups\` / \`intel sources\` 生成的租户元数据快照
- \`articles/\`（只读）：\`intel articles search/get\` 物化的文章 Markdown 与 \`index.jsonl\`
- \`reports/\`（可写）：研报草稿（\`draft.md\`）与拉取的存量报告副本（\`<reportId>.md\`）
- \`scratch/\`（可写）：临时笔记与分析草稿

## 内置技能文档（执行对应任务前请先用 \`read\` 查看）
${skillList}
`;
}
