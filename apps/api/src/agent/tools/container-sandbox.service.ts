import { createHash } from "node:crypto";
import { execFile, spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { createId } from "../../common/id";
import type { AgentToolUpdateCallback } from "../kernel/pi-loader";
import { IntelBridgeRunContext, IntelBridgeService } from "../workspace/intel-bridge.service";
import { sanitizeWorkspaceSegment } from "../workspace/workspace-guard";
import { buildShortBridgeDir, resolveDefaultBridgeRoot } from "../workspace/workspace.service";

export type ContainerRuntimeName = "docker" | "podman";
export type ContainerRuntimePreference = "auto" | ContainerRuntimeName;

export interface ContainerSandboxConfig {
  runtime: ContainerRuntimePreference;
  image: string;
  memory: string;
  cpus: string;
  pidsLimit: number;
  network?: string;
  idleTtlMs: number;
  maxContainers: number;
}

export interface ContainerProbeResult {
  available: boolean;
  runtime?: ContainerRuntimeName;
  image: string;
  reason?: string;
}

export interface ContainerExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  runtime: ContainerRuntimeName;
  intelAction?: string;
  intelSummary?: string;
}

interface ManagedContainer {
  key: string;
  name: string;
  runtime: ContainerRuntimeName;
  workspaceDir: string;
  bridgeDir: string;
  lastUsedAt: number;
  inFlightExecs: number;
}

const DEFAULT_CONTAINER_IMAGE = "wec-agent-sandbox:latest";
const DEFAULT_CONTAINER_MEMORY = "512m";
const DEFAULT_CONTAINER_CPUS = "1";
const DEFAULT_CONTAINER_PIDS_LIMIT = 128;
const DEFAULT_IDLE_TTL_MIN = 30;
const DEFAULT_MAX_CONTAINERS = 20;
const IDLE_REAP_INTERVAL_MS = 5 * 60_000;
const MAX_BUFFER_CHARS = 64_000;

export function buildRuntimeInfoArgs(runtime: ContainerRuntimeName): string[] {
  return runtime === "docker"
    ? ["info", "--format", "{{.OSType}}"]
    : ["info", "--format", "{{.Host.OS}}"];
}

export function containerNameFor(tenantId: string, conversationId: string): string {
  const digest = createHash("sha256").update(`${tenantId}:${conversationId}`).digest("hex").slice(0, 16);
  return `wec-agent-${digest}`;
}

export interface BuildContainerRunArgsInput {
  name: string;
  tenantId: string;
  conversationId: string;
  runtime: ContainerRuntimeName;
  platform: NodeJS.Platform;
  image: string;
  workspaceDir: string;
  bridgeDir: string;
  memory: string;
  cpus: string;
  pidsLimit: number;
  network?: string;
  hostUid?: number;
  hostGid?: number;
  ownerPid?: number;
}

/**
 * Pure builder for hardened container `run -d` CLI arguments (shared by Docker & Podman).
 * Enforces read-only rootfs, per-directory :rw/:ro mounts, dropped capabilities, and resource caps.
 */
export function buildContainerRunArgs(input: BuildContainerRunArgsInput): string[] {
  const safeTenant = sanitizeWorkspaceSegment(input.tenantId, "tenant");
  const safeConv = sanitizeWorkspaceSegment(input.conversationId, "chat");
  const isLinux = input.platform === "linux";

  const args: string[] = [
    "run",
    "-d",
    "--init",
    "--name",
    input.name,
    "--label",
    "app=wec-work-agent",
    "--label",
    `tenant=${safeTenant}`,
    "--label",
    `conversation=${safeConv}`,
    "--label",
    `owner_pid=${input.ownerPid ?? process.pid}`,
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true",
    "--memory",
    input.memory,
    "--memory-swap",
    input.memory,
    "--cpus",
    input.cpus,
    "--pids-limit",
    String(input.pidsLimit),
    "--read-only",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,size=64m,mode=1777",
    "--tmpfs",
    "/home/sandbox:rw,nosuid,size=16m,mode=1777",
    "--workdir",
    "/workspace",
    "-v",
    `${path.join(input.workspaceDir, "reports")}:/workspace/reports:rw`,
    "-v",
    `${path.join(input.workspaceDir, "scratch")}:/workspace/scratch:rw`,
    "-v",
    `${path.join(input.workspaceDir, "articles")}:/workspace/articles:ro`,
    "-v",
    `${path.join(input.workspaceDir, "meta")}:/workspace/meta:ro`,
    "-v",
    `${path.join(input.workspaceDir, "skills")}:/workspace/skills:ro`,
    "-v",
    `${path.join(input.workspaceDir, "WORKSPACE.md")}:/workspace/WORKSPACE.md:ro`,
  ];

  if (isLinux) {
    args.push("-v", `${input.bridgeDir}:/run/wec-bridge:rw`);
    const effectiveNetwork = input.network?.trim() || "none";
    args.push("--network", effectiveNetwork);
    if (input.runtime === "docker" && input.hostUid !== undefined && input.hostGid !== undefined) {
      args.push("--user", `${input.hostUid}:${input.hostGid}`);
    }
  } else if (input.network?.trim() && input.network.trim().toLowerCase() !== "auto") {
    args.push("--network", input.network.trim());
  }

  args.push(input.image, "sleep", "infinity");
  return args;
}

export interface BuildContainerExecArgsInput {
  containerName: string;
  execId: string;
  command: string;
  bridgeEnv: Record<string, string>;
}

/**
 * Pure builder for `exec` CLI arguments. Wraps the command so its process-group PID is
 * recorded inside `/tmp/.wec-exec-<id>.pid`, enabling reliable container-side tree termination on abort.
 */
export function buildContainerExecArgs(input: BuildContainerExecArgsInput): string[] {
  const pidFile = `/tmp/.wec-exec-${input.execId}.pid`;
  const wrapped = `echo $$ > ${pidFile}; trap 'rm -f ${pidFile}' EXIT; ${input.command}`;

  const envEntries: Array<[string, string]> = [
    ["HOME", "/home/sandbox"],
    ["TMPDIR", "/tmp"],
    ["LANG", "C.UTF-8"],
    ...Object.entries(input.bridgeEnv),
  ];

  const args = ["exec", "-i"];
  for (const [key, value] of envEntries) {
    args.push("-e", `${key}=${value}`);
  }
  args.push(input.containerName, "sh", "-c", wrapped);
  return args;
}

@Injectable()
export class ContainerSandboxService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ContainerSandboxService.name);
  private readonly containers = new Map<string, ManagedContainer>();
  private readonly startingLocks = new Map<string, Promise<ManagedContainer>>();
  private reapTimer: NodeJS.Timeout | null = null;
  private cachedProbe: { value: ContainerProbeResult; checkedAt: number } | null = null;

  constructor(private readonly bridge: IntelBridgeService) {}

  getConfig(): ContainerSandboxConfig {
    const rawRuntime = (process.env.AGENT_CONTAINER_RUNTIME ?? "auto").trim().toLowerCase();
    const runtime: ContainerRuntimePreference =
      rawRuntime === "docker" || rawRuntime === "podman" ? rawRuntime : "auto";
    return {
      runtime,
      image: process.env.AGENT_CONTAINER_IMAGE?.trim() || DEFAULT_CONTAINER_IMAGE,
      memory: process.env.AGENT_CONTAINER_MEMORY?.trim() || DEFAULT_CONTAINER_MEMORY,
      cpus: process.env.AGENT_CONTAINER_CPUS?.trim() || DEFAULT_CONTAINER_CPUS,
      pidsLimit: Math.max(Number(process.env.AGENT_CONTAINER_PIDS_LIMIT ?? DEFAULT_CONTAINER_PIDS_LIMIT), 32),
      network: process.env.AGENT_CONTAINER_NETWORK?.trim() || undefined,
      idleTtlMs: Math.max(Number(process.env.AGENT_CONTAINER_IDLE_TTL_MIN ?? DEFAULT_IDLE_TTL_MIN), 1) * 60_000,
      maxContainers: Math.max(Number(process.env.AGENT_CONTAINER_MAX_COUNT ?? DEFAULT_MAX_CONTAINERS), 1),
    };
  }

  onModuleInit() {
    if (process.env.JEST_WORKER_ID) return;
    this.reapTimer = setInterval(() => {
      void this.reapIdleContainers().catch((error) => {
        this.logger.warn(`Failed to reap idle agent containers: ${error instanceof Error ? error.message : String(error)}`);
      });
    }, IDLE_REAP_INTERVAL_MS);
    this.reapTimer.unref?.();

    void this.cleanupOrphanContainers().catch(() => undefined);
  }

  async onModuleDestroy() {
    if (this.reapTimer) {
      clearInterval(this.reapTimer);
      this.reapTimer = null;
    }
    const managed = [...this.containers.values()];
    this.containers.clear();
    await Promise.all(managed.map((entry) => this.forceRemoveContainer(entry.runtime, entry.name)));
  }

  probeRuntime(force = false): ContainerProbeResult {
    const config = this.getConfig();
    const now = Date.now();
    if (!force && this.cachedProbe) {
      const ttl = this.cachedProbe.value.available ? 10 * 60_000 : 15_000;
      if (now - this.cachedProbe.checkedAt < ttl && this.cachedProbe.value.image === config.image) {
        return this.cachedProbe.value;
      }
    }

    const candidates: ContainerRuntimeName[] =
      config.runtime === "auto"
        ? process.platform === "darwin"
          ? ["podman", "docker"]
          : ["docker", "podman"]
        : [config.runtime];

    let lastReason = "未检测到可用的 docker 或 podman 运行时";
    for (const candidate of candidates) {
      const infoCheck = spawnSync(candidate, buildRuntimeInfoArgs(candidate), {
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
        timeout: 4000,
      });
      if (infoCheck.status !== 0) {
        const isMissingBinary =
          (infoCheck.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
        if (!isMissingBinary) {
          const detail = (infoCheck.stderr || infoCheck.stdout || "").trim().split(/\r?\n/)[0];
          lastReason = detail
            ? `${candidate} 守护进程或虚拟机未就绪（${detail}）`
            : `${candidate} 守护进程或虚拟机未就绪`;
        }
        continue;
      }
      const imageCheck = spawnSync(candidate, ["image", "inspect", config.image], {
        stdio: "ignore",
        timeout: 4000,
      });
      if (imageCheck.status !== 0) {
        lastReason = `未找到沙箱镜像 ${config.image}，请先构建：${candidate} build -t ${config.image} -f deploy/sandbox/Dockerfile .`;
        continue;
      }
      const ok: ContainerProbeResult = { available: true, runtime: candidate, image: config.image };
      this.cachedProbe = { value: ok, checkedAt: now };
      return ok;
    }

    const failed: ContainerProbeResult = { available: false, image: config.image, reason: lastReason };
    this.cachedProbe = { value: failed, checkedAt: now };
    return failed;
  }

  async execCommand(
    runContext: IntelBridgeRunContext,
    command: string,
    options: {
      timeoutMs: number;
      signal?: AbortSignal;
      onUpdate?: AgentToolUpdateCallback;
    },
  ): Promise<ContainerExecResult> {
    const probe = this.probeRuntime();
    if (!probe.available || !probe.runtime) {
      throw new Error(`容器沙箱不可用：${probe.reason ?? "未知原因"}`);
    }

    const managed = await this.ensureContainer(runContext, probe.runtime, probe.image);
    managed.inFlightExecs += 1;
    managed.lastUsedAt = Date.now();

    const useUds = process.platform === "linux";
    const connectHost = managed.runtime === "podman" ? "host.containers.internal" : "host.docker.internal";
    const bridgeHandle = await this.bridge.openRunBridge(runContext, {
      transport: useUds ? "uds" : "http",
      socketDir: useUds ? managed.bridgeDir : undefined,
      httpBindHost: "127.0.0.1",
      httpConnectHost: connectHost,
    });

    const execId = createId("ex").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 20);
    const bridgeEnv: Record<string, string> = {
      INTEL_BRIDGE_TOKEN: bridgeHandle.token,
      ...(bridgeHandle.transport === "uds" && bridgeHandle.socketFileName
        ? { INTEL_BRIDGE_SOCK: `/run/wec-bridge/${bridgeHandle.socketFileName}` }
        : {}),
      ...(bridgeHandle.transport === "http" && bridgeHandle.bridgeUrl
        ? { INTEL_BRIDGE_URL: bridgeHandle.bridgeUrl }
        : {}),
    };

    try {
      const execArgs = buildContainerExecArgs({
        containerName: managed.name,
        execId,
        command,
        bridgeEnv,
      });

      const outcome = await this.spawnExec(managed, execId, execArgs, options);
      const lastIntel = bridgeHandle.getLastResult();
      return {
        stdout: outcome.stdout,
        stderr: outcome.stderr,
        exitCode: outcome.exitCode,
        runtime: managed.runtime,
        ...(lastIntel ? { intelAction: lastIntel.action, intelSummary: lastIntel.summary } : {}),
      };
    } finally {
      managed.inFlightExecs = Math.max(0, managed.inFlightExecs - 1);
      managed.lastUsedAt = Date.now();
      await bridgeHandle.close();
    }
  }

  async destroyConversationContainer(tenantId: string, conversationId: string): Promise<void> {
    const key = `${tenantId}:${conversationId}`;
    const existing = this.containers.get(key);
    this.containers.delete(key);
    if (existing) {
      await this.forceRemoveContainer(existing.runtime, existing.name);
      return;
    }
    const probe = this.probeRuntime();
    if (probe.available && probe.runtime) {
      await this.forceRemoveContainer(probe.runtime, containerNameFor(tenantId, conversationId));
    }
  }

  async reapIdleContainers(): Promise<number> {
    const { idleTtlMs } = this.getConfig();
    const cutoff = Date.now() - idleTtlMs;
    const toRemove: ManagedContainer[] = [];
    for (const entry of this.containers.values()) {
      if (entry.inFlightExecs === 0 && entry.lastUsedAt < cutoff) {
        toRemove.push(entry);
      }
    }
    for (const entry of toRemove) {
      this.containers.delete(entry.key);
      await this.forceRemoveContainer(entry.runtime, entry.name);
    }
    return toRemove.length;
  }

  async cleanupOrphanContainers(): Promise<number> {
    const probe = this.probeRuntime();
    if (!probe.available || !probe.runtime) return 0;
    const runtime = probe.runtime;
    try {
      const idsRaw = await runCliOutput(runtime, [
        "ps",
        "-aq",
        "--filter",
        "label=app=wec-work-agent",
      ]);
      const ids = idsRaw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      if (!ids.length) return 0;
      const rmArgs = runtime === "podman" ? ["rm", "-f", "-t", "0", ...ids] : ["rm", "-f", ...ids];
      await runCliOutput(runtime, rmArgs, 15_000).catch(() => "");
      this.logger.log(`Cleaned ${ids.length} orphan agent sandbox container(s) via ${runtime}`);
      return ids.length;
    } catch {
      return 0;
    }
  }

  private async ensureContainer(
    runContext: IntelBridgeRunContext,
    runtime: ContainerRuntimeName,
    image: string,
  ): Promise<ManagedContainer> {
    const conversationId = runContext.conversationId || "ephemeral";
    const key = `${runContext.tenantId}:${conversationId}`;
    const existing = this.containers.get(key);
    if (existing && existing.runtime === runtime && existing.workspaceDir === runContext.workspaceDir) {
      if (await this.isContainerRunning(runtime, existing.name)) {
        return existing;
      }
      this.containers.delete(key);
    }

    const inFlight = this.startingLocks.get(key);
    if (inFlight) return inFlight;

    const createPromise = this.startFreshContainer(key, runContext, runtime, image).finally(() => {
      this.startingLocks.delete(key);
    });
    this.startingLocks.set(key, createPromise);
    return createPromise;
  }

  private async startFreshContainer(
    key: string,
    runContext: IntelBridgeRunContext,
    runtime: ContainerRuntimeName,
    image: string,
  ): Promise<ManagedContainer> {
    const config = this.getConfig();
    if (this.containers.size >= config.maxContainers) {
      const evicted = await this.evictOldestIdleContainer();
      if (!evicted) {
        throw new Error(`沙箱容器并发数已达上限（${config.maxContainers}），请稍后重试`);
      }
    }

    const conversationId = runContext.conversationId || "ephemeral";
    const name = containerNameFor(runContext.tenantId, conversationId);
    const bridgeDir =
      runContext.bridgeDir ||
      buildShortBridgeDir(resolveDefaultBridgeRoot(), runContext.tenantId, conversationId);
    await fs.mkdir(bridgeDir, { recursive: true, mode: 0o700 });

    await this.forceRemoveContainer(runtime, name);

    const runArgs = buildContainerRunArgs({
      name,
      tenantId: runContext.tenantId,
      conversationId,
      runtime,
      platform: process.platform,
      image,
      workspaceDir: runContext.workspaceDir,
      bridgeDir,
      memory: config.memory,
      cpus: config.cpus,
      pidsLimit: config.pidsLimit,
      network: config.network,
      hostUid: typeof process.getuid === "function" ? process.getuid() : undefined,
      hostGid: typeof process.getgid === "function" ? process.getgid() : undefined,
    });

    await runCliOutput(runtime, runArgs, 20_000);

    const managed: ManagedContainer = {
      key,
      name,
      runtime,
      workspaceDir: runContext.workspaceDir,
      bridgeDir,
      lastUsedAt: Date.now(),
      inFlightExecs: 0,
    };
    this.containers.set(key, managed);
    return managed;
  }

  private async evictOldestIdleContainer(): Promise<boolean> {
    let oldest: ManagedContainer | null = null;
    for (const entry of this.containers.values()) {
      if (entry.inFlightExecs > 0) continue;
      if (!oldest || entry.lastUsedAt < oldest.lastUsedAt) {
        oldest = entry;
      }
    }
    if (!oldest) return false;
    this.containers.delete(oldest.key);
    await this.forceRemoveContainer(oldest.runtime, oldest.name);
    return true;
  }

  private async isContainerRunning(runtime: ContainerRuntimeName, name: string): Promise<boolean> {
    try {
      const state = await runCliOutput(runtime, ["inspect", "-f", "{{.State.Running}}", name], 4000);
      return state.trim() === "true";
    } catch {
      return false;
    }
  }

  private async forceRemoveContainer(runtime: ContainerRuntimeName, name: string): Promise<void> {
    const rmArgs = runtime === "podman" ? ["rm", "-f", "-t", "0", name] : ["rm", "-f", name];
    await runCliOutput(runtime, rmArgs, 15_000).catch(() => undefined);
  }

  private killContainerExecTree(managed: ManagedContainer, execId: string): void {
    const pidFile = `/tmp/.wec-exec-${execId}.pid`;
    const killCmd = `if [ -f ${pidFile} ]; then p=$(cat ${pidFile} 2>/dev/null); [ -n "$p" ] && kill -TERM -$p 2>/dev/null; sleep 0.15; [ -n "$p" ] && kill -KILL -$p 2>/dev/null; rm -f ${pidFile}; fi`;
    execFile(managed.runtime, ["exec", managed.name, "sh", "-c", killCmd], { timeout: 4000 }, () => undefined);
  }

  private spawnExec(
    managed: ManagedContainer,
    execId: string,
    execArgs: string[],
    options: {
      timeoutMs: number;
      signal?: AbortSignal;
      onUpdate?: AgentToolUpdateCallback;
    },
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    return new Promise((resolve, reject) => {
      const child = spawn(managed.runtime, execArgs, {
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      let settled = false;

      const terminate = (reason: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        this.killContainerExecTree(managed, execId);
        child.kill("SIGKILL");
        reject(reason);
      };

      const timer = setTimeout(() => {
        terminate(new Error(`容器命令执行超时（${Math.round(options.timeoutMs / 1000)}s）`));
      }, options.timeoutMs);

      const onAbort = () => {
        terminate(new Error("命令执行已中止"));
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });

      child.stdout?.on("data", (buf: Buffer) => {
        const chunk = buf.toString("utf8");
        stdout = (stdout + chunk).slice(-MAX_BUFFER_CHARS);
        options.onUpdate?.({
          content: [{ type: "text", text: chunk.slice(-1000) }],
          details: { sandboxMode: "container", runtime: managed.runtime },
        });
      });

      child.stderr?.on("data", (buf: Buffer) => {
        const chunk = buf.toString("utf8");
        stderr = (stderr + chunk).slice(-MAX_BUFFER_CHARS);
      });

      child.on("error", (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        reject(error);
      });

      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        resolve({ stdout, stderr, exitCode: code ?? 1 });
      });
    });
  }
}

function runCliOutput(cmd: string, args: string[], timeoutMs = 10_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { encoding: "utf8", timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const detail = (stderr || stdout || error.message).trim();
        reject(new Error(`${cmd} ${args[0]} 失败：${detail}`));
        return;
      }
      resolve(stdout ?? "");
    });
  });
}
