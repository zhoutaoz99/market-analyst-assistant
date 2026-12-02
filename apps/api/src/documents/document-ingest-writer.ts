import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { PoolClient } from "pg";
import { createId } from "../common/id";
import { ProviderDocument } from "../providers/provider.types";
import { ArticleSummaryCandidate } from "./article-summary.service";
import {
  htmlToMarkdownWithoutImages,
  sanitizeArticleHtml,
  stripMarkdownImages,
} from "./content-formats";
import { canonicalizeUrl } from "./url-normalizer";

export interface IngestBindingRef {
  source_id: string;
  source_name: string;
  platform: string;
  binding_id: string;
  provider: string;
}

export interface IngestWriterOptions {
  ownerTenantId?: string | null;
  sanitizeHtml?: boolean;
  autoGenerateMarkdown?: boolean;
}

export interface IngestOneResult {
  outcome: "created" | "updated" | "duplicated" | "ignored";
  canonicalUrl: string;
  documentId: string | null;
  contentVersion: number | null;
  summaryCandidate?: ArticleSummaryCandidate;
}

@Injectable()
export class DocumentIngestWriter {
  async ingestOne(
    client: PoolClient,
    binding: IngestBindingRef,
    item: ProviderDocument,
    options: IngestWriterOptions = {},
  ): Promise<IngestOneResult> {
    const ownerTenantId = options.ownerTenantId ?? null;
    const canonicalUrl = canonicalizeUrl(item.url);
    const title = item.title.replace(/\s+/g, " ").trim();
    const rawHtml = item.contentHtml?.trim() || "";
    const contentHtml = options.sanitizeHtml && rawHtml ? sanitizeArticleHtml(rawHtml) : rawHtml;
    const rawMarkdown = item.contentMarkdown?.trim() || "";
    const contentMarkdown = rawMarkdown
      ? stripMarkdownImages(rawMarkdown)
      : options.autoGenerateMarkdown && contentHtml
        ? htmlToMarkdownWithoutImages(contentHtml)
        : "";
    const contentHash = `sha256:${createHash("sha256")
      .update(`${title}\n${contentHtml}\n${contentMarkdown}`).digest("hex")}`;
    const targetSourceId = binding.source_id;
    const author = item.author?.trim() || binding.source_name;
    const metadata = JSON.stringify({
      original_author: item.author ?? null,
      ...(item.metadata ?? {}),
    });

    const lockKey = ownerTenantId ? `${ownerTenantId}:${canonicalUrl}` : canonicalUrl;
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [lockKey]);

    const tombstone = ownerTenantId
      ? await client.query(
          "SELECT 1 FROM tenant_document_tombstones WHERE tenant_id=$1 AND canonical_url=$2",
          [ownerTenantId, canonicalUrl],
        )
      : await client.query(
          "SELECT 1 FROM document_tombstones WHERE canonical_url=$1",
          [canonicalUrl],
        );
    if (tombstone.rowCount) {
      return { outcome: "ignored", canonicalUrl, documentId: null, contentVersion: null };
    }

    const existing = ownerTenantId
      ? await client.query<{
          id: string;
          content_hash: string | null;
          content_version: number;
          summary_status: string;
          summary_content_version: number | null;
        }>(
          `SELECT id, content_hash, content_version, summary_status, summary_content_version
           FROM documents WHERE owner_tenant_id=$1 AND canonical_url=$2 FOR UPDATE`,
          [ownerTenantId, canonicalUrl],
        )
      : await client.query<{
          id: string;
          content_hash: string | null;
          content_version: number;
          summary_status: string;
          summary_content_version: number | null;
        }>(
          `SELECT id, content_hash, content_version, summary_status, summary_content_version
           FROM documents WHERE canonical_url=$1 AND owner_tenant_id IS NULL FOR UPDATE`,
          [canonicalUrl],
        );

    let documentId: string;
    let outcome: "created" | "updated" | "duplicated";
    let contentVersion: number;
    const docStatus = contentHtml || contentMarkdown ? "ready" : "partial";

    if (!existing.rowCount) {
      documentId = createId("doc");
      contentVersion = 1;
      if (ownerTenantId) {
        await client.query(
          `INSERT INTO documents(
             id, source_id, owner_tenant_id, document_type, platform, title, author, canonical_url,
             published_at, content_html, content_markdown, content_hash, content_version,
             language, status, metadata
           ) VALUES($1,$2,$3,'article',$4,$5,$6,$7,$8,$9,$10,$11,1,'zh-CN',$12,$13::jsonb)`,
          [
            documentId,
            targetSourceId,
            ownerTenantId,
            binding.platform,
            title,
            author,
            canonicalUrl,
            item.publishedAt ?? null,
            contentHtml,
            contentMarkdown,
            contentHash,
            docStatus,
            metadata,
          ],
        );
      } else {
        await client.query(
          `INSERT INTO documents(
             id, source_id, document_type, platform, title, author, canonical_url,
             published_at, content_html, content_markdown, content_hash, content_version,
             language, status, metadata
           ) VALUES($1,$2,'article',$3,$4,$5,$6,$7,$8,$9,$10,1,'zh-CN',$11,$12::jsonb)`,
          [
            documentId,
            targetSourceId,
            binding.platform,
            title,
            author,
            canonicalUrl,
            item.publishedAt ?? null,
            contentHtml,
            contentMarkdown,
            contentHash,
            docStatus,
            metadata,
          ],
        );
      }
      outcome = "created";
    } else {
      documentId = existing.rows[0].id;
      contentVersion = existing.rows[0].content_version;
      if (existing.rows[0].content_hash !== contentHash) {
        contentVersion += 1;
        await client.query(
          `UPDATE documents SET source_id=$2, title=$3, author=$4, published_at=COALESCE($5,published_at),
             content_html=$6, content_markdown=$7, content_hash=$8, content_version=$9,
             status=$10, metadata=metadata || $11::jsonb,
             summary=NULL, summary_status='pending', summary_model=NULL,
             summary_generated_at=NULL, summary_content_version=NULL, summary_error=NULL,
             ingested_at=now(), updated_at=now() WHERE id=$1`,
          [
            documentId,
            targetSourceId,
            title,
            author,
            item.publishedAt ?? null,
            contentHtml,
            contentMarkdown,
            contentHash,
            contentVersion,
            docStatus,
            metadata,
          ],
        );
        outcome = "updated";
      } else {
        await client.query(
          "UPDATE documents SET source_id=$2, updated_at=now() WHERE id=$1 AND source_id<>$2",
          [documentId, targetSourceId],
        );
        outcome = "duplicated";
      }
    }

    const rawJson = JSON.stringify(item.raw);
    const rawHash = `sha256:${createHash("sha256").update(rawJson).digest("hex")}`;
    await client.query(
      `INSERT INTO provider_receipts(
         id, document_id, binding_id, provider, provider_item_id, raw_payload_hash, raw_payload_json
       ) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)
       ON CONFLICT(binding_id, provider_item_id) DO UPDATE SET
         document_id=EXCLUDED.document_id, fetched_at=now(),
         raw_payload_hash=EXCLUDED.raw_payload_hash, raw_payload_json=EXCLUDED.raw_payload_json`,
      [
        createId("rcpt"),
        documentId,
        binding.binding_id,
        binding.provider,
        item.providerItemId || canonicalUrl,
        rawHash,
        rawJson,
      ],
    );

    if (outcome !== "duplicated") {
      const eventId = createId("evt");
      const eventType = outcome === "created" ? "document.created" : "document.updated";
      await client.query(
        `INSERT INTO outbox_events(id,event_type,aggregate_id,payload)
         VALUES($1,$2,$3,$4::jsonb)`,
        [
          eventId,
          eventType,
          documentId,
          JSON.stringify({
            event_id: eventId,
            event_type: eventType,
            ...(ownerTenantId ? { tenant_id: ownerTenantId } : {}),
            document_id: documentId,
            source_id: targetSourceId,
            content_version: contentVersion,
            occurred_at: new Date().toISOString(),
          }),
        ],
      );
    }

    const needsSummary = Boolean(contentMarkdown) && (
      outcome !== "duplicated"
      || existing.rows[0]?.summary_status !== "ready"
      || existing.rows[0]?.summary_content_version !== contentVersion
    );
    return {
      outcome,
      canonicalUrl,
      documentId,
      contentVersion,
      ...(needsSummary
        ? {
            summaryCandidate: {
              documentId,
              contentVersion,
              title,
              contentMarkdown,
            },
          }
        : {}),
    };
  }
}
