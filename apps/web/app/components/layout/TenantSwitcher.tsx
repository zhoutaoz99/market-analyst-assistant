"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import type { TenantInfo, TenantMembership, TenantRole, TenantSummary, ViewName } from "../../lib/types";
import { CheckIcon, ChevronsUpDownIcon, PlusIcon, UsersIcon } from "../ui/Icons";
import { Modal } from "../ui/Modal";

const TENANT_ROLE_LABELS: Record<TenantRole, string> = {
  owner: "所有者",
  admin: "管理员",
  editor: "分析员",
  viewer: "只读",
};

function tenantInitial(name?: string | null): string {
  const source = (name || "空").trim();
  return source.slice(0, 1).toUpperCase();
}

export function TenantSwitcher({
  currentTenant,
  membership,
  tenants,
  collapsed,
  mobileOpen,
  canManageMembers,
  onSwitchTenant,
  onCreateTeamTenant,
  onNavigate,
  onCloseMobile,
}: {
  currentTenant: TenantInfo | null;
  membership: TenantMembership | null;
  tenants: TenantSummary[];
  collapsed: boolean;
  mobileOpen: boolean;
  canManageMembers: boolean;
  onSwitchTenant: (tenantId: string) => Promise<void>;
  onCreateTeamTenant: (name: string) => Promise<void>;
  onNavigate: (view: ViewName) => void;
  onCloseMobile: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [switchingId, setSwitchingId] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [teamName, setTeamName] = useState("");
  const [creating, setCreating] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setOpen(false);
  }, [collapsed, mobileOpen]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  async function handleSwitch(tenantId: string) {
    if (!tenantId || tenantId === currentTenant?.id) {
      setOpen(false);
      return;
    }
    setSwitchingId(tenantId);
    try {
      await onSwitchTenant(tenantId);
      setOpen(false);
      onCloseMobile();
    } finally {
      setSwitchingId("");
    }
  }

  async function handleCreateSubmit(event: FormEvent) {
    event.preventDefault();
    const cleaned = teamName.trim();
    if (!cleaned) return;
    setCreating(true);
    try {
      await onCreateTeamTenant(cleaned);
      setTeamName("");
      setCreateOpen(false);
      setOpen(false);
      onCloseMobile();
    } finally {
      setCreating(false);
    }
  }

  const displayName = currentTenant?.name || "个人工作空间";
  const roleLabel = membership ? TENANT_ROLE_LABELS[membership.role] : "";
  const typeLabel = currentTenant?.type === "personal" ? "个人空间" : "团队空间";

  return (
    <>
      <div className="sidebar-tenant" ref={wrapRef}>
        <button
          type="button"
          className={`tenant-trigger ${open ? "open" : ""}`}
          onClick={() => setOpen((curr) => !curr)}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-label="切换工作空间"
          title={`${displayName}${roleLabel ? `（${typeLabel} · ${roleLabel}）` : ""}`}
        >
          <span className={`tenant-avatar ${currentTenant?.type === "team" ? "team" : "personal"}`}>
            {tenantInitial(displayName)}
          </span>
          <div className="tenant-trigger-text">
            <strong>{displayName}</strong>
            <small>
              {typeLabel}
              {roleLabel ? ` · ${roleLabel}` : ""}
            </small>
          </div>
          <ChevronsUpDownIcon className="tenant-trigger-chevron" width={14} height={14} />
        </button>

        {open && (
          <div className="tenant-popover" role="dialog" aria-label="工作空间列表">
            <div className="tenant-popover-label">切换工作空间（{tenants.length}）</div>
            <div className="tenant-list">
              {tenants.map((item) => {
                const active = item.id === currentTenant?.id;
                const busy = switchingId === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`tenant-option ${active ? "active" : ""}`}
                    disabled={Boolean(switchingId)}
                    onClick={() => void handleSwitch(item.id)}
                  >
                    <span className={`tenant-avatar sm ${item.type === "team" ? "team" : "personal"}`}>
                      {tenantInitial(item.name)}
                    </span>
                    <span className="tenant-option-meta">
                      <strong>{item.name}</strong>
                      <small>
                        {item.type === "personal" ? "个人空间" : "团队空间"}
                        {" · "}
                        {TENANT_ROLE_LABELS[item.role]}
                        {typeof item.memberCount === "number" ? ` · ${item.memberCount} 人` : ""}
                      </small>
                    </span>
                    {busy ? (
                      <span className="tenant-option-state">切换中</span>
                    ) : active ? (
                      <CheckIcon width={14} height={14} className="tenant-option-check" />
                    ) : null}
                  </button>
                );
              })}
            </div>

            <div className="account-menu-divider" />

            <div className="tenant-popover-actions">
              <button
                type="button"
                className="account-menu-item"
                onClick={() => {
                  setOpen(false);
                  setCreateOpen(true);
                }}
              >
                <PlusIcon width={15} height={15} />
                <span>新建团队工作空间</span>
              </button>

              {canManageMembers && (
                <button
                  type="button"
                  className="account-menu-item"
                  onClick={() => {
                    setOpen(false);
                    onCloseMobile();
                    onNavigate("members");
                  }}
                >
                  <UsersIcon width={15} height={15} />
                  <span>空间成员与权限</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {createOpen && (
        <Modal
          title="新建团队工作空间"
          onClose={() => setCreateOpen(false)}
          footer={
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setCreateOpen(false)}
              >
                取消
              </button>
              <button
                type="submit"
                form="create-team-tenant-form"
                className="btn btn-primary"
                disabled={creating || !teamName.trim()}
              >
                {creating ? "创建中…" : "创建并进入"}
              </button>
            </>
          }
        >
          <form
            id="create-team-tenant-form"
            className="auth-form"
            onSubmit={(event) => void handleCreateSubmit(event)}
          >
            <p style={{ margin: 0, fontSize: 13.5, color: "var(--ink-2)", lineHeight: 1.6 }}>
              每个工作空间拥有独立的公众号订阅分组、文章资料库、研报归档、定时推送计划与投递通道。创建后您将成为该空间所有者，可邀请其他同事加入并分配不同权限。
            </p>
            <div>
              <label className="field-label" htmlFor="new-tenant-name">工作空间名称</label>
              <input
                id="new-tenant-name"
                className="input"
                required
                maxLength={64}
                value={teamName}
                onChange={(event) => setTeamName(event.target.value)}
                placeholder="如：新能源投研组 / 半导体市场情报"
                autoFocus
              />
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
