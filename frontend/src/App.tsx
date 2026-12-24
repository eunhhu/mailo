import type { Reply, Session } from "@shared/types";
import { A, Route, type RouteSectionProps, Router, useLocation } from "@solidjs/router";
import {
	For,
	Match,
	Show,
	Switch,
	createEffect,
	createResource,
	createSignal,
	on,
	onCleanup,
	onMount,
} from "solid-js";
import { api, handleSignedOut } from "./lib/api";
import { setTimezone } from "./lib/format";
import { connectLive, disconnectLive, useQuery } from "./lib/query";
import { CampaignDetail } from "./pages/CampaignDetail";
import { CampaignEdit } from "./pages/CampaignEdit";
import { Campaigns } from "./pages/Campaigns";
import { ConnectionDetail } from "./pages/ConnectionDetail";
import { ConnectionNew } from "./pages/ConnectionNew";
import { Connections } from "./pages/Connections";
import { Contacts } from "./pages/Contacts";
import { Developers } from "./pages/Developers";
import { Login, Setup } from "./pages/Gate";
import { Messages } from "./pages/Messages";
import { Overview } from "./pages/Overview";
import { Replies } from "./pages/Replies";
import { Routing } from "./pages/Routing";
import { Senders } from "./pages/Senders";
import { Settings } from "./pages/Settings";
import { Suppressions } from "./pages/Suppressions";
import { Templates } from "./pages/Templates";
import { Send } from "./pages/send/Send";
import { Icon, type IconName, Mark } from "./ui/icons";
import { Button, ConfirmHost, Empty, IconButton, LinkButton, PageHead, ToastHost } from "./ui/kit";

interface AuthState {
	configured: boolean;
	user: Session | null;
}

const NAV: { href: string; label: string; icon: IconName }[][] = [
	[
		{ href: "/", label: "현황", icon: "home" },
		{ href: "/campaigns", label: "캠페인", icon: "campaign" },
		{ href: "/messages", label: "발송 기록", icon: "log" },
		{ href: "/replies", label: "답장", icon: "reply" },
		{ href: "/contacts", label: "연락처", icon: "people" },
	],
	[
		{ href: "/connections", label: "발송 서비스", icon: "plug" },
		{ href: "/senders", label: "발신 주소", icon: "at" },
		{ href: "/routing", label: "라우팅", icon: "route" },
		{ href: "/templates", label: "템플릿", icon: "template" },
		{ href: "/suppressions", label: "수신거부", icon: "block" },
	],
	[
		{ href: "/developers", label: "개발자", icon: "code" },
		{ href: "/settings", label: "설정", icon: "settings" },
	],
];

function currentTheme(): "light" | "dark" {
	const chosen = document.documentElement.dataset.theme;
	if (chosen === "light" || chosen === "dark") return chosen;
	return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function ThemeButton() {
	const [theme, setTheme] = createSignal(currentTheme());
	const toggle = () => {
		const next = theme() === "dark" ? "light" : "dark";
		document.documentElement.dataset.theme = next;
		localStorage.setItem("mailo-theme", next);
		setTheme(next);
	};
	return (
		<IconButton
			icon={theme() === "dark" ? "sun" : "moon"}
			label={theme() === "dark" ? "밝은 화면으로" : "어두운 화면으로"}
			onClick={toggle}
		/>
	);
}

function Shell(props: RouteSectionProps & { user: Session; onSignOut: () => void }) {
	const location = useLocation();
	const [open, setOpen] = createSignal(false);
	const unread = useQuery<{ items: Reply[]; total: number }>(
		() => "/api/replies?filter=unread&limit=1",
		["replies"],
	);
	onMount(connectLive);
	onCleanup(disconnectLive);
	createEffect(
		on(
			() => location.pathname,
			() => {
				setOpen(false);
				window.scrollTo(0, 0);
			},
			{ defer: true },
		),
	);

	return (
		<div class="shell">
			<a class="skip" href="#main">
				본문으로 건너뛰기
			</a>
			<div class="topbar">
				<IconButton
					icon="menu"
					label="메뉴 열기"
					aria-expanded={open()}
					onClick={() => setOpen(true)}
				/>
				<A class="brand" href="/">
					<Mark size={22} />
					Mailo
				</A>
			</div>
			<Show when={open()}>
				<button type="button" class="scrim" aria-label="메뉴 닫기" onClick={() => setOpen(false)} />
			</Show>
			<aside
				class="side"
				classList={{ open: open() }}
				onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
			>
				<A class="brand" href="/">
					<Mark size={26} />
					Mailo
				</A>
				<LinkButton href="/send" variant="primary" icon="send">
					CSV로 발송
				</LinkButton>
				<For each={NAV}>
					{(group) => (
						<nav class="nav">
							<For each={group}>
								{(item) => (
									<A href={item.href} end={item.href === "/"}>
										<Icon name={item.icon} />
										{item.label}
										<Show when={item.href === "/replies" && unread.data()?.total}>
											<span class="pill">{unread.data()?.total}</span>
										</Show>
									</A>
								)}
							</For>
						</nav>
					)}
				</For>
				<div class="side-foot">
					<span class="who">{props.user.username}</span>
					<ThemeButton />
					<IconButton icon="out" label="로그아웃" onClick={props.onSignOut} />
				</div>
			</aside>
			<main class="main" id="main" tabindex="-1">
				{props.children}
			</main>
		</div>
	);
}

function NotFound() {
	return (
		<div>
			<PageHead title="없는 화면입니다" />
			<Empty
				title="주소가 바뀌었거나 삭제되었습니다"
				action={<LinkButton href="/">현황으로</LinkButton>}
			/>
		</div>
	);
}

export default function App() {
	const [state, { mutate, refetch }] = createResource(() => api.get<AuthState>("/api/auth/state"));
	const signedIn = (user: Session) => mutate({ configured: true, user });
	createEffect(() => {
		const user = state.error ? null : state()?.user;
		if (user) setTimezone(user.timezone);
	});
	const signedOut = () => mutate({ configured: true, user: null });
	handleSignedOut(signedOut);
	const signOut = async () => {
		await api.post("/api/auth/logout").catch(() => {});
		signedOut();
	};

	return (
		<>
			<Switch>
				<Match when={state.error}>
					<div class="gate">
						<Empty
							title="서버에 연결할 수 없습니다"
							action={<Button onClick={() => refetch()}>다시 시도</Button>}
						>
							{(state.error as Error).message}
						</Empty>
					</div>
				</Match>
				<Match when={state() && !state()?.configured}>
					<Setup onDone={signedIn} />
				</Match>
				<Match when={state() && !state()?.user}>
					<Login onDone={signedIn} />
				</Match>
				<Match when={state()?.user}>
					{(user) => (
						<Router
							root={(route) => (
								<Shell {...route} user={user()} onSignOut={signOut}>
									{route.children}
								</Shell>
							)}
						>
							<Route path="/" component={Overview} />
							<Route path="/send" component={Send} />
							<Route path="/campaigns" component={Campaigns} />
							<Route path="/campaigns/new" component={CampaignEdit} />
							<Route path="/campaigns/:id" component={CampaignDetail} />
							<Route path="/campaigns/:id/edit" component={CampaignEdit} />
							<Route path="/messages" component={Messages} />
							<Route path="/replies" component={Replies} />
							<Route path="/contacts" component={Contacts} />
							<Route path="/connections" component={Connections} />
							<Route path="/connections/new/:provider" component={ConnectionNew} />
							<Route path="/connections/:id" component={ConnectionDetail} />
							<Route path="/senders" component={Senders} />
							<Route path="/routing" component={Routing} />
							<Route path="/templates" component={Templates} />
							<Route path="/suppressions" component={Suppressions} />
							<Route path="/developers" component={Developers} />
							<Route path="/settings" component={Settings} />
							<Route path="*" component={NotFound} />
						</Router>
					)}
				</Match>
			</Switch>
			<ConfirmHost />
			<ToastHost />
		</>
	);
}
