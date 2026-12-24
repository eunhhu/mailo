import type { Settings as Workspace } from "@shared/types";
import { For, Show, createSignal } from "solid-js";
import { api } from "../lib/api";
import { setTimezone } from "../lib/format";
import { useQuery } from "../lib/query";
import {
	Button,
	Field,
	Input,
	Notice,
	PageHead,
	Section,
	Select,
	Skeleton,
	Switch,
	useAction,
} from "../ui/kit";

const ZONES = [
	"Asia/Seoul",
	"Asia/Tokyo",
	"Asia/Singapore",
	"Asia/Kolkata",
	"Europe/London",
	"Europe/Berlin",
	"America/New_York",
	"America/Chicago",
	"America/Los_Angeles",
	"Australia/Sydney",
	"UTC",
];

function Form(props: { value: Workspace; onSaved: (value: Workspace) => void }) {
	const [form, setForm] = createSignal<Workspace>({
		...props.value,
		guard: { ...props.value.guard },
	});
	const { busy, run } = useAction();
	const set = (patch: Partial<Workspace>) => setForm((current) => ({ ...current, ...patch }));
	const guard = (patch: Partial<Workspace["guard"]>) =>
		set({ guard: { ...form().guard, ...patch } });
	const save = async () => {
		const saved = await run(
			"save",
			() => api.patch<Workspace>("/api/settings", form()),
			"저장했습니다",
		);
		if (saved) {
			setForm(saved);
			setTimezone(saved.timezone);
			props.onSaved(saved);
		}
	};
	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				void save();
			}}
		>
			<Section title="보내는 회사" sub="마케팅과 콜드 메일의 맨 아래에 들어갑니다.">
				<div class="stack">
					<div class="grid-2">
						<Field label="회사 이름">
							{(id) => (
								<Input id={id} value={form().company} onValue={(company) => set({ company })} />
							)}
						</Field>
						<Field label="주소">
							{(id) => (
								<Input id={id} value={form().address} onValue={(address) => set({ address })} />
							)}
						</Field>
					</div>
					<Field
						label="꼬리말"
						help="{{workspace.company}}, {{workspace.address}}, {{unsubscribe_url}}을 쓸 수 있습니다. 수신거부 링크를 빼면 발송이 막힙니다."
					>
						{(id) => (
							<textarea
								id={id}
								class="textarea"
								style={{ "min-height": "96px" }}
								value={form().footer}
								onInput={(e) => set({ footer: e.currentTarget.value })}
							/>
						)}
					</Field>
					<Switch
						label="제목 앞에 (광고) 붙이기"
						help="새로 만드는 발송의 기본값입니다."
						checked={form().adLabel}
						onChange={(adLabel) => set({ adLabel })}
					/>
				</div>
			</Section>
			<Section
				title="공개 주소"
				sub="인터넷에서 이 서버에 접속하는 https 주소입니다. 원클릭 수신거부, 전달·반송 알림, 열람 추적에 씁니다."
			>
				<div class="stack">
					<Field
						label="주소"
						optional
						help="비워 두어도 발송됩니다. 대신 수신거부 요청이 보내는 주소로 메일이 되어 옵니다."
					>
						{(id) => (
							<Input
								id={id}
								mono
								type="url"
								placeholder="https://mail.company.com"
								value={form().publicUrl}
								onValue={(publicUrl) => set({ publicUrl })}
							/>
						)}
					</Field>
					<div style={{ "max-width": "320px" }}>
						<Field label="시간대" help="하루 한도와 발송 시간을 이 시간대로 계산합니다.">
							{(id) => (
								<Select id={id} value={form().timezone} onValue={(timezone) => set({ timezone })}>
									<For each={[...new Set([form().timezone, ...ZONES])]}>
										{(zone) => <option value={zone}>{zone}</option>}
									</For>
								</Select>
							)}
						</Field>
					</div>
				</div>
			</Section>
			<Section
				title="자동 정지"
				sub="반송이나 신고가 많아지면 캠페인을 스스로 멈춥니다. 도메인 평판이 무너지기 전에 막는 장치입니다."
			>
				<div class="stack">
					<Switch
						label="자동 정지 켜기"
						checked={form().guard.enabled}
						onChange={(enabled) => guard({ enabled })}
					/>
					<Show when={form().guard.enabled}>
						<div class="grid-2">
							<Field label="반송률이 이보다 높으면 (%)">
								{(id) => (
									<Input
										id={id}
										type="number"
										min="0"
										max="100"
										step="0.1"
										value={form().guard.maxBounceRate}
										onValue={(value) => guard({ maxBounceRate: Number(value) })}
									/>
								)}
							</Field>
							<Field label="신고율이 이보다 높으면 (%)">
								{(id) => (
									<Input
										id={id}
										type="number"
										min="0"
										max="100"
										step="0.01"
										value={form().guard.maxComplaintRate}
										onValue={(value) => guard({ maxComplaintRate: Number(value) })}
									/>
								)}
							</Field>
							<Field label="최소 발송 수" help="이만큼 보낸 뒤부터 판단합니다.">
								{(id) => (
									<Input
										id={id}
										type="number"
										min="1"
										step="1"
										value={form().guard.minSample}
										onValue={(value) =>
											guard({ minSample: Math.max(1, Number.parseInt(value, 10) || 1) })
										}
									/>
								)}
							</Field>
						</div>
					</Show>
				</div>
			</Section>
			<Button type="submit" variant="primary" busy={busy() !== null}>
				저장
			</Button>
		</form>
	);
}

function Password() {
	const [current, setCurrent] = createSignal("");
	const [next, setNext] = createSignal("");
	const { busy, run } = useAction();
	const save = async () => {
		if (
			await run(
				"password",
				() => api.post("/api/auth/password", { current: current(), next: next() }),
				"비밀번호를 바꿨습니다. 다른 기기에서는 로그아웃됩니다",
			)
		) {
			setCurrent("");
			setNext("");
		}
	};
	return (
		<Section title="비밀번호">
			<form
				class="stack"
				onSubmit={(e) => {
					e.preventDefault();
					void save();
				}}
			>
				<div class="grid-2">
					<Field label="현재 비밀번호">
						{(id) => (
							<Input
								id={id}
								type="password"
								autocomplete="current-password"
								value={current()}
								onValue={setCurrent}
								required
							/>
						)}
					</Field>
					<Field label="새 비밀번호" help="10자 이상">
						{(id) => (
							<Input
								id={id}
								type="password"
								autocomplete="new-password"
								minlength={10}
								value={next()}
								onValue={setNext}
								required
							/>
						)}
					</Field>
				</div>
				<div>
					<Button type="submit" busy={busy() !== null}>
						비밀번호 바꾸기
					</Button>
				</div>
			</form>
		</Section>
	);
}

export function Settings() {
	const settings = useQuery<Workspace>(() => "/api/settings");
	return (
		<div>
			<PageHead title="설정" />
			<div style={{ "max-width": "760px" }}>
				<Show
					when={settings.data()}
					fallback={
						settings.error() ? <Notice tone="bad">{settings.error()}</Notice> : <Skeleton />
					}
					keyed
				>
					{(value) => <Form value={value} onSaved={() => {}} />}
				</Show>
				<div style={{ "margin-top": "32px" }}>
					<Password />
				</div>
			</div>
		</div>
	);
}
