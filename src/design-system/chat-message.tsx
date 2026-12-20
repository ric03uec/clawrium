/**
 * @source i7n-ui/src/design-system/chat-message.tsx
 * @deps @/lib/utils
 * @tracking-component chat-message
 */
import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";

export type ChatMessageRole = "user" | "assistant" | "system";

export interface ChatMessageProps extends HTMLAttributes<HTMLDivElement> {
  role: ChatMessageRole;
  /** Optional sender label shown above the bubble (e.g. "You", "Review Fleet AI"). */
  sender?: ReactNode;
  /** Optional avatar/icon slot rendered next to the bubble. */
  avatar?: ReactNode;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

/** Single message bubble in a chat thread. Pure presentational — the parent
 *  container decides layout, scroll and composition. */
export function ChatMessage({
  role,
  sender,
  avatar,
  children,
  className,
  trackingId,
  ...props
}: ChatMessageProps) {
  return (
    <div
      className={cn("ds-chat-message", className)}
      data-i7n-component="chat-message"
      data-i7n-name={trackingId}
      data-role={role}
      {...props}
    >
      {avatar && <div className="ds-chat-message__avatar">{avatar}</div>}
      <div className="ds-chat-message__col">
        {sender && <div className="ds-chat-message__sender">{sender}</div>}
        <div className="ds-chat-message__bubble">{children}</div>
      </div>
    </div>
  );
}
