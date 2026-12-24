import type { Session } from "@shared/types";
import { type JSX, Show, createSignal } from "solid-js";
import { api } from "../lib/api";
import { Mark } from "../ui/icons";
import { Button, Field, Input, Notice } from "../ui/kit";

function Envelope(props: {
	title: string;
	sub: string;
	error: string | null;
	onSubmit: () => void;
	children: JSX.Element;
}) {
	return (
		<div class="gate">
			<main class="envelope">
				<div class="airmail" />
				<form
					onSubmit={(e) => {
						e.preventDefault();
						props.onSubmit();
					}}
				>
					<Mark size={34} />
					<div>
						<h1>{props.title}</h1>
						<p class="sub">{props.sub}</p>
					</div>
					{props.children}
					<Show when={props.error}>
						<Notice tone="bad">{props.error}</Notice>
					</Show>
				</form>
			</main>
		</div>
	);
}

function useSubmit(onDone: (user: Session) => void) {
	const [error, setError] = createSignal<string | null>(null);
	const [busy, setBusy] = createSignal(false);
	const submit = async (path: string, body: unknown) => {
		if (busy()) return;
		setBusy(true);
		setError(null);
		try {
			onDone(await api.post<Session>(path, body));
		} catch (cause) {
			setError((cause as Error).message);
		} finally {
			setBusy(false);
		}
	};
	return { error, setError, busy, submit };
}

export function Login(props: { onDone: (user: Session) => void }) {
	const [username, setUsername] = createSignal("");
	const [password, setPassword] = createSignal("");
	const { error, busy, submit } = useSubmit(props.onDone);
	document.title = "로그인 · Mailo";
	return (
		<Envelope
			title="Mailo에 로그인"
			sub="아이디와 비밀번호를 입력하세요."
			error={error()}
			onSubmit={() => submit("/api/auth/login", { username: username(), password: password() })}
		>
			<Field label="아이디">
				{(id) => (
					<Input
						id={id}
						name="username"
						autocomplete="username"
						autocapitalize="none"
						autofocus
						required
						value={username()}
						onValue={setUsername}
					/>
				)}
			</Field>
			<Field label="비밀번호">
				{(id) => (
					<Input
						id={id}
						name="password"
						type="password"
						autocomplete="current-password"
						required
						value={password()}
						onValue={setPassword}
					/>
				)}
			</Field>
			<Button type="submit" variant="primary" size="l" busy={busy()}>
				로그인
			</Button>
		</Envelope>
	);
}

export function Setup(props: { onDone: (user: Session) => void }) {
	const fromLink = new URLSearchParams(window.location.search).get("code") ?? "";
	const [code, setCode] = createSignal(fromLink);
	const [username, setUsername] = createSignal("");
	const [password, setPassword] = createSignal("");
	const [again, setAgain] = createSignal("");
	const { error, setError, busy, submit } = useSubmit((user) => {
		window.history.replaceState(null, "", "/");
		props.onDone(user);
	});
	document.title = "계정 만들기 · Mailo";
	return (
		<Envelope
			title="계정 만들기"
			sub="이 서버를 쓸 아이디와 비밀번호를 정하세요."
			error={error()}
			onSubmit={() => {
				if (password() !== again()) return setError("두 비밀번호가 다릅니다");
				void submit("/api/auth/setup", {
					code: code().trim(),
					username: username(),
					password: password(),
				});
			}}
		>
			<Show when={!fromLink}>
				<Field label="설정 코드" help="서버를 켠 터미널에 표시된 6자리 숫자입니다.">
					{(id) => (
						<Input
							id={id}
							mono
							inputmode="numeric"
							autocomplete="one-time-code"
							required
							value={code()}
							onValue={setCode}
						/>
					)}
				</Field>
			</Show>
			<Field label="아이디">
				{(id) => (
					<Input
						id={id}
						name="username"
						autocomplete="username"
						autocapitalize="none"
						autofocus
						required
						value={username()}
						onValue={setUsername}
					/>
				)}
			</Field>
			<Field label="비밀번호" help="10자 이상으로 정하세요.">
				{(id) => (
					<Input
						id={id}
						name="new-password"
						type="password"
						autocomplete="new-password"
						minlength={10}
						required
						value={password()}
						onValue={setPassword}
					/>
				)}
			</Field>
			<Field label="비밀번호 확인">
				{(id) => (
					<Input
						id={id}
						name="new-password-again"
						type="password"
						autocomplete="new-password"
						required
						value={again()}
						onValue={setAgain}
					/>
				)}
			</Field>
			<Button type="submit" variant="primary" size="l" busy={busy()}>
				계정 만들고 시작
			</Button>
		</Envelope>
	);
}
