import { type Overview as Data, STREAMS, type Stream } from "@shared/types";
import { A } from "@solidjs/router";
import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { count, percent, until } from "../lib/format";
import { HEALTH, STREAM } from "../lib/labels";
import { useQuery } from "../lib/query";
import { Icon, ProviderMark } from "../ui/icons";
import { Badge, LinkButton, Notice, PageHead, Section, Skeleton } from "../ui/kit";
import { CampaignTable } from "./Campaigns";

const COLOR: Record<Stream, string> = {
	transactional: "var(--series-1)",
	marketing: "var(--series-2)",
	cold: "var(--series-3)",
};
const HEIGHT = 190;
const AXIS = 22;
const LEFT = 40;

function niceMax(value: number): number {
	if (value <= 4) return 4;
	const step = 10 ** Math.floor(Math.log10(value));
	for (const factor of [1, 2, 4, 5, 8, 10]) if (value <= step * factor) return step * factor;
	return step * 10;
}

/** Rounded only at the data end; the base sits square on the axis or on the segment below. */
function bar(x: number, y: number, width: number, height: number, top: boolean): string {
	const r = top ? Math.min(4, width / 2, height) : 0;
	return `M${x},${y + height}V${y + r}${r ? `Q${x},${y} ${x + r},${y}` : ""}H${x + width - r}${r ? `Q${x + width},${y} ${x + width},${y + r}` : ""}V${y + height}Z`;
}

function DailyChart(props: { series: Data["series"] }) {
	const [width, setWidth] = createSignal(720);
	const [hover, setHover] = createSignal<number | null>(null);
	let box: HTMLDivElement | undefined;
	onMount(() => {
		if (!box) return;
		const observer = new ResizeObserver(([entry]) =>
			setWidth(Math.max(280, entry.contentRect.width)),
		);
		observer.observe(box);
		onCleanup(() => observer.disconnect());
	});
	const total = (point: Data["series"][number]) =>
		point.transactional + point.marketing + point.cold;
	const max = createMemo(() => niceMax(Math.max(...props.series.map(total))));
	const present = createMemo(() =>
		STREAMS.filter((stream) => props.series.some((point) => point[stream] > 0)),
	);
	const slot = () => (width() - LEFT) / props.series.length;
	const size = () => Math.min(24, slot() * 0.62);
	const scale = (value: number) => (value / max()) * (HEIGHT - 8);
	const day = (value: string) => {
		const [, month, date] = value.split("-");
		return `${Number(month)}.${Number(date)}`;
	};
	const segments = (point: Data["series"][number]) => {
		const list: { stream: Stream; y: number; height: number; top: boolean }[] = [];
		let base = HEIGHT;
		const shown = STREAMS.filter((stream) => point[stream] > 0);
		shown.forEach((stream, i) => {
			const height = Math.max(2, scale(point[stream]));
			// The 2px gap is taken out of the segment, so the stack still ends at the true total.
			list.push({
				stream,
				y: base - height,
				height: Math.max(1, height - (i > 0 ? 2 : 0)),
				top: i === shown.length - 1,
			});
			base -= height;
		});
		return list;
	};
	// Skips labels on narrow screens instead of letting them collide.
	const every = () => Math.ceil(44 / slot());

	return (
		<div class="stack">
			<Show when={present().length > 1}>
				<div class="legend-row">
					<For each={present()}>
						{(stream) => (
							<span class="key">
								<i style={{ background: COLOR[stream] }} />
								{STREAM[stream]}
							</span>
						)}
					</For>
				</div>
			</Show>
			<div class="chart" ref={box} onPointerLeave={() => setHover(null)}>
				<svg
					viewBox={`0 0 ${width()} ${HEIGHT + AXIS}`}
					height={HEIGHT + AXIS}
					role="img"
					aria-label="최근 14일 발송량. 아래 표에서 값을 볼 수 있습니다."
				>
					<For each={[0, 0.5, 1]}>
						{(part) => (
							<>
								<line
									x1={LEFT}
									x2={width()}
									y1={HEIGHT - scale(max() * part)}
									y2={HEIGHT - scale(max() * part)}
									stroke="var(--line)"
								/>
								<text x={LEFT - 8} y={HEIGHT - scale(max() * part) + 4} text-anchor="end">
									{count(max() * part)}
								</text>
							</>
						)}
					</For>
					<For each={props.series}>
						{(point, i) => {
							const x = () => LEFT + slot() * i() + (slot() - size()) / 2;
							return (
								<g>
									<Show when={hover() === i()}>
										<rect
											x={LEFT + slot() * i()}
											y={0}
											width={slot()}
											height={HEIGHT}
											fill="var(--hover)"
											opacity="0.6"
										/>
									</Show>
									<For each={segments(point)}>
										{(part) => (
											<path
												d={bar(x(), part.y, size(), part.height, part.top)}
												fill={COLOR[part.stream]}
											/>
										)}
									</For>
									<Show when={(props.series.length - 1 - i()) % every() === 0}>
										<text x={x() + size() / 2} y={HEIGHT + 17} text-anchor="middle">
											{day(point.day)}
										</text>
									</Show>
									<rect
										x={LEFT + slot() * i()}
										y={0}
										width={slot()}
										height={HEIGHT + AXIS}
										fill="transparent"
										onPointerEnter={() => setHover(i())}
									/>
								</g>
							);
						}}
					</For>
				</svg>
				<Show when={hover() !== null && props.series[hover() ?? 0]}>
					{(point) => (
						<div
							class="tip"
							style={{
								left: `${Math.min(width() - 170, LEFT + slot() * ((hover() ?? 0) + 1))}px`,
								top: "8px",
							}}
						>
							<strong>
								{day(point().day)} · {count(total(point()))}통
							</strong>
							<For each={present()}>
								{(stream) => (
									<div class="key" style={{ display: "flex" }}>
										<i style={{ background: COLOR[stream] }} />
										{STREAM[stream]} {count(point()[stream])}
									</div>
								)}
							</For>
						</div>
					)}
				</Show>
			</div>
			<details>
				<summary class="help">표로 보기</summary>
				<div class="table-wrap">
					<table class="table">
						<thead>
							<tr>
								<th>날짜</th>
								<For each={STREAMS}>{(stream) => <th class="num">{STREAM[stream]}</th>}</For>
							</tr>
						</thead>
						<tbody>
							<For each={props.series}>
								{(point) => (
									<tr>
										<td>{day(point.day)}</td>
										<For each={STREAMS}>
											{(stream) => <td class="num">{count(point[stream])}</td>}
										</For>
									</tr>
								)}
							</For>
						</tbody>
					</table>
				</div>
			</details>
		</div>
	);
}

function Start(props: { setup: Data["setup"] }) {
	const steps = () => [
		{
			done: props.setup.connection,
			title: "발송 서비스 연결",
			text: "Resend API 키를 등록하고 연결을 확인합니다.",
			href: "/connections/new/resend",
			action: "Resend 연결",
		},
		{
			done: props.setup.sender,
			title: "보내는 주소 정하기",
			text: "인증된 도메인을 고르고 앞에 쓸 핸들을 정합니다.",
			href: "/connections",
			action: "주소 추가",
		},
		{
			done: props.setup.campaign,
			title: "CSV 명단으로 발송",
			text: "이름과 이메일이 든 CSV를 올리고, 미리보기를 확인한 뒤 보냅니다.",
			href: "/send",
			action: "CSV 올리기",
		},
	];
	const next = () => steps().findIndex((step) => !step.done);
	return (
		<section class="panel pad">
			<h2>첫 발송까지 세 단계</h2>
			<ol class="checklist">
				<For each={steps()}>
					{(step, i) => (
						<li classList={{ done: step.done }}>
							<span class="mark">
								<Show when={step.done} fallback={i() + 1}>
									<Icon name="check" size={13} />
								</Show>
							</span>
							<div>
								<strong>{step.title}</strong>
								<Show when={!step.done}>
									<p class="help">{step.text}</p>
								</Show>
							</div>
							<Show when={!step.done}>
								<LinkButton
									href={step.href}
									size="s"
									variant={i() === next() ? "primary" : "secondary"}
								>
									{step.action}
								</LinkButton>
							</Show>
						</li>
					)}
				</For>
			</ol>
		</section>
	);
}

export function Overview() {
	const overview = useQuery<Data>(
		() => "/api/overview",
		["messages", "campaigns", "connections", "replies"],
	);
	return (
		<div>
			<PageHead title="현황" />
			<Show
				when={overview.data()}
				fallback={
					overview.error() ? <Notice tone="bad">{overview.error()}</Notice> : <Skeleton rows={6} />
				}
			>
				{(data) => {
					const ready = () =>
						data().setup.connection && data().setup.sender && data().setup.campaign;
					const month = () => data().last30;
					const troubled = () =>
						data().connections.filter(
							(item) => item.health === "failing" || item.health === "cooling",
						);
					return (
						<div class="stack-l">
							<Show when={!ready()}>
								<Start setup={data().setup} />
							</Show>
							<Show when={data().queue.uncertain > 0}>
								<Notice
									tone="warn"
									title={`결과를 모르는 메일 ${count(data().queue.uncertain)}통`}
									action={
										<LinkButton size="s" href="/messages?status=uncertain">
											확인하기
										</LinkButton>
									}
								>
									발송 서비스의 응답을 받지 못했습니다. 중복 발송을 막으려고 자동으로 다시 보내지
									않습니다.
								</Notice>
							</Show>
							<For each={troubled()}>
								{(connection) => (
									<Notice
										tone={connection.health === "failing" ? "bad" : "warn"}
										title={`${connection.name}: ${HEALTH[connection.health].label}`}
										action={
											<LinkButton size="s" href={`/connections/${connection.id}`}>
												열기
											</LinkButton>
										}
									>
										{connection.lastError}
									</Notice>
								)}
							</For>

							<Show when={month().sent > 0 || ready()}>
								<section class="panel pad stack-l">
									<dl class="figures">
										<div>
											<dt>오늘 발송</dt>
											<dd>
												{count(data().today.sent)}
												<small>30일 {count(month().sent)}</small>
											</dd>
										</div>
										<div>
											<dt>대기 중</dt>
											<dd>
												{count(data().queue.queued + data().queue.sending)}
												<small>
													{data().queue.nextAt && data().queue.queued
														? `다음 ${until(data().queue.nextAt ?? 0)}`
														: "없음"}
												</small>
											</dd>
										</div>
										<div>
											<dt>30일 전달률</dt>
											<dd>
												{month().delivered + month().bounced > 0
													? percent(month().delivered, month().sent)
													: "–"}
												<small>
													{month().delivered + month().bounced > 0
														? `${count(month().delivered)}통`
														: "받은 알림 없음"}
												</small>
											</dd>
										</div>
										<div>
											<dt>30일 답장률</dt>
											<dd>
												{percent(month().replied, month().sent)}
												<small>{count(month().replied)}통</small>
											</dd>
										</div>
										<div>
											<dt>30일 반송률</dt>
											<dd>
												{month().delivered + month().bounced > 0
													? percent(month().bounced, month().sent)
													: "–"}
												<small>신고 {count(month().complained)}건</small>
											</dd>
										</div>
									</dl>
									<div class="stack">
										<h2>최근 14일 발송량</h2>
										<DailyChart series={data().series} />
									</div>
								</section>
							</Show>

							<Show when={data().campaigns.length > 0}>
								<Section title="진행 중인 캠페인">
									<CampaignTable campaigns={data().campaigns} />
								</Section>
							</Show>
							<Show when={data().connections.length > 0}>
								<Section title="발송 서비스">
									<div class="panel">
										<For each={data().connections}>
											{(connection) => (
												<A class="conn" href={`/connections/${connection.id}`}>
													<ProviderMark id={connection.provider} size={28} />
													<strong>{connection.name}</strong>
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
						</div>
					);
				}}
			</Show>
		</div>
	);
}
