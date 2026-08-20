import { Injectable, NotFoundException } from "@nestjs/common";
import { PostgresService } from "../data/postgres.service";
import { ListDocumentsDto } from "./documents.dto";

@Injectable()
export class DocumentsService {
  constructor(private readonly db: PostgresService) {}

  async listForReport(publishedAfter: string, groupIds: string[], limit: number) {
    const values: unknown[] = [publishedAfter];
    const groupClause = groupIds.length
      ? `AND s.group_id = ANY($${values.push(groupIds)}::varchar[])`
      : "";
    const limitParam = `$${values.push(Math.min(Math.max(limit, 1), 100))}`;
    const result = await this.db.query(
      `SELECT d.id, d.title, d.author, d.canonical_url, d.published_at, d.content_text,
              s.name AS source_name, s.group_id, g.name AS group_name
       FROM documents d
       JOIN sources s ON s.id=d.source_id
       LEFT JOIN source_groups g ON g.id=s.group_id
       WHERE d.published_at >= $1 ${groupClause}
       ORDER BY d.published_at DESC, d.first_seen_at DESC
       LIMIT ${limitParam}`,
      values,
    );
    return result.rows;
  }

  async list(query: ListDocumentsDto) {
    const values: unknown[] = [];
    const where: string[] = [];
    const add = (value: unknown) => {
      values.push(value);
      return `$${values.length}`;
    };
    if (query.source_id) where.push(`d.source_id=${add(query.source_id)}`);
    if (query.group_id) where.push(`s.group_id=${add(query.group_id)}`);
    if (query.search) {
      const p = add(`%${query.search}%`);
      where.push(`(d.title ILIKE ${p} OR d.content_text ILIKE ${p} OR s.name ILIKE ${p})`);
    }
    if (query.published_after) where.push(`d.published_at>=${add(query.published_after)}`);
    if (query.published_before) where.push(`d.published_at<=${add(query.published_before)}`);
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const countValues = [...values];
    const limitParam = add(query.limit);
    const offsetParam = add(query.offset);
    const [items, total] = await Promise.all([
      this.db.query(
        `SELECT d.id, d.source_id, d.document_type, d.platform, d.title, d.author,
                d.canonical_url, d.published_at, d.first_seen_at, d.content_version,
                d.status, left(d.content_text, 240) AS excerpt,
                s.name AS source_name, s.group_id, g.name AS group_name, g.color AS group_color
         FROM documents d JOIN sources s ON s.id=d.source_id
         LEFT JOIN source_groups g ON g.id=s.group_id
         ${clause}
         ORDER BY d.published_at DESC NULLS LAST, d.first_seen_at DESC
         LIMIT ${limitParam} OFFSET ${offsetParam}`,
        values,
      ),
      this.db.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM documents d JOIN sources s ON s.id=d.source_id ${clause}`,
        countValues,
      ),
    ]);
    const totalCount = Number(total.rows[0]?.count ?? 0);
    return {
      items: items.rows,
      total: totalCount,
      next_cursor: query.offset + query.limit < totalCount ? String(query.offset + query.limit) : null,
    };
  }

  async get(id: string) {
    const result = await this.db.query(
      `SELECT d.*, s.name AS source_name, s.group_id, g.name AS group_name, g.color AS group_color
       FROM documents d JOIN sources s ON s.id=d.source_id
       LEFT JOIN source_groups g ON g.id=s.group_id WHERE d.id=$1`,
      [id],
    );
    if (!result.rowCount) throw new NotFoundException("文章不存在");
    return result.rows[0];
  }

  async listEvents(limit = 100) {
    const result = await this.db.query(
      `SELECT id AS event_id, event_type, aggregate_id AS document_id, payload, created_at AS occurred_at
       FROM outbox_events ORDER BY created_at DESC LIMIT $1`,
      [Math.min(Math.max(limit, 1), 200)],
    );
    return { items: result.rows };
  }
}
