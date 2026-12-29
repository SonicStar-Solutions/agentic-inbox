// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { parseSearchQuery } from "~/lib/search-parser";
import api from "~/services/api";
import type { Folder } from "~/types";
import { queryKeys } from "./keys";
import { SEARCH_PAGE_SIZE } from "./search";

/** Page size for the merged domain email list (matches the Worker default). */
const DOMAIN_PAGE_SIZE = 25;
/** Poll only while a single page is loaded; beyond that, sockets/manual refresh keep the list fresh. */
const FIRST_PAGE_REFETCH_MS = 30_000;

interface DomainQueryOptions {
	enabled?: boolean;
}

export function useDomainEmails(
	domain: string | undefined,
	folder: string,
	options?: DomainQueryOptions,
) {
	return useInfiniteQuery({
		queryKey: domain
			? queryKeys.domainEmails.list(domain, { folder })
			: (["domainEmails", "_disabled"] as const),
		queryFn: ({ pageParam, signal }) => {
			const params: Record<string, string> = {
				folder,
				threaded: "true",
				limit: String(DOMAIN_PAGE_SIZE),
			};
			if (pageParam) params.cursor = pageParam;
			return api.listDomainEmails(domain!, params, { signal });
		},
		initialPageParam: undefined as string | undefined,
		getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
		enabled: !!domain && (options?.enabled ?? true),
		refetchInterval: (query) =>
			(query.state.data?.pages.length ?? 0) > 1 ? false : FIRST_PAGE_REFETCH_MS,
	});
}

export function useDomainFolders(
	domain: string | undefined,
	options?: DomainQueryOptions,
) {
	return useQuery<Folder[]>({
		queryKey: domain
			? queryKeys.domainFolders.list(domain)
			: (["domainFolders", "_disabled"] as const),
		queryFn: () => api.listDomainFolders(domain!),
		enabled: !!domain && (options?.enabled ?? true),
	});
}

export function useDomainSearch(domain: string | undefined, query: string) {
	return useInfiniteQuery({
		queryKey: domain && query
			? queryKeys.domainSearch.list(domain, query)
			: (["domainSearch", "_disabled"] as const),
		queryFn: ({ pageParam, signal }) => {
			const parsed = parseSearchQuery(query);
			const params: Record<string, string> = {
				limit: String(SEARCH_PAGE_SIZE),
				group: "thread", // one row per conversation (#89)
			};
			if (parsed.query) params.query = parsed.query;
			if (parsed.from) params.from = parsed.from;
			if (parsed.to) params.to = parsed.to;
			if (parsed.subject) params.subject = parsed.subject;
			if (parsed.folder) params.folder = parsed.folder;
			if (parsed.date_start) params.date_start = parsed.date_start;
			if (parsed.date_end) params.date_end = parsed.date_end;
			if (parsed.is_read !== undefined)
				params.is_read = String(parsed.is_read);
			if (parsed.is_starred !== undefined)
				params.is_starred = String(parsed.is_starred);
			if (parsed.has_attachment) params.has_attachment = "true";
			if (pageParam) params.cursor = pageParam;
			return api.searchDomainEmails(domain!, params, { signal });
		},
		initialPageParam: undefined as string | undefined,
		getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
		enabled: !!domain && !!query,
	});
}
