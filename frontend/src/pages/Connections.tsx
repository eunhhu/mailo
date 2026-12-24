import type { Connection, ProviderInfo } from "@shared/types";
import { A } from "@solidjs/router";
import { For, Show, createSignal } from "solid-js";
import { count } from "../lib/format";
import { HEALTH, STREAM } from "../lib/labels";
import { useQuery } from "../lib/query";
import { ProviderMark } from "../ui/icons";
import { Badge, Button, Notice, PageHead, Section, Skeleton } from "../ui/kit";

/** Resend first: it is the vendor this workspace is built around. */
function ProviderList(props: { providers: ProviderInfo[] }) {
	return (
		<div class="provider-list">
			<For each={props.providers}>
				{(provider) => (
					<A
						href={`/connections/new/${provider.id}`}
						classList={{ lead: provider.id === "resend" }}
					>
						<ProviderMark id={provider.id} size={provider.id === "resend" ? 40 : 34} />
						<div>
							<strong>{provider.label}</strong>
							<p class="help">{provider.tagline}</p>
						</div>
					</A>
				)}
			</For>
		</div>
	);
}

export function Connections() {
	const connections = useQuery<Connection[]>(() => "/api/connections", ["connections", "messages"]);
	const providers = useQuery<ProviderInfo[]>(() => "/api/providers");
	const [adding, setAdding] = createSignal(false);
	const empty = () => connections.data()?.length === 0;
	const label = (id: string) => providers.data()?.find((p) => p.id === id)?.label ?? id;

	return (
		<div>
			<PageHead
				title="발송 서비스"
				sub="메일을 실제로 내보내는 서비스를 연결합니다. 키는 암호화해 저장하고 다시 보여주지 않습니다."
			>
				<Show when={!empty()}>
					<Button
						variant={adding() ? "secondary" : "primary"}
						icon={adding() ? undefined : "plus"}
						onClick={() => setAdding(!adding())}
					>
						{adding() ? "닫기" : "서비스 연결"}
					</Button>
				</Show>
			</PageHead>
			<Show when={connections.error()}>
				<Notice tone="bad">{connections.error()}</Notice>
			</Show>
			<Show when={connections.data()} fallback={<Skeleton />}>
				{(list) => (
					<>
						<Show when={adding() || empty()}>
							<Section title="어떤 서비스를 연결할까요?">
								<Show when={providers.data()} fallback={<Skeleton rows={3} />}>
									{(items) => <ProviderList providers={items()} />}
								</Show>
							</Section>
						</Show>
						<Show when={list().length > 0}>
							<Section title="연결된 서비스">
								<div class="panel">
									<For each={list()}>
										{(connection) => (
											<A class="conn" href={`/connections/${connection.id}`}>
												<ProviderMark id={connection.provider} />
												<div>
													<strong>{connection.name}</strong>
													<p class="help">
														{connection.name === label(connection.provider)
															? ""
															: `${label(connection.provider)} · `}
														{connection.streams.map((stream) => STREAM[stream]).join(", ") ||
															"허용된 메일 없음"}
													</p>
												</div>
												<div class="meta">
													오늘 {count(connection.sentToday)}통
													<Show when={connection.effectiveDailyLimit !== null}>
														{" "}
														/ {count(connection.effectiveDailyLimit ?? 0)}통
													</Show>
												</div>
												<Badge tone={HEALTH[connection.health].tone}>
													{HEALTH[connection.health].label}
												</Badge>
											</A>
										)}
									</For>
								</div>
							</Section>
						</Show>
					</>
				)}
			</Show>
		</div>
	);
}
