import { newId } from "../lib/ids";
import { DAY, SECOND, isTimezone, startOfLocalDay } from "../shared/time";
import type {
	Campaign,
	CampaignInput,
	CampaignStats,
	CampaignStatus,
	Enrollment,
	Preflight,
	PreflightItem,
	SendWindow,
	Step,
} from "../shared/types";
import { connectionRow, connectionRows } from "./connections";
import { type ContactRow, contactVariables } from "./contacts";
import { type Ctx, UserError, notFound } from "./ctx";
import { senderVariables } from "./messages";
import { aheadOf } from "./queue";
import { compose, variablesIn } from "./render";
import { planRoute } from "./router";
import type { SenderRow } from "./senders";
import { getSettings } from "./settings";
import { effectiveLimit, release } from "./usage";

export interface CampaignRow {
	id: string;
	name: string;
	stream: CampaignInput["stream"];
	status: CampaignStatus;
	sender_ids: string;
	audience: string;
	send_window: string;
	pacing: string;
	tracking: string;
	guard: string;
	ad_label: number;
	stop_on_reply: number;
	start_at: number | null;
	steps: string;
	next_slot_at: number;
	pause_reason: string | null;
	created_at: number;
	launched_at: number | null;
	completed_at: number | null;
}

export function campaignRow(ctx: Ctx, id: string): CampaignRow {
	return ctx.db.get<CampaignRow>("SELECT * FROM campaigns WHERE id = ?", id) ?? notFound("캠페인");
}

function toInput(row: CampaignRow): CampaignInput {
	return {
		name: row.name,
		stream: row.stream,
		senderIds: JSON.parse(row.sender_ids),
		audience: JSON.parse(row.audience),
		window: JSON.parse(row.send_window),
		pacing: JSON.parse(row.pacing),
		tracking: JSON.parse(row.tracking),
		guard: JSON.parse(row.guard),
		adLabel: Boolean(row.ad_label),
		stopOnReply: Boolean(row.stop_on_reply),
		startAt: row.start_at,
		steps: JSON.parse(row.steps),
	};
}

export function campaignStats(ctx: Ctx, id: string): CampaignStats {
	const e = ctx.db.get<Record<string, number>>(
		`SELECT COUNT(*) AS enrolled,
			COALESCE(SUM(status IN ('active', 'waiting')), 0) AS active,
			COALESCE(SUM(status = 'unsubscribed'), 0) AS unsubscribed
		 FROM enrollments WHERE campaign_id = ?`,
		id,
	);
	const m = ctx.db.get<Record<string, number>>(
		`SELECT COALESCE(SUM(status IN ('queued', 'sending')), 0) AS queued, COALESCE(SUM(sent_at IS NOT NULL), 0) AS sent,
			COALESCE(SUM(delivered_at IS NOT NULL), 0) AS delivered, COALESCE(SUM(opened_at IS NOT NULL), 0) AS opened,
			COALESCE(SUM(clicked_at IS NOT NULL), 0) AS clicked, COALESCE(SUM(replied_at IS NOT NULL), 0) AS replied,
			COALESCE(SUM(status = 'bounced'), 0) AS bounced, COALESCE(SUM(status = 'complained'), 0) AS complained,
			COALESCE(SUM(status IN ('failed', 'uncertain')), 0) AS failed
		 FROM messages WHERE campaign_id = ?`,
		id,
	);
	const enrolled = e?.enrolled ?? 0;
	const active = e?.active ?? 0;
	return {
		...(m as unknown as CampaignStats),
		enrolled,
		active,
		finished: enrolled - active,
		unsubscribed: e?.unsubscribed ?? 0,
	};
}

function toCampaign(ctx: Ctx, row: CampaignRow): Campaign {
	return {
		...toInput(row),
		id: row.id,
		status: row.status,
		pauseReason: row.pause_reason,
		createdAt: row.created_at,
		launchedAt: row.launched_at,
		completedAt: row.completed_at,
		waitingFor: row.status === "running" ? aheadOf(ctx, JSON.parse(row.sender_ids), row.id) : null,
		stats: campaignStats(ctx, row.id),
	};
}

export function listCampaigns(ctx: Ctx, statuses?: CampaignStatus[]): Campaign[] {
	const rows = statuses
		? ctx.db.all<CampaignRow>(
				"SELECT * FROM campaigns WHERE status IN (SELECT value FROM json_each(?)) ORDER BY created_at DESC",
				JSON.stringify(statuses),
			)
		: ctx.db.all<CampaignRow>("SELECT * FROM campaigns ORDER BY created_at DESC");
	return rows.map((row) => toCampaign(ctx, row));
}

export function getCampaign(ctx: Ctx, id: string): Campaign {
	return toCampaign(ctx, campaignRow(ctx, id));
}

function checkSpacing(gap: number, jitter: number): void {
	if (!(gap >= 0 && jitter >= 0)) throw new UserError("발송 간격은 0 이상이어야 합니다");
	if (gap > DAY / SECOND || jitter > DAY / SECOND)
		throw new UserError("발송 간격은 하루를 넘을 수 없습니다");
}

function validate(input: CampaignInput): void {
	const { window, pacing, steps } = input;
	if (!isTimezone(window.timezone)) throw new UserError("알 수 없는 시간대입니다");
	const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
	if (!clock.test(window.start) || !clock.test(window.end))
		throw new UserError("발송 시간 형식이 올바르지 않습니다");
	if (window.start >= window.end)
		throw new UserError("발송 종료 시각은 시작 시각보다 늦어야 합니다");
	checkSpacing(pacing.gapSeconds, pacing.jitterSeconds);
	if (steps.length > 20) throw new UserError("시퀀스는 20단계까지 만들 수 있습니다");
	for (const step of steps) {
		if (step.variants.length === 0) throw new UserError("단계마다 내용이 하나 이상 필요합니다");
		if (step.delayMinutes < 0) throw new UserError("대기 시간은 0 이상이어야 합니다");
	}
}

/** Keeps ids the editor already knows and issues new ones for anything it added. */
function withIds(ctx: Ctx, steps: Step[]): Step[] {
	return steps.map((step) => ({
		...step,
		id: step.id || newId("st", ctx.now()),
		variants: step.variants.map((variant) => ({
			...variant,
			id: variant.id || newId("va", ctx.now()),
		})),
	}));
}

export function saveCampaign(ctx: Ctx, input: CampaignInput, id?: string): Campaign {
	validate(input);
	const steps = withIds(ctx, input.steps);
	if (id) {
		const row = campaignRow(ctx, id);
		if (!["draft", "paused", "scheduled"].includes(row.status)) {
			throw new UserError("진행 중인 캠페인은 일시정지한 뒤 수정하세요", 409);
		}
		if (row.launched_at) {
			// People are parked at a step by index, so earlier steps may change words but not order.
			const before = (JSON.parse(row.steps) as Step[]).map((step) => step.id);
			if (before.some((stepId, index) => steps[index]?.id !== stepId)) {
				throw new UserError(
					"시작한 캠페인은 기존 단계를 지우거나 순서를 바꿀 수 없습니다. 뒤에 추가하는 것은 가능합니다",
					409,
				);
			}
		}
	}
	const campaignId = id ?? newId("cmp", ctx.now());
	const values = [
		input.name.trim() || "제목 없는 캠페인",
		input.stream,
		JSON.stringify(input.senderIds),
		JSON.stringify(input.audience),
		JSON.stringify(input.window),
		JSON.stringify(input.pacing),
		JSON.stringify(input.tracking),
		JSON.stringify(input.guard),
		input.adLabel,
		input.stopOnReply,
		input.startAt,
		JSON.stringify(steps),
	] as const;
	if (id) {
		ctx.db.tx(() => recallQueued(ctx, id, input.pacing.gapSeconds));
		ctx.db.run(
			`UPDATE campaigns SET name = ?, stream = ?, sender_ids = ?, audience = ?, send_window = ?, pacing = ?, tracking = ?,
				guard = ?, ad_label = ?, stop_on_reply = ?, start_at = ?, steps = ? WHERE id = ?`,
			...values,
			campaignId,
		);
	} else {
		ctx.db.run(
			`INSERT INTO campaigns (name, stream, sender_ids, audience, send_window, pacing, tracking, guard, ad_label,
				stop_on_reply, start_at, steps, id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			...values,
			campaignId,
			ctx.now(),
		);
	}
	ctx.bus.emit("campaigns");
	return getCampaign(ctx, campaignId);
}

/**
 * Takes back mail that is written but has never been handed to a service, so an edit reaches everyone
 * who hasn't been mailed yet. Mail a worker has already claimed is `sending` and goes out as it is.
 */
function recallQueued(ctx: Ctx, id: string, gapSeconds: number): void {
	const { timezone } = JSON.parse(campaignRow(ctx, id).send_window) as SendWindow;
	const today = startOfLocalDay(ctx.now(), timezone);
	const waiting = ctx.db.all<{ id: string; enrollment_id: string; created_at: number }>(
		`SELECT m.id, m.enrollment_id, m.created_at FROM messages m
		 WHERE m.campaign_id = ? AND m.status = 'queued' AND m.enrollment_id IS NOT NULL
		 AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.message_id = m.id)`,
		id,
	);
	for (const message of waiting) {
		ctx.db.run(
			`UPDATE enrollments SET status = 'active', next_run_at = ?1, updated_at = ?1, last_message_id =
				(SELECT id FROM messages WHERE enrollment_id = ?2 AND id != ?3 ORDER BY created_at DESC, rowid DESC LIMIT 1)
			 WHERE id = ?2 AND status = 'waiting'`,
			ctx.now(),
			message.enrollment_id,
			message.id,
		);
		ctx.db.run("DELETE FROM messages WHERE id = ?", message.id);
	}
	const counted = waiting.filter((message) => message.created_at >= today).length;
	if (counted > 0) release(ctx, `campaign:${id}`, counted, timezone);
	// The slot the old pace had booked no longer applies. The new gap runs from the last mail that went out.
	ctx.db.run(
		`UPDATE campaigns SET next_slot_at =
			COALESCE((SELECT MAX(created_at) FROM messages WHERE campaign_id = ?1), 0) + ?2 WHERE id = ?1`,
		id,
		gapSeconds * SECOND,
	);
}

/** Changes the gap between mails without stopping the send or losing its place in the line. */
export function setSpacing(ctx: Ctx, id: string, gap: number, jitter: number): Campaign {
	checkSpacing(gap, jitter);
	const row = campaignRow(ctx, id);
	if (row.status === "completed" || row.status === "archived")
		throw new UserError("이미 끝난 캠페인입니다", 409);
	const pacing = { ...JSON.parse(row.pacing), gapSeconds: gap, jitterSeconds: jitter };
	ctx.db.tx(() => {
		recallQueued(ctx, id, gap);
		ctx.db.run("UPDATE campaigns SET pacing = ? WHERE id = ?", JSON.stringify(pacing), id);
	});
	ctx.bus.emit("campaigns");
	return getCampaign(ctx, id);
}

export function duplicateCampaign(ctx: Ctx, id: string): Campaign {
	const input = toInput(campaignRow(ctx, id));
	return saveCampaign(ctx, {
		...input,
		name: `${input.name} 사본`,
		startAt: null,
		steps: input.steps.map((step) => ({
			...step,
			id: "",
			variants: step.variants.map((v) => ({ ...v, id: "" })),
		})),
	});
}

export function deleteCampaign(ctx: Ctx, id: string): void {
	const row = campaignRow(ctx, id);
	if (row.status === "running" || row.status === "scheduled")
		throw new UserError("먼저 일시정지하세요", 409);
	ctx.db.tx(() => {
		ctx.db.run(
			"UPDATE messages SET status = 'cancelled', closed_at = ? WHERE campaign_id = ? AND status = 'queued'",
			ctx.now(),
			id,
		);
		ctx.db.run("DELETE FROM campaigns WHERE id = ?", id);
	});
	ctx.bus.emit("campaigns");
}

// ── Audience ─────────────────────────────────────────────────────────────────

/** Contacts matched by tags, each with the first reason that keeps them out, if any. */
function audienceSql(
	input: Pick<CampaignInput, "audience" | "stream">,
	now: number,
	campaignId: string | null,
) {
	const { audience } = input;
	const params: (string | number | null)[] = [
		campaignId,
		campaignId,
		audience.skipBusy ? 1 : 0,
		audience.quietDays > 0 ? now - audience.quietDays * DAY : Number.MAX_SAFE_INTEGER,
		JSON.stringify(audience.tags),
	];
	const sql = `
		SELECT c.*, CASE
			WHEN EXISTS (SELECT 1 FROM enrollments e WHERE e.contact_id = c.id AND e.campaign_id = ?) THEN 'enrolled'
			WHEN c.status != 'active' THEN 'suppressed'
			WHEN EXISTS (SELECT 1 FROM suppressions s WHERE (s.kind = 'email' AND s.value = c.email) OR (s.kind = 'domain' AND s.value = c.domain)) THEN 'suppressed'
			WHEN d.has_mx = 0 THEN 'no_mx'
			WHEN EXISTS (SELECT 1 FROM enrollments e JOIN campaigns k ON k.id = e.campaign_id
				WHERE e.contact_id = c.id AND e.status IN ('active', 'waiting') AND k.id IS NOT ? AND k.status IN ('running', 'scheduled', 'paused') AND ? = 1) THEN 'busy'
			WHEN c.last_contacted_at > ? THEN 'quiet'
			ELSE NULL END AS excluded
		FROM contacts c LEFT JOIN domains d ON d.domain = c.domain
		WHERE EXISTS (SELECT 1 FROM contact_tags t WHERE t.contact_id = c.id AND t.tag IN (SELECT value FROM json_each(?)))
		${audience.excludeTags.length ? "AND NOT EXISTS (SELECT 1 FROM contact_tags t WHERE t.contact_id = c.id AND t.tag IN (SELECT value FROM json_each(?)))" : ""}`;
	if (audience.excludeTags.length) params.push(JSON.stringify(audience.excludeTags));
	return { sql, params };
}

const EXCLUDED_LABEL: Record<string, string> = {
	enrolled: "이미 이 캠페인에 있음",
	suppressed: "수신거부·반송·차단",
	no_mx: "메일을 받을 수 없는 도메인",
	busy: "다른 캠페인 진행 중",
	quiet: "최근에 연락함",
};

// ── Preflight ────────────────────────────────────────────────────────────────

/** The launch checklist. Errors block the launch; warnings are the operator's call. */
export function preflight(
	ctx: Ctx,
	input: CampaignInput,
	campaignId: string | null,
	/** The CSV flow has already rendered every row with its own values. */
	rendered = false,
): Preflight {
	const settings = getSettings(ctx);
	const items: PreflightItem[] = [];
	const add = (
		level: PreflightItem["level"],
		code: string,
		title: string,
		detail: string,
		href?: string,
	) => items.push({ level, code, title, detail, href });

	const { sql, params } = audienceSql(input, ctx.now(), campaignId);
	const groups = ctx.db.all<{ excluded: string | null; n: number }>(
		`SELECT excluded, COUNT(*) AS n FROM (${sql}) GROUP BY excluded`,
		...params,
	);
	const audience = groups.find((group) => group.excluded === null)?.n ?? 0;
	const excluded = groups
		.filter((group) => group.excluded !== null)
		.map((group) => ({ reason: EXCLUDED_LABEL[group.excluded as string], count: group.n }));

	if (input.audience.tags.length === 0)
		add("error", "audience", "대상이 없습니다", "받을 사람의 태그를 하나 이상 고르세요");
	else if (audience === 0)
		add(
			"error",
			"audience",
			"보낼 수 있는 사람이 없습니다",
			"고른 태그의 연락처가 모두 제외되었습니다",
			"/contacts",
		);
	else
		add(
			"ok",
			"audience",
			`${audience.toLocaleString("ko-KR")}명에게 보냅니다`,
			excluded.length
				? `제외 ${excluded.reduce((s, e) => s + e.count, 0).toLocaleString("ko-KR")}명`
				: "제외된 사람이 없습니다",
		);

	// Content
	const variants = input.steps.flatMap((step, index) =>
		// A follow-up in the same thread goes out under the first subject, so it needs none of its own.
		step.variants.map((variant) => ({
			...variant,
			step: index + 1,
			inherits: step.sameThread && index > 0,
		})),
	);
	const empty = variants.find(
		(variant) => !variant.body.trim() || (!variant.subject.trim() && !variant.inherits),
	);
	if (variants.length === 0)
		add("error", "content", "내용이 없습니다", "시퀀스에 단계를 추가하세요");
	else if (empty)
		add(
			"error",
			"content",
			`${empty.step}단계에 ${empty.body.trim() ? "제목" : "본문"}이 없습니다`,
			"모든 단계를 채워야 시작할 수 있습니다",
		);

	const senders = input.senderIds
		.map((id) => ctx.db.get<SenderRow>("SELECT * FROM senders WHERE id = ?", id))
		.filter((sender): sender is SenderRow => sender !== null);
	if (senders.length === 0)
		add("error", "sender", "발신 주소가 없습니다", "보낼 주소를 하나 이상 고르세요", "/senders");

	if (!rendered && audience > 0 && senders.length > 0 && variants.length > 0 && !empty) {
		// Real renders on a sample: the same code path as the send, so a gap here is a gap there.
		const sample = ctx.db.all<ContactRow>(
			`SELECT * FROM (${sql}) WHERE excluded IS NULL LIMIT 2000`,
			...params,
		);
		const gaps = new Map<string, number>();
		let affected = 0;
		for (const contact of sample) {
			const missing = new Set<string>();
			for (const variant of variants) {
				const composed = compose(ctx, {
					messageId: "preflight",
					stream: input.stream,
					subject: variant.subject,
					body: variant.body,
					format: variant.format,
					variables: { ...contactVariables(contact), ...senderVariables(senders[0]) },
				});
				for (const name of composed.missing) missing.add(name);
			}
			if (missing.size > 0) affected++;
			for (const name of missing) gaps.set(name, (gaps.get(name) ?? 0) + 1);
		}
		if (affected > 0) {
			const names = [...gaps.keys()].map((name) => `{${name}}`).join(", ");
			add(
				affected === sample.length ? "error" : "warn",
				"variables",
				`${affected.toLocaleString("ko-KR")}명은 빈칸이 생겨 건너뜁니다`,
				`${names} 값이 없습니다. {이름|고객님}처럼 대체 문구를 넣으면 보낼 수 있습니다`,
			);
		} else {
			const used = new Set(
				variants.flatMap((v) => [...variablesIn(v.subject), ...variablesIn(v.body)]),
			);
			add(
				"ok",
				"variables",
				"빈칸 없이 완성됩니다",
				used.size ? `변수 ${used.size}개를 확인했습니다` : "변수를 쓰지 않는 내용입니다",
			);
		}
	}

	// Routing, per sender
	let practiceOnly = senders.length > 0;
	let carried = 0;
	let capacity: number | null = 0;
	const seen = new Set<string>();
	for (const sender of senders) {
		const plan = planRoute(ctx, {
			seed: "preflight",
			stream: input.stream,
			tags: [],
			to: "someone@example.com",
			senderId: sender.id,
			campaignId,
		});
		const permanent = plan.trace.excluded.filter(
			(item) => !/쉬는 중|모두 썼습니다/.test(item.reason),
		);
		const total = plan.rows.length + plan.trace.excluded.length;
		if (plan.rows.length === 0) {
			practiceOnly = false;
			if (total === 0)
				add(
					"error",
					"route",
					"연결된 발송 서비스가 없습니다",
					"발송 서비스를 먼저 연결하세요",
					"/connections",
				);
			else if (permanent.length === total) {
				add(
					"error",
					"route",
					`${sender.email}로 보낼 경로가 없습니다`,
					permanent.map((item) => `${item.name}: ${item.reason}`).join(" · "),
					"/routing",
				);
			} else
				add(
					"warn",
					"route",
					`${sender.email} 경로가 지금은 막혀 있습니다`,
					"한도나 일시 제한이 풀리면 이어서 보냅니다",
					"/connections",
				);
			continue;
		}
		carried++;
		for (const row of plan.rows) {
			if (row.provider !== "sandbox") practiceOnly = false;
			if (seen.has(row.id)) continue;
			seen.add(row.id);
			const limit = effectiveLimit(
				ctx,
				row.daily_limit,
				row.warmup ? JSON.parse(row.warmup) : null,
			);
			capacity = limit === null || capacity === null ? null : capacity + limit;
		}
	}
	if (carried > 0 && carried === senders.length) {
		const names = [...seen].map((id) => connectionRow(ctx, id).name).join(", ");
		add(
			"ok",
			"route",
			practiceOnly ? "연습용으로만 보냅니다" : "보낼 경로가 있습니다",
			practiceOnly ? "실제 메일은 나가지 않습니다" : names,
		);
	}

	const line = aheadOf(ctx, input.senderIds, campaignId);
	if (senders.length > 0 && line.length > 0) {
		const left = line.reduce((sum, item) => sum + item.remaining, 0).toLocaleString("ko-KR");
		add(
			"ok",
			"queue",
			"앞 발송이 끝나면 이어서 시작합니다",
			`같은 서비스로 보내는 ‘${line[0].name}’${line.length > 1 ? ` 외 ${line.length - 1}건` : ""}에 ${left}통이 남아 있습니다`,
		);
	}

	// Law and deliverability
	const hasUnsubscribe =
		settings.footer.includes("unsubscribe_url") ||
		variants.every((variant) => variant.body.includes("unsubscribe_url"));
	if (!hasUnsubscribe)
		add(
			"error",
			"unsubscribe",
			"수신거부 링크가 없습니다",
			"설정의 꼬리말에 {{unsubscribe_url}}을 넣으세요",
			"/settings",
		);
	if (!settings.publicUrl) {
		const manual = senders
			.filter((sender) => !sender.mailbox)
			.map((sender) => sender.reply_to || sender.email);
		if (manual.length > 0) {
			add(
				"warn",
				"public_url",
				"수신거부 요청이 메일로 옵니다",
				`공개 주소가 없어 받는 사람이 수신거부를 누르면 ${[...new Set(manual)].join(", ")}로 메일을 보내게 됩니다. 실제로 읽는 메일함인지 확인하고, 요청이 오면 수신거부 목록에 추가하세요`,
				"/settings",
			);
		}
		if (input.tracking.opens || input.tracking.clicks) {
			add(
				practiceOnly ? "warn" : "error",
				"tracking_url",
				"추적을 쓸 수 없습니다",
				"열람과 클릭을 재려면 공개 주소가 있어야 합니다. 추적을 끄거나 주소를 등록하세요",
				"/settings",
			);
		}
	} else if (!settings.publicUrl.startsWith("https://")) {
		add(
			practiceOnly ? "warn" : "error",
			"public_url",
			"공개 주소가 https가 아닙니다",
			"원클릭 수신거부는 https 주소에서만 동작합니다",
			"/settings",
		);
	}
	if (!settings.company.trim() || !settings.address.trim()) {
		add(
			practiceOnly ? "warn" : "error",
			"identity",
			"발신 회사 정보가 없습니다",
			"광고성 메일에는 보내는 회사의 이름과 주소가 있어야 합니다",
			"/settings",
		);
	}
	if (!input.adLabel)
		add(
			"warn",
			"ad_label",
			"제목에 (광고) 표시가 없습니다",
			"한국 수신자에게 보내는 광고성 메일은 표시가 필요합니다",
		);
	if (input.stream === "cold" && !practiceOnly) {
		add(
			"warn",
			"consent",
			"수신 동의를 확인하세요",
			"한국과 EU는 광고성 메일에 사전 동의를 요구합니다. 받는 사람의 나라 기준을 따르세요",
		);
	}
	if (input.stream === "cold" && (input.tracking.opens || input.tracking.clicks)) {
		add(
			"warn",
			"tracking",
			"콜드메일에 추적이 켜져 있습니다",
			"추적 픽셀과 링크 변환은 스팸 판정 가능성을 높입니다. 답장률로 판단하는 편이 낫습니다",
		);
	}
	if (!practiceOnly) {
		for (const sender of senders) {
			const dns = sender.dns ? JSON.parse(sender.dns) : null;
			if (!dns)
				add(
					"warn",
					"dns",
					`${sender.email} 도메인을 확인하지 않았습니다`,
					"발신 주소 메뉴에서 SPF와 DMARC를 확인하세요",
					"/senders",
				);
			else if (!dns.spf.ok || !dns.dmarc.ok) {
				const lacking = [!dns.spf.ok && "SPF", !dns.dmarc.ok && "DMARC"].filter(Boolean).join(", ");
				add(
					"warn",
					"dns",
					`${sender.email} 도메인에 ${lacking} 레코드가 없습니다`,
					"Gmail과 Yahoo는 대량 발신자에게 SPF, DKIM, DMARC를 모두 요구합니다",
					"/senders",
				);
			}
		}
		const silent = connectionRows(ctx).filter(
			(row) => seen.has(row.id) && row.provider !== "smtp" && !row.last_event_at,
		);
		if (silent.length > 0) {
			add(
				"warn",
				"events",
				"반송 알림을 아직 받지 못했습니다",
				`${silent.map((row) => row.name).join(", ")}에서 받은 웹훅이 없습니다. 반송과 신고를 모르면 자동 정지도 동작하지 않습니다`,
				"/connections",
			);
		}
	}

	const senderCap = senders.reduce<number | null>(
		(sum, s) => (sum === null || s.daily_limit === null ? null : sum + s.daily_limit),
		0,
	);
	const caps = [input.pacing.dailyLimit, senderCap, carried ? capacity : null].filter(
		(cap): cap is number => cap !== null && cap > 0,
	);
	if (input.pacing.gapSeconds > 0) {
		const [sh, sm] = input.window.start.split(":").map(Number);
		const [eh, em] = input.window.end.split(":").map(Number);
		const open = input.window.days.length === 0 ? DAY / SECOND : (eh * 60 + em - sh * 60 - sm) * 60;
		caps.push(Math.floor(open / (input.pacing.gapSeconds + input.pacing.jitterSeconds / 2)));
	}
	const perDay = caps.length ? Math.max(1, Math.min(...caps)) : null;

	const order = { error: 0, warn: 1, ok: 2 };
	items.sort((a, b) => order[a.level] - order[b.level]);
	return {
		ok: !items.some((item) => item.level === "error"),
		audience,
		excluded,
		estimatedDays: audience === 0 ? null : perDay === null ? 1 : Math.ceil(audience / perDay),
		items,
	};
}

// ── Lifecycle ────────────────────────────────────────────────────────────────

/** Adds everyone who matches now and isn't in yet. Safe to run again on a live campaign. */
export function enrollAudience(ctx: Ctx, id: string): number {
	const row = campaignRow(ctx, id);
	const input = toInput(row);
	const { sql, params } = audienceSql(input, ctx.now(), id);
	const runAt = Math.max(ctx.now(), input.startAt ?? 0);
	const added = ctx.db.tx(() => {
		const contacts = ctx.db.all<{ id: string }>(
			`SELECT id FROM (${sql}) WHERE excluded IS NULL`,
			...params,
		);
		for (const contact of contacts) {
			ctx.db.run(
				"INSERT OR IGNORE INTO enrollments (id, campaign_id, contact_id, status, next_run_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)",
				newId("enr", ctx.now()),
				id,
				contact.id,
				runAt,
				ctx.now(),
			);
		}
		return contacts.length;
	});
	ctx.bus.emit("campaigns");
	return added;
}

export function launchCampaign(ctx: Ctx, id: string, rendered = false): Campaign {
	const row = campaignRow(ctx, id);
	if (row.status !== "draft") throw new UserError("이미 시작한 캠페인입니다", 409);
	const check = preflight(ctx, toInput(row), id, rendered);
	const blocker = check.items.find((item) => item.level === "error");
	if (blocker) throw new UserError(`${blocker.title}. ${blocker.detail}`, 422);
	ctx.db.tx(() => {
		ctx.db.run(
			"UPDATE campaigns SET status = ?, launched_at = ?, queued_at = ?, pause_reason = NULL WHERE id = ?",
			row.start_at && row.start_at > ctx.now() ? "scheduled" : "running",
			ctx.now(),
			Math.max(ctx.now(), row.start_at ?? 0),
			id,
		);
		enrollAudience(ctx, id);
	});
	ctx.bus.emit("campaigns");
	return getCampaign(ctx, id);
}

export function pauseCampaign(ctx: Ctx, id: string, reason: string | null = null): void {
	const changed = ctx.db.run(
		"UPDATE campaigns SET status = 'paused', pause_reason = ? WHERE id = ? AND status IN ('running', 'scheduled')",
		reason,
		id,
	);
	if (!changed && reason === null) throw new UserError("진행 중인 캠페인이 아닙니다", 409);
	ctx.bus.emit("campaigns");
}

export function resumeCampaign(ctx: Ctx, id: string): Campaign {
	const row = campaignRow(ctx, id);
	if (row.status !== "paused") throw new UserError("일시정지한 캠페인이 아닙니다", 409);
	ctx.db.run(
		// It goes to the back of the line, so whatever is being sent right now isn't interrupted.
		"UPDATE campaigns SET status = ?, queued_at = ?, pause_reason = NULL WHERE id = ?",
		row.start_at && row.start_at > ctx.now() ? "scheduled" : "running",
		Math.max(ctx.now(), row.start_at ?? 0),
		id,
	);
	ctx.bus.emit("campaigns");
	return getCampaign(ctx, id);
}

export function archiveCampaign(ctx: Ctx, id: string): void {
	const row = campaignRow(ctx, id);
	if (row.status === "running" || row.status === "scheduled")
		throw new UserError("먼저 일시정지하세요", 409);
	ctx.db.tx(() => {
		ctx.db.run("UPDATE campaigns SET status = 'archived' WHERE id = ?", id);
		ctx.db.run(
			"UPDATE messages SET status = 'cancelled', closed_at = ? WHERE campaign_id = ? AND status = 'queued'",
			ctx.now(),
			id,
		);
		ctx.db.run(
			"UPDATE enrollments SET status = 'stopped', next_run_at = NULL, updated_at = ? WHERE campaign_id = ? AND status IN ('active', 'waiting')",
			ctx.now(),
			id,
		);
	});
	ctx.bus.emit("campaigns");
}

export function listEnrollments(
	ctx: Ctx,
	campaignId: string,
	status: string,
	limit: number,
	offset: number,
): { items: Enrollment[]; total: number } {
	const filter = status
		? status === "active"
			? "AND e.status IN ('active', 'waiting')"
			: "AND e.status = ?"
		: "";
	const params = status && status !== "active" ? [campaignId, status] : [campaignId];
	const total = ctx.db.get<{ n: number }>(
		`SELECT COUNT(*) AS n FROM enrollments e WHERE e.campaign_id = ? ${filter}`,
		...params,
	);
	const rows = ctx.db.all<{
		id: string;
		contact_id: string;
		email: string;
		first_name: string;
		last_name: string;
		company: string;
		status: string;
		step_index: number;
		next_run_at: number | null;
		note: string | null;
		updated_at: number;
	}>(
		`SELECT e.*, c.email, c.first_name, c.last_name, c.company FROM enrollments e JOIN contacts c ON c.id = e.contact_id
		 WHERE e.campaign_id = ? ${filter} ORDER BY e.updated_at DESC, e.id LIMIT ? OFFSET ?`,
		...params,
		limit,
		offset,
	);
	return {
		total: total?.n ?? 0,
		items: rows.map((row) => ({
			id: row.id,
			contactId: row.contact_id,
			email: row.email,
			name: [row.last_name, row.first_name].filter(Boolean).join(" "),
			company: row.company,
			status: row.status,
			stepIndex: row.step_index,
			nextRunAt: row.next_run_at,
			note: row.note,
			updatedAt: row.updated_at,
		})),
	};
}

export interface StepReport {
	stepId: string;
	variantId: string;
	sent: number;
	delivered: number;
	opened: number;
	clicked: number;
	replied: number;
	bounced: number;
}

export function stepReport(ctx: Ctx, campaignId: string): StepReport[] {
	return ctx.db.all<StepReport>(
		`SELECT step_id AS stepId, variant_id AS variantId, SUM(sent_at IS NOT NULL) AS sent, SUM(delivered_at IS NOT NULL) AS delivered,
			SUM(opened_at IS NOT NULL) AS opened, SUM(clicked_at IS NOT NULL) AS clicked, SUM(replied_at IS NOT NULL) AS replied,
			SUM(status = 'bounced') AS bounced
		 FROM messages WHERE campaign_id = ? GROUP BY step_id, variant_id`,
		campaignId,
	);
}
