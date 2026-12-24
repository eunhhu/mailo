import type { JSX } from "solid-js";

const PATHS = {
	home: "M3 11.5 12 4l9 7.5M5.5 9.5V20h13V9.5",
	send: "M21 3 10 14M21 3l-7 18-4-7-7-4 18-7Z",
	campaign: "M4 6h16M4 12h10M4 18h6M17 14v7M13.5 17.5h7",
	people:
		"M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM2.5 20c.6-3.4 3.2-5 6.5-5s5.900 1.600 6.500 5M16 4.300a3.500 3.500 0 0 1 0 6.400M18 15.300c2 .700 3.200 2.300 3.500 4.700",
	clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3.5 2",
	log: "M4 5h16M4 10h16M4 15h10M4 20h7",
	reply: "M10 8 5 12.500 10 17M5 12.500h9a6 6 0 0 1 6 6V20",
	route:
		"M6 5v5a4 4 0 0 0 4 4h8M6 5a2 2 0 1 0 0-.010M18 14a2 2 0 1 0 0 .010M6 10v9M6 19a2 2 0 1 0 0 .010",
	plug: "M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0V8ZM12 17v4",
	at: "M16 12a4 4 0 1 0-4 4 4 4 0 0 0 4-4Zm0 0v1.500a2.500 2.500 0 0 0 5 0V12a9 9 0 1 0-3.500 7.100",
	block: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM5.700 5.700l12.600 12.600",
	template: "M5 3h9l5 5v13H5V3ZM14 3v5h5M8.500 13h7M8.500 17h5",
	code: "m8 7-5 5 5 5M16 7l5 5-5 5",
	settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 7a2 2 0 1 0 0-.010M9 17a2 2 0 1 0 0-.010",
	plus: "M12 5v14M5 12h14",
	check: "m5 12.500 4.500 4.500L19 7.500",
	x: "M6 6l12 12M18 6 6 18",
	left: "m14.500 6-6 6 6 6",
	right: "m9.500 6 6 6-6 6",
	down: "m6 9.500 6 6 6-6",
	up: "m6 14.500 6-6 6 6",
	copy: "M9 9h11v11H9V9ZM5 15H4V4h11v1",
	alert:
		"M12 9v5M12 17.200v.100M10.300 4.200 2.500 18a2 2 0 0 0 1.700 3h15.600a2 2 0 0 0 1.700-3L13.700 4.200a2 2 0 0 0-3.400 0Z",
	info: "M12 11v5M12 7.800v.100M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z",
	file: "M6 3h8l5 5v13H6V3ZM14 3v5h5",
	upload: "M12 16V4M7 9l5-5 5 5M4 16v4h16v-4",
	pause: "M8 5v14M16 5v14",
	play: "M7 4.500v15l12-7.500-12-7.500Z",
	more: "M5 12h.010M12 12h.010M19 12h.010",
	search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM20 20l-4-4",
	sun: "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM12 2.500v2M12 19.500v2M2.500 12h2M19.500 12h2M5.300 5.300l1.400 1.400M17.300 17.300l1.400 1.400M5.300 18.700l1.400-1.400M17.300 6.700l1.400-1.400",
	moon: "M20 14.500A8.500 8.500 0 0 1 9.500 4 8.500 8.500 0 1 0 20 14.500Z",
	menu: "M4 7h16M4 12h16M4 17h16",
	out: "M10 4H5v16h5M14 8l4 4-4 4M18 12H9",
	external: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6",
	refresh:
		"M20 11a8 8 0 0 0-14.500-3.500L4 9M4 4v5h5M4 13a8 8 0 0 0 14.500 3.500L20 15M20 20v-5h-5",
	trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13",
	pen: "M4 20h4L19 9l-4-4L4 16v4Z",
	grip: "M9 6h.010M15 6h.010M9 12h.010M15 12h.010M9 18h.010M15 18h.010",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon(props: { name: IconName; size?: number; class?: string }): JSX.Element {
	return (
		<svg
			width={props.size ?? 18}
			height={props.size ?? 18}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width={props.name === "more" || props.name === "grip" ? 3 : 1.8}
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
			class={`icon ${props.class ?? ""}`}
		>
			<path d={PATHS[props.name]} />
		</svg>
	);
}

/** Envelope flap that doubles as an M. */
export function Mark(props: { size?: number }) {
	return (
		<svg width={props.size ?? 26} height={props.size ?? 26} viewBox="0 0 32 32" aria-hidden="true">
			<rect width="32" height="32" rx="7" fill="var(--accent)" />
			<path
				d="M7 21V11.500l9 6.500 9-6.500V21"
				fill="none"
				stroke="var(--on-accent)"
				stroke-width="3"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>
		</svg>
	);
}

const LOGO: Record<string, [string, string]> = {
	resend: ["R", "#000000"],
	ses: ["SES", "#c45500"],
	mailgun: ["MG", "#b3202c"],
	sendgrid: ["SG", "#1267a8"],
	cloudflare: ["CF", "#c2560a"],
	postmark: ["PM", "#6d5b00"],
	smtp: ["@", "#3d4a5c"],
	sandbox: ["··", "#4b6b57"],
};

/** Monogram, not a trademarked logo. */
export function ProviderMark(props: { id: string; size?: number }) {
	const info = () => LOGO[props.id] ?? ["?", "#3d4a5c"];
	return (
		<span
			class="provider-mark"
			style={{ background: info()[1], "--size": `${props.size ?? 32}px` }}
			aria-hidden="true"
		>
			{info()[0]}
		</span>
	);
}
