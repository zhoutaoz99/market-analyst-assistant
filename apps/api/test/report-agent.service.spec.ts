import { Logger } from "@nestjs/common";
import {
  DEFAULT_REPORT_AGENT_TIMEOUT_MS,
  ReportAgentService,
  resolveReportAgentTimeoutMs,
} from "../src/agent/report-agent.service";
import type { ContainerSandboxService } from "../src/agent/tools/container-sandbox.service";

describe("ReportAgentService timeout handling", () => {
  afterEach(() => jest.restoreAllMocks());

  it("defaults to a 30 minute budget so slow multi-turn reports can finish", () => {
    expect(DEFAULT_REPORT_AGENT_TIMEOUT_MS).toBe(1_800_000);
    expect(resolveReportAgentTimeoutMs(undefined)).toBe(1_800_000);
    expect(resolveReportAgentTimeoutMs("")).toBe(1_800_000);
    expect(resolveReportAgentTimeoutMs("not-a-number")).toBe(1_800_000);
  });

  it("honors REPORT_AGENT_TIMEOUT_MS overrides while keeping a minimum floor", () => {
    expect(resolveReportAgentTimeoutMs("3600000")).toBe(3_600_000);
    expect(resolveReportAgentTimeoutMs("1000")).toBe(30_000);
  });

  it("passes the resolved timeout to the runner and logs turn progress", async () => {
    jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const runnerRun = jest.fn().mockImplementation(async (options) => {
      await options.onEvent({ type: "tool_execution_end", toolName: "bash", isError: false, durationMs: 123 });
      await options.onEvent({
        type: "turn_end",
        message: { role: "assistant", stopReason: "stop" },
        toolResults: [],
      });
      return {
        newMessages: [],
        finalAssistantMessage: {
          role: "assistant",
          stopReason: "stop",
          model: "configured-llm",
          content: [{ type: "text", text: "# 报告\n\n内容" }],
        },
        model: "configured-llm",
        turns: 1,
        timedOut: false,
        aborted: false,
      };
    });
    const sandbox = {
      probeRuntime: jest.fn().mockReturnValue({ available: true, runtime: "docker", image: "wec-agent-sandbox:latest" }),
      destroyConversationContainer: jest.fn().mockResolvedValue(undefined),
    } as unknown as ContainerSandboxService;
    const service = new ReportAgentService(
      {} as never,
      { run: runnerRun } as never,
      {
        ensureWorkspace: jest.fn().mockResolvedValue({
          rootDir: "/tmp/nonexistent-report-agent-root",
          bridgeDir: "/tmp/nonexistent-report-agent-bridge",
          guard: {},
        }),
        removeWorkspace: jest.fn().mockResolvedValue(undefined),
      } as never,
      { create: jest.fn().mockReturnValue([]) } as never,
      sandbox,
    );
    const previous = process.env.REPORT_AGENT_TIMEOUT_MS;
    process.env.REPORT_AGENT_TIMEOUT_MS = "2400000";
    try {
      const result = await service.generateReport({
        tenantId: "tnt_alpha",
        reportId: "rpt_timeout_test",
        reportType: "daily",
        suggestedTitle: "2026年12月23日 行业市场日报",
        systemPrompt: "测试提示词",
        startIso: "2026-12-22T16:00:00.000Z",
        endIso: "2026-12-23T16:00:00.000Z",
        currentTimeLabel: "2026-12-24 09:00",
        groupIds: [],
        groupNames: [],
        maxDocuments: 40,
      });
      expect(runnerRun).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 2_400_000 }));
      expect(result.contentMarkdown).toContain("# 报告");
      expect(sandbox.destroyConversationContainer).toHaveBeenCalledWith("tnt_alpha", "rptjob_rpt_timeout_test");
    } finally {
      if (previous === undefined) delete process.env.REPORT_AGENT_TIMEOUT_MS;
      else process.env.REPORT_AGENT_TIMEOUT_MS = previous;
    }
  });

  it("reports a timeout with diagnostic details when the runner exceeds its budget", async () => {
    jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const sandbox = {
      probeRuntime: jest.fn().mockReturnValue({ available: true, runtime: "docker", image: "wec-agent-sandbox:latest" }),
      destroyConversationContainer: jest.fn().mockResolvedValue(undefined),
    } as unknown as ContainerSandboxService;
    const service = new ReportAgentService(
      {} as never,
      {
        run: jest.fn().mockResolvedValue({
          newMessages: [],
          finalAssistantMessage: null,
          model: "",
          turns: 11,
          timedOut: true,
          aborted: false,
        }),
      } as never,
      {
        ensureWorkspace: jest.fn().mockResolvedValue({
          rootDir: "/tmp/nonexistent-report-agent-root",
          bridgeDir: "/tmp/nonexistent-report-agent-bridge",
          guard: {},
        }),
        removeWorkspace: jest.fn().mockResolvedValue(undefined),
      } as never,
      { create: jest.fn().mockReturnValue([]) } as never,
      sandbox,
    );
    await expect(
      service.generateReport({
        tenantId: "tnt_alpha",
        reportId: "rpt_timeout_fail",
        reportType: "daily",
        suggestedTitle: "2026年12月23日 行业市场日报",
        systemPrompt: "测试提示词",
        startIso: "2026-12-22T16:00:00.000Z",
        endIso: "2026-12-23T16:00:00.000Z",
        currentTimeLabel: "2026-12-24 09:00",
        groupIds: [],
        groupNames: [],
        maxDocuments: 40,
      }),
    ).rejects.toThrow("报告生成超时，请缩小统计范围或稍后重试");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("turns=11"));
    expect(sandbox.destroyConversationContainer).toHaveBeenCalled();
  });
});
