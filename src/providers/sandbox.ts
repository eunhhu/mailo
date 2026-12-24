import { createHash } from "node:crypto";
import { domainOf } from "../lib/email";
import type { AdapterContext, EventType, OutboundMessage, ProviderAdapter } from "./types";
import { SendError } from "./types";

/** Same message, same fate: outcomes derive from the id, so a rerun is reproducible. */
function roll(id: string, salt: string): number {
	return createHash("sha256").update(`${id}:${salt}`).digest().readUInt32BE(0) / 2 ** 32;
}

function play(
	message: OutboundMessage,
	ctx: AdapterContext,
	rates: { bounce: number; open: number; click: number },
) {
	const emit = (type: EventType, delay: number, detail?: string) =>
		ctx.emit?.(
			{
				type,
				dedupeId: `${message.id}:${type}`,
				at: ctx.now() + delay,
				mailoId: message.id,
				detail,
			},
			delay,
		);

	const local = message.to.email.split("@")[0];
	if (local.endsWith("+bounce") || roll(message.id, "bounce") < rates.bounce) {
		emit("bounced", 800, "550 5.1.1 user unknown (시뮬레이션)");
		return;
	}
	emit("delivered", 700);
	if (local.endsWith("+complaint")) {
		emit("complained", 2500, "abuse (시뮬레이션)");
		return;
	}
	if (roll(message.id, "open") < rates.open) {
		emit("opened", 2000 + roll(message.id, "delay") * 6000);
		if (roll(message.id, "click") < rates.click)
			emit("clicked", 9000, "https://example.com/ (시뮬레이션)");
	}
}

export const sandbox: ProviderAdapter = {
	id: "sandbox",
	label: "연습용 샌드박스",
	tagline: "메일을 실제로 보내지 않고 전달·반송·오픈을 흉내 냅니다.",
	fields: [
		{ key: "bounce_rate", label: "반송 비율 (%)", type: "number", default: 2 },
		{ key: "open_rate", label: "오픈 비율 (%)", type: "number", default: 45 },
		{ key: "click_rate", label: "오픈 후 클릭 비율 (%)", type: "number", default: 25 },
	],
	policy: { cold: "own", note: "외부로 나가는 메일이 없으므로 모든 유형을 연습할 수 있습니다." },
	defaults: { ratePerSec: 20, dailyLimit: null },
	batchSize: 100,
	idempotent: true,
	webhook: { mode: "none", events: [], steps: ["이벤트는 자동으로 만들어집니다."] },

	async send(message, creds, ctx) {
		if (message.to.email.split("@")[0].endsWith("+fail")) {
			throw new SendError("transient", "일시 장애 (시뮬레이션)", { code: "simulated" });
		}
		play(message, ctx, {
			bounce: Number(creds.bounce_rate ?? 2) / 100,
			open: Number(creds.open_rate ?? 45) / 100,
			click: Number(creds.click_rate ?? 25) / 100,
		});
		return {
			providerMessageId: `sandbox-${message.id}`,
			rfcMessageId: `${message.id}@${domainOf(message.from.email)}`,
		};
	},

	async sendBatch(messages, _key, creds, ctx) {
		if (messages.some((message) => message.to.email.split("@")[0].endsWith("+invalid"))) {
			throw new SendError("message", "잘못된 메일이 섞여 있습니다 (시뮬레이션)", {
				code: "simulated",
			});
		}
		return Promise.all(messages.map((message) => sandbox.send(message, creds, ctx)));
	},

	async verify() {
		return { ok: true, message: "항상 사용할 수 있습니다" };
	},
};
