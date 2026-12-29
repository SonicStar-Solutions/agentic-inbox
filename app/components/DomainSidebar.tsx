// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { Button } from "@cloudflare/kumo";
import { CaretLeftIcon, PencilSimpleIcon, TrayIcon } from "@phosphor-icons/react";
import { useMemo } from "react";
import { useNavigate } from "react-router";
import { FOLDER_ICONS, FolderLink, SYSTEM_FOLDER_LINKS } from "~/components/FolderLink";
import { useUIStore } from "~/hooks/useUIStore";
import { mailboxesInDomain } from "~/lib/mailbox-groups";
import { useDomainFolders } from "~/queries/domainInbox";
import { useMailboxes } from "~/queries/mailboxes";

/**
 * Sidebar for the domain-wide "All inboxes" view: system folders only, with unread counts summed
 * across the domain. No custom folders, labels, scheduled, import or settings (v1).
 */
export default function DomainSidebar({ domain }: { domain: string }) {
	const navigate = useNavigate();
	const closeSidebar = useUIStore((s) => s.closeSidebar);
	const startCompose = useUIStore((s) => s.startCompose);
	const { data: folders = [] } = useDomainFolders(domain);
	const { data: mailboxes = [] } = useMailboxes();
	const hasMailboxes = useMemo(
		() => mailboxesInDomain(mailboxes, domain).length > 0,
		[mailboxes, domain],
	);

	// The folders endpoint omits folders that have no unread rows at all, so the links come from the
	// static list and only the counts are looked up in the response.
	const getUnreadCount = (folderId: string) =>
		folders.find((f) => f.id === folderId)?.unreadCount || 0;

	const handleNavClick = () => {
		// Close mobile sidebar on navigation
		closeSidebar();
	};

	return (
		<aside className="h-full w-64 bg-kumo-recessed flex flex-col shrink-0 border-r border-kumo-line">
			{/* Back + identity */}
			<div className="px-4 pt-4 pb-1">
				<button
					type="button"
					onClick={() => {
						navigate("/");
						closeSidebar();
					}}
					className="flex items-center gap-1.5 text-kumo-subtle text-sm hover:text-kumo-default transition-colors mb-2.5 cursor-pointer bg-transparent border-0 p-0"
				>
					<CaretLeftIcon size={14} />
					<span>Mailboxes</span>
				</button>
				<div className="flex items-center gap-3 px-1">
					<span
						aria-hidden="true"
						className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-airmail-secondary-container text-airmail-on-secondary-container"
					>
						<TrayIcon size={20} weight="regular" />
					</span>
					<div className="min-w-0">
						<div className="text-base font-semibold text-kumo-default truncate">
							All inboxes
						</div>
						<div className="text-xs text-kumo-subtle truncate">{domain}</div>
					</div>
				</div>
			</div>

			{/* Compose: disabled when the domain has no mailboxes to send from */}
			<div className="px-3 py-3">
				<Button
					variant="primary"
					icon={<PencilSimpleIcon size={16} />}
					onClick={() => startCompose()}
					disabled={!hasMailboxes}
					title={!hasMailboxes ? "No mailboxes in this domain" : undefined}
					className="w-full"
				>
					Compose
				</Button>
			</div>

			{/* Navigation: system folders only */}
			<nav className="flex-1 overflow-y-auto px-2 space-y-0.5">
				{SYSTEM_FOLDER_LINKS.map((folder) => (
					<FolderLink
						key={folder.id}
						to={`/domain/${domain}/emails/${folder.id}`}
						icon={FOLDER_ICONS[folder.id]}
						label={folder.label}
						unreadCount={getUnreadCount(folder.id)}
						onClick={handleNavClick}
					/>
				))}
			</nav>
		</aside>
	);
}
