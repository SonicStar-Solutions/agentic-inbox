// Copyright (c) 2026 Cloudflare, Inc.
// Modifications Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { domainKeysForScope } from "~/lib/live";
import { domainOf } from "~/lib/mailbox-groups";
import api from "~/services/api";
import { type BulkAction, type BulkRequestBody, buildBulkRequest, groupRowsByMailbox } from "~/lib/bulk";
import type { Email } from "~/types";
import { queryKeys } from "./keys";

// ---------- Types ----------

interface EmailListResponse {
	emails: Email[];
	totalCount: number;
}

// ---------- Queries ----------

export function useEmails(
	mailboxId: string | undefined,
	params: Record<string, string>,
	options?: { enabled?: boolean; refetchInterval?: number },
) {
	const queryParams = params.folder
		? { ...params, threaded: "true" }
		: params;

	return useQuery<EmailListResponse>({
		queryKey: mailboxId
			? queryKeys.emails.list(mailboxId, queryParams)
			: ["emails", "_disabled"],
		queryFn: async () => {
			const data = await api.listEmails(mailboxId!, queryParams) as
				| EmailListResponse
				| Email[];
			if (data && typeof data === "object" && "emails" in data) {
				return {
					emails: ((data as EmailListResponse).emails ?? []).map((e) => ({ ...e, mailboxId: mailboxId! })),
					totalCount: (data as EmailListResponse).totalCount ?? 0,
				};
			}
			const arr = (Array.isArray(data) ? data : []).map((e) => ({ ...e, mailboxId: mailboxId! }));
			return { emails: arr, totalCount: arr.length };
		},
		enabled: !!mailboxId && (options?.enabled ?? true),
		refetchInterval: options?.refetchInterval,
	});
}

export function useEmail(
	mailboxId: string | undefined,
	emailId: string | undefined,
) {
	return useQuery<Email>({
		queryKey: mailboxId && emailId
			? queryKeys.emails.detail(mailboxId, emailId)
			: ["emails", "_disabled_detail"],
		queryFn: () => api.getEmail(mailboxId!, emailId!) as Promise<Email>,
		enabled: !!mailboxId && !!emailId,
	});
}

export function useThreadReplies(
	mailboxId: string | undefined,
	threadId: string | undefined | null,
) {
	const qc = useQueryClient();

	return useQuery<Email[]>({
		queryKey: mailboxId && threadId
			? queryKeys.emails.thread(mailboxId, threadId)
			: ["emails", "_disabled_thread"],
		queryFn: async ({ signal }) => {
			// Single request returns all thread emails with full bodies +
			// attachments. Eliminates the previous N+1 pattern that fired
			// a separate getEmail call per thread message.
			const emails = await api.getThread(mailboxId!, threadId!, { signal }) as Email[];

			// Populate individual email detail caches so clicking a thread
			// message in the panel doesn't re-fetch.
			for (const email of emails) {
				qc.setQueryData(
					queryKeys.emails.detail(mailboxId!, email.id),
					email,
				);
			}

			return emails;
		},
		enabled: !!mailboxId && !!threadId,
	});
}

// ---------- Mutations ----------

/** Invalidate the mailbox caches and the domain-wide caches of the mailbox's domain. */
function invalidateEmailData(qc: QueryClient, mailboxId: string) {
	qc.invalidateQueries({ queryKey: ["emails", mailboxId] });
	qc.invalidateQueries({
		queryKey: queryKeys.folders.list(mailboxId),
	});
	const domain = domainOf(mailboxId);
	if (!domain) return;
	for (const queryKey of domainKeysForScope("emails", domain)) {
		qc.invalidateQueries({ queryKey });
	}
}

/** Invalidate both the email list and folder counts after any email mutation. */
function useInvalidateEmailData() {
	const qc = useQueryClient();
	return (mailboxId: string) => invalidateEmailData(qc, mailboxId);
}

export function useSendEmail() {
	const invalidate = useInvalidateEmailData();
	return useMutation({
		meta: { handlesOwnError: true }, // the caller shows its own error
		mutationFn: ({
			mailboxId,
			email,
		}: { mailboxId: string; email: unknown }) =>
			api.sendEmail(mailboxId, email),
		onSuccess: (_data, { mailboxId }) => invalidate(mailboxId),
	});
}

export function useUpdateEmail() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({
			mailboxId,
			id,
			data,
		}: { mailboxId: string; id: string; data: unknown }) =>
			api.updateEmail(mailboxId, id, data),
		onMutate: async ({ mailboxId, id, data }) => {
			// Only target list queries (3rd key element is an object = params),
			// NOT detail queries (string = emailId) or thread queries.
			const isListQuery = (query: { queryKey: readonly unknown[] }) =>
				query.queryKey[0] === "emails" &&
				query.queryKey[1] === mailboxId &&
				typeof query.queryKey[2] === "object" &&
				query.queryKey[2] !== null;

			// Cancel in-flight list queries so they don't overwrite our optimistic update
			await qc.cancelQueries({
				queryKey: ["emails", mailboxId],
				predicate: isListQuery,
			});

			// Snapshot current email list caches for rollback
			const listQueries = qc.getQueriesData<{ emails: Email[]; totalCount: number }>({
				queryKey: ["emails", mailboxId],
				predicate: isListQuery,
			});

			// Optimistically patch every cached email list that contains this email
			for (const [key, cached] of listQueries) {
				if (!cached?.emails) continue;
				qc.setQueryData(key, {
					...cached,
					emails: cached.emails.map((e) =>
						e.id === id ? { ...e, ...(data as Partial<Email>) } : e,
					),
				});
			}

			// Also patch the detail cache
			const detailKey = queryKeys.emails.detail(mailboxId, id);
			const prevDetail = qc.getQueryData<Email>(detailKey);
			if (prevDetail) {
				qc.setQueryData(detailKey, { ...prevDetail, ...(data as Partial<Email>) });
			}

			return { listQueries, prevDetail, detailKey };
		},
		onError: (_err, _vars, context) => {
			// Roll back optimistic updates on failure
			if (context?.listQueries) {
				for (const [key, cached] of context.listQueries) {
					qc.setQueryData(key, cached);
				}
			}
			if (context?.prevDetail) {
				qc.setQueryData(context.detailKey, context.prevDetail);
			}
		},
		onSettled: (_data, _err, { mailboxId }) => {
			// Always refetch to ensure server truth
			invalidateEmailData(qc, mailboxId);
		},
	});
}

export function useMarkThreadRead() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({
			mailboxId,
			threadId,
		}: { mailboxId: string; threadId: string }) =>
			api.markThreadRead(mailboxId, threadId),
		onSuccess: (_data, { mailboxId }) => {
			invalidateEmailData(qc, mailboxId);
		},
	});
}

export function useDeleteEmail() {
	const invalidate = useInvalidateEmailData();
	return useMutation({
		mutationFn: ({
			mailboxId,
			id,
		}: { mailboxId: string; id: string }) =>
			api.deleteEmail(mailboxId, id),
		onSuccess: (_data, { mailboxId }) => invalidate(mailboxId),
	});
}

export function useMoveEmail() {
	const invalidate = useInvalidateEmailData();
	return useMutation({
		mutationFn: ({
			mailboxId,
			id,
			folderId,
		}: { mailboxId: string; id: string; folderId: string }) =>
			api.moveEmail(mailboxId, id, folderId),
		onSuccess: (_data, { mailboxId }) => invalidate(mailboxId),
	});
}

export function useSaveDraft() {
	const invalidate = useInvalidateEmailData();
	return useMutation({
		meta: { handlesOwnError: true }, // the caller shows its own error
		mutationFn: ({
			mailboxId,
			draft,
		}: {
			mailboxId: string;
			draft: {
				to?: string;
				cc?: string;
				bcc?: string;
				subject?: string;
				body: string;
				in_reply_to?: string;
				thread_id?: string;
				draft_id?: string;
			};
		}) => api.saveDraft(mailboxId, draft),
		onSuccess: (_data, { mailboxId }) => invalidate(mailboxId),
	});
}

export function useReplyToEmail() {
	const invalidate = useInvalidateEmailData();
	return useMutation({
		meta: { handlesOwnError: true }, // the caller shows its own error
		mutationFn: ({
			mailboxId,
			emailId,
			email,
		}: { mailboxId: string; emailId: string; email: unknown }) =>
			api.replyToEmail(mailboxId, emailId, email),
		onSuccess: (_data, { mailboxId }) => invalidate(mailboxId),
	});
}

export function useForwardEmail() {
	const invalidate = useInvalidateEmailData();
	return useMutation({
		meta: { handlesOwnError: true }, // the caller shows its own error
		mutationFn: ({
			mailboxId,
			emailId,
			email,
		}: { mailboxId: string; emailId: string; email: unknown }) =>
			api.forwardEmail(mailboxId, emailId, email),
		onSuccess: (_data, { mailboxId }) => invalidate(mailboxId),
	});
}

/** Apply one action to many selected conversations at once (#88). */
export function useBulkAction() {
	const invalidate = useInvalidateEmailData();
	return useMutation({
		mutationFn: ({ mailboxId, request }: { mailboxId: string; request: BulkRequestBody }) =>
			api.bulkEmails(mailboxId, request),
		onSuccess: (_data, { mailboxId }) => invalidate(mailboxId),
	});
}

export interface DomainBulkVariables {
	action: BulkAction;
	/** Selected rows from the merged list; each carries its owning `mailboxId`. */
	rows: Email[];
	/** Folder the rows are listed in (used for threaded bulk requests). */
	folder: string;
	folderId?: string;
	labelId?: string;
}

export interface DomainBulkOutcome {
	/** Rows the action was attempted on. */
	total: number;
	/** Rows whose mailbox request succeeded. */
	updated: number;
	/** Rows whose mailbox request failed, so the caller can keep them selected. */
	failedRows: Email[];
	/** Error from the first failed mailbox request, if any. */
	firstError: unknown;
}

/**
 * Bulk action across a domain's merged list: one `bulkEmails` request per owning mailbox,
 * fanned out with `Promise.allSettled`, then `invalidateEmailData` runs for every mailbox
 * involved. That helper also invalidates the domain's `domainEmails` / `domainFolders` /
 * `domainSearch` keys via `domainKeysForScope`, so the merged list refreshes itself.
 * Per-mailbox failures come back in `failedRows` instead of rejecting, so the caller can
 * report partial/all failures itself. `handlesOwnError` keeps the global MutationErrorToasts
 * from stacking one toast per failed mailbox on top of that summary.
 */
export function useDomainBulkAction() {
	const qc = useQueryClient();
	return useMutation({
		meta: { handlesOwnError: true },
		mutationFn: async ({ action, rows, folder, folderId, labelId }: DomainBulkVariables): Promise<DomainBulkOutcome> => {
			const groups = [...groupRowsByMailbox(rows).entries()];
			const results = await Promise.allSettled(
				groups.map(([mailboxId, groupRows]) => {
					if (!mailboxId) return Promise.reject(new Error("Conversation is missing its mailbox"));
					return api.bulkEmails(mailboxId, buildBulkRequest(action, groupRows, folder, folderId, labelId));
				}),
			);
			const failedRows: Email[] = [];
			let updated = 0;
			let firstError: unknown;
			results.forEach((result, i) => {
				const [mailboxId, groupRows] = groups[i];
				if (result.status === "fulfilled") {
					updated += groupRows.length;
				} else {
					failedRows.push(...groupRows);
					if (firstError === undefined) firstError = result.reason;
				}
				if (mailboxId) invalidateEmailData(qc, mailboxId);
			});
			return { total: rows.length, updated, failedRows, firstError };
		},
	});
}
