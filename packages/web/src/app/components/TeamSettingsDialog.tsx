import { For, Show, createEffect, createSignal } from "solid-js";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/solid/dialog";
import {
  FOLDER_COLORS,
  type TeamBotRole,
  type TeamInviteSummary,
  type TeamMemberSummary,
  type TeamRole,
  type TeamSummary,
  type TeamTokenSummary,
  type UserSummary,
} from "@artifacts/shared";
import { formatRelativeTime } from "@artifacts/shared/utils";
import { api } from "../lib/api.js";
import { notify } from "../lib/toast.js";
import { CheckIcon, CloseIcon, CopyIcon, TrashIcon } from "./Icons.js";

export interface TeamSettingsDialogProps {
  open: boolean;
  team: TeamSummary | null;
  currentUser: UserSummary;
  onOpenChange: (open: boolean) => void;
  onUpdated: (team: TeamSummary) => void;
  onDeleted: (teamId: string) => void;
  onLeft: (teamId: string) => void;
}

type SettingsTab = "members" | "invites" | "tokens" | "general";

function TeamSettingsBody(props: {
  team: TeamSummary;
  currentUser: UserSummary;
  onClose: () => void;
  onUpdated: (team: TeamSummary) => void;
  onDeleted: (teamId: string) => void;
  onLeft: (teamId: string) => void;
}) {
  const isAdmin = () => props.team.role === "admin";
  const [tab, setTab] = createSignal<SettingsTab>("members");

  // Members state
  const [members, setMembers] = createSignal<TeamMemberSummary[]>([]);
  const [loadingMembers, setLoadingMembers] = createSignal(true);
  const [busyMemberId, setBusyMemberId] = createSignal<string | null>(null);

  // Invites state
  const [invites, setInvites] = createSignal<TeamInviteSummary[]>([]);
  const [loadingInvites, setLoadingInvites] = createSignal(false);
  const [inviteRole, setInviteRole] = createSignal<TeamRole>("editor");
  const [inviteEmail, setInviteEmail] = createSignal("");
  const [creatingInvite, setCreatingInvite] = createSignal(false);
  const [latestInviteUrl, setLatestInviteUrl] = createSignal<string | null>(
    null
  );
  const [copiedInvite, setCopiedInvite] = createSignal(false);
  const [copyingInviteId, setCopyingInviteId] = createSignal<string | null>(
    null
  );
  const [copiedInviteId, setCopiedInviteId] = createSignal<string | null>(null);

  // Bot Tokens state
  const [tokens, setTokens] = createSignal<TeamTokenSummary[]>([]);
  const [loadingTokens, setLoadingTokens] = createSignal(false);
  const [tokenName, setTokenName] = createSignal("");
  const [tokenRole, setTokenRole] = createSignal<TeamBotRole>("editor");
  const [creatingToken, setCreatingToken] = createSignal(false);
  const [latestToken, setLatestToken] = createSignal<string | null>(null);
  const [copiedToken, setCopiedToken] = createSignal(false);
  const [copiedSnippet, setCopiedSnippet] = createSignal(false);
  const [revokingTokenId, setRevokingTokenId] = createSignal<string | null>(
    null
  );

  // General state
  const [name, setName] = createSignal(props.team.name);
  const [slug, setSlug] = createSignal(props.team.slug);
  const [color, setColor] = createSignal<string>(
    props.team.color || FOLDER_COLORS[0]
  );
  const [savingGeneral, setSavingGeneral] = createSignal(false);
  const [deleting, setDeleting] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  async function loadMembers() {
    setLoadingMembers(true);
    try {
      const res = await api.listTeamMembers(props.team.id);
      setMembers(res.members);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load team members"
      );
    } finally {
      setLoadingMembers(false);
    }
  }

  async function loadInvites() {
    if (!isAdmin()) return;
    setLoadingInvites(true);
    try {
      const res = await api.listTeamInvites(props.team.id);
      setInvites(res.invites);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load invites");
    } finally {
      setLoadingInvites(false);
    }
  }

  async function loadTokens() {
    if (!isAdmin()) return;
    setLoadingTokens(true);
    try {
      const res = await api.listTeamTokens(props.team.id);
      setTokens(res.tokens);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load team bot tokens"
      );
    } finally {
      setLoadingTokens(false);
    }
  }

  createEffect(
    () => props.team.id,
    () => {
      void loadMembers();
      if (isAdmin()) {
        void loadInvites();
        void loadTokens();
      }
    }
  );

  async function handleRoleChange(userId: string, role: TeamRole) {
    setError(null);
    setBusyMemberId(userId);
    try {
      const updated = await api.updateTeamMember(props.team.id, userId, role);
      setMembers((prev) =>
        prev.map((m) => (m.userId === userId ? updated : m))
      );
      notify(`Updated ${updated.name || updated.email} to ${role}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update role");
    } finally {
      setBusyMemberId(null);
    }
  }

  async function handleRemoveMember(member: TeamMemberSummary) {
    const isSelf = member.userId === props.currentUser.id;
    const confirmed = window.confirm(
      isSelf
        ? `Leave "${props.team.name}"?`
        : `Remove ${member.name || member.email} from "${props.team.name}"?`
    );
    if (!confirmed) return;

    setError(null);
    setBusyMemberId(member.userId);
    try {
      await api.removeTeamMember(props.team.id, member.userId);
      if (isSelf) {
        notify(`Left ${props.team.name}`);
        props.onLeft(props.team.id);
        props.onClose();
      } else {
        setMembers((prev) => prev.filter((m) => m.userId !== member.userId));
        notify(`Removed ${member.name || member.email}`);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to remove member"
      );
    } finally {
      setBusyMemberId(null);
    }
  }

  async function handleCreateInvite(e: SubmitEvent) {
    e.preventDefault();
    setError(null);
    setCreatingInvite(true);
    try {
      const cleanEmail = inviteEmail().trim();
      const created = await api.createTeamInvite(props.team.id, {
        role: inviteRole(),
        email: cleanEmail || null,
      });
      setLatestInviteUrl(created.inviteUrl);
      setInviteEmail("");
      setInvites((prev) => [created, ...prev]);
      notify("Invite link created");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to create invite link"
      );
    } finally {
      setCreatingInvite(false);
    }
  }

  async function handleRevokeInvite(inviteId: string) {
    setError(null);
    try {
      await api.revokeTeamInvite(props.team.id, inviteId);
      setInvites((prev) => prev.filter((i) => i.id !== inviteId));
      notify("Invite revoked");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke invite");
    }
  }

  async function handleCopyInvite(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedInvite(true);
      notify("Invite link copied");
      setTimeout(() => setCopiedInvite(false), 1800);
    } catch {
      notify("Unable to copy invite link");
    }
  }

  async function handleCopyRowInvite(inv: TeamInviteSummary) {
    setError(null);
    let url = inv.inviteUrl;
    if (!url) {
      setCopyingInviteId(inv.id);
      try {
        const refreshed = await api.regenerateTeamInvite(props.team.id, inv.id);
        url = refreshed.inviteUrl;
        setInvites((prev) =>
          prev.map((item) =>
            item.id === inv.id
              ? { ...item, expiresAt: refreshed.expiresAt, inviteUrl: url }
              : item
          )
        );
        setLatestInviteUrl(url);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Failed to generate invite link"
        );
        return;
      } finally {
        setCopyingInviteId(null);
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopiedInviteId(inv.id);
      notify(inv.inviteUrl ? "Invite link copied" : "Fresh invite link copied");
      setTimeout(() => {
        setCopiedInviteId((curr) => (curr === inv.id ? null : curr));
      }, 1800);
    } catch {
      notify("Invite link ready — copy from box above");
    }
  }

  async function handleCreateToken(e: SubmitEvent) {
    e.preventDefault();
    const cleanName = tokenName().trim();
    if (!cleanName) {
      setError("Enter a name for this bot token");
      return;
    }
    setError(null);
    setCreatingToken(true);
    try {
      const created = await api.createTeamToken(props.team.id, {
        name: cleanName,
        role: tokenRole(),
      });
      setLatestToken(created.token);
      setTokenName("");
      const { token: _secret, ...summary } = created;
      setTokens((prev) => [summary, ...prev]);
      notify("Team bot token created");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to create team bot token"
      );
    } finally {
      setCreatingToken(false);
    }
  }

  async function handleRevokeToken(token: TeamTokenSummary) {
    const confirmed = window.confirm(
      `Revoke bot token "${token.name}" (${token.tokenPrefix}…)? Any CI job or agent using it will immediately lose access.`
    );
    if (!confirmed) return;
    setError(null);
    setRevokingTokenId(token.id);
    try {
      await api.revokeTeamToken(props.team.id, token.id);
      setTokens((prev) => prev.filter((t) => t.id !== token.id));
      notify(`Revoked "${token.name}"`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke token");
    } finally {
      setRevokingTokenId(null);
    }
  }

  async function handleCopyToken(secret: string) {
    try {
      await navigator.clipboard.writeText(secret);
      setCopiedToken(true);
      notify("Bot token copied");
      setTimeout(() => setCopiedToken(false), 1800);
    } catch {
      notify("Unable to copy bot token");
    }
  }

  async function handleCopySnippet(secret: string) {
    const snippet = `PUSHDOC_TOKEN="${secret}" pushdoc push ./doc.md --team ${props.team.slug}`;
    try {
      await navigator.clipboard.writeText(snippet);
      setCopiedSnippet(true);
      notify("CLI snippet copied");
      setTimeout(() => setCopiedSnippet(false), 1800);
    } catch {
      notify("Unable to copy snippet");
    }
  }

  async function handleSaveGeneral(e: SubmitEvent) {
    e.preventDefault();
    setError(null);
    setSavingGeneral(true);
    try {
      const updated = await api.updateTeam(props.team.id, {
        name: name().trim(),
        slug: slug().trim(),
        color: color(),
      });
      notify("Team settings saved");
      props.onUpdated(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update team");
    } finally {
      setSavingGeneral(false);
    }
  }

  async function handleDeleteTeam() {
    const confirmed = window.confirm(
      `Delete "${props.team.name}" and ALL its team docs, folders, and comments? This cannot be undone.`
    );
    if (!confirmed) return;

    setDeleting(true);
    setError(null);
    try {
      await api.deleteTeam(props.team.id);
      notify(`Deleted team "${props.team.name}"`);
      props.onDeleted(props.team.id);
      props.onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete team");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div class="space-y-4">
      <div class="flex flex-wrap items-center gap-1 border-b border-[var(--border)] pb-2">
        <button
          type="button"
          class={[
            "art-btn art-btn-sm",
            tab() === "members" ? "art-btn-primary" : "art-btn-ghost",
          ]}
          onClick={() => setTab("members")}
        >
          Members ({members().length})
        </button>
        <Show when={isAdmin()}>
          <button
            type="button"
            class={[
              "art-btn art-btn-sm",
              tab() === "invites" ? "art-btn-primary" : "art-btn-ghost",
            ]}
            onClick={() => setTab("invites")}
          >
            Invites ({invites().length})
          </button>
          <button
            type="button"
            class={[
              "art-btn art-btn-sm",
              tab() === "tokens" ? "art-btn-primary" : "art-btn-ghost",
            ]}
            onClick={() => setTab("tokens")}
          >
            CI / Bots ({tokens().length})
          </button>
          <button
            type="button"
            class={[
              "art-btn art-btn-sm",
              tab() === "general" ? "art-btn-primary" : "art-btn-ghost",
            ]}
            onClick={() => setTab("general")}
          >
            General
          </button>
        </Show>
      </div>

      <Show when={error()}>
        {(err) => (
          <div class="rounded-lg border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">
            {err()}
          </div>
        )}
      </Show>

      {/* MEMBERS TAB */}
      <Show when={tab() === "members"}>
        <Show
          when={!loadingMembers()}
          fallback={
            <p class="text-xs text-[var(--text-muted)] py-4 text-center">
              Loading members…
            </p>
          }
        >
          <div class="space-y-2 max-h-72 overflow-y-auto art-thin-scroll">
            <For each={members()}>
              {(m) => {
                const isSelf = () => m.userId === props.currentUser.id;
                return (
                  <div class="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)]/50 px-3 py-2">
                    <div class="min-w-0">
                      <div class="text-xs font-medium text-[var(--text)] truncate">
                        {m.name || m.email}
                        <Show when={isSelf()}>
                          <span class="ml-1.5 text-[10px] font-mono text-[var(--text-muted)]">
                            (you)
                          </span>
                        </Show>
                      </div>
                      <div class="text-[11px] text-[var(--text-muted)] truncate">
                        {m.email}
                      </div>
                    </div>

                    <div class="flex items-center gap-1.5 shrink-0">
                      <Show
                        when={isAdmin()}
                        fallback={
                          <span class="text-[11px] font-mono capitalize px-2 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                            {m.role}
                          </span>
                        }
                      >
                        <select
                          class="art-input text-xs py-1 pl-2.5 pr-7"
                          value={m.role}
                          disabled={busyMemberId() === m.userId}
                          onChange={(e) =>
                            void handleRoleChange(
                              m.userId,
                              e.currentTarget.value as TeamRole
                            )
                          }
                        >
                          <option value="admin">Admin</option>
                          <option value="editor">Editor</option>
                          <option value="viewer">Viewer</option>
                        </select>
                      </Show>

                      <Show when={isAdmin() || isSelf()}>
                        <button
                          type="button"
                          class="art-icon-btn text-[var(--text-muted)] hover:text-[var(--danger)]"
                          title={isSelf() ? "Leave team" : "Remove member"}
                          disabled={busyMemberId() === m.userId}
                          onClick={() => void handleRemoveMember(m)}
                        >
                          <TrashIcon class="w-3.5 h-3.5" />
                        </button>
                      </Show>
                    </div>
                  </div>
                );
              }}
            </For>
          </div>
        </Show>
      </Show>

      {/* INVITES TAB */}
      <Show when={tab() === "invites" && isAdmin()}>
        <div class="space-y-4">
          <form
            onSubmit={(e) => void handleCreateInvite(e)}
            class="space-y-2.5 rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)]/40 p-3"
          >
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <select
                class="art-input text-xs"
                value={inviteRole()}
                onChange={(e) =>
                  setInviteRole(e.currentTarget.value as TeamRole)
                }
              >
                <option value="editor">Editor</option>
                <option value="viewer">Viewer</option>
                <option value="admin">Admin</option>
              </select>
              <input
                type="email"
                class="art-input text-xs sm:col-span-2"
                placeholder="Optional: invite by email@company.com"
                value={inviteEmail()}
                onInput={(e) => setInviteEmail(e.currentTarget.value)}
              />
            </div>
            <p class="text-[11px] text-[var(--text-muted)]">
              Email invites match automatically on sign-in (including verified
              secondary GitHub emails) and also create a one-time shareable
              link.
            </p>
            <button
              type="submit"
              class="art-btn art-btn-sm art-btn-primary"
              disabled={creatingInvite()}
            >
              {creatingInvite() ? "Creating…" : "Create invite link"}
            </button>
          </form>

          <Show when={latestInviteUrl()}>
            {(url) => (
              <div class="rounded-lg border border-[var(--accent)]/30 bg-[var(--accent-soft)] p-2.5 space-y-1.5">
                <div class="text-[11px] font-medium text-[var(--text)]">
                  Share this invite link:
                </div>
                <div class="flex items-center gap-1.5">
                  <input
                    type="text"
                    readonly
                    value={url()}
                    class="art-input flex-1 font-mono text-[11px] py-1"
                  />
                  <button
                    type="button"
                    class="art-btn art-btn-sm"
                    onClick={() => void handleCopyInvite(url())}
                  >
                    <Show
                      when={copiedInvite()}
                      fallback={<CopyIcon class="w-3.5 h-3.5" />}
                    >
                      <CheckIcon class="w-3.5 h-3.5 text-[var(--success)]" />
                    </Show>
                    <span>{copiedInvite() ? "Copied" : "Copy"}</span>
                  </button>
                </div>
              </div>
            )}
          </Show>

          <Show when={!loadingInvites() && invites().length > 0}>
            <div class="space-y-1.5 max-h-44 overflow-y-auto art-thin-scroll">
              <For each={invites()}>
                {(inv) => {
                  const isExhausted = () =>
                    inv.maxUses !== null && inv.useCount >= inv.maxUses;
                  return (
                    <div class="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-xs">
                      <div class="min-w-0">
                        <span class="font-medium capitalize">{inv.role}</span>
                        <span class="text-[var(--text-muted)]">
                          {inv.email ? ` · ${inv.email}` : " · Anyone with link"}
                        </span>
                        <div class="text-[11px] text-[var(--text-muted)]">
                          Used {inv.useCount}
                          {inv.maxUses ? `/${inv.maxUses}` : ""} · created{" "}
                          {formatRelativeTime(inv.createdAt)}
                        </div>
                      </div>
                      <div class="flex items-center gap-1.5 shrink-0">
                        <Show when={!isExhausted()}>
                          <button
                            type="button"
                            class="art-btn art-btn-sm"
                            disabled={copyingInviteId() === inv.id}
                            title={
                              inv.inviteUrl
                                ? "Copy invite link"
                                : "Generate and copy a fresh invite link"
                            }
                            onClick={() => void handleCopyRowInvite(inv)}
                          >
                            <Show
                              when={copiedInviteId() === inv.id}
                              fallback={<CopyIcon class="w-3 h-3" />}
                            >
                              <CheckIcon class="w-3 h-3 text-[var(--success)]" />
                            </Show>
                            <span>
                              {copyingInviteId() === inv.id
                                ? "Copying…"
                                : copiedInviteId() === inv.id
                                  ? "Copied"
                                  : "Copy link"}
                            </span>
                          </button>
                        </Show>
                        <button
                          type="button"
                          class="art-btn art-btn-sm text-[var(--danger)]"
                          onClick={() => void handleRevokeInvite(inv.id)}
                        >
                          Revoke
                        </button>
                      </div>
                    </div>
                  );
                }}
              </For>
            </div>
          </Show>
        </div>
      </Show>

      {/* CI / BOT TOKENS TAB */}
      <Show when={tab() === "tokens" && isAdmin()}>
        <div class="space-y-4">
          <p class="text-xs text-[var(--text-secondary)]">
            Team-scoped tokens (<code class="font-mono text-[11px]">art_team_…</code>)
            let CI jobs and coding agents publish or read docs strictly inside{" "}
            <strong class="text-[var(--text)]">{props.team.name}</strong>.
            They cannot access personal docs, other teams, or team settings.
          </p>

          <form
            onSubmit={(e) => void handleCreateToken(e)}
            class="space-y-2.5 rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)]/40 p-3"
          >
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                class="art-input text-xs sm:col-span-2"
                placeholder="Token name (e.g. GitHub Actions, Design Bot)"
                value={tokenName()}
                onInput={(e) => setTokenName(e.currentTarget.value)}
              />
              <select
                class="art-input text-xs"
                value={tokenRole()}
                onChange={(e) =>
                  setTokenRole(e.currentTarget.value as TeamBotRole)
                }
              >
                <option value="editor">Editor (push &amp; edit)</option>
                <option value="viewer">Viewer (read &amp; comment)</option>
              </select>
            </div>
            <button
              type="submit"
              class="art-btn art-btn-sm art-btn-primary"
              disabled={creatingToken()}
            >
              {creatingToken() ? "Creating…" : "Create bot token"}
            </button>
          </form>

          <Show when={latestToken()}>
            {(secret) => (
              <div class="rounded-lg border border-[var(--accent)]/30 bg-[var(--accent-soft)] p-2.5 space-y-2">
                <div class="text-[11px] font-medium text-[var(--text)]">
                  Copy this bot token now — it won&apos;t be shown again:
                </div>
                <div class="flex items-center gap-1.5">
                  <input
                    type="text"
                    readonly
                    value={secret()}
                    class="art-input flex-1 font-mono text-[11px] py-1"
                  />
                  <button
                    type="button"
                    class="art-btn art-btn-sm"
                    onClick={() => void handleCopyToken(secret())}
                  >
                    <Show
                      when={copiedToken()}
                      fallback={<CopyIcon class="w-3.5 h-3.5" />}
                    >
                      <CheckIcon class="w-3.5 h-3.5 text-[var(--success)]" />
                    </Show>
                    <span>{copiedToken() ? "Copied" : "Copy"}</span>
                  </button>
                </div>
                <div class="flex items-center justify-between gap-2 rounded border border-[var(--border)] bg-[var(--bg)]/80 px-2 py-1.5">
                  <code class="text-[10px] font-mono text-[var(--text-secondary)] truncate">
                    PUSHDOC_TOKEN=&quot;{secret().slice(0, 16)}…&quot; pushdoc
                    push ./doc.md --team {props.team.slug}
                  </code>
                  <button
                    type="button"
                    class="art-btn art-btn-sm shrink-0 text-[11px] py-0.5 px-2"
                    onClick={() => void handleCopySnippet(secret())}
                  >
                    {copiedSnippet() ? "Copied" : "Copy CLI"}
                  </button>
                </div>
              </div>
            )}
          </Show>

          <Show
            when={!loadingTokens()}
            fallback={
              <p class="text-xs text-[var(--text-muted)] py-3 text-center">
                Loading bot tokens…
              </p>
            }
          >
            <Show
              when={tokens().length > 0}
              fallback={
                <p class="text-xs text-[var(--text-muted)] py-3 text-center">
                  No team bot tokens yet.
                </p>
              }
            >
              <div class="space-y-1.5 max-h-44 overflow-y-auto art-thin-scroll">
                <For each={tokens()}>
                  {(tok) => (
                    <div class="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-xs">
                      <div class="min-w-0">
                        <div class="flex items-center gap-1.5">
                          <span class="font-medium text-[var(--text)] truncate">
                            {tok.name}
                          </span>
                          <span class="text-[10px] font-mono capitalize px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                            {tok.role}
                          </span>
                        </div>
                        <div class="text-[11px] text-[var(--text-muted)] font-mono truncate">
                          {tok.tokenPrefix}… ·{" "}
                          {tok.lastUsedAt
                            ? `used ${formatRelativeTime(tok.lastUsedAt)}`
                            : `created ${formatRelativeTime(tok.createdAt)}`}
                        </div>
                      </div>
                      <button
                        type="button"
                        class="art-btn art-btn-sm text-[var(--danger)] shrink-0"
                        disabled={revokingTokenId() === tok.id}
                        onClick={() => void handleRevokeToken(tok)}
                      >
                        {revokingTokenId() === tok.id ? "Revoking…" : "Revoke"}
                      </button>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </Show>
        </div>
      </Show>

      {/* GENERAL TAB */}
      <Show when={tab() === "general" && isAdmin()}>
        <div class="space-y-4">
          <form onSubmit={(e) => void handleSaveGeneral(e)} class="space-y-3">
            <div class="space-y-1">
              <label class="block text-xs font-medium text-[var(--text-secondary)]">
                Team name
              </label>
              <input
                type="text"
                class="art-input w-full"
                value={name()}
                onInput={(e) => setName(e.currentTarget.value)}
              />
            </div>

            <div class="space-y-1">
              <label class="block text-xs font-medium text-[var(--text-secondary)]">
                Slug
              </label>
              <input
                type="text"
                class="art-input w-full font-mono text-xs"
                value={slug()}
                onInput={(e) => setSlug(e.currentTarget.value)}
              />
            </div>

            <div class="flex items-center gap-2">
              <For each={[...FOLDER_COLORS]}>
                {(hex) => (
                  <button
                    type="button"
                    class={[
                      "w-6 h-6 rounded-full cursor-pointer border-2",
                      color() === hex
                        ? "border-[var(--text)]"
                        : "border-transparent",
                    ]}
                    style={{ background: hex }}
                    onClick={() => setColor(hex)}
                  />
                )}
              </For>
            </div>

            <button
              type="submit"
              class="art-btn art-btn-sm art-btn-primary"
              disabled={savingGeneral()}
            >
              {savingGeneral() ? "Saving…" : "Save changes"}
            </button>
          </form>

          <div class="border-t border-[var(--border)] pt-3">
            <button
              type="button"
              class="art-btn art-btn-sm text-[var(--danger)] border-[var(--danger)]/40"
              disabled={deleting()}
              onClick={() => void handleDeleteTeam()}
            >
              <TrashIcon class="w-3.5 h-3.5" />
              <span>{deleting() ? "Deleting…" : "Delete team workspace"}</span>
            </button>
          </div>
        </div>
      </Show>
    </div>
  );
}

export function TeamSettingsDialog(props: TeamSettingsDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogBackdrop class="art-dialog-backdrop" />
      <DialogContent class="art-dialog-content max-w-lg">
        <div class="flex items-start justify-between gap-3 mb-3">
          <div>
            <DialogTitle class="text-base font-semibold text-[var(--text)]">
              {props.team?.name ?? "Team"} settings
            </DialogTitle>
            <DialogDescription class="text-xs text-[var(--text-secondary)] mt-0.5">
              Manage workspace members, invite links, bot tokens, and settings.
            </DialogDescription>
          </div>
          <DialogClose class="art-icon-btn" aria-label="Close">
            <CloseIcon class="w-4 h-4" />
          </DialogClose>
        </div>

        <Show when={props.open && props.team}>
          {(team) => (
            <TeamSettingsBody
              team={team()}
              currentUser={props.currentUser}
              onClose={() => props.onOpenChange(false)}
              onUpdated={props.onUpdated}
              onDeleted={props.onDeleted}
              onLeft={props.onLeft}
            />
          )}
        </Show>
      </DialogContent>
    </Dialog>
  );
}
