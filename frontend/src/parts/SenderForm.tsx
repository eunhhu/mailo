import type { Connection, ProviderDomain, ProviderInfo, Sender } from "@shared/types";
import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { api } from "../lib/api";
import { useQuery } from "../lib/query";
import { Button, Field, Input, Notice, Select } from "../ui/kit";

/**
 * Picks a From address for one connection. When the vendor can list verified domains the address is
 * a handle plus a domain, so an address the vendor would refuse can't be typed in the first place.
 */
export function SenderForm(props: {
	connection: Connection;
	provider: ProviderInfo;
	sender?: Sender;
	submitLabel?: string;
	onSaved: (sender: Sender) => void;
	onCancel?: () => void;
}) {
	const [handle, domainPart] = (props.sender?.email ?? "").split("@");
	const [name, setName] = createSignal(props.sender?.name ?? "");
	const [local, setLocal] = createSignal(handle ?? "");
	const [domain, setDomain] = createSignal(domainPart ?? "");
	const [address, setAddress] = createSignal(props.sender?.email ?? "");
	const [replyTo, setReplyTo] = createSignal(props.sender?.replyTo ?? "");
	const [error, setError] = createSignal<string | null>(null);
	const [busy, setBusy] = createSignal(false);

	const domains = useQuery<ProviderDomain[]>(() =>
		props.provider.managesDomains ? `/api/connections/${props.connection.id}/domains` : null,
	);
	const verified = createMemo(() => {
		const listed =
			domains
				.data()
				?.filter((item) => item.verified)
				.map((item) => item.name) ?? [];
		const known =
			props.connection.verifyInfo?.domains
				?.filter((item) => item.verified)
				.map((item) => item.name) ?? [];
		return [...new Set([...listed, ...known])];
	});
	createEffect(() => {
		if (!domain() && verified().length > 0) setDomain(verified()[0]);
	});
	const picks = () => verified().length > 0 && (!props.sender || verified().includes(domainPart));

	const onLocal = (value: string) => {
		// Someone pasting a whole address means that address, not a handle with an @ in it.
		const [left, right] = value.split("@");
		setLocal(left.trim());
		if (right && verified().includes(right.trim().toLowerCase()))
			setDomain(right.trim().toLowerCase());
	};

	const save = async () => {
		if (busy()) return;
		const email = picks() ? `${local()}@${domain()}` : address().trim();
		if (picks() && !local()) return setError("@ 앞에 쓸 핸들을 입력하세요");
		setBusy(true);
		setError(null);
		try {
			const body = { name: name(), email, replyTo: replyTo().trim() || null };
			const saved = props.sender
				? await api.put<Sender>(`/api/senders/${props.sender.id}`, body)
				: await api.post<Sender>("/api/senders", { ...body, connectionIds: [props.connection.id] });
			props.onSaved(saved);
		} catch (cause) {
			setError((cause as Error).message);
		} finally {
			setBusy(false);
		}
	};

	return (
		<form
			class="stack"
			onSubmit={(e) => {
				e.preventDefault();
				void save();
			}}
		>
			<div class="stack">
				<Field label="보내는 이름" help="받은편지함에 표시됩니다.">
					{(id) => (
						<Input
							id={id}
							value={name()}
							onValue={setName}
							placeholder="홍길동 (회사명)"
							required
						/>
					)}
				</Field>
				<Show
					when={picks()}
					fallback={
						<Field
							label="보내는 주소"
							help={
								props.provider.managesDomains ? "인증된 도메인의 주소만 발송됩니다." : undefined
							}
						>
							{(id) => (
								<Input
									id={id}
									mono
									type="email"
									value={address()}
									onValue={setAddress}
									placeholder="hello@company.com"
									required
								/>
							)}
						</Field>
					}
				>
					<Field label="보내는 주소">
						{(id) => (
							<div class="affix">
								<Input
									id={id}
									mono
									value={local()}
									onValue={onLocal}
									placeholder="hello"
									autocapitalize="none"
									spellcheck={false}
									required
								/>
								<Select value={domain()} onValue={setDomain} aria-label="도메인">
									<For each={verified()}>{(item) => <option value={item}>@{item}</option>}</For>
								</Select>
							</div>
						)}
					</Field>
				</Show>
			</div>
			<Field
				label="회신 받을 주소"
				optional
				help="비우면 보내는 주소로 답장이 옵니다. 그 주소에 메일함이 없다면 실제로 읽는 주소를 적으세요."
			>
				{(id) => (
					<Input
						id={id}
						mono
						type="email"
						value={replyTo()}
						onValue={setReplyTo}
						placeholder="me@company.com"
					/>
				)}
			</Field>
			<Show when={!picks() && props.provider.testSender && !props.sender}>
				<Notice
					tone="neutral"
					title="인증된 도메인이 아직 없습니다"
					action={
						<Button
							size="s"
							onClick={() => {
								setAddress(props.provider.testSender?.email ?? "");
								if (!name()) setName("Mailo 시험");
							}}
						>
							시험 주소 쓰기
						</Button>
					}
				>
					{props.provider.testSender?.note}
				</Notice>
			</Show>
			<Show when={error()}>
				<Notice tone="bad">{error()}</Notice>
			</Show>
			<div class="row">
				<Button type="submit" variant="primary" busy={busy()}>
					{props.submitLabel ?? "저장"}
				</Button>
				<Show when={props.onCancel}>
					<Button variant="ghost" onClick={() => props.onCancel?.()}>
						취소
					</Button>
				</Show>
			</div>
		</form>
	);
}
