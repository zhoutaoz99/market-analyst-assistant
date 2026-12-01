import {
  buildContainerExecArgs,
  buildContainerRunArgs,
  containerNameFor,
} from "../src/agent/tools/container-sandbox.service";

describe("ContainerSandboxService builders", () => {
  it("generates deterministic safe container names per tenant + conversation", () => {
    const a = containerNameFor("tnt_alpha", "chat_123");
    const b = containerNameFor("tnt_alpha", "chat_123");
    const c = containerNameFor("tnt_beta", "chat_123");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^wec-agent-[0-9a-f]{16}$/);
  });

  it("builds hardened Linux Docker run arguments with --network none, --user mapping, and :ro/:rw mounts", () => {
    const args = buildContainerRunArgs({
      name: "wec-agent-abc123",
      tenantId: "tnt_alpha",
      conversationId: "chat_1",
      runtime: "docker",
      platform: "linux",
      image: "wec-agent-sandbox:latest",
      workspaceDir: "/var/lib/maa/tnt_alpha/chat_1",
      bridgeDir: "/var/lib/maa/.bridges/tnt_alpha/chat_1",
      memory: "512m",
      cpus: "1",
      pidsLimit: 128,
      hostUid: 998,
      hostGid: 997,
      ownerPid: 12345,
    });

    expect(args).toContain("--init");
    expect(args).toContain("--cap-drop=ALL");
    expect(args).toContain("--security-opt=no-new-privileges:true");
    expect(args).toContain("--read-only");
    expect(args).toEqual(expect.arrayContaining(["--network", "none"]));
    expect(args).toEqual(expect.arrayContaining(["--user", "998:997"]));
    expect(args).toEqual(expect.arrayContaining(["--pids-limit", "128"]));
    expect(args).toContain("/var/lib/maa/tnt_alpha/chat_1/reports:/workspace/reports:rw");
    expect(args).toContain("/var/lib/maa/tnt_alpha/chat_1/scratch:/workspace/scratch:rw");
    expect(args).toContain("/var/lib/maa/tnt_alpha/chat_1/articles:/workspace/articles:ro");
    expect(args).toContain("/var/lib/maa/tnt_alpha/chat_1/meta:/workspace/meta:ro");
    expect(args).toContain("/var/lib/maa/tnt_alpha/chat_1/skills:/workspace/skills:ro");
    expect(args).toContain("/var/lib/maa/tnt_alpha/chat_1/WORKSPACE.md:/workspace/WORKSPACE.md:ro");
    expect(args).toContain("/var/lib/maa/.bridges/tnt_alpha/chat_1:/run/wec-bridge:rw");
  });

  it("builds macOS Podman run arguments without Linux-only --network none or host --user overrides", () => {
    const args = buildContainerRunArgs({
      name: "wec-agent-mac1",
      tenantId: "tnt_alpha",
      conversationId: "chat_2",
      runtime: "podman",
      platform: "darwin",
      image: "wec-agent-sandbox:latest",
      workspaceDir: "/Users/dev/.cache/wec-work-agent-workspaces/tnt_alpha/chat_2",
      bridgeDir: "/Users/dev/.cache/wec-work-agent-workspaces/.bridges/tnt_alpha/chat_2",
      memory: "512m",
      cpus: "1",
      pidsLimit: 128,
      hostUid: 501,
      hostGid: 20,
    });

    expect(args).toContain("--read-only");
    expect(args).toContain("--cap-drop=ALL");
    expect(args).not.toContain("--network");
    expect(args).not.toContain("--user");
    expect(args.some((a) => a.includes("/run/wec-bridge"))).toBe(false);
  });

  it("wraps exec command with pid-file tracking and injects only scoped bridge env vars", () => {
    const args = buildContainerExecArgs({
      containerName: "wec-agent-test",
      execId: "ex_123",
      command: "intel groups | wc -l",
      bridgeEnv: {
        INTEL_BRIDGE_URL: "http://host.containers.internal:43210/rpc",
        INTEL_BRIDGE_TOKEN: "tok-secret",
      },
    });

    expect(args.slice(0, 2)).toEqual(["exec", "-i"]);
    expect(args).toContain("INTEL_BRIDGE_URL=http://host.containers.internal:43210/rpc");
    expect(args).toContain("INTEL_BRIDGE_TOKEN=tok-secret");
    expect(args.at(-1)).toContain("/tmp/.wec-exec-ex_123.pid");
    expect(args.at(-1)).toContain("intel groups | wc -l");
  });
});
