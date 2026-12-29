// Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { mailboxDisplayName, mailboxesInDomain } from "./mailbox-groups";

const COMPOSE_FROM_KEY_PREFIX = "agentic-inbox:compose-from:";

/** The bits of a mailbox the All Inboxes compose picker needs. */
export interface ComposeMailbox {
	email: string;
	name?: string;
	fromName?: string;
	settings?: {
		fromName?: string;
		aliases?: string[];
	};
}

export interface ComposeFromGroup {
	/** Owning mailbox address for every option in the group. */
	mailbox: string;
	label: string;
	options: string[];
}

function storageKey(domain: string): string {
	return `${COMPOSE_FROM_KEY_PREFIX}${domain.trim().toLowerCase()}`;
}

function storage(): Storage | null {
	try {
		return typeof window === "undefined" ? null : window.localStorage;
	} catch {
		return null;
	}
}

/** The last mailbox a message was sent from on [domain], if one is remembered. */
export function lastUsedMailbox(domain: string): string | null {
	if (!domain.trim()) return null;
	try {
		return storage()?.getItem(storageKey(domain)) || null;
	} catch {
		return null;
	}
}

/** Remember the owning mailbox used to send from [domain]. Never stores an alias. */
export function rememberMailbox(domain: string, mailboxId: string): void {
	if (!domain.trim() || !mailboxId.trim()) return;
	try {
		storage()?.setItem(storageKey(domain), mailboxId);
	} catch {
		// Private mode / quota: remembering is best-effort.
	}
}

/**
 * Default mailbox for a new compose on [domain]: the remembered mailbox if it is still in the
 * domain, otherwise the first mailbox in list order. Returns its primary address.
 */
export function defaultComposeMailbox(
	mailboxes: readonly ComposeMailbox[],
	domain: string,
): string | undefined {
	const inDomain = mailboxesInDomain([...mailboxes], domain);
	if (inDomain.length === 0) return undefined;
	const last = lastUsedMailbox(domain);
	if (last) {
		const match = inDomain.find((m) => m.email.toLowerCase() === last.toLowerCase());
		if (match) return match.email;
	}
	return inDomain[0].email;
}

/**
 * Resolve a selected From address to its owning mailbox: exact mailbox match first, then the
 * mailbox whose `settings.aliases` contains it (case-insensitive).
 */
export function mailboxForFrom<T extends ComposeMailbox>(
	mailboxes: readonly T[],
	fromAddress: string,
): T | undefined {
	const wanted = fromAddress.trim().toLowerCase();
	if (!wanted) return undefined;
	const exact = mailboxes.find((m) => m.email.toLowerCase() === wanted);
	if (exact) return exact;
	return mailboxes.find((m) =>
		(m.settings?.aliases ?? []).some((alias) => alias.toLowerCase() === wanted),
	);
}

/**
 * The domain mailbox explicitly named by a restored/queued compose (undo or failed-send restore),
 * matched case-insensitively; undefined when none is named or it is no longer in the domain.
 */
export function explicitDomainMailbox<T extends { email: string }>(
	mailboxes: readonly T[],
	mailboxId: string | undefined,
): T | undefined {
	const wanted = mailboxId?.trim().toLowerCase();
	if (!wanted) return undefined;
	return [...mailboxes].find((m) => m.email.toLowerCase() === wanted);
}

/** One optgroup per mailbox: the mailbox address plus its aliases. */
export function composeFromGroups(mailboxes: readonly ComposeMailbox[]): ComposeFromGroup[] {
	return mailboxes.map((m) => {
		const options = [m.email];
		for (const alias of m.settings?.aliases ?? []) {
			if (!options.some((o) => o.toLowerCase() === alias.toLowerCase())) options.push(alias);
		}
		return {
			mailbox: m.email,
			label: `${mailboxDisplayName(m)} (${m.email})`,
			options,
		};
	});
}

/**
 * Whether the domain's All Inboxes From picker should be active for this compose session.
 * Only a brand-new message in domain scope, before its first saved draft. A synthetic restore
 * draft (`id: ""` from undo/failed send) is not a saved draft and keeps the picker.
 */
export function isDomainComposePicker(
	options: { mode: string; draftEmail?: { id?: string } | null },
	domain: string | undefined,
	savedDraftId: string | undefined,
): boolean {
	if (!domain) return false;
	if (options.mode !== "new") return false;
	if (options.draftEmail?.id) return false;
	if (savedDraftId) return false;
	return true;
}

/**
 * Whether compose may be offered for [domain]. `mailboxes` is undefined while the mailbox list is
 * loading or after it failed; that is unknown, not empty, so compose stays enabled and any load
 * failure is reported by the composer itself. Only a loaded domain with no mailboxes disables it.
 */
export function domainCanCompose(
	mailboxes: readonly { email: string }[] | undefined,
	domain: string,
): boolean {
	if (!mailboxes) return true;
	return mailboxesInDomain([...mailboxes], domain).length > 0;
}

/**
 * Whether a domain new compose must wait before filling its fields: only while the domain's
 * mailbox list is still loading and no target mailbox is known yet. Once the list has settled
 * (loaded or failed) the composer initializes; a missing mailbox is shown as an error.
 */
export function shouldHoldDomainComposeInit(options: {
	isDomainNewCompose: boolean;
	hasTargetMailbox: boolean;
	listLoading: boolean;
}): boolean {
	return options.isDomainNewCompose && !options.hasTargetMailbox && options.listLoading;
}

/**
 * Error for a domain new compose that still has no target mailbox once the mailbox list has
 * settled: the list request failed, or the domain has no mailboxes to send from.
 */
export function domainComposeError(options: {
	isDomainNewCompose: boolean;
	hasTargetMailbox: boolean;
	listLoading: boolean;
	listFailed: boolean;
}): string | null {
	if (!options.isDomainNewCompose || options.hasTargetMailbox || options.listLoading) return null;
	return options.listFailed
		? "Could not load the mailboxes for this domain. Close the composer and try again."
		: "This domain has no mailboxes to send from.";
}

/**
 * Body to use when the effective mailbox's settings arrive after the composer initialized. If
 * the body is still the untouched initial body and the mailbox has a signature block, returns
 * that body with the signature; otherwise null (the user edited the body, or there is no
 * signature to insert). Not tied to the mailbox that was effective at init, so switching From
 * before any detail loads still inserts the newly chosen mailbox's signature.
 */
export function pendingSignatureBody(
	body: string,
	initialBody: string,
	bodyWithSignature: string,
): string | null {
	if (!bodyWithSignature || body !== initialBody) return null;
	return bodyWithSignature;
}
