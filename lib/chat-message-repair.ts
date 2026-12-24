import { getToolParts, type ToolApprovalPart } from "@/agent/action-descriptions";
import type { UIMessage } from "ai";

/**
 * Give every abandoned write in the history an answer.
 *
 * If a request is stopped or drops before a confirmed or cancelled write
 * reports back, its tool call stays unanswered. Model APIs reject a history like
 * that, which would make every later message in the chat fail.
 *
 * The last message is left alone: an approval there is the one being acted on
 * by this very request.
 */
export function closeAbandonedToolCalls(messages: UIMessage[]): UIMessage[] {
  return messages.map((message, index) => {
    if (index === messages.length - 1 || message.role !== "assistant") return message;

    const abandoned = new Set<unknown>(
      getToolParts(message).filter(
        (part) =>
          part.approval !== undefined &&
          (part.state === "approval-requested" || part.state === "approval-responded")
      )
    );
    if (abandoned.size === 0) return message;

    return {
      ...message,
      parts: message.parts.map((part) =>
        abandoned.has(part) ? closePart(part as ToolApprovalPart) : part
      ) as UIMessage["parts"],
    };
  });
}

function closePart(part: ToolApprovalPart): ToolApprovalPart {
  if (part.approval?.approved === true) {
    return {
      ...part,
      state: "output-error",
      errorText:
        "The connection was lost before a result arrived. This action may or may not have happened. Tell the user to check, and do not repeat it unless they ask.",
    };
  }
  return {
    ...part,
    state: "output-denied",
    approval: {
      id: part.approval!.id,
      approved: false,
      reason: part.approval?.reason ?? "The user did not confirm this action.",
    },
  };
}
