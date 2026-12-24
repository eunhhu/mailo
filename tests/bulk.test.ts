import { describe, expect, test } from "bun:test";
import { type BulkContent, analyzeBulk, launchBulk } from "../src/core/bulk";
import { Dispatcher } from "../src/core/dispatcher";
import { listMessages } from "../src/core/messages";
import { compose, htmlToText, markupToHtml } from "../src/core/render";
import { suppress } from "../src/core/suppressions";
import { inspectCsv, parseCsv } from "../src/shared/csv";
import {
	ANYTIME,
	NO_PACING,
	addSender,
	mockFetch,
	reply,
	resendConnection,
	testCtx,
	workspace,
} from "./helpers";

const content = (extra: Partial<BulkContent> = {}): BulkContent => ({
	senderId: null,
	stream: "marketing",
	subject: "{Name}님께",
	body: "hello, {Name}...",
	format: "text",
	adLabel: false,
	...extra,
});

describe("csv", () => {
	test("quotes, embedded newlines, BOM, tabs", () => {
		expect(
			parseCsv('\uFEFFName,Email\r\n"Kim, ""MJ""",a@b.com\r\n"two\nlines",c@d.com\r\n\r\n'),
		).toEqual([
			["Name", "Email"],
			['Kim, "MJ"', "a@b.com"],
			["two\nlines", "c@d.com"],
		]);
		expect(parseCsv("이름\t이메일\n홍길동\ta@b.com")).toEqual([
			["이름", "이메일"],
			["홍길동", "a@b.com"],
		]);
	});

	test("maps English, Korean and header-less files by themselves", () => {
		expect(inspectCsv("Name,Email\nKim,a@b.com").mapping).toEqual(["first_name", "email"]);
		expect(inspectCsv("이메일 주소,성함,직책\na@b.com,홍길동,팀장").mapping).toEqual([
			"email",
			"first_name",
			"직책",
		]);
		expect(inspectCsv("홍길동,a@b.com\n김철수,c@d.com")).toMatchObject({
			hasHeader: false,
			mapping: ["first_name", "email"],
		});
		expect(inspectCsv("Name,Contact\nKim,a@b.com").mapping).toEqual(["first_name", "email"]);
		expect(inspectCsv("name,email,template text\nKim,a@b.com,hi").mapping).toEqual([
			"first_name",
			"email",
			"_body",
		]);
	});
});

describe("templates", () => {
	const ctx = testCtx();
	workspace(ctx);
	const render = (body: string, variables: Record<string, string>, extra = {}) =>
		compose(ctx, {
			messageId: "m",
			stream: "marketing",
			subject: "s",
			body,
			format: "text",
			variables,
			...extra,
		});

	test("{Name}, {{name}} and {이름} are the same thing, any case", () => {
		for (const body of [
			"hello, {Name}...",
			"hello, {{ name }}...",
			"hello, {NAME}...",
			"hello, {이름}...",
		]) {
			expect(render(body, { first_name: "Kim" }).text).toStartWith("hello, Kim...");
		}
		expect(render("{First Name}", { first_name: "Kim" }).text).toStartWith("Kim");
	});

	test("fallbacks fill gaps, anything else is reported", () => {
		expect(render("hi {Name|there}", {}).text).toStartWith("hi there");
		expect(render("hi {Name} from {City}", { name: "Kim" }).missing).toEqual(["City"]);
	});

	test("contact data can't become markup, links or variables", () => {
		const out = render("hi {Name}", {
			name: "<img src=x onerror=alert(1)> [x](https://evil.com) {email}",
			email: "secret@x.com",
		});
		expect(out.html).toContain("&lt;img src=x");
		expect(out.html).not.toContain('href="https://evil.com"');
		expect(out.html).not.toContain("secret@x.com");
	});

	test("transactional mail leaves single braces alone", () => {
		const out = compose(ctx, {
			messageId: "m",
			stream: "transactional",
			subject: "s",
			body: "use {name} or {{name}}",
			format: "text",
			variables: { name: "Kim" },
		});
		expect(out.text).toBe("use {name} or Kim");
		expect(out.headers).toEqual({});
	});

	test("bulk mail always carries a way out", () => {
		const out = render("hi", {});
		expect(out.headers["List-Unsubscribe"]).toMatch(/^<https:\/\/mail\.example\.com\/u\/.+>$/);
		expect(out.text).toContain("https://mail.example.com/u/");
		expect(out.html).toContain("수신거부");
	});

	test("header injection is flattened", () => {
		expect(render("b", { name: "x\r\nBcc: all@x.com" }, { subject: "{name}" }).subject).toBe(
			"x Bcc: all@x.com",
		);
	});

	test("html keeps its style block and gains a text version", () => {
		const out = render(
			"<style>p { color: red }</style><p>Hi {Name}</p><a href='https://a.com'>Go</a>",
			{ name: "Kim" },
			{ format: "html" },
		);
		expect(out.html).toContain("p { color: red }");
		expect(out.missing).toEqual([]);
		expect(htmlToText("<p>Hi</p><a href='https://a.com'>Go</a>")).toBe("Hi\n\nGo: https://a.com");
	});

	test("markup", () => {
		expect(markupToHtml("**a** [b](https://c.com/?x=1&y=2) https://d.com.")).toBe(
			'<p style="margin:0 0 1em"><strong>a</strong> <a href="https://c.com/?x=1&amp;y=2">b</a> <a href="https://d.com">https://d.com</a>.</p>',
		);
	});
});

describe("csv send", () => {
	const csv =
		"Name,Email,Plan\n김민지,a@ex.com,Pro\n박서준,b@ex.com,\n중복,A@ex.com,Pro\n오류,not-an-email,Pro\n거부,out@ex.com,Pro\n,noname@ex.com,Pro";
	const source = { csv, mapping: ["first_name", "email", "plan"], hasHeader: true };

	test("the dry run explains every row and writes nothing", () => {
		const ctx = testCtx();
		workspace(ctx);
		suppress(ctx, "out@ex.com", "unsubscribe", "test");
		const result = analyzeBulk(ctx, source, content());
		expect(result).toMatchObject({
			total: 6,
			ready: 2,
			invalid: 1,
			duplicate: 1,
			blocked: 1,
			incomplete: 1,
			missing: [{ name: "Name", count: 1 }],
		});
		expect(result.rows[0].preview?.text).toStartWith("hello, 김민지...");
		expect(result.problems.map((p) => [p.line, p.status])).toEqual([
			[4, "duplicate"],
			[5, "invalid"],
			[6, "blocked"],
			[7, "incomplete"],
		]);
		expect(ctx.db.all("SELECT * FROM contacts")).toHaveLength(0);
	});

	test("what was confirmed is what goes out", async () => {
		const mock = mockFetch((call) =>
			reply(200, { data: call.json.map((_: unknown, i: number) => ({ id: `r${i}` })) }),
		);
		const ctx = testCtx({ fetch: mock.fetch });
		workspace(ctx);
		resendConnection(ctx);
		const sender = addSender(ctx, "news@acme.com");
		const input = {
			...source,
			...content({ senderId: sender.id }),
			name: "안내",
			window: ANYTIME,
			pacing: NO_PACING,
			checkMx: false,
		};
		await expect(launchBulk(ctx, { ...input, confirmed: 99 })).rejects.toThrow("다릅니다");
		expect(ctx.db.all("SELECT * FROM campaigns")).toHaveLength(0);

		const campaign = await launchBulk(ctx, { ...input, confirmed: 3 });
		expect(campaign.stats.enrolled).toBe(3);
		await new Dispatcher(ctx).drain();
		const items = mock.calls.flatMap((call) => call.json);
		expect(items.map((i) => [i.to[0], i.subject]).sort()).toEqual([
			["a@ex.com", "김민지님께"],
			["b@ex.com", "박서준님께"],
			["out@ex.com", "거부님께"],
		]);
		expect(items[0].from).toBe('"김메일" <news@acme.com>');
		expect(items[0].headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
	});

	test("subject and body can live in the file itself", async () => {
		const mock = mockFetch((call) =>
			reply(200, { data: call.json.map((_: unknown, i: number) => ({ id: `r${i}` })) }),
		);
		const ctx = testCtx({ fetch: mock.fetch });
		workspace(ctx);
		resendConnection(ctx);
		const sender = addSender(ctx);
		const own = {
			csv: 'name,email,template text\nKim,a@ex.com,"hello, {Name}...\n\nfirst"\nLee,b@ex.com,"dear {Name}, second"',
			mapping: ["first_name", "email", "_body"],
			hasHeader: true,
		};
		const body = content({ senderId: sender.id, subject: "hi {name}", body: "{{_body}}" });
		expect(analyzeBulk(ctx, own, body).ready).toBe(2);
		await launchBulk(ctx, {
			...own,
			...body,
			name: "n",
			window: ANYTIME,
			pacing: NO_PACING,
			checkMx: false,
			confirmed: 2,
		});
		await new Dispatcher(ctx).drain();
		expect(mock.calls[0].json.map((i: { text: string }) => i.text.split("\n")[0]).sort()).toEqual([
			"dear Lee, second",
			"hello, Kim...",
		]);
		expect(listMessages(ctx, { limit: 5, offset: 0 }).total).toBe(2);
	});
});
