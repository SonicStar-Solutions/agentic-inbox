// Copyright (c) 2026 Cloudflare, Inc.
// Modifications Copyright (c) 2026 SonicStar Solutions Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { Banner, Button, Input } from "@cloudflare/kumo";
import { FloppyDiskIcon, PaperPlaneTiltIcon, XIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { useParams } from "react-router";
import { useComposeForm } from "~/hooks/useComposeForm";
import { useUIStore } from "~/hooks/useUIStore";
import AiRewriteMenu from "./AiRewriteMenu";
import RecipientInput from "./RecipientInput";
import ScheduleSendMenu from "./ScheduleSendMenu";
import RichTextEditor from "./RichTextEditor";

export default function ComposePanel() {
	const { mailboxId: routeMailboxId, folder, domain } = useParams<{
		mailboxId: string;
		folder: string;
		domain: string;
	}>();
	const selectedMailboxId = useUIStore((s) => s.selectedMailboxId);
	// The owning mailbox of the selected conversation wins over the route's mailbox
	const mailboxId = selectedMailboxId ?? routeMailboxId;

	const {
		to,
		setTo,
		cc,
		setCc,
		bcc,
		setBcc,
		showCcBcc,
		setShowCcBcc,
		subject,
		setSubject,
		body,
		setBody,
		error,
		isSavingDraft,
		isSending,
		formTitle,
		handleSaveDraft,
		handleSend,
		handleSchedule,
		canSchedule,
		fromAddress,
		setFromAddress,
		fromOptions,
		fromGroups,
		isFromPicker,
		effectiveMailboxId,
		closeCompose,
		closePanel,
	} = useComposeForm(mailboxId, folder, domain);

	const composeOptions = useUIStore((s) => s.composeOptions);
	// Remember what the AI rewrote so the user can undo it; any manual edit after
	// the rewrite clears the undo offer, and a new compose session starts clean.
	const [rewriteUndo, setRewriteUndo] = useState<{
		options: typeof composeOptions;
		previous: string;
		applied: string;
	} | null>(null);
	const activeUndo = rewriteUndo && rewriteUndo.options === composeOptions ? rewriteUndo : null;

	const handleBodyChange = (next: string) => {
		if (activeUndo && next !== activeUndo.applied) setRewriteUndo(null);
		setBody(next);
	};
	const handleRewriteApplied = (next: string) => {
		setRewriteUndo({ options: composeOptions, previous: body, applied: next });
		setBody(next);
	};
	const undoRewrite = () => {
		if (!activeUndo) return;
		setBody(activeUndo.previous);
		setRewriteUndo(null);
	};

	return (
		<div className="flex flex-col h-full bg-kumo-base">
			<div className="flex items-center justify-between px-4 py-3 border-b border-kumo-line shrink-0 md:px-6">
				<h2 className="text-base font-semibold text-kumo-default">
					{formTitle}
				</h2>
				<div className="flex items-center gap-1">
					<Button
						variant="ghost"
						shape="square"
						size="sm"
						icon={<XIcon size={18} />}
						onClick={closeCompose}
						disabled={isSending}
						aria-label="Close compose"
					/>
				</div>
			</div>

			<form
				onSubmit={(e) => handleSend(e, closePanel)}
				className="flex flex-col flex-1 min-h-0 overflow-y-auto"
			>
				<div className="p-4 md:p-6 space-y-4">
					{error && <Banner variant="error" text={error} />}

					<div className="space-y-3">
						{fromOptions.length > 1 && (
							<div className="flex items-center gap-2">
								<label htmlFor="compose-from" className="text-sm font-medium text-kumo-subtle w-14 shrink-0">
									From
								</label>
								<select
									id="compose-from"
									value={fromOptions.includes(fromAddress) ? fromAddress : fromOptions[0]}
									onChange={(e) => setFromAddress(e.target.value)}
									className="h-8 flex-1 min-w-0 rounded-md border border-kumo-line bg-kumo-control px-2 text-sm text-kumo-default"
								>
									{isFromPicker
										? fromGroups.map((group) => (
												<optgroup key={group.mailbox} label={group.label}>
													{group.options.map((addr) => (
														<option key={addr} value={addr}>
															{addr}
														</option>
													))}
												</optgroup>
											))
										: fromOptions.map((addr) => (
												<option key={addr} value={addr}>
													{addr}
												</option>
											))}
								</select>
							</div>
						)}

						<div className="flex items-center gap-2">
							<label className="text-sm font-medium text-kumo-subtle w-14 shrink-0">
								To
							</label>
							<div className="flex-1 flex items-center gap-2 min-w-0">
								<RecipientInput
									mailboxId={effectiveMailboxId}
									placeholder="recipient@example.com"
									value={to}
									onChange={setTo}
									label="To"
									required
								/>
								{!showCcBcc && (
									<button
										type="button"
										onClick={() => setShowCcBcc(true)}
										className="shrink-0 text-xs text-kumo-link hover:text-kumo-link-hover font-medium"
									>
										CC / BCC
									</button>
								)}
							</div>
						</div>

						{showCcBcc && (
							<div className="flex items-center gap-2">
								<label className="text-sm font-medium text-kumo-subtle w-14 shrink-0">
									CC
								</label>
								<div className="flex-1">
									<RecipientInput
										mailboxId={effectiveMailboxId}
										value={cc}
										onChange={setCc}
										label="CC"
										placeholder="Separate multiple addresses with commas"
									/>
								</div>
							</div>
						)}

						{showCcBcc && (
							<div className="flex items-center gap-2">
								<label className="text-sm font-medium text-kumo-subtle w-14 shrink-0">
									BCC
								</label>
								<div className="flex-1">
									<RecipientInput
										mailboxId={effectiveMailboxId}
										value={bcc}
										onChange={setBcc}
										label="BCC"
										placeholder="Separate multiple addresses with commas"
									/>
								</div>
							</div>
						)}

						<div className="flex items-center gap-2">
							<label className="text-sm font-medium text-kumo-subtle w-14 shrink-0">
								Subject
							</label>
							<div className="flex-1">
								<Input
									type="text"
									placeholder="Email subject"
									size="sm"
									value={subject}
									onChange={(e) => setSubject(e.target.value)}
									required
								/>
							</div>
						</div>
					</div>

					<div className="border border-kumo-line rounded-md overflow-hidden bg-kumo-base">
						<RichTextEditor
							value={body}
							onChange={handleBodyChange}
						/>
					</div>

					{activeUndo && (
						<div className="flex items-center justify-between gap-2 text-xs text-kumo-subtle">
							<span>Draft rewritten with AI.</span>
							<button
								type="button"
								onClick={undoRewrite}
								className="font-medium text-kumo-link hover:text-kumo-link-hover"
							>
								Undo
							</button>
						</div>
					)}
				</div>

				{/* Footer actions */}
				<div className="mt-auto px-4 py-3 border-t border-kumo-line bg-kumo-fill/30 shrink-0 md:px-6">
					<div className="flex items-center justify-between">
						<div className="flex items-center gap-1">
							<Button type="button" variant="ghost" size="sm" onClick={closeCompose} disabled={isSending}>
								Discard
							</Button>
							<AiRewriteMenu
								mailboxId={effectiveMailboxId}
								body={body}
								disabled={isSavingDraft || isSending}
								onApply={handleRewriteApplied}
							/>
						</div>
						<div className="flex items-center gap-2">
							<Button
								type="button"
								variant="secondary"
								size="sm"
								loading={isSavingDraft}
								disabled={isSending}
								icon={<FloppyDiskIcon size={14} />}
								onClick={handleSaveDraft}
							>
								{isSavingDraft ? "Saving..." : "Save as Draft"}
							</Button>
							{canSchedule && (
								<ScheduleSendMenu
									disabled={isSavingDraft || isSending}
									onSchedule={(when) => handleSchedule(when, closePanel)}
								/>
							)}
							<Button
								type="submit"
								variant="primary"
								size="sm"
								loading={isSending}
								disabled={isSavingDraft || isSending}
								icon={<PaperPlaneTiltIcon size={14} />}
							>
								{isSending ? "Sending..." : "Send"}
							</Button>
						</div>
					</div>
				</div>
			</form>
		</div>
	);
}
