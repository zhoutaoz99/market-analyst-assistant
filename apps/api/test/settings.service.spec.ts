import { PostgresService } from "../src/data/postgres.service";
import {
  clampMp2RssPollIntervalSec,
  DEFAULT_MP2RSS_POLL_INTERVAL_SEC,
  SettingsService,
} from "../src/settings/settings.service";

describe("SettingsService (Mp2RSS global poll interval)", () => {
  const originalEnv = process.env.MP2RSS_POLL_INTERVAL_SEC;

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.MP2RSS_POLL_INTERVAL_SEC;
    else process.env.MP2RSS_POLL_INTERVAL_SEC = originalEnv;
  });

  it("clamps poll interval to [300, 86400] seconds", () => {
    expect(clampMp2RssPollIntervalSec(60)).toBe(300);
    expect(clampMp2RssPollIntervalSec(1800)).toBe(1800);
    expect(clampMp2RssPollIntervalSec(100000)).toBe(86400);
    expect(clampMp2RssPollIntervalSec("invalid")).toBe(DEFAULT_MP2RSS_POLL_INTERVAL_SEC);
  });

  it("falls back to default or env pollIntervalSec for legacy stored mp2rss settings", async () => {
    process.env.MP2RSS_POLL_INTERVAL_SEC = "3600";
    const db = {
      query: jest.fn().mockResolvedValue({ rowCount: 0, rows: [] }),
    } as unknown as PostgresService;
    const service = new SettingsService(db);

    const mp2rss = await service.get("mp2rss");
    expect(mp2rss.pollIntervalSec).toBe(3600);

    const readiness = await service.getReadiness();
    expect(readiness.mp2rssPollIntervalSec).toBe(3600);
  });

  it("updates global mp2rss pollIntervalSec and propagates it to existing mp2rss sources", async () => {
    let storedPayload: { sealed?: string } | null = null;
    const query = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.startsWith("SELECT value FROM app_settings")) {
        return storedPayload ? { rowCount: 1, rows: [{ value: storedPayload }] } : { rowCount: 0, rows: [] };
      }
      if (sql.startsWith("INSERT INTO app_settings")) {
        storedPayload = JSON.parse(String(params?.[1] ?? "{}")) as { sealed?: string };
        return { rowCount: 1, rows: [] };
      }
      return { rowCount: 3, rows: [] };
    });
    const service = new SettingsService({ query } as unknown as PostgresService);

    const next = await service.updateMp2RssPollInterval(900);
    expect(next.pollIntervalSec).toBe(900);

    const reloaded = await service.get("mp2rss");
    expect(reloaded.pollIntervalSec).toBe(900);

    const updateSourcesCall = query.mock.calls.find(([sql]) => (sql as string).includes("UPDATE sources s"));
    expect(updateSourcesCall?.[1]).toEqual([900]);
  });
});
