import { A } from "@solidjs/router";
import {
	For,
	type JSX,
	type ParentProps,
	Show,
	children,
	createEffect,
	createSignal,
	createUniqueId,
	onCleanup,
	onMount,
	splitProps,
} from "solid-js";
import { Portal } from "solid-js/web";
import { Icon, type IconName } from "./icons";

export type Tone = "neutral" | "accent" | "good" | "warn" | "bad";

type ButtonProps = JSX.ButtonHTMLAttributes<HTMLButtonElement> & {
	variant?: "primary" | "secondary" | "ghost" | "danger";
	size?: "s" | "m" | "l";
	icon?: IconName;
	busy?: boolean;
};

export function Button(props: ButtonProps) {
	const [own, rest] = splitProps(props, [
		"variant",
		"size",
		"icon",
		"busy",
		"children",
		"class",
		"disabled",
	]);
	return (
		<button
			type="button"
			{...rest}
			class={`btn btn-${own.variant ?? "secondary"} btn-${own.size ?? "m"} ${own.class ?? ""}`}
			disabled={own.disabled || own.busy}
			aria-busy={own.busy || undefined}
		>
			<Show
				when={own.busy}
				fallback={<Show when={own.icon}>{(name) => <Icon name={name()} size={16} />}</Show>}
			>
				<span class="spinner" />
			</Show>
			{own.children}
		</button>
	);
}

export function LinkButton(
	props: ParentProps<{
		href: string;
		variant?: "primary" | "secondary" | "ghost";
		size?: "s" | "m" | "l";
		icon?: IconName;
	}>,
) {
	return (
		<A href={props.href} class={`btn btn-${props.variant ?? "secondary"} btn-${props.size ?? "m"}`}>
			<Show when={props.icon}>{(name) => <Icon name={name()} size={16} />}</Show>
			{props.children}
		</A>
	);
}

export function IconButton(
	props: JSX.ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string },
) {
	const [own, rest] = splitProps(props, ["icon", "label", "class"]);
	return (
		<button
			type="button"
			{...rest}
			class={`icon-btn ${own.class ?? ""}`}
			aria-label={own.label}
			title={own.label}
		>
			<Icon name={own.icon} />
		</button>
	);
}

export function Field(props: {
	label: string;
	help?: JSX.Element;
	error?: string | null;
	optional?: boolean;
	children: (id: string) => JSX.Element;
}) {
	const id = createUniqueId();
	return (
		<div class="field">
			<label for={id}>
				{props.label}
				<Show when={props.optional}>
					<span class="optional">선택</span>
				</Show>
			</label>
			{props.children(id)}
			<Show
				when={props.error}
				fallback={<Show when={props.help}>{(help) => <p class="help">{help()}</p>}</Show>}
			>
				<p class="help error-text" role="alert">
					{props.error}
				</p>
			</Show>
		</div>
	);
}

type InputProps = JSX.InputHTMLAttributes<HTMLInputElement> & {
	onValue?: (value: string) => void;
	mono?: boolean;
};

export function Input(props: InputProps) {
	const [own, rest] = splitProps(props, ["onValue", "mono", "class"]);
	return (
		<input
			{...rest}
			class={`input ${own.mono ? "mono" : ""} ${own.class ?? ""}`}
			onInput={(e) => own.onValue?.(e.currentTarget.value)}
		/>
	);
}

export function Select(
	props: Omit<JSX.SelectHTMLAttributes<HTMLSelectElement>, "onChange"> & {
		onValue: (value: string) => void;
	},
) {
	const [own, rest] = splitProps(props, ["onValue", "class", "children", "value"]);
	const options = children(() => own.children);
	let ref: HTMLSelectElement | undefined;
	// Options can arrive after the value; re-apply it whenever either changes.
	createEffect(() => {
		const value = own.value;
		options();
		queueMicrotask(() => {
			if (ref && value !== undefined) ref.value = String(value);
		});
	});
	return (
		<span class={`select ${own.class ?? ""}`}>
			<select {...rest} ref={ref} onChange={(e) => own.onValue(e.currentTarget.value)}>
				{options()}
			</select>
			<Icon name="down" size={14} />
		</span>
	);
}

export function Switch(props: {
	checked: boolean;
	onChange: (checked: boolean) => void;
	label: string;
	hideLabel?: boolean;
	help?: JSX.Element;
	disabled?: boolean;
}) {
	return (
		<label class="switch" classList={{ disabled: props.disabled }}>
			<input
				type="checkbox"
				role="switch"
				aria-checked={props.checked}
				checked={props.checked}
				disabled={props.disabled}
				onChange={(e) => props.onChange(e.currentTarget.checked)}
			/>
			<span class="track" aria-hidden="true" />
			<span>
				<span class={props.hideLabel ? "visually-hidden" : "switch-label"}>{props.label}</span>
				<Show when={props.help}>{(help) => <span class="help">{help()}</span>}</Show>
			</span>
		</label>
	);
}

export function Checkbox(
	props: ParentProps<{
		checked: boolean;
		onChange: (checked: boolean) => void;
		disabled?: boolean;
		label?: string;
	}>,
) {
	return (
		<label class="checkbox">
			<input
				type="checkbox"
				checked={props.checked}
				disabled={props.disabled}
				aria-label={props.label}
				onChange={(e) => props.onChange(e.currentTarget.checked)}
			/>
			<span class="box" aria-hidden="true">
				<Icon name="check" size={12} />
			</span>
			<Show when={props.children}>{(content) => <span>{content()}</span>}</Show>
		</label>
	);
}

export function Choice<T extends string>(props: {
	name: string;
	value: T;
	onChange: (value: T) => void;
	options: { value: T; label: string; help?: string; disabled?: boolean }[];
}) {
	return (
		<div class="choice" role="radiogroup" aria-label={props.name}>
			<For each={props.options}>
				{(option) => (
					<label classList={{ selected: props.value === option.value, disabled: option.disabled }}>
						<input
							type="radio"
							name={props.name}
							checked={props.value === option.value}
							disabled={option.disabled}
							onChange={() => props.onChange(option.value)}
						/>
						<span class="choice-label">{option.label}</span>
						<Show when={option.help}>
							<span class="help">{option.help}</span>
						</Show>
					</label>
				)}
			</For>
		</div>
	);
}

export function Badge(props: ParentProps<{ tone?: Tone }>) {
	return (
		<span class={`badge badge-${props.tone ?? "neutral"}`}>
			<span class="dot" aria-hidden="true" />
			{props.children}
		</span>
	);
}

export function Notice(props: ParentProps<{ tone: Tone; title?: string; action?: JSX.Element }>) {
	return (
		<div class={`notice notice-${props.tone}`} role={props.tone === "bad" ? "alert" : undefined}>
			<Icon
				name={
					props.tone === "good"
						? "check"
						: props.tone === "accent" || props.tone === "neutral"
							? "info"
							: "alert"
				}
				size={18}
			/>
			<div>
				<Show when={props.title}>
					<strong>{props.title}</strong>
				</Show>
				<Show when={props.children}>{(content) => <div>{content()}</div>}</Show>
			</div>
			<Show when={props.action}>{(action) => <div class="notice-action">{action()}</div>}</Show>
		</div>
	);
}

export function Empty(props: ParentProps<{ title: string; action?: JSX.Element }>) {
	return (
		<div class="empty">
			<h3>{props.title}</h3>
			<Show when={props.children}>{(content) => <p>{content()}</p>}</Show>
			{props.action}
		</div>
	);
}

export function PageHead(
	props: ParentProps<{ title: string; back?: { href: string; label: string }; sub?: JSX.Element }>,
) {
	createEffect(() => {
		document.title = `${props.title} · Mailo`;
	});
	return (
		<header class="page-head">
			<div>
				<Show when={props.back}>
					{(back) => (
						<A class="back" href={back().href}>
							<Icon name="left" size={14} />
							{back().label}
						</A>
					)}
				</Show>
				<h1>{props.title}</h1>
				<Show when={props.sub}>{(sub) => <p class="sub">{sub()}</p>}</Show>
			</div>
			<Show when={props.children}>{(content) => <div class="actions">{content()}</div>}</Show>
		</header>
	);
}

export function Section(
	props: ParentProps<{ title: string; sub?: JSX.Element; aside?: JSX.Element; id?: string }>,
) {
	return (
		<section class="section" id={props.id}>
			<div class="section-head">
				<div>
					<h2>{props.title}</h2>
					<Show when={props.sub}>{(sub) => <p class="sub">{sub()}</p>}</Show>
				</div>
				{props.aside}
			</div>
			{props.children}
		</section>
	);
}

/** Native dialog: focus trap, Escape and the top layer come with the element. */
export function Dialog(
	props: ParentProps<{
		open: boolean;
		onClose: () => void;
		title: string;
		side?: boolean;
		wide?: boolean;
		footer?: JSX.Element;
	}>,
) {
	let ref: HTMLDialogElement | undefined;
	createEffect(() => {
		if (!ref) return;
		if (props.open && !ref.open) ref.showModal();
		else if (!props.open && ref.open) ref.close();
	});
	return (
		<Portal>
			<dialog
				ref={ref}
				class={props.side ? "drawer" : "dialog"}
				classList={{ wide: props.wide }}
				aria-label={props.title}
				onClose={() => props.onClose()}
				onClick={(e) => e.target === ref && props.onClose()}
			>
				<Show when={props.open}>
					<div class="dialog-body">
						<header>
							<h2>{props.title}</h2>
							<IconButton icon="x" label="닫기" onClick={() => props.onClose()} />
						</header>
						<div class="dialog-scroll">{props.children}</div>
						<Show when={props.footer}>{(footer) => <footer>{footer()}</footer>}</Show>
					</div>
				</Show>
			</dialog>
		</Portal>
	);
}

interface ConfirmRequest {
	title: string;
	body: string;
	action: string;
	danger?: boolean;
	resolve: (ok: boolean) => void;
}
const [confirmation, setConfirmation] = createSignal<ConfirmRequest | null>(null);

export function confirm(options: Omit<ConfirmRequest, "resolve">): Promise<boolean> {
	return new Promise((resolve) => setConfirmation({ ...options, resolve }));
}

export function ConfirmHost() {
	const answer = (ok: boolean) => {
		confirmation()?.resolve(ok);
		setConfirmation(null);
	};
	return (
		<Dialog
			open={confirmation() !== null}
			onClose={() => answer(false)}
			title={confirmation()?.title ?? ""}
			footer={
				<>
					<Button onClick={() => answer(false)}>취소</Button>
					<Button
						variant={confirmation()?.danger ? "danger" : "primary"}
						onClick={() => answer(true)}
					>
						{confirmation()?.action}
					</Button>
				</>
			}
		>
			<p>{confirmation()?.body}</p>
		</Dialog>
	);
}

interface ToastItem {
	id: number;
	text: string;
	tone: "good" | "bad";
}
const [toasts, setToasts] = createSignal<ToastItem[]>([]);
let toastId = 0;

export function toast(text: string, tone: "good" | "bad" = "good"): void {
	const id = ++toastId;
	setToasts((list) => [...list.slice(-2), { id, text, tone }]);
	setTimeout(
		() => setToasts((list) => list.filter((item) => item.id !== id)),
		tone === "bad" ? 7000 : 3500,
	);
}

export function ToastHost() {
	return (
		<Portal>
			<div class="toasts" role="status" aria-live="polite">
				<For each={toasts()}>
					{(item) => (
						<div class={`toast toast-${item.tone}`}>
							<Icon name={item.tone === "good" ? "check" : "alert"} size={16} />
							{item.text}
						</div>
					)}
				</For>
			</div>
		</Portal>
	);
}

/** Runs an action with a busy flag and turns failures into a toast. */
export function useAction() {
	const [busy, setBusy] = createSignal<string | null>(null);
	const run = async <T,>(
		key: string,
		fn: () => Promise<T>,
		done?: string,
	): Promise<T | undefined> => {
		if (busy()) return undefined;
		setBusy(key);
		try {
			const result = await fn();
			if (done) toast(done);
			return result;
		} catch (error) {
			toast((error as Error).message, "bad");
			return undefined;
		} finally {
			setBusy(null);
		}
	};
	return { busy, run };
}

export function Copy(props: { value: string; label?: string }) {
	const [copied, setCopied] = createSignal(false);
	return (
		<div class="copy">
			<code>{props.value}</code>
			<button
				type="button"
				aria-label={props.label ?? "복사"}
				onClick={async () => {
					await navigator.clipboard.writeText(props.value);
					setCopied(true);
					setTimeout(() => setCopied(false), 1500);
				}}
			>
				<Icon name={copied() ? "check" : "copy"} size={15} />
				{copied() ? "복사됨" : "복사"}
			</button>
		</div>
	);
}

export function Pager(props: {
	total: number;
	offset: number;
	size: number;
	onChange: (offset: number) => void;
}) {
	return (
		<Show when={props.total > props.size}>
			<nav class="pager" aria-label="페이지">
				<IconButton
					icon="left"
					label="이전"
					disabled={props.offset === 0}
					onClick={() => props.onChange(Math.max(0, props.offset - props.size))}
				/>
				<span>
					{props.offset + 1}–{Math.min(props.total, props.offset + props.size)} /{" "}
					{props.total.toLocaleString("ko-KR")}
				</span>
				<IconButton
					icon="right"
					label="다음"
					disabled={props.offset + props.size >= props.total}
					onClick={() => props.onChange(props.offset + props.size)}
				/>
			</nav>
		</Show>
	);
}

/** Sandboxed: no scripts, no same-origin access, links open elsewhere. */
export function MailFrame(props: { html: string; title: string }) {
	const doc = () =>
		`<base target="_blank"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https:; style-src 'unsafe-inline'"><style>body{margin:20px}</style>${props.html}`;
	return <iframe class="mail-frame" title={props.title} sandbox="allow-popups" srcdoc={doc()} />;
}

export function Menu(props: {
	label: string;
	items: { label: string; icon?: IconName; danger?: boolean; onSelect: () => void }[];
}) {
	const [open, setOpen] = createSignal(false);
	let ref: HTMLDivElement | undefined;
	onMount(() => {
		const close = (e: Event) => {
			if (!ref?.contains(e.target as Node)) setOpen(false);
		};
		document.addEventListener("pointerdown", close);
		onCleanup(() => document.removeEventListener("pointerdown", close));
	});
	return (
		<div class="menu" ref={ref} onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
			<IconButton
				icon="more"
				label={props.label}
				aria-expanded={open()}
				onClick={() => setOpen(!open())}
			/>
			<Show when={open()}>
				<div class="menu-list">
					<For each={props.items}>
						{(item) => (
							<button
								type="button"
								classList={{ danger: item.danger }}
								onClick={() => {
									setOpen(false);
									item.onSelect();
								}}
							>
								<Show when={item.icon}>{(name) => <Icon name={name()} size={16} />}</Show>
								{item.label}
							</button>
						)}
					</For>
				</div>
			</Show>
		</div>
	);
}

export function Skeleton(props: { rows?: number }) {
	return (
		<div class="skeleton" aria-label="불러오는 중">
			<For each={Array.from({ length: props.rows ?? 4 })}>{() => <span />}</For>
		</div>
	);
}
