// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { Button, Loader, Tooltip } from "@cloudflare/kumo";
import { ArrowLeftIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { hasUnread } from "~/components/EmailRow";
import MailboxSplitView from "~/components/MailboxSplitView";
import SearchResultRow from "~/components/SearchResultRow";
import { useUIStore } from "~/hooks/useUIStore";
import { dedupeRows, isRowSelected, rowKey } from "~/lib/rows";
import { useDomainSearch } from "~/queries/domainInbox";
import { useMarkThreadRead, useUpdateEmail } from "~/queries/emails";
import type { Email } from "~/types";

export default function DomainSearchRoute() {
	const { domain } = useParams<{ domain: string }>();
	const [searchParams] = useSearchParams();
	const navigate = useNavigate();
	const { selectedEmailId, selectedMailboxId, isComposing, selectEmail, closePanel } = useUIStore();
	const updateEmail = useUpdateEmail();
	const markThreadRead = useMarkThreadRead();
	const urlQuery = searchParams.get("q") || "";

	const [hasScrolled, setHasScrolled] = useState(false);
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const sentinelRef = useRef<HTMLDivElement | null>(null);

	const {
		data: searchData,
		isLoading,
		isFetchingNextPage,
		isError: isSearchError,
		error: searchError,
		isFetchNextPageError,
		hasNextPage,
		fetchNextPage,
		refetch,
	} = useDomainSearch(domain, urlQuery);

	const results = useMemo(
		() => dedupeRows(searchData?.pages.flatMap((page) => page.emails) ?? []),
		[searchData],
	);
	const totalCount = searchData?.pages[0]?.totalCount ?? 0;
	const isPanelOpen = selectedEmailId !== null || isComposing;

	// On domain or query change, close the pane, reset the scroll container to the top,
	// and re-arm the scroll gate. The rendered gate also checks `searchChanged`, so the
	// sentinel cannot auto-load for the stale query before this effect commits.
	const searchKey = useMemo(() => `${domain ?? ""}::${urlQuery}`, [domain, urlQuery]);
	const prevSearchKeyRef = useRef(searchKey);
	const searchChanged = prevSearchKeyRef.current !== searchKey;
	useEffect(() => {
		if (!searchChanged) return;
		prevSearchKeyRef.current = searchKey;
		if (scrollRef.current) scrollRef.current.scrollTop = 0;
		setHasScrolled(false);
		closePanel();
	}, [closePanel, searchChanged, searchKey]);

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

	// Auto-load the next page only after the user has scrolled these results: on a short
	// result list the sentinel is already visible on first render, and eagerly loading
	// page 2 would spend a second request before anyone asked. The "Load more" button
	// stays available regardless.
	useEffect(() => {
		if (searchChanged || !hasScrolled || !hasNextPage || isFetchingNextPage || isSearchError || isFetchNextPageError) return;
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
	}, [searchChanged, hasScrolled, hasNextPage, isFetchingNextPage, isSearchError, isFetchNextPageError, fetchNextPage]);

	const showHeaderCount = !isLoading && !(isSearchError && results.length === 0);

	return (
		<MailboxSplitView
			selectedEmailId={selectedEmailId}
			isComposing={isComposing}
		>
			<>
				<div className="flex items-center gap-2 px-4 py-3.5 border-b border-kumo-line shrink-0 md:px-5">
					<Tooltip content="Back to inbox" side="bottom" asChild>
						<Button
							variant="ghost"
							shape="square"
							size="sm"
							icon={<ArrowLeftIcon size={18} />}
							onClick={() => navigate(`/domain/${domain}/emails/inbox`)}
							aria-label="Back to inbox"
						/>
					</Tooltip>
					<div className="min-w-0 flex-1">
						<h1 className="text-lg font-semibold text-kumo-default truncate">Search Results</h1>
						{showHeaderCount && (
							<span className="text-sm text-kumo-subtle">
								{totalCount} result{totalCount !== 1 ? "s" : ""}
								{urlQuery ? ` for "${urlQuery}"` : ""}
							</span>
						)}
					</div>
				</div>
				<div
					key={searchKey}
					ref={scrollRef}
					className="flex-1 overflow-y-auto"
					onScroll={(event) => {
						// Ignore scroll events caused by content clamping back to the top (e.g. while
						// the next query loads); only a real downward scroll arms the auto-load gate.
						if (!hasScrolled && event.currentTarget.scrollTop > 0) setHasScrolled(true);
					}}
				>
					{isLoading ? (
						<div className="flex justify-center py-16">
							<Loader size="lg" />
						</div>
					) : isSearchError && results.length === 0 ? (
						<div role="alert" className="flex flex-col items-center justify-center py-24 px-6 text-center">
							<h3 className="text-base font-semibold text-kumo-default mb-1.5">Search failed</h3>
							<p className="text-sm text-kumo-subtle max-w-xs mb-4">
								{searchError instanceof Error && searchError.message
									? searchError.message
									: "Something went wrong while searching."}
							</p>
							<Button variant="secondary" size="sm" onClick={() => refetch()}>
								Try again
							</Button>
						</div>
					) : results.length === 0 ? (
						<div className="flex flex-col items-center justify-center py-24 px-6 text-center">
							<div className="mb-4">
								<MagnifyingGlassIcon size={48} weight="thin" className="text-kumo-subtle" />
							</div>
							<h3 className="text-base font-semibold text-kumo-default mb-1.5">No results found</h3>
							<p className="text-sm text-kumo-subtle max-w-xs">
								{urlQuery
									? `Nothing matched "${urlQuery}". Try different keywords or check your spelling.`
									: "Enter a search term to find emails by subject, sender, or content."}
							</p>
							{urlQuery && (
								<p className="text-xs text-kumo-subtle mt-3 max-w-sm">
									Tip: Use operators like <code className="bg-kumo-tint px-1 rounded">from:name</code>,{" "}
									<code className="bg-kumo-tint px-1 rounded">is:unread</code>,{" "}
									<code className="bg-kumo-tint px-1 rounded">has:attachment</code>,{" "}
									<code className="bg-kumo-tint px-1 rounded">before:2025-01-01</code>
								</p>
							)}
						</div>
					) : (
						<>
							<div>
								{results.map((email) => (
									<SearchResultRow
										key={rowKey(email)}
										email={email}
										query={urlQuery}
										isSelected={isRowSelected(email, selectedEmailId, selectedMailboxId)}
										isPanelOpen={isPanelOpen}
										mailboxTag={email.mailboxId?.split("@")[0]}
										onClick={handleRowClick}
									/>
								))}
							</div>
							<div className="flex flex-col items-center gap-2 py-4">
								{isFetchNextPageError ? (
									<div role="alert" className="flex flex-col items-center gap-2 px-6 text-center">
										<p className="text-sm text-kumo-destructive">
											{searchError instanceof Error && searchError.message
												? searchError.message
												: "Couldn't load more results."}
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
									<Button
										variant="secondary"
										size="sm"
										onClick={() => fetchNextPage()}
										loading={isFetchingNextPage}
									>
										Load more
									</Button>
								) : (
									<p className="text-xs text-kumo-subtle">End of list</p>
								)}
								<div ref={sentinelRef} aria-hidden="true" className="h-px w-full" />
							</div>
						</>
					)}
				</div>
			</>
		</MailboxSplitView>
	);
}
