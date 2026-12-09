import { BadRequestException, NotFoundException } from "@nestjs/common";
import { PostgresService } from "../src/data/postgres.service";
import { DocumentsService } from "../src/documents/documents.service";
import { AdminSourcesService } from "../src/sources/admin-sources.service";

describe("AdminSourcesService", () => {
  it("lists platform users, team workspaces, and global subscription stats with search filtering", async () => {
    const query = jest.fn(async (sql: string) => {
      if (sql.includes("FROM users")) {
        return {
          rowCount: 2,
          rows: [
            {
              id: "usr_admin",
              username: "admin",
              display_name: "系统管理员",
              employee_no: null,
              department: null,
              email: null,
              role: "admin",
              is_platform_admin: true,
              disabled: false,
            },
            {
              id: "usr_alice",
              username: "alice",
              display_name: "张爱丽",
              employee_no: "W00101",
              department: "行研部",
              email: "alice@example.com",
              role: "user",
              is_platform_admin: false,
              disabled: false,
            },
          ],
        };
      }
      if (sql.includes("WITH source_stats AS")) {
        return {
          rowCount: 2,
          rows: [
            {
              id: "tnt_team_1",
              name: "食品饮料研究组",
              type: "team",
              disabled: false,
              owner_user_id: "usr_alice",
              owner_display_name: "张爱丽",
              owner_username: "alice",
              owner_employee_no: "W00101",
              member_count: 3,
              source_count: 4,
              enabled_source_count: 3,
              mp2rss_source_count: 2,
              mcp_source_count: 2,
              alert_source_count: 1,
              document_count: 42,
            },
            {
              id: "tnt_alice",
              name: "张爱丽的工作空间",
              type: "personal",
              disabled: false,
              owner_user_id: "usr_alice",
              owner_display_name: "张爱丽",
              owner_username: "alice",
              owner_employee_no: "W00101",
              member_count: 1,
              source_count: 2,
              enabled_source_count: 2,
              mp2rss_source_count: 1,
              mcp_source_count: 1,
              alert_source_count: 0,
              document_count: 15,
            },
          ],
        };
      }
      if (sql.includes("FROM tenant_members tm")) {
        return {
          rowCount: 1,
          rows: [{ user_id: "usr_alice", tenant_id: "tnt_team_1", role: "owner" }],
        };
      }
      if (sql.includes("unique_sources")) {
        return {
          rowCount: 1,
          rows: [{ unique_sources: 5, total_documents: 50 }],
        };
      }
      return { rowCount: 0, rows: [] };
    });

    const db = { query } as unknown as PostgresService;
    const documents = {} as DocumentsService;
    const service = new AdminSourcesService(db, documents);

    const all = await service.listTargets();
    expect(all.users).toHaveLength(2);
    expect(all.users[0].personal_tenant).toBeNull();
    expect(all.users[1].personal_tenant).toMatchObject({
      id: "tnt_alice",
      source_count: 2,
      document_count: 15,
    });
    expect(all.users[1].team_tenants).toEqual([
      {
        id: "tnt_team_1",
        name: "食品饮料研究组",
        role: "owner",
        disabled: false,
        source_count: 4,
        enabled_source_count: 3,
        alert_source_count: 1,
        document_count: 42,
      },
    ]);
    expect(all.team_tenants).toHaveLength(1);
    expect(all.stats).toEqual({
      total_subscriptions: 6,
      unique_sources: 5,
      enabled_subscriptions: 5,
      mp2rss_subscriptions: 3,
      mcp_subscriptions: 3,
      alert_subscriptions: 1,
      total_documents: 50,
      users_with_sources: 1,
      total_users: 2,
      team_tenants_with_sources: 1,
      total_team_tenants: 1,
    });

    const filtered = await service.listTargets("W00101");
    expect(filtered.users.map((u) => u.id)).toEqual(["usr_alice"]);
    expect(filtered.team_tenants.map((t) => t.id)).toEqual(["tnt_team_1"]);
  });

  it("handles pre-provisioned users whose personal workspace is not initialized yet", async () => {
    const query = jest.fn(async (sql: string) => {
      if (sql.includes("FROM users")) {
        return {
          rowCount: 1,
          rows: [
            {
              id: "usr_new",
              username: "newbie",
              display_name: "新同事",
              employee_no: "W00999",
              department: "战略部",
              email: null,
              role: "user",
              is_platform_admin: false,
              disabled: false,
            },
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    });

    const service = new AdminSourcesService(
      { query } as unknown as PostgresService,
      {} as DocumentsService,
    );

    const res = await service.listSources({ userId: "usr_new" });
    expect(res.personal_tenant_initialized).toBe(false);
    expect(res.target_tenant).toBeNull();
    expect(res.target_user?.id).toBe("usr_new");
    expect(res.items).toEqual([]);
    expect(res.groups).toEqual([]);
  });

  it("lists tenant sources and research groups when tenantId is provided, and throws 404 for unknown tenant", async () => {
    const query = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes("WHERE t.id = $1")) {
        if (params?.[0] === "tnt_missing") return { rowCount: 0, rows: [] };
        return {
          rowCount: 1,
          rows: [
            {
              id: "tnt_team_1",
              name: "消费行业组",
              type: "team",
              disabled: false,
              owner_user_id: "usr_alice",
              owner_display_name: "张爱丽",
              owner_username: "alice",
              owner_employee_no: "W00101",
              member_count: 2,
              source_count: 1,
              enabled_source_count: 1,
              mp2rss_source_count: 0,
              mcp_source_count: 1,
              alert_source_count: 0,
              document_count: 8,
            },
          ],
        };
      }
      if (sql.includes("FROM source_groups g")) {
        return {
          rowCount: 1,
          rows: [
            {
              id: "grp_1",
              tenant_id: "tnt_team_1",
              name: "行业资讯",
              description: "",
              color: "#0f6e5d",
              source_count: 1,
              enabled_source_count: 1,
            },
          ],
        };
      }
      if (sql.includes("SELECT ts.id AS tenant_source_id")) {
        return {
          rowCount: 1,
          rows: [
            {
              tenant_source_id: "tsrc_1",
              tenant_id: "tnt_team_1",
              tenant_name: "消费行业组",
              tenant_type: "team",
              tenant_disabled: false,
              owner_user_id: "usr_alice",
              owner_display_name: "张爱丽",
              owner_username: "alice",
              owner_employee_no: "W00101",
              created_by_user_id: "usr_bob",
              created_by_display_name: "李博",
              created_by_username: "bob",
              id: "src_1",
              group_id: "grp_1",
              platform: "web_site",
              name: "食品伙伴网",
              canonical_key: "web_site:tnt_team_1:news.foodmate.net",
              enabled: true,
              priority: 100,
              poll_interval_sec: 1800,
              next_poll_at: new Date("2026-12-09T09:00:00Z"),
              last_document_at: new Date("2026-12-09T08:00:00Z"),
              created_at: new Date("2026-12-01T00:00:00Z"),
              updated_at: new Date("2026-12-09T08:00:00Z"),
              group_name: "行业资讯",
              group_color: "#0f6e5d",
              binding_id: "bnd_1",
              provider: "mcp",
              provider_source_id: "web_site:tnt_team_1:news.foodmate.net",
              avatar_url: null,
              site_url: "https://news.foodmate.net/",
              site_name: "食品伙伴网",
              profile_status: "ready",
              skill: "news-foodmate-net",
              skill_version: "1.0.0",
              skill_origin: "auto",
              provider_config: { site_url: "https://news.foodmate.net/" },
              provider_status: "active",
              last_success_at: new Date("2026-12-09T08:00:00Z"),
              last_sync_created: 3,
              last_error_at: null,
              last_error: null,
              document_count: 8,
            },
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    });

    const service = new AdminSourcesService(
      { query } as unknown as PostgresService,
      {} as DocumentsService,
    );

    await expect(service.listSources({ tenantId: "tnt_missing" })).rejects.toBeInstanceOf(
      NotFoundException,
    );

    const res = await service.listSources({ tenantId: "tnt_team_1" });
    expect(res.target_tenant?.id).toBe("tnt_team_1");
    expect(res.groups).toHaveLength(1);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({
      tenant_source_id: "tsrc_1",
      tenant_id: "tnt_team_1",
      id: "src_1",
      name: "食品伙伴网",
      created_by_display_name: "李博",
      document_count: 8,
      last_sync_created: 3,
    });
  });

  it("delegates document listing and single document reads to DocumentsService after verifying tenant exists", async () => {
    const query = jest.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes("SELECT id FROM tenants WHERE id = $1")) {
        return params?.[0] === "tnt_ok"
          ? { rowCount: 1, rows: [{ id: "tnt_ok" }] }
          : { rowCount: 0, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    });
    const documents = {
      list: jest.fn().mockResolvedValue({ items: [{ id: "doc_1", title: "测试文章" }], total: 1, next_cursor: null }),
      get: jest.fn().mockResolvedValue({ id: "doc_1", title: "测试文章", content_markdown: "# Hello" }),
    } as unknown as DocumentsService;

    const service = new AdminSourcesService({ query } as unknown as PostgresService, documents);

    await expect(
      service.listDocuments({ tenantId: "", limit: 30, offset: 0 }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.listDocuments({ tenantId: "tnt_404", limit: 30, offset: 0 }),
    ).rejects.toBeInstanceOf(NotFoundException);

    const listed = await service.listDocuments({
      tenantId: "tnt_ok",
      sourceId: "src_1",
      search: "测试",
      limit: 20,
      offset: 0,
    });
    expect(listed.total).toBe(1);
    expect(documents.list).toHaveBeenCalledWith("tnt_ok", {
      source_id: "src_1",
      group_id: undefined,
      search: "测试",
      summary_status: undefined,
      limit: 20,
      offset: 0,
    });

    await expect(service.getDocument(undefined, "doc_1")).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.getDocument("tnt_404", "doc_1")).rejects.toBeInstanceOf(NotFoundException);

    const detail = await service.getDocument("tnt_ok", "doc_1");
    expect(detail).toMatchObject({ id: "doc_1", title: "测试文章" });
    expect(documents.get).toHaveBeenCalledWith("tnt_ok", "doc_1");
  });
});
