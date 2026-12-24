import type { Connection, ProviderInfo, VerifyResult } from "@shared/types";
import { useNavigate, useParams } from "@solidjs/router";
import { For, Show, createEffect, createSignal, on } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { api } from "../lib/api";
import { useQuery } from "../lib/query";
import { type FieldValues, ProviderFields, defaults } from "../parts/ProviderFields";
import {
	Badge,
	Button,
	Empty,
	Field,
	Input,
	LinkButton,
	Notice,
	PageHead,
	Skeleton,
	toast,
} from "../ui/kit";

export function ConnectionNew() {
	const params = useParams();
	const navigate = useNavigate();
	const providers = useQuery<ProviderInfo[]>(() => "/api/providers");
	const provider = () => providers.data()?.find((item) => item.id === params.provider);
	const [values, setValues] = createStore<FieldValues>({});
	const [name, setName] = createSignal("");
	const [preset, setPreset] = createSignal<string | null>(null);
	const [result, setResult] = createSignal<VerifyResult | null>(null);
	const [error, setError] = createSignal<string | null>(null);
	const [busy, setBusy] = createSignal<"test" | "save" | null>(null);

	createEffect(
		on(provider, (info) => {
			if (!info) return;
			setValues(reconcile(defaults(info.fields)));
			setName(info.label);
			setPreset(null);
			setResult(null);
		}),
	);
	const change = (key: string, value: string | number | boolean) => {
		setValues(key, value);
		// A result belongs to the exact values it was obtained with.
		setResult(null);
		setError(null);
	};

	const attempt = async (kind: "test" | "save", fn: () => Promise<void>) => {
		if (busy()) return;
		setBusy(kind);
		setError(null);
		try {
			await fn();
		} catch (cause) {
			setError((cause as Error).message);
		} finally {
			setBusy(null);
		}
	};
	const test = () =>
		attempt("test", async () => {
			setResult(
				await api.post<VerifyResult>("/api/connections/test", {
					provider: params.provider,
					values: { ...values },
				}),
			);
		});
	const save = (force: boolean) =>
		attempt("save", async () => {
			const info = provider();
			const connection = await api.post<Connection>("/api/connections", {
				provider: params.provider,
				name: name().trim() || info?.label,
				values: { ...values },
				force,
				ratePerSec: result()?.suggestedRate ?? info?.defaults.ratePerSec,
				dailyLimit: result()?.suggestedDailyLimit ?? info?.defaults.dailyLimit ?? null,
			});
			toast("연결을 저장했습니다");
			navigate(`/connections/${connection.id}`, { replace: true });
		});

	return (
		<Show
			when={provider()}
			fallback={
				<Show when={providers.data()} fallback={<Skeleton />}>
					<Empty
						title="지원하지 않는 서비스입니다"
						action={<LinkButton href="/connections">발송 서비스로</LinkButton>}
					/>
				</Show>
			}
		>
			{(info) => (
				<div>
					<PageHead
						title={`${info().label} 연결`}
						sub={info().tagline}
						back={{ href: "/connections", label: "발송 서비스" }}
					/>
					<div class="aside-layout">
						<form
							class="panel pad stack"
							onSubmit={(e) => {
								e.preventDefault();
								void (result()?.ok ? save(false) : test());
							}}
						>
							<Show when={info().presets}>
								{(presets) => (
									<div class="stack-s">
										<span class="legend">메일 서비스</span>
										<div class="row">
											<For each={presets()}>
												{(item) => (
													<Button
														size="s"
														variant={preset() === item.id ? "primary" : "secondary"}
														aria-pressed={preset() === item.id}
														onClick={() => {
															setPreset(item.id);
															setName(item.label);
															for (const [key, value] of Object.entries(item.values))
																change(key, value);
														}}
													>
														{item.label}
													</Button>
												)}
											</For>
										</div>
										<Show when={presets().find((item) => item.id === preset())?.note}>
											{(note) => <p class="help">{note()}</p>}
										</Show>
									</div>
								)}
							</Show>
							<ProviderFields fields={info().fields} values={values} onChange={change} />
							<Field label="연결 이름" help="계정을 여러 개 연결할 때 구분하는 이름입니다.">
								{(id) => <Input id={id} value={name()} onValue={setName} required />}
							</Field>

							<Show when={error()}>
								<Notice tone="bad">{error()}</Notice>
							</Show>
							<Show when={result()}>
								{(verdict) => (
									<Notice
										tone={verdict().ok ? "good" : "bad"}
										title={verdict().ok ? "연결되었습니다" : "연결하지 못했습니다"}
										action={
											<Show when={!verdict().ok}>
												<Button
													size="s"
													variant="ghost"
													busy={busy() === "save"}
													onClick={() => save(true)}
												>
													그래도 저장
												</Button>
											</Show>
										}
									>
										<div class="stack-s">
											<span>{verdict().message}</span>
											<For each={verdict().domains}>
												{(domain) => (
													<div class="row">
														<span class="mono">{domain.name}</span>
														<Badge tone={domain.verified ? "good" : "warn"}>
															{domain.verified ? "인증됨" : "인증 필요"}
														</Badge>
													</div>
												)}
											</For>
											<For each={verdict().details}>
												{(detail) => (
													<span class="help">
														{detail.label}: {detail.value}
													</span>
												)}
											</For>
										</div>
									</Notice>
								)}
							</Show>
							<div class="row">
								<Show
									when={result()?.ok}
									fallback={
										<Button type="submit" variant="primary" busy={busy() === "test"}>
											연결 테스트
										</Button>
									}
								>
									<Button type="submit" variant="primary" icon="check" busy={busy() === "save"}>
										저장
									</Button>
								</Show>
							</div>
						</form>

						<aside class="stack">
							<Show when={info().keyUrl}>
								<div class="stack-s">
									<h3>키 만들기</h3>
									<p class="sub">키가 없다면 {info().label}에서 먼저 만드세요.</p>
									<a href={info().keyUrl} target="_blank" rel="noreferrer">
										{info().label} 키 화면 열기
									</a>
								</div>
							</Show>
							<div class="stack-s">
								<h3>이 서비스의 규정</h3>
								<p class="sub">{info().policy.note}</p>
								<Show when={info().policy.url}>
									<a href={info().policy.url} target="_blank" rel="noreferrer">
										약관 원문
									</a>
								</Show>
							</div>
						</aside>
					</div>
				</div>
			)}
		</Show>
	);
}
