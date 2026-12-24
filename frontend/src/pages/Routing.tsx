import {
	type Connection,
	RECIPIENT_PROVIDERS,
	type Route,
	type RouteStrategy,
	type RouteTrace,
	STREAMS,
	type Sender,
	type Stream,
} from "@shared/types";
import { For, Show, createEffect, createSignal, on } from "solid-js";
import { api } from "../lib/api";
import { until } from "../lib/format";
import { STREAM } from "../lib/labels";
import { useQuery } from "../lib/query";
import { TagInput } from "../parts/TagInput";
import { Icon, ProviderMark } from "../ui/icons";
import {
	Badge,
	Button,
	Checkbox,
	Choice,
	Dialog,
	Empty,
	Field,
	IconButton,
	Input,
	LinkButton,
	Menu,
	Notice,
	PageHead,
	Section,
	Select,
	Skeleton,
	Switch,
	confirm,
	useAction,
} from "../ui/kit";

const STRATEGY: Record<RouteStrategy, { label: string; help: string }> = {
	priority: { label: "순서대로", help: "첫 번째로 보내고, 막히면 다음 서비스로 넘깁니다." },
	weighted: { label: "비율로", help: "정한 비율만큼 나눠 보냅니다." },
	balanced: { label: "고르게", help: "오늘 가장 적게 쓴 서비스부터 씁니다." },
};
type Draft = Omit<Route, "id" | "position">;
const BLANK: Draft = { name: "", enabled: true, match: {}, strategy: "priority", targets: [] };

function toggle<T>(list: T[] | undefined, value: T, on: boolean): T[] {
	return on ? [...(list ?? []), value] : (list ?? []).filter((item) => item !== value);
}

function RouteDrawer(props: {
	route: Route | "new" | null;
	connections: Connection[];
	senders: Sender[];
	onClose: () => void;
	onSaved: () => void;
}) {
	const [form, setForm] = createSignal<Draft>(BLANK);
	const [error, setError] = createSignal<string | null>(null);
	const [busy, setBusy] = createSignal(false);
	createEffect(
		on(
			() => props.route,
			(route) => {
				setError(null);
				setForm(
					route && route !== "new"
						? { ...route, match: { ...route.match }, targets: [...route.targets] }
						: {
								...BLANK,
								targets: props.connections
									.slice(0, 1)
									.map((item) => ({ connectionId: item.id, weight: 1 })),
							},
				);
			},
		),
	);
	const match = (patch: Partial<Route["match"]>) =>
		setForm((current) => ({ ...current, match: { ...current.match, ...patch } }));
	const targets = (next: Route["targets"]) => setForm((current) => ({ ...current, targets: next }));
	const connection = (id: string) => props.connections.find((item) => item.id === id);
	const spare = () =>
		props.connections.filter(
			(item) => !form().targets.some((target) => target.connectionId === item.id),
		);
	const move = (from: number, to: number) => {
		const next = [...form().targets];
		next.splice(to, 0, ...next.splice(from, 1));
		targets(next);
	};
	const save = async () => {
		if (busy()) return;
		setBusy(true);
		setError(null);
		try {
			const { name, enabled, match: rules, strategy, targets: list } = form();
			const body = { name, enabled, match: rules, strategy, targets: list };
			await (props.route && props.route !== "new"
				? api.put(`/api/routes/${props.route.id}`, body)
				: api.post("/api/routes", body));
			props.onSaved();
			props.onClose();
		} catch (cause) {
			setError((cause as Error).message);
		} finally {
			setBusy(false);
		}
	};
	return (
		<Dialog
			open={props.route !== null}
			onClose={props.onClose}
			title={props.route === "new" ? "규칙 만들기" : "규칙 수정"}
			side
			footer={
				<Button variant="primary" busy={busy()} onClick={save}>
					저장
				</Button>
			}
		>
			<div class="stack-l">
				<Field label="규칙 이름">
					{(id) => (
						<Input
							id={id}
							value={form().name}
							onValue={(name) => setForm((current) => ({ ...current, name }))}
							placeholder="네이버로 가는 마케팅 메일"
						/>
					)}
				</Field>
				<div class="stack">
					<div>
						<h3>이런 메일이면</h3>
						<p class="help">
							고른 조건을 모두 만족할 때 이 규칙을 씁니다. 비워 둔 조건은 따지지 않습니다.
						</p>
					</div>
					<div class="stack-s">
						<span class="legend">종류</span>
						<div class="row" style={{ gap: "16px" }}>
							<For each={STREAMS}>
								{(stream) => (
									<Checkbox
										checked={form().match.streams?.includes(stream) ?? false}
										onChange={(on) => match({ streams: toggle(form().match.streams, stream, on) })}
									>
										{STREAM[stream]}
									</Checkbox>
								)}
							</For>
						</div>
					</div>
					<div class="stack-s">
						<span class="legend">받는 사람의 메일 서비스</span>
						<div class="row" style={{ gap: "10px 16px" }}>
							<For each={Object.entries(RECIPIENT_PROVIDERS)}>
								{([id, label]) => (
									<Checkbox
										checked={form().match.recipientProviders?.includes(id) ?? false}
										onChange={(on) =>
											match({ recipientProviders: toggle(form().match.recipientProviders, id, on) })
										}
									>
										{label}
									</Checkbox>
								)}
							</For>
						</div>
					</div>
					<Field label="받는 도메인" optional>
						{(id) => (
							<TagInput
								id={id}
								value={form().match.recipientDomains ?? []}
								options={[]}
								placeholder="company.com 입력하고 Enter"
								onChange={(recipientDomains) => match({ recipientDomains })}
							/>
						)}
					</Field>
					<Field label="메일 태그" optional help="API로 보낼 때 붙인 tags와 비교합니다.">
						{(id) => (
							<TagInput
								id={id}
								value={form().match.tags ?? []}
								options={[]}
								onChange={(tags) => match({ tags })}
							/>
						)}
					</Field>
					<Show when={props.senders.length > 1}>
						<div class="stack-s">
							<span class="legend">발신 주소</span>
							<For each={props.senders}>
								{(sender) => (
									<Checkbox
										checked={form().match.senderIds?.includes(sender.id) ?? false}
										onChange={(on) =>
											match({ senderIds: toggle(form().match.senderIds, sender.id, on) })
										}
									>
										<span class="mono">{sender.email}</span>
									</Checkbox>
								)}
							</For>
						</div>
					</Show>
				</div>
				<div class="stack">
					<h3>이 서비스로 보내기</h3>
					<Choice
						name="나누는 방법"
						value={form().strategy}
						onChange={(strategy) => setForm((current) => ({ ...current, strategy }))}
						options={(Object.keys(STRATEGY) as RouteStrategy[]).map((value) => ({
							value,
							...STRATEGY[value],
						}))}
					/>
					<div class="panel">
						<For each={form().targets}>
							{(target, i) => (
								<div
									class="conn"
									style={{
										"grid-template-columns": "auto minmax(0, 1fr) auto",
										padding: "10px 12px",
									}}
								>
									<ProviderMark id={connection(target.connectionId)?.provider ?? ""} size={26} />
									<span>{connection(target.connectionId)?.name ?? "삭제된 서비스"}</span>
									<div class="row">
										<Show when={form().strategy === "weighted"}>
											<Input
												type="number"
												min="0"
												aria-label="비율"
												value={target.weight}
												style={{ width: "72px", "min-height": "32px" }}
												onChange={(e) =>
													targets(
														form().targets.map((item, n) =>
															n === i()
																? {
																		...item,
																		weight: Math.max(0, Number(e.currentTarget.value) || 0),
																	}
																: item,
														),
													)
												}
											/>
										</Show>
										<Show when={form().strategy === "priority"}>
											<IconButton
												icon="up"
												label="위로"
												disabled={i() === 0}
												onClick={() => move(i(), i() - 1)}
											/>
											<IconButton
												icon="down"
												label="아래로"
												disabled={i() === form().targets.length - 1}
												onClick={() => move(i(), i() + 1)}
											/>
										</Show>
										<IconButton
											icon="x"
											label="빼기"
											onClick={() => targets(form().targets.filter((_, n) => n !== i()))}
										/>
									</div>
								</div>
							)}
						</For>
					</div>
					<Show when={spare().length > 0}>
						<Select
							aria-label="서비스 추가"
							value=""
							onValue={(id) => id && targets([...form().targets, { connectionId: id, weight: 1 }])}
						>
							<option value="">서비스 추가…</option>
							<For each={spare()}>{(item) => <option value={item.id}>{item.name}</option>}</For>
						</Select>
					</Show>
				</div>
				<Show when={error()}>
					<Notice tone="bad">{error()}</Notice>
				</Show>
			</div>
		</Dialog>
	);
}

function Simulator(props: { senders: Sender[]; connections: Connection[]; version: unknown }) {
	const vendor = (id: string) => props.connections.find((item) => item.id === id)?.provider ?? "";
	const [to, setTo] = createSignal("someone@naver.com");
	const [stream, setStream] = createSignal<Stream>("marketing");
	const [senderId, setSenderId] = createSignal("");
	const [result, setResult] = createSignal<{
		trace: RouteTrace;
		share: Record<string, number>;
	} | null>(null);
	const [error, setError] = createSignal<string | null>(null);
	let ticket = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	// Re-runs as the question or the rules change, so there is no button to forget.
	createEffect(
		on([to, stream, senderId, () => props.version], () => {
			clearTimeout(timer);
			if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to().trim())) return setResult(null);
			timer = setTimeout(async () => {
				const mine = ++ticket;
				try {
					const next = await api.post<{ trace: RouteTrace; share: Record<string, number> }>(
						"/api/routes/simulate",
						{
							stream: stream(),
							to: to().trim(),
							tags: [],
							senderId: senderId() || null,
							campaignId: null,
						},
					);
					if (mine !== ticket) return;
					setResult(next);
					setError(null);
				} catch (cause) {
					if (mine === ticket) setError((cause as Error).message);
				}
			}, 250);
		}),
	);
	return (
		<div class="panel pad stack">
			<div class="grid-2">
				<Field label="받는 사람">
					{(id) => <Input id={id} mono value={to()} onValue={setTo} />}
				</Field>
				<Field label="종류">
					{(id) => (
						<Select id={id} value={stream()} onValue={(value) => setStream(value as Stream)}>
							<For each={STREAMS}>{(item) => <option value={item}>{STREAM[item]}</option>}</For>
						</Select>
					)}
				</Field>
			</div>
			<Show when={props.senders.length > 0}>
				<Field label="발신 주소">
					{(id) => (
						<Select id={id} value={senderId()} onValue={setSenderId}>
							<option value="">아무 주소나</option>
							<For each={props.senders}>
								{(sender) => <option value={sender.id}>{sender.email}</option>}
							</For>
						</Select>
					)}
				</Field>
			</Show>
			<Show when={error()}>
				<Notice tone="bad">{error()}</Notice>
			</Show>
			<Show when={result()}>
				{(plan) => (
					<div class="stack">
						<p>
							<strong>
								{plan().trace.routeId
									? `‘${plan().trace.routeName}’ 규칙`
									: "맞는 규칙이 없어 모든 서비스를 순서대로"}
							</strong>
							<Show when={plan().trace.routeId}>을 씁니다.</Show>
							<Show when={!plan().trace.routeId}> 씁니다.</Show>
						</p>
						<ol class="lanes">
							<For
								each={plan().trace.candidates}
								fallback={
									<li class="error-text">
										지금 보낼 수 있는 서비스가 없습니다.{" "}
										{plan().trace.retryAt
											? `${until(plan().trace.retryAt ?? 0)} 다시 시도합니다.`
											: ""}
									</li>
								}
							>
								{(item, i) => (
									<li class="lane">
										<ProviderMark id={vendor(item.connectionId)} size={20} />
										<span>{item.name}</span>
										<span class="help">
											{plan().trace.strategy === "priority"
												? i() === 0
													? "먼저 사용"
													: `${i()}번째 예비`
												: `${Math.round((plan().share[item.connectionId] ?? 0) * 100)}%`}
										</span>
										<Show when={plan().trace.strategy !== "priority"}>
											<span class="bar">
												<i style={{ width: `${(plan().share[item.connectionId] ?? 0) * 100}%` }} />
											</span>
										</Show>
									</li>
								)}
							</For>
							<For each={plan().trace.excluded}>
								{(item) => (
									<li class="lane out">
										<Icon name="block" size={16} />
										<span>{item.name}</span>
										<span class="help">{item.reason}</span>
									</li>
								)}
							</For>
						</ol>
						<Show when={plan().trace.rules.length > 0}>
							<details>
								<summary class="help">규칙을 따져 본 순서</summary>
								<ul class="stack-s" style={{ "margin-top": "8px" }}>
									<For each={plan().trace.rules}>
										{(rule) => (
											<li class="row between">
												<span>{rule.name}</span>
												<Badge tone={rule.matched ? "good" : "neutral"}>{rule.reason}</Badge>
											</li>
										)}
									</For>
								</ul>
							</details>
						</Show>
					</div>
				)}
			</Show>
		</div>
	);
}

export function Routing() {
	const routes = useQuery<Route[]>(() => "/api/routes");
	const connections = useQuery<Connection[]>(() => "/api/connections", ["connections"]);
	const senders = useQuery<Sender[]>(() => "/api/senders");
	const [editing, setEditing] = createSignal<Route | "new" | null>(null);
	const { run } = useAction();
	const name = (id: string) => connections.data()?.find((item) => item.id === id);
	const total = (route: Route) =>
		route.targets.reduce((sum, target) => sum + target.weight, 0) || 1;

	const conditions = (route: Route) => {
		const { match } = route;
		const parts = [
			match.streams?.length ? match.streams.map((item) => STREAM[item]).join(", ") : "",
			match.recipientProviders?.length
				? `받는 곳 ${match.recipientProviders.map((id) => RECIPIENT_PROVIDERS[id] ?? id).join(", ")}`
				: "",
			match.recipientDomains?.length
				? match.recipientDomains.map((domain) => `@${domain}`).join(", ")
				: "",
			match.tags?.length ? `태그 ${match.tags.join(", ")}` : "",
			match.senderIds?.length
				? match.senderIds
						.map((id) => senders.data()?.find((item) => item.id === id)?.email ?? "삭제된 주소")
						.join(", ")
				: "",
		].filter(Boolean);
		return parts.length ? parts.join(" · ") : "모든 메일";
	};
	const move = async (from: number, to: number) => {
		const list = [...(routes.data() ?? [])];
		list.splice(to, 0, ...list.splice(from, 1));
		const next = await run("order", () =>
			api.post<Route[]>("/api/routes/reorder", { ids: list.map((item) => item.id) }),
		);
		if (next) routes.mutate(next);
	};
	const flip = async (route: Route, enabled: boolean) => {
		const { id, position, ...rest } = route;
		await run(id, () => api.put(`/api/routes/${id}`, { ...rest, enabled }));
		await routes.refetch();
	};
	const remove = async (route: Route) => {
		if (
			!(await confirm({
				title: `‘${route.name}’ 규칙을 삭제할까요?`,
				body: "이 규칙을 쓰던 메일은 아래 규칙이나 기본 순서를 따릅니다. 되돌릴 수 없습니다.",
				action: "삭제",
				danger: true,
			}))
		)
			return;
		await run("remove", () => api.del(`/api/routes/${route.id}`), "삭제했습니다");
		await routes.refetch();
	};

	return (
		<div>
			<PageHead
				title="라우팅"
				sub="어떤 메일을 어느 서비스로 보낼지 정합니다. 위에서부터 처음 맞는 규칙 하나만 씁니다."
			>
				<Button
					variant="primary"
					icon="plus"
					disabled={!connections.data()?.length}
					onClick={() => setEditing("new")}
				>
					규칙 만들기
				</Button>
			</PageHead>
			<Show
				when={routes.data() && connections.data()}
				fallback={routes.error() ? <Notice tone="bad">{routes.error()}</Notice> : <Skeleton />}
			>
				<Section title="규칙">
					<div class="panel">
						<For
							each={routes.data()}
							fallback={
								<Show
									when={connections.data()?.length}
									fallback={
										<Empty
											title="연결된 서비스가 없습니다"
											action={<LinkButton href="/connections">발송 서비스 연결</LinkButton>}
										/>
									}
								>
									<Empty title="규칙 없이도 발송됩니다">
										연결한 순서대로 서비스를 쓰고, 막히면 다음으로 넘어갑니다. 서비스를 나눠 쓰고
										싶을 때 규칙을 만드세요.
									</Empty>
								</Show>
							}
						>
							{(route, i) => (
								<div class="rule" classList={{ off: !route.enabled }}>
									<div class="order">
										<button
											type="button"
											aria-label="위로"
											disabled={i() === 0}
											onClick={() => move(i(), i() - 1)}
										>
											<Icon name="up" size={14} />
										</button>
										<span class="help">{i() + 1}</span>
										<button
											type="button"
											aria-label="아래로"
											disabled={i() === (routes.data()?.length ?? 0) - 1}
											onClick={() => move(i(), i() + 1)}
										>
											<Icon name="down" size={14} />
										</button>
									</div>
									<div>
										<button type="button" class="link-btn" onClick={() => setEditing(route)}>
											{route.name}
										</button>
										<p class="help">{conditions(route)}</p>
									</div>
									<div class="lanes">
										<span class="help">{STRATEGY[route.strategy].label}</span>
										<For each={route.targets}>
											{(target) => (
												<div class="lane">
													<ProviderMark id={name(target.connectionId)?.provider ?? ""} size={20} />
													<span>{name(target.connectionId)?.name ?? "삭제된 서비스"}</span>
													<Show when={route.strategy === "weighted"}>
														<span class="help">
															{Math.round((target.weight / total(route)) * 100)}%
														</span>
														<span class="bar">
															<i style={{ width: `${(target.weight / total(route)) * 100}%` }} />
														</span>
													</Show>
												</div>
											)}
										</For>
									</div>
									<div class="row">
										<Switch
											label={`${route.name} 사용`}
											hideLabel
											checked={route.enabled}
											onChange={(on) => flip(route, on)}
										/>
										<Menu
											label={`${route.name} 더 보기`}
											items={[
												{ label: "수정", icon: "pen", onSelect: () => setEditing(route) },
												{
													label: "삭제",
													icon: "trash",
													danger: true,
													onSelect: () => void remove(route),
												},
											]}
										/>
									</div>
								</div>
							)}
						</For>
					</div>
				</Section>
				<Show when={connections.data()?.length}>
					<Section
						title="미리 확인"
						sub="실제 발송과 같은 계산으로 어디로 나갈지 보여줍니다. 메일은 보내지 않습니다."
					>
						<Simulator
							senders={senders.data() ?? []}
							connections={connections.data() ?? []}
							version={[routes.data(), connections.data()]}
						/>
					</Section>
				</Show>
			</Show>
			<RouteDrawer
				route={editing()}
				connections={connections.data() ?? []}
				senders={senders.data() ?? []}
				onClose={() => setEditing(null)}
				onSaved={() => void routes.refetch()}
			/>
		</div>
	);
}
