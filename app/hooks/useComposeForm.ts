// Copyright (c) 2026 Cloudflare, Inc.
// Modifications Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { useKumoToastManager } from "@cloudflare/kumo";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router";
import {
	buildQuotedReplyBlock,
	escapeHtml,
	formatComposeDate,
	getSignatureBlock,
	hasSignatureBlock,
	htmlToPlainText,
	replaceSignatureBlock,
	splitEmailList,
	stripHtml,
	toEmailListValue,
} from "~/lib/utils";
import { pendingSends } from "~/lib/pending-send";
import {
	composeFromGroups,
	defaultComposeMailbox,
	domainComposeError,
	explicitDomainMailbox as findExplicitDomainMailbox,
	isDomainComposePicker,
	mailboxForFrom,
	pendingSignatureBody,
	rememberMailbox,
} from "~/lib/compose-target";
import { useScheduleEmail } from "~/queries/scheduled";
import { useDeleteEmail, useForwardEmail, useReplyToEmail, useSaveDraft, useSendEmail } from "~/queries/emails";
import { useDomainMailboxesState, useMailbox } from "~/queries/mailboxes";
import { useUIStore } from "~/hooks/useUIStore";

function appendUniqueAddress(
	addresses: string[],
	seen: Set<string>,
	address: string,
	exclude?: string,
) {
	const trimmed = address.trim();
	if (!trimmed) return;

	const normalized = trimmed.toLowerCase();
	if (normalized === exclude || seen.has(normalized)) return;

	seen.add(normalized);
	addresses.push(trimmed);
}

interface ComposeFormFields {
	to: string;
	cc: string;
	bcc: string;
	showCcBcc: boolean;
	subject: string;
	body: string;
}

const EMPTY_FIELDS: ComposeFormFields = {
	to: "",
	cc: "",
	bcc: "",
	showCcBcc: false,
	subject: "",
	body: "",
};

function getPrefixedSubject(subject: string, prefix: "Re" | "Fwd") {
	const expectedPrefix = `${prefix}: `;
	return subject.startsWith(expectedPrefix)
		? subject
		: `${expectedPrefix}${subject}`;
}

function buildForwardBody(
	original: NonNullable<ReturnType<typeof useUIStore.getState>["composeOptions"]["originalEmail"]>,
	sigBlock: string,
) {
	const safeSender = escapeHtml(original.sender);
	const safeSubject = escapeHtml(original.subject);
	const safeBody = escapeHtml(stripHtml(original.body || "")).replace(/\n/g, "<br>");

	return `<p><br></p>${sigBlock ? `${sigBlock}<br>` : ""}<div style="border: 1px solid #ddd; padding: 1em; background-color: #f9f9f9; margin: 1em 0;"><strong>Forwarded message:</strong><br><strong>From:</strong> ${safeSender}<br><strong>Date:</strong> ${formatComposeDate(original.date)}<br><strong>Subject:</strong> ${safeSubject}<br><br>${safeBody}</div>`;
}

function buildReplyAllFields(
	original: NonNullable<ReturnType<typeof useUIStore.getState>["composeOptions"]["originalEmail"]>,
	selfAddress?: string,
) {
	const toRecipients: string[] = [];
	const toSeen = new Set<string>();
	appendUniqueAddress(toRecipients, toSeen, original.sender, selfAddress);

	for (const recipient of splitEmailList(original.recipient)) {
		appendUniqueAddress(toRecipients, toSeen, recipient, selfAddress);
	}

	const ccRecipients: string[] = [];
	const ccSeen = new Set<string>();
	for (const recipient of splitEmailList(original.cc)) {
		const normalized = recipient.toLowerCase();
		if (
			normalized === selfAddress ||
			toSeen.has(normalized) ||
			ccSeen.has(normalized)
		) {
			continue;
		}
		ccSeen.add(normalized);
		ccRecipients.push(recipient);
	}

	return {
		to: toRecipients.join(", "),
		cc: ccRecipients.join(", "),
		showCcBcc: ccRecipients.length > 0,
	};
}

function buildInitialComposeFields(
	composeOptions: ReturnType<typeof useUIStore.getState>["composeOptions"],
	mailboxEmail: string | undefined,
	sigBlock: string,
): ComposeFormFields {
	const { draftEmail: draft, originalEmail: original, mode } = composeOptions;

	if (draft) {
		return {
			to: draft.recipient || "",
			cc: draft.cc || "",
			bcc: draft.bcc || "",
			showCcBcc: Boolean(draft.cc || draft.bcc),
			subject: draft.subject || "",
			body: draft.body || "",
		};
	}

	if (!original) {
		return {
			...EMPTY_FIELDS,
			body: sigBlock ? `<p><br></p>${sigBlock}` : "",
		};
	}

	if (mode === "reply") {
		return {
			...EMPTY_FIELDS,
			to: original.sender,
			subject: getPrefixedSubject(original.subject, "Re"),
			body: `<p><br></p>${sigBlock ? `${sigBlock}<br>` : ""}${buildQuotedReplyBlock(original.date, original.sender, original.body || "")}`,
		};
	}

	if (mode === "reply-all") {
		const recipients = buildReplyAllFields(original, mailboxEmail?.toLowerCase());
		return {
			...EMPTY_FIELDS,
			...recipients,
			subject: getPrefixedSubject(original.subject, "Re"),
			body: `<p><br></p>${sigBlock ? `${sigBlock}<br>` : ""}${buildQuotedReplyBlock(original.date, original.sender, original.body || "")}`,
		};
	}

	if (mode === "forward") {
		return {
			...EMPTY_FIELDS,
			subject: getPrefixedSubject(original.subject, "Fwd"),
			body: buildForwardBody(original, sigBlock),
		};
	}

	return {
		...EMPTY_FIELDS,
		body: sigBlock ? `<p><br></p>${sigBlock}` : "",
	};
}

export function useComposeForm(mailboxId?: string, _folder?: string) {
	const { domain } = useParams<{ domain?: string }>();
	const toastManager = useKumoToastManager();
	const { composeOptions, closePanel, closeCompose, startCompose } = useUIStore();
	const sendEmailMutation = useSendEmail();
	const saveDraftMutation = useSaveDraft();
	const replyMutation = useReplyToEmail();
	const forwardMutation = useForwardEmail();
	const deleteEmailMutation = useDeleteEmail();
	const scheduleMutation = useScheduleEmail();

	const [to, setTo] = useState("");
	const [cc, setCc] = useState("");
	const [bcc, setBcc] = useState("");
	const [showCcBcc, setShowCcBcc] = useState(false);
	const [fromAddress, setFromAddress] = useState("");
	const [subject, setSubject] = useState("");
	const [body, setBody] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [isSavingDraft, setIsSavingDraft] = useState(false);
	const [isSending, setIsSending] = useState(false);
	const lastInitializedOptionsRef = useRef<typeof composeOptions | null>(null);
	// Mailbox whose detail was loaded when the fields were initialized; null means they were built
	// without it (no signature / no self-address) and must be repaired once the detail arrives.
	const lastInitMailboxRef = useRef<string | null>(null);
	// The body string the app last wrote (initial fields or a signature swap); while the body still
	// equals this, the user has not edited it.
	const lastAutoBodyRef = useRef<string | null>(null);
	// Previous mailbox whose signature was inserted, so a From change can swap only that block.
	const lastSignatureRef = useRef<{ mailboxId: string; sigBlock: string } | null>(null);
	// A fresh domain compose initializes before the mailbox detail arrives; if the untouched
	// initial body still has no signature when the effective mailbox's settings load, insert that
	// mailbox's signature then — even if the From selection changed while details were loading.
	const pendingInitialSignatureRef = useRef<{ initialBody: string } | null>(null);
	// The draft row's id once it exists on the server. A brand-new compose has none until the
	// first save returns one; remembering it here makes every later save an in-place PUT.
	const [savedDraftId, setSavedDraftId] = useState<string | undefined>(composeOptions.draftEmail?.id);
	// A restored undo/failed send carries a synthetic draft with id ""; only a real saved draft
	// (non-empty id) is a draft edit.
	const isDraftEdit = Boolean(composeOptions.draftEmail?.id);

	// Domain scope, brand-new message (a restored undo/failed send has a synthetic draft with an
	// empty id, which is not a saved draft). This stays true for the session, including after the
	// picker locks on the first draft save.
	const isDomainNewCompose =
		Boolean(domain) && composeOptions.mode === "new" && !composeOptions.draftEmail?.id;
	const {
		mailboxes: domainMailboxes,
		listLoading: domainListLoading,
		listFailed: domainListFailed,
	} = useDomainMailboxesState(domain, isDomainNewCompose);
	const resolvedDomainMailbox = isDomainNewCompose
		? mailboxForFrom(domainMailboxes, fromAddress)
		: undefined;
	// A restored undo/failed send names its queued mailbox in composeOptions; the route in domain
	// scope has no mailboxId, so the option wins over the hook argument.
	const restoreMailboxId = composeOptions.mailboxId ?? mailboxId;
	const explicitDomainMailbox = isDomainNewCompose
		? findExplicitDomainMailbox(domainMailboxes, restoreMailboxId)
		: undefined;
	// In domain scope the effective mailbox follows the From selection (alias -> owning mailbox);
	// restored new compose starts from the mailbox it was queued from. Everywhere else it is the
	// owning/route mailbox as before.
	const effectiveMailboxId = isDomainNewCompose
		? (resolvedDomainMailbox?.email ??
			explicitDomainMailbox?.email ??
			defaultComposeMailbox(domainMailboxes, domain ?? ""))
		: mailboxId;
	const { data: currentMailbox, isError: mailboxLoadFailed } = useMailbox(effectiveMailboxId);
	// Keep the picker open when the chosen mailbox's detail failed, so the user can pick another.
	const isFromPicker =
		isDomainComposePicker(composeOptions, domain, savedDraftId) ||
		(isDomainNewCompose && mailboxLoadFailed);

	const formTitle = useMemo(() => {
		if (isDraftEdit) return "Edit Draft";
		switch (composeOptions.mode) { case "reply": return "Reply"; case "reply-all": return "Reply All"; case "forward": return "Forward"; default: return "New Message"; }
	}, [composeOptions.mode, isDraftEdit]);

	// Domain All Inboxes picker: one optgroup per mailbox, each with its aliases.
	const fromGroups = useMemo(
		() => (isDomainNewCompose ? composeFromGroups(domainMailboxes) : []),
		[isDomainNewCompose, domainMailboxes],
	);
	// "From" choices (#89): in the open picker every domain mailbox + alias; otherwise the
	// effective mailbox itself plus its aliases.
	const fromOptions = useMemo(() => {
		if (isFromPicker) return fromGroups.flatMap((g) => g.options);
		return currentMailbox
			? [currentMailbox.email, ...(currentMailbox.settings?.aliases ?? [])]
			: [];
	}, [isFromPicker, fromGroups, currentMailbox]);

	// New domain compose: default from the remembered/stale-safe mailbox, or the one a restored
	// new compose was queued from. Preselect its primary address (never an alias).
	useEffect(() => {
		if (!isDomainNewCompose || !domain || domainMailboxes.length === 0) return;
		if (fromAddress && mailboxForFrom(domainMailboxes, fromAddress)) return;
		const explicit = findExplicitDomainMailbox(domainMailboxes, restoreMailboxId);
		const next = explicit?.email ?? defaultComposeMailbox(domainMailboxes, domain);
		if (next) setFromAddress(next);
	}, [isDomainNewCompose, domain, domainMailboxes, fromAddress, restoreMailboxId]);

	// Replying to mail that was sent to an alias defaults to answering from it.
	useEffect(() => {
		if (isDomainNewCompose) return;
		if (!currentMailbox) return;
		const original = composeOptions.originalEmail ?? composeOptions.draftEmail;
		const addressedTo = [...splitEmailList(original?.recipient ?? ""), ...splitEmailList(original?.cc ?? "")].map((a) => a.toLowerCase());
		const alias = (currentMailbox.settings?.aliases ?? []).find((a) => addressedTo.includes(a.toLowerCase()));
		setFromAddress(alias && composeOptions.originalEmail ? alias : currentMailbox.email);
	}, [isDomainNewCompose, composeOptions, currentMailbox]);

	const sigBlock = useMemo(() => getSignatureBlock(currentMailbox?.settings), [currentMailbox]);

	useEffect(() => {
		const initialized = lastInitializedOptionsRef.current === composeOptions;
		// A reply/forward (or mailbox-scope compose) built before the mailbox detail arrived has no
		// signature and, for reply-all, no self-address to exclude; rebuild once the detail lands.
		const needsMailboxRepair =
			initialized &&
			!isDomainNewCompose &&
			!lastInitMailboxRef.current &&
			Boolean(currentMailbox);
		if (initialized && !needsMailboxRepair) return;
		lastInitializedOptionsRef.current = composeOptions;
		lastInitMailboxRef.current = currentMailbox?.email ?? null;

		const initialFields = buildInitialComposeFields(
			composeOptions,
			currentMailbox?.email,
			sigBlock,
		);
		setError(null);
		setTo(initialFields.to);
		setCc(initialFields.cc);
		setBcc(initialFields.bcc);
		setShowCcBcc(initialFields.showCcBcc);
		setSubject(initialFields.subject);
		setBody(initialFields.body);
		lastAutoBodyRef.current = initialFields.body;
		setSavedDraftId(composeOptions.draftEmail?.id);
		if (currentMailbox) {
			lastSignatureRef.current = { mailboxId: currentMailbox.email, sigBlock };
			pendingInitialSignatureRef.current = null;
		} else {
			lastSignatureRef.current = null;
			// Only a fresh new compose has an empty body that should later receive its initial
			// signature; a restored draft body already carries whatever was saved.
			pendingInitialSignatureRef.current =
				isDomainNewCompose && !composeOptions.draftEmail
					? { initialBody: initialFields.body }
					: null;
		}
	}, [composeOptions, currentMailbox, sigBlock, isDomainNewCompose]);

	// Switching From in domain scope swaps the previous mailbox's marked signature block.
	useEffect(() => {
		if (!isDomainNewCompose || !effectiveMailboxId || !currentMailbox) return;
		if (currentMailbox.email.toLowerCase() !== effectiveMailboxId.toLowerCase()) return;
		if (lastInitializedOptionsRef.current !== composeOptions) return;
		const pending = pendingInitialSignatureRef.current;
		if (pending) {
			pendingInitialSignatureRef.current = null;
			lastSignatureRef.current = { mailboxId: currentMailbox.email, sigBlock };
			const bodyWithSignature = sigBlock
				? buildInitialComposeFields(composeOptions, currentMailbox.email, sigBlock).body
				: "";
			setBody((current) => {
				const next = pendingSignatureBody(current, pending.initialBody, bodyWithSignature) ?? current;
				if (next !== current) lastAutoBodyRef.current = next;
				return next;
			});
			return;
		}
		const previous = lastSignatureRef.current;
		if (!previous) {
			lastSignatureRef.current = { mailboxId: currentMailbox.email, sigBlock };
			return;
		}
		if (previous.mailboxId.toLowerCase() === currentMailbox.email.toLowerCase()) return;
		lastSignatureRef.current = { mailboxId: currentMailbox.email, sigBlock };
		setBody((current) => {
			let next: string;
			if (hasSignatureBlock(current)) {
				next = replaceSignatureBlock(current, sigBlock);
			} else if (current === lastAutoBodyRef.current && sigBlock) {
				// The untouched body had no signature (previous mailbox had none, or it was removed);
				// add the newly selected mailbox's signature.
				next = `${current || "<p><br></p>"}${sigBlock}`;
			} else {
				next = current;
			}
			lastAutoBodyRef.current = next;
			return next;
		});
	}, [isDomainNewCompose, effectiveMailboxId, currentMailbox, sigBlock, composeOptions]);

	const handleSaveDraft = async () => {
		if (!effectiveMailboxId) { setError("No mailbox selected."); return; }
		if (isSending) return; setIsSavingDraft(true); setError(null);
		try {
			const saved = await saveDraftMutation.mutateAsync({ mailboxId: effectiveMailboxId, draft: {
				to,
				cc: cc || undefined,
				bcc: bcc || undefined,
				subject,
				body,
				in_reply_to: composeOptions.originalEmail?.id || composeOptions.draftEmail?.in_reply_to || undefined,
				thread_id: composeOptions.originalEmail?.thread_id || composeOptions.draftEmail?.thread_id || undefined,
				draft_id: savedDraftId,
			} });
			// The first save of a new compose returns its server id; keep it so later saves PUT
			// to the same draft instead of POSTing duplicates.
			if (!savedDraftId && saved && typeof saved === "object" && "id" in saved) {
				setSavedDraftId((saved as { id: string }).id);
			}
			toastManager.add({ title: "Draft saved!" });
		}
		catch (err: unknown) {
			const message = (err instanceof Error ? err.message : null) || "Failed to save draft.";
			setError(message);
			toastManager.add({ title: message, variant: "error" });
		}
		finally { setIsSavingDraft(false); }
	};

	const handleSend = async (e: FormEvent, onClose: () => void) => {
		e.preventDefault(); if (isSending) return; setError(null);
		if (!currentMailbox || !effectiveMailboxId) { setError("No mailbox selected."); return; }
		const toRecipients = splitEmailList(to);
		if (toRecipients.length === 0) { setError("Add at least one recipient."); return; }
		const ccRecipients = splitEmailList(cc); const bccRecipients = splitEmailList(bcc);
		const fromName = currentMailbox.settings?.fromName || currentMailbox.name;
		const sendAs = fromOptions.includes(fromAddress) ? fromAddress : currentMailbox.email;
		const from = fromName && fromName !== sendAs ? { email: sendAs, name: fromName } : sendAs;
		const emailData = {
			to: toEmailListValue(toRecipients),
			cc: toEmailListValue(ccRecipients),
			bcc: toEmailListValue(bccRecipients),
			from,
			subject,
			html: body,
			text: htmlToPlainText(body),
		};
		const draftId = savedDraftId; const mode = composeOptions.mode; const originalId = composeOptions.originalEmail?.id || composeOptions.draftEmail?.in_reply_to;
		// Undo send (#89): hold the message for a few seconds. The composer closes at
		// once; Undo (or a failed send) reopens it with everything the user typed.
		const restore = (restoreError?: string) => {
			const base = composeOptions.draftEmail;
			startCompose({
				...composeOptions,
				// closePanel already cleared the selection, so carry the mailbox explicitly
				mailboxId: effectiveMailboxId,
				draftEmail: {
					...(base ?? { id: "", sender: currentMailbox.email, date: new Date().toISOString(), read: true, starred: false }),
					recipient: to, cc, bcc, subject, body,
				},
			});
			if (restoreError) toastManager.add({ title: restoreError, variant: "error" });
		};
		const label = toRecipients.length === 1 ? `to ${toRecipients[0]}` : `to ${toRecipients.length} recipients`;
		if (domain) rememberMailbox(domain, effectiveMailboxId);
		pendingSends.queue(
			label,
			async () => {
				try {
					if ((mode === "reply" || mode === "reply-all") && originalId) await replyMutation.mutateAsync({ mailboxId: effectiveMailboxId, emailId: originalId, email: emailData });
					else if (mode === "forward" && originalId) await forwardMutation.mutateAsync({ mailboxId: effectiveMailboxId, emailId: originalId, email: emailData });
					else await sendEmailMutation.mutateAsync({ mailboxId: effectiveMailboxId, email: emailData });
					if (draftId) deleteEmailMutation.mutate({ mailboxId: effectiveMailboxId, id: draftId });
					toastManager.add({ title: "Email sent!" });
				} catch (err: unknown) {
					restore((err instanceof Error ? err.message : null) || "Failed to send email.");
				}
			},
			() => restore(),
		);
		onClose();
	};

	/** Send later (#89): the server sends it at the chosen time, even with the browser closed. */
	const handleSchedule = async (when: Date, onClose: () => void) => {
		if (isSending) return; setError(null);
		if (!currentMailbox || !effectiveMailboxId) { setError("No mailbox selected."); return; }
		const toRecipients = splitEmailList(to);
		if (toRecipients.length === 0) { setError("Add at least one recipient."); return; }
		if (!subject.trim()) { setError("Add a subject."); return; }
		const mode = composeOptions.mode;
		const originalId = composeOptions.originalEmail?.id || composeOptions.draftEmail?.in_reply_to;
		const isReply = (mode === "reply" || mode === "reply-all") && !!originalId;
		const fromName = currentMailbox.settings?.fromName || currentMailbox.name;
		const sendAs = fromOptions.includes(fromAddress) ? fromAddress : currentMailbox.email;
		const from = fromName && fromName !== sendAs ? { email: sendAs, name: fromName } : sendAs;
		const email = {
			to: toEmailListValue(toRecipients),
			cc: toEmailListValue(splitEmailList(cc)),
			bcc: toEmailListValue(splitEmailList(bcc)),
			from, subject, html: body, text: htmlToPlainText(body),
		};
		setIsSending(true);
		try {
			await scheduleMutation.mutateAsync({
				mailboxId: effectiveMailboxId,
				request: { kind: isReply ? "reply" : "compose", ...(isReply ? { originalEmailId: originalId } : {}), send_at: when.toISOString(), email },
			});
			if (domain) rememberMailbox(domain, effectiveMailboxId);
			const draftId = savedDraftId;
			if (draftId) deleteEmailMutation.mutate({ mailboxId: effectiveMailboxId, id: draftId });
			toastManager.add({ title: `Scheduled for ${when.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}` });
			onClose();
		} catch (err: unknown) {
			const message = (err instanceof Error ? err.message : null) || "Failed to schedule email.";
			setError(message); toastManager.add({ title: message, variant: "error" });
		} finally { setIsSending(false); }
	};

	const visibleError =
		error ??
		(mailboxLoadFailed && effectiveMailboxId && !currentMailbox
			? fromOptions.length > 1
				? "Could not load the selected mailbox. Pick another From address or try again."
				: "Could not load the selected mailbox. Try again, or close the composer."
			: domainComposeError({
					isDomainNewCompose,
					hasTargetMailbox: Boolean(effectiveMailboxId),
					listLoading: domainListLoading,
					listFailed: domainListFailed,
				}));

	return { fromAddress, setFromAddress, fromOptions, fromGroups, isFromPicker, effectiveMailboxId, handleSchedule, canSchedule: composeOptions.mode !== "forward", to, setTo, cc, setCc, bcc, setBcc, showCcBcc, setShowCcBcc, subject, setSubject, body, setBody, error: visibleError, setError, isSavingDraft, isSending, formTitle, handleSaveDraft, handleSend, closeCompose, closePanel };
}
