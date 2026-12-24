import type { MessageDetail } from "@shared/types";
import { A } from "@solidjs/router";
import { For, Show } from "solid-js";
import { api } from "../lib/api";
import { at, exactly } from "../lib/format";
import { EVENT, MESSAGE_STATUS, OUTCOME, STREAM } from "../lib/labels";
import { useQuery } from "../lib/query";
import { Badge, Button, Dialog, MailFrame, Notice, Skeleton, confirm, useAction } from "../ui/kit";

const BAD = new Set(["bounced", "soft_bounced", "complained", "failed"]);

export function MessageDrawer(props: { id: string | null; onClose: () => void }) {
	const message = useQuery<MessageDetail>(
		() => (props.id ? `/api/messages/${props.id}` : null),
		["messages"],
	);
	const shown = () => (message.data()?.id === props.id ? message.data() : undefined);
	const { busy, run } = useAction();

	const retry = async (item: MessageDetail) => {
		if (item.status === "uncertain") {
			const ok = await confirm({
				title: "다시 보낼까요?",
				body: "발송 서비스가 이 메일을 이미 보냈을 수도 있습니다. 다시 보내면 같은 메일이 두 번 갈 수 있습니다.",
				action: "다시 보내기",
			});
			if (!ok) return;
		}
		const updated = await run(
			"retry",
			() => api.post<MessageDetail>(`/api/messages/${item.id}/retry`),
			"다시 대기열에 넣었습니다",
		);
		if (updated) message.mutate(updated);
	};
	const cancel = async (item: MessageDetail) => {
		const updated = await run(
			"cancel",
			() => api.post<MessageDetail>(`/api/messages/${item.id}/cancel`),
			"발송을 취소했습니다",
		);
		if (updated) message.mutate(updated);
	};

	return (
		<Dialog
			open={props.id !== null}
			onClose={props.onClose}
			title={shown()?.subject || "메일"}
			side
			wide
		>
			<Show
				when={shown()}
				fallback={
					message.error() ? <Notice tone="bad">{message.error()}</Notice> : <Skeleton rows={5} />
				}
			>
				{(item) => (
					<div class="stack-l">
						<div class="stack">
							<div class="row between">
								<Badge tone={MESSAGE_STATUS[item().status].tone}>
									{MESSAGE_STATUS[item().status].label}
								</Badge>
								<div class="row">
									<Show when={item().status === "queued"}>
										<Button size="s" busy={busy() === "cancel"} onClick={() => cancel(item())}>
											발송 취소
										</Button>
									</Show>
									<Show when={["failed", "uncertain", "cancelled"].includes(item().status)}>
										<Button
											size="s"
											icon="refresh"
											busy={busy() === "retry"}
											onClick={() => retry(item())}
										>
											다시 보내기
										</Button>
									</Show>
								</div>
							</div>
							<Show when={item().error ?? item().holdReason}>
								{(reason) => (
									<Notice tone={item().status === "queued" ? "neutral" : "warn"}>{reason()}</Notice>
								)}
							</Show>
							<dl class="letter-head panel">
								<dt>보낸 사람</dt>
								<dd class="mono">{item().from}</dd>
								<dt>받는 사람</dt>
								<dd class="mono">{item().to}</dd>
								<dt>종류</dt>
								<dd>{STREAM[item().stream]}</dd>
								<Show when={item().campaignId}>
									<dt>캠페인</dt>
									<dd>
										<A href={`/campaigns/${item().campaignId}`}>{item().campaignName}</A>
									</dd>
								</Show>
								<Show when={item().providerMessageId}>
									<dt>서비스 ID</dt>
									<dd class="mono">{item().providerMessageId}</dd>
								</Show>
							</dl>
						</div>
						<div class="stack">
							<h3>진행</h3>
							<ol class="timeline">
								<li>
									<div>대기열에 추가</div>
									<time title={exactly(item().createdAt)}>{at(item().createdAt)}</time>
								</li>
								<For each={item().attempts}>
									{(attempt) => (
										<li
											classList={{
												good: attempt.outcome === "accepted",
												bad: !!attempt.outcome && !["accepted", "split"].includes(attempt.outcome),
											}}
										>
											<div>
												{attempt.connectionName} ·{" "}
												{attempt.outcome
													? (OUTCOME[attempt.outcome] ?? attempt.outcome)
													: "응답 대기"}
												<Show when={attempt.error}>
													<p>{attempt.error}</p>
												</Show>
											</div>
											<time title={exactly(attempt.startedAt)}>{at(attempt.startedAt)}</time>
										</li>
									)}
								</For>
								<For each={item().events}>
									{(event) => (
										<li classList={{ good: event.type === "delivered", bad: BAD.has(event.type) }}>
											<div>
												{EVENT[event.type] ?? event.type}
												<Show when={event.bot}> (보안 검사로 추정)</Show>
												<Show when={event.detail}>
													<p>{event.detail}</p>
												</Show>
											</div>
											<time title={exactly(event.at)}>{at(event.at)}</time>
										</li>
									)}
								</For>
							</ol>
						</div>
						<div class="stack">
							<h3>내용</h3>
							<div class="panel" style={{ overflow: "hidden" }}>
								<Show when={item().html} fallback={<pre class="snippet">{item().text}</pre>}>
									{(html) => <MailFrame html={html()} title="보낸 메일" />}
								</Show>
							</div>
						</div>
					</div>
				)}
			</Show>
		</Dialog>
	);
}
