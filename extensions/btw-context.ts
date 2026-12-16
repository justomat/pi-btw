import type { Context, Message } from "@earendil-works/pi-ai";
import { buildSessionContext, convertToLlm, type SessionEntry } from "@earendil-works/pi-coding-agent";

export const BTW_SIDE_QUESTION_PREAMBLE = [
	"[Side question (/btw)]",
	"Answer directly and concisely using only what is already in this conversation.",
	"You have no tools in this turn. Do not call tools or claim you ran commands or read new files.",
	"If the answer is not in the current context, say so briefly.",
].join("\n");

export interface BuildBtwContextInput {
	entries: SessionEntry[];
	leafId: string | null;
	systemPrompt: string;
	question: string;
	now?: number;
}

export interface ForkPromptInput {
	question: string;
	answer: string;
}

/**
 * Remove trailing assistant tool-call turns that do not yet have all matching
 * tool results. This happens when the user runs `/btw` while the main agent is
 * mid-tool-execution; sending orphan tool calls would fail provider validation.
 */
export function trimIncompleteTrailingToolTurns(messages: readonly Message[]): Message[] {
	const result = [...messages];

	while (result.length > 0) {
		const toolResultIds = new Set<string>();
		let scanIndex = result.length - 1;

		while (scanIndex >= 0 && result[scanIndex]?.role === "toolResult") {
			const msg = result[scanIndex];
			if (msg && msg.role === "toolResult") {
				toolResultIds.add(msg.toolCallId);
			}
			scanIndex -= 1;
		}

		if (scanIndex < 0) {
			// Only orphan toolResult messages exist at the start; drop them.
			result.length = 0;
			break;
		}

		const candidate = result[scanIndex];
		if (!candidate || candidate.role !== "assistant") {
			if (toolResultIds.size > 0) {
				// Orphan toolResult messages with no preceding assistant message.
				result.splice(scanIndex + 1);
				continue;
			}
			break;
		}

		const requiredToolCallIds: string[] = [];
		for (const block of candidate.content) {
			if (block.type === "toolCall") {
				requiredToolCallIds.push(block.id);
			}
		}

		if (requiredToolCallIds.length === 0) {
			if (toolResultIds.size > 0) {
				result.splice(scanIndex + 1);
				continue;
			}
			break;
		}

		const allResolved = requiredToolCallIds.every((id) => toolResultIds.has(id));
		if (allResolved) {
			break;
		}

		// Drop the incomplete assistant tool-call turn and any partial tool results.
		result.splice(scanIndex);
	}

	return result;
}

export function formatSideQuestion(question: string): string {
	return `${BTW_SIDE_QUESTION_PREAMBLE}\n\n${question.trim()}`;
}

export function buildBtwContext(input: BuildBtwContextInput): Context {
	const sessionContext = buildSessionContext(input.entries, input.leafId);
	const llmMessages = convertToLlm(sessionContext.messages);
	const safeMessages = trimIncompleteTrailingToolTurns(llmMessages);

	const sideQuestionMessage: Message = {
		role: "user",
		content: formatSideQuestion(input.question),
		timestamp: input.now ?? Date.now(),
	};

	return {
		systemPrompt: input.systemPrompt,
		messages: [...safeMessages, sideQuestionMessage],
		tools: undefined,
	};
}

export function formatForkPrompt(input: ForkPromptInput): string {
	const trimmedQuestion = input.question.trim();
	const trimmedAnswer = input.answer.trim();
	if (!trimmedAnswer) {
		return trimmedQuestion;
	}
	return [
		`Follow up on this side question with full tool access:`,
		`Question: ${trimmedQuestion}`,
		`Prior context-only answer: ${trimmedAnswer}`,
	].join("\n\n");
}
