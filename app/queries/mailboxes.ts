// Copyright (c) 2026 Cloudflare, Inc.
// Modifications Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import { domainCanCompose } from "~/lib/compose-target";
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

/**
 * Whether compose is available for the domain (always true outside domain scope). Stays true
 * while the mailbox list is loading or failed, so the shortcut and button never transiently
 * disable; only a loaded domain with no mailboxes turns it off.
 */
export function useHasDomainMailboxes(domain: string | undefined): boolean {
	const { data: mailboxes } = useQuery<Mailbox[]>({
		queryKey: queryKeys.mailboxes.all,
		queryFn: () => api.listMailboxes() as Promise<Mailbox[]>,
		enabled: !!domain,
	});
	if (!domain) return true;
	return domainCanCompose(mailboxes, domain);
}

export interface DomainMailboxes {
	mailboxes: Mailbox[];
	/** True until the domain mailbox list has loaded or failed. */
	listLoading: boolean;
	/** True when the mailbox list request failed. */
	listFailed: boolean;
}

/**
 * The domain's mailboxes plus the state of the list request. The list only carries names;
 * settings (aliases, signatures) live on each mailbox's detail endpoint, so each entry is merged
 * with its detail (shared cache with useMailbox) for the compose picker.
 */
export function useDomainMailboxesState(domain: string | undefined, enabled = true): DomainMailboxes {
	const active = Boolean(domain) && enabled;
	const { data: all, isPending, isError } = useQuery<Mailbox[]>({
		queryKey: queryKeys.mailboxes.all,
		queryFn: () => api.listMailboxes() as Promise<Mailbox[]>,
		enabled: active,
	});
	const summaries = useMemo(() => mailboxesInDomain(all ?? [], domain ?? ""), [all, domain]);
	const details = useQueries({
		queries: summaries.map((m) => ({
			queryKey: queryKeys.mailboxes.detail(m.id),
			queryFn: () => api.getMailbox(m.id) as Promise<Mailbox>,
			enabled: active,
		})),
	});
	const detailDatas = details.map((d) => d.data);
	// Keep the merged array identity while its inputs are unchanged (details are a fresh array
	// each render), so memo/effect deps in consumers only change when the data does.
	const mergedRef = useRef<{
		active: boolean;
		summaries: Mailbox[];
		detailDatas: (Mailbox | undefined)[];
		mailboxes: Mailbox[];
	} | null>(null);
	const previous = mergedRef.current;
	let mailboxes: Mailbox[];
	if (
		previous &&
		previous.active === active &&
		previous.summaries === summaries &&
		previous.detailDatas.length === detailDatas.length &&
		previous.detailDatas.every((data, i) => data === detailDatas[i])
	) {
		mailboxes = previous.mailboxes;
	} else {
		mailboxes = !active
			? summaries
			: summaries.map((m, i) => {
					const detail = detailDatas[i];
					return detail ? { ...m, ...detail, settings: detail.settings ?? m.settings } : m;
				});
		mergedRef.current = { active, summaries, detailDatas, mailboxes };
	}
	return {
		mailboxes,
		listLoading: active && isPending,
		listFailed: active && isError,
	};
}

/**
 * The domain's mailboxes with their settings filled in, in list order. The mailboxes list only
 * carries names; settings (aliases, signatures) live on each mailbox's detail endpoint, so this
 * merges those (shared cache with useMailbox) for the compose picker.
 */
export function useDomainMailboxes(domain: string | undefined, enabled = true): Mailbox[] {
	return useDomainMailboxesState(domain, enabled).mailboxes;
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
