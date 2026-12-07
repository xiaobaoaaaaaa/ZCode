import { memo, useMemo } from "react";
import { Button } from "@/components/ui/button.js";
import type { QueueItem, UserInputRow } from "@zcode/shared/zcode-protocol-v4";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { ConversationTurnRow } from "@/v4/ConversationTurnRow.js";
import type { ConversationRowRenderContext } from "@/v4/conversationRowContext.js";

interface ConversationPendingGuideListProps {
  context: ConversationRowRenderContext;
  items: readonly QueueItem[];
  turnId: string;
  onWithdraw?: (queueItemId: string) => Promise<void>;
  withdrawingItemId?: string | null;
}

function pendingGuideRow(item: QueueItem, turnId: string): UserInputRow {
  return {
    rowId: -(item.order.admissionSeq + 1),
    turnId,
    productTurnId: turnId,
    entityId: item.queueItemId,
    kind: "userInput",
    text: item.text,
    origin: "realUser",
    sourceCommandId: item.sourceCommandId,
    clientId: item.clientId,
    attachments: item.attachments,
    createdAt: item.admittedAt,
    createdAtSeq: item.order.admissionSeq,
  };
}

function ConversationPendingGuideListImpl({
  context,
  items,
  turnId,
  onWithdraw,
  withdrawingItemId = null,
}: ConversationPendingGuideListProps) {
  const { intl } = useZCodeIntl();
  const rows = useMemo(() => items.map((item) => pendingGuideRow(item, turnId)), [items, turnId]);
  const status = intl.formatMessage({ id: "chat.message.turnSteer.pending" });

  if (rows.length === 0) return null;
  return (
    // 待引导消息绕过普通轮容器，也需复用正文留白，避免气泡与输入框边缘不齐。
    <div
      data-v4-pending-guide-list="true"
      className="flex flex-col gap-5 px-[var(--v4-message-inline-padding,8px)] pt-5"
    >
      {rows.map((row, index) => (
        <ConversationTurnRow
          key={row.sourceCommandId}
          row={row}
          context={context}
          userInputStatus={
            <span className="inline-flex items-center gap-2">
              {status}
              {onWithdraw ? (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto px-0 text-ui-sm"
                  data-v4-pending-guide-withdraw="true"
                  disabled={withdrawingItemId !== null || items[index]?.dispatch.state !== "queued"}
                  aria-busy={withdrawingItemId === row.entityId}
                  onClick={() => void onWithdraw(row.entityId!)}
                >
                  {intl.formatMessage({ id: "chat.message.turnSteer.withdraw" })}
                </Button>
              ) : null}
            </span>
          }
        />
      ))}
    </div>
  );
}

export const ConversationPendingGuideList = memo(ConversationPendingGuideListImpl);
