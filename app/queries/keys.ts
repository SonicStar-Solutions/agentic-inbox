// Copyright (c) 2026 Cloudflare, Inc.
// Modifications Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

/** Centralised query key factories for cache invalidation. */
export const queryKeys = {
	mailboxes: {
		all: ["mailboxes"] as const,
		detail: (id: string) => ["mailboxes", id] as const,
	},
	emails: {
		list: (mailboxId: string, params: Record<string, string>) =>
			["emails", mailboxId, params] as const,
		detail: (mailboxId: string, emailId: string) =>
			["emails", mailboxId, emailId] as const,
		thread: (mailboxId: string, threadId: string) =>
			["emails", mailboxId, "thread", threadId] as const,
	},
	folders: {
		list: (mailboxId: string) => ["folders", mailboxId] as const,
	},
	search: {
		results: (mailboxId: string, query: string, page: number) =>
			["search", mailboxId, query, page] as const,
	},
	domainEmails: {
		all: (domain: string) => ["domainEmails", domain.toLowerCase()] as const,
		list: (domain: string, params: Record<string, string>) =>
			["domainEmails", domain.toLowerCase(), params] as const,
	},
	domainFolders: {
		list: (domain: string) => ["domainFolders", domain.toLowerCase()] as const,
	},
	domainSearch: {
		all: (domain: string) => ["domainSearch", domain.toLowerCase()] as const,
		list: (domain: string, query: string) =>
			["domainSearch", domain.toLowerCase(), query] as const,
	},
	imapImport: {
		status: (mailboxId: string) => ["imapImport", mailboxId] as const,
	},
	config: ["config"] as const,
};
