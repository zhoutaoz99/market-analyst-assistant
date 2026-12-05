import { BadRequestException, ConflictException } from "@nestjs/common";
import {
  buildWebSourceCanonicalKey,
  extractRegistrableDomain,
  isHostAllowedByWhitelist,
  validatePublicWebUrl,
  validateSameRegistrableHost,
} from "../src/common/web-domain";
import { PostgresService } from "../src/data/postgres.service";
import { Mp2RssProvider } from "../src/providers/mp2rss.provider";
import { SettingsService } from "../src/settings/settings.service";
import { SourcesService } from "../src/sources/sources.service";

describe("web-domain PSL helpers & SourcesService.createWebSource", () => {
  it("extracts registrable domain via PSL and blocks public suffixes, IPs, and localhost", () => {
    expect(extractRegistrableDomain("news.foodmate.net")).toBe("foodmate.net");
    expect(extractRegistrableDomain("scjgj.beijing.gov.cn")).toBe("beijing.gov.cn");
    expect(extractRegistrableDomain("gov.cn")).toBeNull();
    expect(extractRegistrableDomain("com.cn")).toBeNull();
    expect(extractRegistrableDomain("localhost")).toBeNull();
    expect(extractRegistrableDomain("127.0.0.1")).toBeNull();
    expect(extractRegistrableDomain("169.254.169.254")).toBeNull();
  });

  it("validates public web URLs and rejects userinfo or non-standard ports", () => {
    const ok = validatePublicWebUrl("https://news.foodmate.net/yujing/?a=1#top");
    expect(ok).not.toBeNull();
    expect(ok?.hostname).toBe("news.foodmate.net");
    expect(ok?.registrableDomain).toBe("foodmate.net");
    expect(ok?.normalizedPath).toBe("/yujing");
    expect(ok?.normalizedEntryUrl).toBe("https://news.foodmate.net/yujing");

    expect(validatePublicWebUrl("http://user:pass@news.foodmate.net/")).toBeNull();
    expect(validatePublicWebUrl("https://news.foodmate.net:8443/")).toBeNull();
    expect(validatePublicWebUrl("file:///etc/passwd")).toBeNull();
    expect(validatePublicWebUrl("http://127.0.0.1:3031/v1/mcp")).toBeNull();
  });

  it("enforces same registrable domain for sibling hosts and whitelist checks", () => {
    expect(validateSameRegistrableHost("www.foodmate.net", "foodmate.net")).toBe("www.foodmate.net");
    expect(validateSameRegistrableHost("evil.example.com", "foodmate.net")).toBeNull();
    expect(validateSameRegistrableHost("other.gov.cn", "beijing.gov.cn")).toBeNull();
    expect(validateSameRegistrableHost("gov.cn", "beijing.gov.cn")).toBeNull();

    expect(isHostAllowedByWhitelist("news.foodmate.net", ["foodmate.net"])).toBe(true);
    expect(isHostAllowedByWhitelist("notfoodmate.net", ["foodmate.net"])).toBe(false);
  });

  it("builds tenant-scoped path-aware canonical keys for web sources", () => {
    expect(buildWebSourceCanonicalKey("tnt_a", "news.foodmate.net", "")).toBe("web:tnt_a:news.foodmate.net");
    expect(buildWebSourceCanonicalKey("tnt_a", "news.foodmate.net", "/yujing/")).toBe("web:tnt_a:news.foodmate.net/yujing");
    expect(buildWebSourceCanonicalKey("tnt_b", "news.foodmate.net", "/yujing")).toBe("web:tnt_b:news.foodmate.net/yujing");
  });

  it("creates tenant-private MCP web source with pending profile and rejects duplicate entry", async () => {
    const existingKeys = new Set<string>();
    const clientQuery = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes("SELECT id FROM sources WHERE canonical_key")) {
        const key = String(params?.[0]);
        return existingKeys.has(key) ? { rowCount: 1, rows: [{ id: "src_existing" }] } : { rowCount: 0, rows: [] };
      }
      if (sql.includes("INSERT INTO sources")) {
        existingKeys.add(String(params?.[2]));
        return {
          rowCount: 1,
          rows: [{ id: params?.[0], platform: "web_site", name: params?.[1], canonical_key: params?.[2] }],
        };
      }
      if (sql.includes("INSERT INTO tenant_sources")) {
        return { rowCount: 1, rows: [{ id: params?.[0], group_id: params?.[3], enabled: true, priority: params?.[4] }] };
      }
      return { rowCount: 1, rows: [] };
    });
    const db = {
      transaction: jest.fn(async (cb: (client: { query: jest.Mock }) => Promise<unknown>) =>
        cb({ query: clientQuery })),
    } as unknown as PostgresService;
    const service = new SourcesService(db, {} as Mp2RssProvider, {} as SettingsService);

    await expect(service.createWebSource("tnt_a", { siteUrl: "http://127.0.0.1/test" }))
      .rejects.toBeInstanceOf(BadRequestException);

    const created = await service.createWebSource("tnt_a", {
      siteUrl: "https://news.foodmate.net/yujing/",
      name: "食品伙伴网预警",
      pollIntervalSec: 1800,
    });
    expect(created).toMatchObject({
      provider: "mcp",
      provider_source_id: "web:tnt_a:news.foodmate.net/yujing",
      site_url: "https://news.foodmate.net/yujing",
      site_name: "食品伙伴网预警",
      profile_status: "pending",
      skill: null,
    });
    // Custom name at creation is preserved as tenant alias_name so auto-discovered site_name won't overwrite it
    const firstTenantInsert = clientQuery.mock.calls.find(([sql]) => String(sql).includes("INSERT INTO tenant_sources"));
    expect(firstTenantInsert?.[1]?.[6]).toBe("食品伙伴网预警");

    // Same tenant + same URL -> Conflict
    await expect(service.createWebSource("tnt_a", { siteUrl: "https://news.foodmate.net/yujing" }))
      .rejects.toBeInstanceOf(ConflictException);

    // Same tenant + different channel path -> Succeeds independently; blank name leaves alias_name & site_name null
    const createdChannel2 = await service.createWebSource("tnt_a", {
      siteUrl: "https://news.foodmate.net/guonei/",
    });
    expect(createdChannel2.provider_source_id).toBe("web:tnt_a:news.foodmate.net/guonei");
    expect(createdChannel2.site_name).toBeNull();
    const tenantInserts = clientQuery.mock.calls.filter(([sql]) => String(sql).includes("INSERT INTO tenant_sources"));
    expect(tenantInserts[1]?.[1]?.[6]).toBeNull();

    // Different tenant + same URL -> Succeeds with tenant isolation
    const createdTenantB = await service.createWebSource("tnt_b", {
      siteUrl: "https://news.foodmate.net/yujing/",
    });
    expect(createdTenantB.provider_source_id).toBe("web:tnt_b:news.foodmate.net/yujing");
  });
});
