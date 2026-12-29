// Copyright (c) 2026 Cloudflare, Inc.
// Modifications Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { Button } from "@cloudflare/kumo";
import {
	ArchiveIcon,
	EnvelopeSimpleIcon,
	FileIcon,
	PaperPlaneTiltIcon,
	PencilSimpleIcon,
	TrashIcon,
	TrayIcon,
} from "@phosphor-icons/react";
import { Folders } from "shared/folders";

const FOLDER_EMPTY_STATES: Record<
	string,
	{
		icon: React.ReactNode;
		title: string;
		description: string;
		showCompose?: boolean;
	}
> = {
	[Folders.INBOX]: {
		icon: <TrayIcon size={48} weight="thin" className="text-kumo-subtle" />,
		title: "Your inbox is empty",
		description:
			"New emails will appear here when they arrive. Send an email to get the conversation started.",
		showCompose: true,
	},
	[Folders.SENT]: {
		icon: (
			<PaperPlaneTiltIcon size={48} weight="thin" className="text-kumo-subtle" />
		),
		title: "No sent emails",
		description: "Emails you send will show up here.",
		showCompose: true,
	},
	[Folders.DRAFT]: {
		icon: <FileIcon size={48} weight="thin" className="text-kumo-subtle" />,
		title: "No drafts",
		description: "Emails you're still working on will be saved here.",
		showCompose: true,
	},
	[Folders.ARCHIVE]: {
		icon: <ArchiveIcon size={48} weight="thin" className="text-kumo-subtle" />,
		title: "Archive is empty",
		description:
			"Move emails here to keep your inbox clean without deleting them.",
	},
	[Folders.TRASH]: {
		icon: <TrashIcon size={48} weight="thin" className="text-kumo-subtle" />,
		title: "Trash is empty",
		description:
			"Deleted emails will appear here. You can restore them or permanently delete them.",
	},
};

export function EmailListSkeleton() {
	return (
		<div className="animate-pulse" aria-hidden="true">
			{Array.from({ length: 8 }).map((_, i) => (
				<div key={i} className="relative flex gap-4 px-4 py-3 after:absolute after:bottom-0 after:left-[72px] after:right-0 after:h-px after:bg-kumo-line">
					<div className="h-10 w-10 shrink-0 rounded-full bg-kumo-fill" />
					<div className="flex-1 space-y-2 pt-0.5">
						<div className="flex items-center gap-2">
							<div className="h-3.5 w-28 rounded bg-kumo-fill" />
							<div className="ml-auto h-3 w-10 rounded bg-kumo-fill" />
						</div>
						<div className="h-3 w-3/4 rounded bg-kumo-fill" />
						<div className="h-2.5 w-2/3 rounded bg-kumo-fill" />
					</div>
				</div>
			))}
		</div>
	);
}

/**
 * Empty-folder state. The Compose button only renders when a handler is passed:
 * the mailbox list has one, while domain scope omits it until compose can pick a mailbox.
 */
export function FolderEmptyState({
	folder,
	onCompose,
}: {
	folder?: string;
	onCompose?: () => void;
}) {
	const config = (folder && FOLDER_EMPTY_STATES[folder]) || {
		icon: (
			<EnvelopeSimpleIcon size={48} weight="thin" className="text-kumo-subtle" />
		),
		title: "No emails",
		description: "This folder is empty.",
	};

	return (
		<div className="flex flex-col items-center justify-center py-24 px-6 text-center">
			<div className="mb-4">{config.icon}</div>
			<h3 className="text-base font-semibold text-kumo-default mb-1.5">
				{config.title}
			</h3>
			<p className="text-sm text-kumo-subtle max-w-xs mb-5">
				{config.description}
			</p>
			{"showCompose" in config && config.showCompose && onCompose && (
				<Button
					variant="primary"
					size="sm"
					icon={<PencilSimpleIcon size={16} />}
					onClick={onCompose}
				>
					Compose
				</Button>
			)}
		</div>
	);
}

export function ListErrorState({
	message,
	onRetry,
}: {
	message?: string;
	onRetry: () => void;
}) {
	return (
		<div role="alert" className="flex flex-col items-center justify-center py-24 px-6 text-center">
			<h3 className="text-base font-semibold text-kumo-default mb-1.5">Couldn't load emails</h3>
			<p className="text-sm text-kumo-subtle max-w-xs mb-4">
				{message || "Something went wrong while loading this folder."}
			</p>
			<Button variant="secondary" size="sm" onClick={onRetry}>Try again</Button>
		</div>
	);
}
