import type { Connection, ProviderInfo, Sender, Settings } from "@shared/types";
import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { api } from "../../lib/api";
import { count, duration } from "../../lib/format";
import { STREAM, STREAM_HELP, WEEKDAYS } from "../../lib/labels";
import { useQuery } from "../../lib/query";
import { PolicyDialog } from "../../parts/PolicyDialog";
import { SenderForm } from "../../parts/SenderForm";
import { Spacing } from "../../parts/Spacing";
import {
	Button,
	Choice,
	Empty,
	Field,
	Input,
	LinkButton,
	Notice,
	Section,
	Select,
	Skeleton,
	Switch,
	useAction,
} from "../../ui/kit";
import { content, draft, setDraft, source } from "./state";
import { useAnalysis } from "./useAnalysis";

export function SenderStep(props: {
	settings: Settings;
	onSettings: (settings: Settings) => void;
	onBack: () => void;
	onNext: () => void;
}) {
	const connections = useQuery<Connection[]>(() => "/api/connections", ["connections"]);
	const providers = useQuery<ProviderInfo[]>(() => "/api/providers");
	const senders = useQuery<Sender[]>(() => "/api/senders");
	const [adding, setAdding] = createSignal(false);
	const [asking, setAsking] = createSignal(false);
	const [company, setCompany] = createSignal(props.settings.company);
	const [address, setAddress] = createSignal(props.settings.address);
	const { busy, run } = useAction();

	const usable = () => connections.data()?.filter((item) => item.enabled) ?? [];
	const connection = () => usable().find((item) => item.id === draft.connectionId);
	const provider = () => providers.data()?.find((item) => item.id === connection()?.provider);
	const mine = createMemo(() => {
		const current = connection();
		return current
			? (senders.data() ?? []).filter(
					(sender) =>
						sender.connectionIds.length === 0 || sender.connectionIds.includes(current.id),
				)
			: [];
	});
	createEffect(() => {
		if (!connections.data() || !senders.data() || connection()) return;
		// A send started from an earlier one arrives with its sender already chosen.
		const bound = senders.data()?.find((sender) => sender.id === draft.senderId)?.connectionIds;
		const first =
			usable().find((item) => bound?.includes(item.id)) ??
			usable().find((item) => item.provider === "resend") ??
			usable()[0];
		if (first) setDraft("connectionId", first.id);
	});
	createEffect(() => {
		if (!senders.data() || !connection()) return;
		if (!mine().some((sender) => sender.id === draft.senderId))
			setDraft("senderId", mine()[0]?.id ?? null);
	});

	const allowed = (stream: "marketing" | "cold") => connection()?.streams.includes(stream) ?? false;
	const analysis = useAnalysis(() => ({
		...source(true),
		content: content(props.settings.adLabel),
	}));
	const people = () => analysis.data()?.ready ?? 0;
	const openSeconds = () => {
		if (draft.timing === "now") return 86_400;
		const minutes = (clock: string) => {
			const [hour, minute] = clock.split(":").map(Number);
			return hour * 60 + minute;
		};
		return Math.max(0, (minutes(draft.end) - minutes(draft.start)) * 60);
	};
	const estimate = () => {
		const current = connection();
		const info = provider();
		if (!current || !info || !people()) return null;
		const requests = Math.ceil(people() / info.batchSize);
		// Spaced mails leave one by one; without a gap the vendor's request rate is the only brake.
		const each = Math.max(draft.gap + draft.jitter / 2, 1 / current.ratePerSec);
		const seconds = draft.gap > 0 ? (people() - 1) * each : requests / current.ratePerSec;
		const caps = [
			Number.parseInt(draft.dailyLimit, 10) || null,
			current.effectiveDailyLimit,
			draft.gap > 0 ? Math.floor(openSeconds() / each) : null,
		].filter((cap): cap is number => cap !== null);
		const perDay = caps.length ? Math.max(1, Math.min(...caps)) : null;
		if (perDay !== null && people() > perDay)
			return `하루 ${count(perDay)}통씩 ${count(Math.ceil(people() / perDay))}일 걸립니다`;
		if (draft.gap > 0)
			return `${count(people())}명에게 한 통씩, 모두 보내는 데 ${duration(seconds)} 걸립니다`;
		return `${count(people())}명을 ${info.batchSize > 1 ? `요청 ${count(requests)}번에 나눠 ` : ""}${duration(seconds)} 안에 보냅니다`;
	};
	const identified = () =>
		props.settings.company.trim() !== "" && props.settings.address.trim() !== "";

	const next = async () => {
		if (!identified()) {
			const saved = await run("settings", () =>
				api.patch<Settings>("/api/settings", {
					company: company().trim(),
					address: address().trim(),
				}),
			);
			if (!saved) return;
			props.onSettings(saved);
		}
		props.onNext();
	};
	const complete = () =>
		draft.senderId !== null &&
		allowed(draft.stream) &&
		(identified() || (company().trim() !== "" && address().trim() !== "")) &&
		(draft.timing === "now" || draft.days.length > 0);

	return (
		<Show
			when={connections.data() && providers.data() && senders.data()}
			fallback={
				<Show
					when={connections.error() ?? providers.error() ?? senders.error()}
					fallback={<Skeleton />}
				>
					{(message) => (
						<Notice
							tone="bad"
							title="발신 설정을 불러오지 못했습니다"
							action={
								<Button
									size="s"
									onClick={() => {
										void connections.refetch();
										void providers.refetch();
										void senders.refetch();
									}}
								>
									다시 시도
								</Button>
							}
						>
							{message()}
						</Notice>
					)}
				</Show>
			}
		>
			<Show
				when={usable().length > 0}
				fallback={
					<div class="panel">
						<Empty
							title="보낼 서비스를 먼저 연결하세요"
							action={
								<LinkButton href="/connections/new/resend" variant="primary">
									Resend 연결
								</LinkButton>
							}
						>
							API 키를 등록하고 돌아오면 됩니다. 올린 명단과 내용은 그대로 남아 있습니다.
						</Empty>
					</div>
				}
			>
				<div style={{ "max-width": "820px" }}>
					<Section title="보내는 주소">
						<div class="stack">
							<Show when={usable().length > 1}>
								<div style={{ "max-width": "320px" }}>
									<Field label="발송 서비스">
										{(id) => (
											<Select
												id={id}
												value={draft.connectionId ?? ""}
												onValue={(value) => {
													setDraft({ connectionId: value, senderId: null });
													setAdding(false);
												}}
											>
												<For each={usable()}>
													{(item) => <option value={item.id}>{item.name}</option>}
												</For>
											</Select>
										)}
									</Field>
								</div>
							</Show>
							<Show when={mine().length > 0}>
								<Choice
									name="보내는 주소"
									value={draft.senderId ?? ""}
									onChange={(id) => setDraft("senderId", id)}
									options={mine().map((sender) => ({
										value: sender.id,
										label: sender.name || sender.email,
										help: sender.email,
									}))}
								/>
							</Show>
							<Show
								when={adding() || mine().length === 0}
								fallback={
									<div>
										<Button size="s" icon="plus" onClick={() => setAdding(true)}>
											다른 도메인이나 핸들로 보내기
										</Button>
									</div>
								}
							>
								<Show when={connection() && provider()} keyed>
									{(info) => (
										<div class="panel pad">
											<SenderForm
												connection={connection() as Connection}
												provider={info}
												submitLabel="이 주소로 보내기"
												onCancel={mine().length > 0 ? () => setAdding(false) : undefined}
												onSaved={async (sender) => {
													await senders.refetch();
													setDraft("senderId", sender.id);
													setAdding(false);
												}}
											/>
										</div>
									)}
								</Show>
							</Show>
						</div>
					</Section>

					<Section title="어떤 메일인가요?">
						<div class="stack">
							<Choice
								name="메일 종류"
								value={draft.stream}
								onChange={(stream) => setDraft("stream", stream)}
								options={(["marketing", "cold"] as const).map((stream) => ({
									value: stream,
									label: STREAM[stream],
									help: STREAM_HELP[stream],
								}))}
							/>
							<Show when={connection() && !allowed(draft.stream)}>
								<Notice
									tone="warn"
									title={`${connection()?.name}에서 ${STREAM[draft.stream]} 메일이 꺼져 있습니다`}
									action={
										<Button size="s" onClick={() => setAsking(true)}>
											조건 보고 켜기
										</Button>
									}
								>
									{provider()?.policy.note}
								</Notice>
							</Show>
							<Switch
								label="제목 앞에 (광고) 붙이기"
								help="한국에서 받는 광고성 메일에는 표시해야 합니다. 거래나 업무 안내라면 끄세요."
								checked={draft.adLabel ?? props.settings.adLabel}
								onChange={(on) => setDraft("adLabel", on)}
							/>
						</div>
					</Section>

					<Section title="언제 보낼까요?" sub={estimate() ?? undefined}>
						<div class="stack">
							<Choice
								name="발송 시점"
								value={draft.timing}
								onChange={(timing) => setDraft("timing", timing)}
								options={[
									{ value: "now", label: "바로 보내기", help: "발송을 누르면 곧바로 시작합니다." },
									{
										value: "window",
										label: "정한 시간에만",
										help: "시간이 지나면 멈췄다가 다음 시간에 이어 보냅니다.",
									},
								]}
							/>
							<Show when={draft.timing === "window"}>
								<div class="row" style={{ gap: "18px" }}>
									<div class="days" role="group" aria-label="요일">
										<For each={[1, 2, 3, 4, 5, 6, 0]}>
											{(day) => (
												<button
													type="button"
													aria-pressed={draft.days.includes(day)}
													aria-label={`${WEEKDAYS[day]}요일`}
													onClick={() =>
														setDraft("days", (days) =>
															days.includes(day)
																? days.filter((item) => item !== day)
																: [...days, day],
														)
													}
												>
													{WEEKDAYS[day]}
												</button>
											)}
										</For>
									</div>
									<div class="row">
										<Input
											type="time"
											aria-label="시작 시각"
											value={draft.start}
											onValue={(value) => setDraft("start", value)}
											style={{ width: "auto" }}
										/>
										<span>부터</span>
										<Input
											type="time"
											aria-label="끝 시각"
											value={draft.end}
											onValue={(value) => setDraft("end", value)}
											style={{ width: "auto" }}
										/>
										<span>까지</span>
									</div>
								</div>
							</Show>
							<Spacing
								gap={draft.gap}
								jitter={draft.jitter}
								batchSize={provider()?.batchSize}
								onChange={(gap, jitter) => setDraft({ gap, jitter })}
							/>
							<div style={{ "max-width": "320px" }}>
								<Field label="하루 최대" optional help="비우면 서비스 한도까지 보냅니다.">
									{(id) => (
										<Input
											id={id}
											type="number"
											min="1"
											step="1"
											placeholder="제한 없음"
											value={draft.dailyLimit}
											onValue={(value) => setDraft("dailyLimit", value)}
										/>
									)}
								</Field>
							</div>
						</div>
					</Section>

					<Show when={!identified()}>
						<Section title="보내는 회사" sub="메일 맨 아래에 들어갑니다. 한 번만 적으면 됩니다.">
							<div class="grid-2">
								<Field label="회사 이름">
									{(id) => (
										<Input
											id={id}
											value={company()}
											onValue={setCompany}
											autocomplete="organization"
										/>
									)}
								</Field>
								<Field label="주소">
									{(id) => (
										<Input
											id={id}
											value={address()}
											onValue={setAddress}
											autocomplete="street-address"
										/>
									)}
								</Field>
							</div>
						</Section>
					</Show>
				</div>
				<Show when={connection() && provider()} keyed>
					{(info) => (
						<PolicyDialog
							stream={asking() ? draft.stream : null}
							connection={connection() as Connection}
							provider={info}
							onClose={() => setAsking(false)}
							onEnabled={async () => {
								setAsking(false);
								await connections.refetch();
							}}
						/>
					)}
				</Show>
			</Show>
			<div class="flow-foot">
				<Button variant="ghost" size="l" icon="left" onClick={props.onBack}>
					내용
				</Button>
				<Button
					variant="primary"
					size="l"
					disabled={!complete()}
					busy={busy() !== null}
					onClick={next}
				>
					다음: 확인
				</Button>
			</div>
		</Show>
	);
}
