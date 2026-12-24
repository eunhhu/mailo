import { describe, expect, test } from "bun:test";
import { analyzeBulk, launchBulk } from "../src/core/bulk";
import { getCampaign, pauseCampaign, resumeCampaign } from "../src/core/campaigns";
import { contactsCsv, upsertContact } from "../src/core/contacts";
import type { Ctx } from "../src/core/ctx";
import { Dispatcher } from "../src/core/dispatcher";
import { sendFirst } from "../src/core/queue";
import { runSequencer } from "../src/core/sequencer";
import { inspectCsv } from "../src/shared/csv";
import {
	ANYTIME,
	NO_PACING,
	addSender,
	createClock,
	sandboxConnection,
	testCtx,
	workspace,
} from "./helpers";

const list = (name: string, count: number) =>
	`Name,Email\n${Array.from({ length: count }, (_, i) => `${name}${i},${name}${i}@example.com`).join("\n")}`;

const launch = (ctx: Ctx, name: string, count: number, senderId: string, pacing = NO_PACING) =>
	launchBulk(ctx, {
		csv: list(name, count),
		mapping: ["first_name", "email"],
		hasHeader: true,
		senderId,
		stream: "marketing",
		subject: "제안",
		body: "hello, {Name}...",
		format: "text",
		adLabel: false,
		name,
		window: ANYTIME,
		pacing,
		confirmed: count,
		checkMx: false,
	});

/** Which list each mail belonged to, in the order the service accepted them. */
const order = (ctx: Ctx) =>
	ctx.db
		.all<{ to_email: string }>(
			"SELECT m.to_email FROM attempts a JOIN messages m ON m.id = a.message_id WHERE a.outcome = 'accepted' ORDER BY a.rowid",
		)
		.map((row) => row.to_email.replace(/\d+@.*/, ""));

const runs = (names: string[]) => names.filter((name, i) => name !== names[i - 1]);

describe("sending line", () => {
	test("a new list starts after the one already going out", async () => {
		const ctx = testCtx();
		workspace(ctx);
		sandboxConnection(ctx);
		const sender = addSender(ctx).id;
		await launch(ctx, "a", 900, sender);
		await launch(ctx, "b", 30, sender);
		const third = await launch(ctx, "c", 30, sender);
		expect(third.waitingFor?.map((item) => [item.name, item.remaining])).toEqual([
			["a", 900],
			["b", 30],
		]);
		const worker = new Dispatcher(ctx);
		await worker.drain();
		expect(order(ctx)).toHaveLength(960);
		expect(runs(order(ctx))).toEqual(["a", "b", "c"]);
		expect(getCampaign(ctx, third.id).status).toBe("completed");
		await worker.stop();
	});

	test("mail goes out in the order of the rows, whoever was already in the address book", async () => {
		const ctx = testCtx();
		workspace(ctx);
		sandboxConnection(ctx);
		for (const i of [7, 3, 5]) upsertContact(ctx, { email: `a${i}@example.com` }, "manual");
		await launch(ctx, "a", 250, addSender(ctx).id);
		const worker = new Dispatcher(ctx);
		await worker.drain();
		const rows = ctx.db.all<{ to_email: string }>("SELECT to_email FROM messages ORDER BY rowid");
		expect(rows.map((row) => row.to_email)).toEqual(
			Array.from({ length: 250 }, (_, i) => `a${i}@example.com`),
		);
		await worker.stop();
	});

	test("lists on different services don't wait for each other", async () => {
		const clock = createClock();
		const ctx = testCtx({ clock });
		workspace(ctx);
		const [one, two] = [sandboxConnection(ctx, "1"), sandboxConnection(ctx, "2")];
		const slow = { dailyLimit: null, gapSeconds: 60, jitterSeconds: 0 };
		await launch(ctx, "a", 5, addSender(ctx, "a@acme.com", { connectionIds: [one.id] }).id, slow);
		const other = await launch(
			ctx,
			"b",
			5,
			addSender(ctx, "b@acme.com", { connectionIds: [two.id] }).id,
		);
		expect(other.waitingFor).toEqual([]);
		const worker = new Dispatcher(ctx);
		await worker.drain();
		expect(order(ctx).filter((name) => name === "b")).toHaveLength(5);
		expect(order(ctx).filter((name) => name === "a")).toHaveLength(1);
		await worker.stop();
	});

	test("a waiting list can go first, and the other one carries on afterwards", async () => {
		const ctx = testCtx();
		workspace(ctx);
		sandboxConnection(ctx);
		const sender = addSender(ctx).id;
		await launch(ctx, "a", 20, sender);
		runSequencer(ctx);
		const second = await launch(ctx, "b", 20, sender);
		sendFirst(ctx, second.id);
		expect(getCampaign(ctx, second.id).waitingFor).toEqual([]);
		const worker = new Dispatcher(ctx);
		await worker.drain();
		expect(runs(order(ctx))).toEqual(["b", "a"]);
		expect(order(ctx)).toHaveLength(40);
		await worker.stop();
	});

	test("a paused list steps out of the line and returns to the back", async () => {
		const ctx = testCtx();
		workspace(ctx);
		sandboxConnection(ctx);
		const sender = addSender(ctx).id;
		const first = await launch(ctx, "a", 10, sender);
		const second = await launch(ctx, "b", 10, sender);
		pauseCampaign(ctx, first.id);
		expect(getCampaign(ctx, second.id).waitingFor).toEqual([]);
		await Bun.sleep(2);
		expect(resumeCampaign(ctx, first.id).waitingFor?.map((item) => item.name)).toEqual(["b"]);
		const worker = new Dispatcher(ctx);
		await worker.drain();
		expect(runs(order(ctx))).toEqual(["b", "a"]);
		await worker.stop();
	});
});

test("people picked by hand become a list the send flow reads as is", () => {
	const ctx = testCtx();
	workspace(ctx);
	upsertContact(
		ctx,
		{
			email: "hong@example.com",
			firstName: "길동",
			lastName: "홍",
			attrs: { 직책: "팀장, 영업" },
			tags: ["vip"],
		},
		"manual",
	);
	upsertContact(ctx, { email: "jane@example.com", firstName: "Jane", tags: ["vip"] }, "manual");
	upsertContact(ctx, { email: "other@example.com", firstName: "Other" }, "manual");
	const { csv, count } = contactsCsv(ctx, { tag: "vip" });
	expect(count).toBe(2);
	const layout = inspectCsv(csv);
	expect(layout).toMatchObject({
		hasHeader: true,
		headers: ["Email", "Name", "성", "직책"],
		mapping: ["email", "first_name", "last_name", "직책"],
	});
	const result = analyzeBulk(
		ctx,
		{ csv, mapping: layout.mapping, hasHeader: true },
		{
			senderId: null,
			stream: "marketing",
			subject: "{Name}",
			body: "{직책|담당자}",
			format: "text",
			adLabel: false,
		},
	);
	expect(result.rows.map((row) => row.preview?.subject)).toEqual(["홍길동", "Jane"]);
	expect(result.rows[0].preview?.text).toStartWith("팀장, 영업");
});

test("extra CSV columns stay with the person for the next list", async () => {
	const ctx = testCtx();
	workspace(ctx);
	sandboxConnection(ctx);
	await launchBulk(ctx, {
		csv: "Name,Email,직책\n홍길동,hong@example.com,팀장\nJane,jane@example.com,",
		mapping: ["first_name", "email", "직책"],
		hasHeader: true,
		senderId: addSender(ctx).id,
		stream: "marketing",
		subject: "제안",
		body: "{직책|담당자}님",
		format: "text",
		adLabel: false,
		name: "a",
		window: ANYTIME,
		pacing: NO_PACING,
		confirmed: 2,
		checkMx: false,
	});
	expect(contactsCsv(ctx, {}).csv.split("\n")).toEqual([
		"Email,Name,직책",
		"hong@example.com,홍길동,팀장",
		"jane@example.com,Jane,",
	]);
});
