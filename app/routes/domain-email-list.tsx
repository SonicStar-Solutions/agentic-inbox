// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { Button, Tooltip, useKumoToastManager } from "@cloudflare/kumo";
import { ArrowsClockwiseIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router";
import { Folders, getFolderDisplayName } from "shared/folders";
import BulkToolbar from "~/components/BulkToolbar";
import DayHeader from "~/components/airmail/DayHeader";
import { EmailListSkeleton, FolderEmptyState, ListErrorState } from "~/components/airmail/ListStates";
import EmailRow, { hasUnread } from "~/components/EmailRow";
import { SYSTEM_FOLDER_LINKS } from "~/components/FolderLink";
import MailboxSplitView from "~/components/MailboxSplitView";
import { useListShortcuts } from "~/hooks/useListShortcuts";
import { useUIStore } from "~/hooks/useUIStore";
import type { BulkAction } from "~/lib/bulk";
import { groupByDay } from "~/lib/day-groups";
import { dedupeRows, isRowSelected, rowKey } from "~/lib/rows";
import { useDomainEmails } from "~/queries/domainInbox";
import { useDeleteEmail, useDomainBulkAction, useMarkThreadRead, useUpdateEmail } from "~/queries/emails";
import { queryKeys } from "~/queries/keys";
import { useHasDomainMailboxes } from "~/queries/mailboxes";
import type { Email } from "~/types";

export default function DomainEmailListRoute() {
	const { domain, folder = Folders.INBOX } = useParams<{ domain: string; folder: string }>();
	const {
		selectedEmailId,
		selectedMailboxId,
		isComposing,
		selectEmail,
		closePanel,
		startCompose,
	} = useUIStore();
	const hasMailboxes = useHasDomainMailboxes(domain);

	const queryClient = useQueryClient();
	const updateEmail = useUpdateEmail();
	const markThreadRead = useMarkThreadRead();
	const deleteEmail = useDeleteEmail();
	const bulk = useDomainBulkAction();
	const toastManager = useKumoToastManager();

	// Selected rows keyed by mailbox + id (the same id could exist in another mailbox).
	const [selected, setSelected] = useState<Map<string, Email>>(new Map());
	const [hasScrolled, setHasScrolled] = useState(false);
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const sentinelRef = useRef<HTMLDivElement | null>(null);

	const {
		data,
		isFetching,
		isFetchingNextPage,
		isError: isListError,
		error: listError,
		isFetchNextPageError,
		hasNextPage,
		fetchNextPage,
		refetch: refetchList,
	} = useDomainEmails(domain, folder);

	// Dedupe across pages: a refetch while 2+ pages are loaded reuses the old page cursors,
	// so a boundary row can land on two pages if the folder shifted underneath it.
	const emails = useMemo(() => dedupeRows(data?.pages.flatMap((page) => page.emails) ?? []), [data]);
	const totalCount = data?.pages[0]?.totalCount ?? 0;
	// A load-more fetch is not a refresh; keep the header button idle for it.
	const isRefreshing = isFetching && !isFetchingNextPage;
	const dayGroups = useMemo(() => groupByDay(emails, (email) => email.date), [emails]);

	// Selection only makes sense for the rows currently loaded: prune rows that vanished
	// (moved, deleted, refetched) without disturbing rows the user still has loaded.
	useEffect(() => {
		setSelected((prev) => {
			if (prev.size === 0) return prev;
			const visible = new Set(emails.map(rowKey));
			const next = new Map([...prev].filter(([key]) => visible.has(key)));
			return next.size === prev.size ? prev : next;
		});
	}, [emails]);

	// On domain or folder change, drop the selection, re-arm the scroll gate and close the pane.
	const listKey = `${domain ?? ""}/${folder}`;
	const prevListRef = useRef<string | undefined>(undefined);
	useEffect(() => {
		const listChanged = prevListRef.current !== listKey;
		prevListRef.current = listKey;
		if (listChanged) {
			closePanel();
			setSelected(new Map());
			setHasScrolled(false);
		}
	}, [listKey, closePanel]);

	const toggleSelected = (email: Email) =>
		setSelected((prev) => {
			const key = rowKey(email);
			const next = new Map(prev);
			if (next.has(key)) next.delete(key);
			else next.set(key, email);
			return next;
		});
	const allSelected = emails.length > 0 && selected.size === emails.length;
	const toggleAll = () =>
		setSelected(allSelected ? new Map() : new Map(emails.map((email) => [rowKey(email), email])));

	const inTrash = folder === Folders.TRASH;
	// Static system folders minus the current one and the folders mail cannot be moved into.
	// Never derive these from /domains/:domain/folders: that response omits folders with no unread rows.
	const moveTargets = SYSTEM_FOLDER_LINKS
		.filter((f) => f.id !== folder && f.id !== Folders.DRAFT && f.id !== Folders.SENT)
		.map((f) => ({ id: f.id, name: f.label }));

	const runBulk = (action: BulkAction, folderId?: string, rowsOverride?: Email[]) => {
		const rows = rowsOverride ?? [...selected.values()];
		if (!domain || rows.length === 0 || bulk.isPending) return;
		let effective: BulkAction = action;
		let destination = folderId;
		if (action === "delete") {
			if (inTrash) {
				if (!window.confirm(`Permanently delete ${rows.length} conversation${rows.length === 1 ? "" : "s"}? This cannot be undone.`)) return;
			} else {
				effective = "move";
				destination = Folders.TRASH;
			}
		}
		bulk.mutate(
			{ action: effective, rows, folder: folder || Folders.INBOX, folderId: destination },
			{
				onSuccess: (outcome) => {
					const failedKeys = new Set(outcome.failedRows.map(rowKey));
					const count = rows.length;
					const openRowSucceeded = rows.some(
						(row) => isRowSelected(row, selectedEmailId, selectedMailboxId)
							&& !failedKeys.has(rowKey(row)),
					);
					if (openRowSucceeded && (effective === "move" || effective === "delete")) closePanel();
					if (outcome.failedRows.length === 0) {
						setSelected(new Map());
						toastManager.add({ title: `${count} conversation${count === 1 ? "" : "s"} updated` });
					} else if (outcome.updated > 0) {
						// Keep only the failed rows ticked so they can be retried.
						setSelected(new Map(outcome.failedRows.map((row) => [rowKey(row), row])));
						toastManager.add({ title: `Updated ${outcome.updated} of ${count} conversations`, variant: "warning" });
					} else {
						const message = outcome.firstError instanceof Error && outcome.firstError.message
							? outcome.firstError.message
							: "Something went wrong. Please try again.";
						toastManager.add({ title: message, variant: "error" });
					}
				},
			},
		);
	};

	const handleRefresh = () => {
		if (!domain) return;
		queryClient.invalidateQueries({ queryKey: queryKeys.domainEmails.all(domain) });
		queryClient.invalidateQueries({ queryKey: queryKeys.domainFolders.list(domain) });
	};

	const handleRowClick = (email: Email) => {
		selectEmail(email.id, email.mailboxId);
		const owner = email.mailboxId;
		if (owner && hasUnread(email)) {
			if (email.thread_id && email.thread_count && email.thread_count > 1) {
				markThreadRead.mutate({ mailboxId: owner, threadId: email.thread_id });
			} else {
				updateEmail.mutate({ mailboxId: owner, id: email.id, data: { read: true } });
			}
		}
	};

	const currentRow = emails.find((email) => isRowSelected(email, selectedEmailId, selectedMailboxId)) ?? null;

	// List shortcuts (#89) with per-row mailbox targets: j/k walk the merged list by
	// mailbox + id, x selects, e archives, # deletes, s stars, u marks unread.
	useListShortcuts<Email>({
		items: emails,
		keyOf: rowKey,
		currentKey: currentRow ? rowKey(currentRow) : null,
		selected: [...selected.values()],
		isComposing,
		canArchive: folder !== Folders.ARCHIVE,
		rowElementId: rowKey,
		onOpen: handleRowClick,
		onToggleSelected: toggleSelected,
		onArchive: (rows) => runBulk("move", Folders.ARCHIVE, rows),
		onDelete: (rows) => runBulk("delete", undefined, rows),
		onStar: (email) => {
			if (email.mailboxId) updateEmail.mutate({ mailboxId: email.mailboxId, id: email.id, data: { starred: !email.starred } });
		},
		onMarkUnread: (email) => {
			if (email.mailboxId) updateEmail.mutate({ mailboxId: email.mailboxId, id: email.id, data: { read: false } });
		},
	});

	// Auto-load the next page only after the user has actually scrolled the list: on a
	// short list or tall viewport the sentinel is already visible on first render, and
	// eagerly loading page 2 would silently end the single-page 30s poll (D2). The
	// "Load more" button stays available regardless.
	useEffect(() => {
		if (!hasScrolled || !hasNextPage || isFetchingNextPage || isListError || isFetchNextPageError) return;
		const sentinel = sentinelRef.current;
		const root = scrollRef.current;
		if (!sentinel || !root) return;
		let requested = false;
		const observer = new IntersectionObserver(
			(entries) => {
				if (requested || !entries.some((entry) => entry.isIntersecting)) return;
				requested = true;
				fetchNextPage();
			},
			{ root, rootMargin: "200px 0px" },
		);
		observer.observe(sentinel);
		return () => observer.disconnect();
	}, [hasScrolled, hasNextPage, isFetchingNextPage, isListError, isFetchNextPageError, fetchNextPage]);

	return (
		<MailboxSplitView
			selectedEmailId={selectedEmailId}
			isComposing={isComposing}
		>
			{/* Folder header, or the bulk toolbar while rows are selected */}
			{selected.size > 0 ? (
				<BulkToolbar
					count={selected.size}
					allSelected={allSelected}
					onToggleAll={toggleAll}
					onClear={() => setSelected(new Map())}
					onAction={runBulk}
					moveTargets={moveTargets}
					canArchive={folder !== Folders.ARCHIVE}
					inTrash={inTrash}
					busy={bulk.isPending}
				/>
			) : (
				<div className="flex items-center justify-between px-4 py-3 border-b border-kumo-line shrink-0">
					<h1 className="text-[22px] font-semibold leading-7 text-kumo-brand">
						{getFolderDisplayName(folder)}
					</h1>
					<div className="flex items-center gap-1">
						{totalCount > 0 && (
							<span className="text-sm text-kumo-subtle mr-2 hidden sm:inline">
								{totalCount} conversation{totalCount !== 1 ? "s" : ""}
							</span>
						)}
						<Tooltip
							content={isRefreshing ? "Refreshing..." : "Refresh"}
							side="bottom"
							asChild
						>
							<Button
								variant="ghost"
								shape="square"
								size="sm"
								icon={
									<ArrowsClockwiseIcon
										size={18}
										className={isRefreshing ? "animate-spin" : ""}
									/>
								}
								onClick={handleRefresh}
								disabled={isRefreshing}
								aria-label="Refresh"
							/>
						</Tooltip>
					</div>
				</div>
			)}

			{/* Email rows */}
			<div
				key={listKey}
				ref={scrollRef}
				className="flex-1 overflow-y-auto"
				onScroll={(event) => {
					// Ignore scroll events caused by content clamping to the top (e.g. while the next
					// folder loads); only a real downward scroll arms the auto-load gate.
					if (!hasScrolled && event.currentTarget.scrollTop > 0) setHasScrolled(true);
				}}
			>
				{isFetching && emails.length === 0 ? (
					<EmailListSkeleton />
				) : isListError && emails.length === 0 ? (
					<ListErrorState
						message={listError instanceof Error && listError.message ? listError.message : undefined}
						onRetry={() => refetchList()}
					/>
				) : emails.length > 0 ? (
					<div>
						{dayGroups.map((group) => (
							<section key={group.key} aria-label={group.label}>
								<DayHeader date={group.date} label={group.label} unread={group.items.filter(hasUnread).length} />
								{group.items.map((email) => (
									<EmailRow
										key={rowKey(email)}
										email={email}
										mailboxEmail={email.mailboxId}
										mailboxTag={email.mailboxId?.split("@")[0]}
										underDayHeader
										open={isRowSelected(email, selectedEmailId, selectedMailboxId)}
										checked={selected.has(rowKey(email))}
										selectionMode={selected.size > 0}
										onOpen={() => handleRowClick(email)}
										onToggleChecked={() => toggleSelected(email)}
										onToggleStar={() => {
											if (email.mailboxId) updateEmail.mutate({ mailboxId: email.mailboxId, id: email.id, data: { starred: !email.starred } });
										}}
										onToggleRead={() => {
											if (email.mailboxId) updateEmail.mutate({ mailboxId: email.mailboxId, id: email.id, data: { read: !email.read } });
										}}
										onDelete={() => {
											if (!email.mailboxId) return;
											if (!window.confirm("Are you sure you want to delete this email?")) return;
											deleteEmail.mutate({ mailboxId: email.mailboxId, id: email.id });
											if (isRowSelected(email, selectedEmailId, selectedMailboxId)) closePanel();
										}}
									/>
								))}
							</section>
						))}
						<div className="flex flex-col items-center gap-2 py-4">
							{isFetchNextPageError ? (
								<div role="alert" className="flex flex-col items-center gap-2 px-6 text-center">
									<p className="text-sm text-kumo-destructive">
										{listError instanceof Error && listError.message
											? listError.message
											: "Couldn't load more conversations."}
									</p>
									<Button
										variant="secondary"
										size="sm"
										onClick={() => fetchNextPage()}
										loading={isFetchingNextPage}
									>
										Try again
									</Button>
								</div>
							) : hasNextPage ? (
								<Button variant="secondary" size="sm" onClick={() => fetchNextPage()} loading={isFetchingNextPage}>
									Load more
								</Button>
							) : (
								<p className="text-xs text-kumo-subtle">End of list</p>
							)}
							<div ref={sentinelRef} aria-hidden="true" className="h-px w-full" />
						</div>
					</div>
				) : (
					<FolderEmptyState
						folder={folder}
						onCompose={hasMailboxes ? () => startCompose() : undefined}
					/>
				)}
			</div>
		</MailboxSplitView>
	);
}
