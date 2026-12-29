// Copyright (c) 2026 Cloudflare, Inc.
// Modifications Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { mailboxesInDomain } from "~/lib/mailbox-groups";
import api from "~/services/api";
import type { Mailbox } from "~/types";
import { queryKeys } from "./keys";

export function useMailboxes() {
	return useQuery<Mailbox[]>({
		queryKey: queryKeys.mailboxes.all,
		queryFn: () => api.listMailboxes() as Promise<Mailbox[]>,
	});
}

/** Whether the domain has at least one mailbox (always true outside domain scope). */
export function useHasDomainMailboxes(domain: string | undefined): boolean {
	const { data: mailboxes = [] } = useQuery<Mailbox[]>({
		queryKey: queryKeys.mailboxes.all,
		queryFn: () => api.listMailboxes() as Promise<Mailbox[]>,
		enabled: !!domain,
	});
	if (!domain) return true;
	return mailboxesInDomain(mailboxes, domain).length > 0;
}

/**
 * The domain's mailboxes with their settings filled in, in list order. The mailboxes list only
 * carries names; settings (aliases, signatures) live on each mailbox's detail endpoint, so this
 * merges those (shared cache with useMailbox) for the compose picker.
 */
export function useDomainMailboxes(domain: string | undefined, enabled = true): Mailbox[] {
	const active = Boolean(domain) && enabled;
	const { data: all = [] } = useQuery<Mailbox[]>({
		queryKey: queryKeys.mailboxes.all,
		queryFn: () => api.listMailboxes() as Promise<Mailbox[]>,
		enabled: active,
	});
	const summaries = useMemo(() => mailboxesInDomain(all, domain ?? ""), [all, domain]);
	const details = useQueries({
		queries: summaries.map((m) => ({
			queryKey: queryKeys.mailboxes.detail(m.id),
			queryFn: () => api.getMailbox(m.id) as Promise<Mailbox>,
			enabled: active,
		})),
	});
	if (!active) return summaries;
	return summaries.map((m, i) => {
		const detail = details[i]?.data;
		return detail ? { ...m, ...detail, settings: detail.settings ?? m.settings } : m;
	});
}

export function useMailbox(mailboxId: string | undefined) {
	return useQuery<Mailbox>({
		queryKey: mailboxId
			? queryKeys.mailboxes.detail(mailboxId)
			: ["mailboxes", "_disabled"],
		queryFn: () => api.getMailbox(mailboxId!) as Promise<Mailbox>,
		enabled: !!mailboxId,
	});
}

export function useCreateMailbox() {
	const qc = useQueryClient();
	return useMutation({
		meta: { handlesOwnError: true }, // the caller shows its own error
		mutationFn: ({ email, name }: { email: string; name: string }) =>
			api.createMailbox(email, name),
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.mailboxes.all });
		},
	});
}

export function useUpdateMailbox() {
	const qc = useQueryClient();
	return useMutation({
		meta: { handlesOwnError: true }, // the caller shows its own error
		mutationFn: ({
			mailboxId,
			settings,
		}: { mailboxId: string; settings: unknown }) =>
			api.updateMailbox(mailboxId, settings),
		onSuccess: (_data, { mailboxId }) => {
			qc.invalidateQueries({ queryKey: queryKeys.mailboxes.detail(mailboxId) });
			qc.invalidateQueries({ queryKey: queryKeys.mailboxes.all });
		},
	});
}

export function useDeleteMailbox() {
	const qc = useQueryClient();
	return useMutation({
		meta: { handlesOwnError: true }, // the caller shows its own error
		mutationFn: (mailboxId: string) => api.deleteMailbox(mailboxId),
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: queryKeys.mailboxes.all });
		},
	});
}
