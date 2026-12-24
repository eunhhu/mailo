import type { Connection, ProviderInfo, Stream } from "@shared/types";
import { Show, createEffect, createSignal } from "solid-js";
import { api } from "../lib/api";
import { STREAM } from "../lib/labels";
import { Button, Checkbox, Dialog, useAction } from "../ui/kit";

/** Turning on a kind of mail the vendor's terms restrict takes an explicit statement from the operator. */
export function PolicyDialog(props: {
	stream: Stream | null;
	connection: Connection;
	provider: ProviderInfo;
	onClose: () => void;
	onEnabled: (connection: Connection) => void;
}) {
	const [agreed, setAgreed] = createSignal(false);
	const { busy, run } = useAction();
	createEffect(() => {
		if (props.stream) setAgreed(false);
	});
	const enable = async () => {
		const stream = props.stream;
		if (!stream) return;
		const updated = await run("enable", () =>
			api.patch<Connection>(`/api/connections/${props.connection.id}`, {
				streams: [...new Set([...props.connection.streams, stream])],
				policyAccepted: true,
			}),
		);
		if (updated) props.onEnabled(updated);
	};
	return (
		<Dialog
			open={props.stream !== null}
			onClose={props.onClose}
			title={`${props.provider.label}로 ${props.stream ? STREAM[props.stream] : ""} 메일 보내기`}
			footer={
				<>
					<Button onClick={props.onClose}>취소</Button>
					<Button variant="primary" disabled={!agreed()} busy={busy() !== null} onClick={enable}>
						허용
					</Button>
				</>
			}
		>
			<div class="stack">
				<p>{props.provider.policy.note}</p>
				<p class="sub">
					어기면 {props.provider.label} 계정이 정지되고, 같은 계정의 다른 메일도 멈출 수 있습니다.{" "}
					<Show when={props.provider.policy.url}>
						<a href={props.provider.policy.url} target="_blank" rel="noreferrer">
							약관 원문
						</a>
					</Show>
				</p>
				<Checkbox checked={agreed()} onChange={setAgreed}>
					<Show
						when={props.provider.policy.cold === "prohibited"}
						fallback="수신 동의를 받은 명단이거나, 약관이 허용하는 발송임을 확인했습니다"
					>
						{props.provider.label}와 별도로 합의해 이 발송을 허락받았습니다
					</Show>
				</Checkbox>
			</div>
		</Dialog>
	);
}
