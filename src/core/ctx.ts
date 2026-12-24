import { promises as dns } from "node:dns";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../config";
import { Db } from "../db";
import { SecretBox, loadMasterKey } from "../lib/crypto";
import type { Fetch } from "../providers/types";

export interface Resolver {
	txt(name: string): Promise<string[]>;
	mx(name: string): Promise<string[]>;
}

export type Topic = "messages" | "campaigns" | "connections" | "contacts" | "replies";

/** Tells open browser tabs which data went stale. Coalesced so a busy queue can't flood them. */
export class Bus {
	private readonly listeners = new Set<(topics: Topic[]) => void>();
	private pending = new Set<Topic>();
	private timer: ReturnType<typeof setTimeout> | null = null;

	emit(topic: Topic): void {
		if (this.listeners.size === 0) return;
		this.pending.add(topic);
		this.timer ??= setTimeout(() => {
			const topics = [...this.pending];
			this.pending = new Set();
			this.timer = null;
			for (const listener of this.listeners) listener(topics);
		}, 700);
	}

	subscribe(listener: (topics: Topic[]) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
}

export interface Ctx {
	config: Config;
	db: Db;
	box: SecretBox;
	fetch: Fetch;
	resolver: Resolver;
	now: () => number;
	bus: Bus;
}

const systemResolver: Resolver = {
	txt: async (name) => (await dns.resolveTxt(name)).map((parts) => parts.join("")),
	mx: async (name) =>
		(await dns.resolveMx(name))
			.sort((a, b) => a.priority - b.priority)
			.map((record) => record.exchange),
};

export function createCtx(config: Config, overrides: Partial<Ctx> = {}): Ctx {
	mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
	return {
		config,
		db: overrides.db ?? new Db(join(config.dataDir, "mailo.db")),
		box: overrides.box ?? new SecretBox(loadMasterKey(config.dataDir, config.masterKey)),
		fetch: overrides.fetch ?? ((input, init) => fetch(input, init)),
		resolver: overrides.resolver ?? systemResolver,
		now: overrides.now ?? Date.now,
		bus: overrides.bus ?? new Bus(),
	};
}

/** Errors whose message is safe and useful to show to the operator. */
export class UserError extends Error {
	constructor(
		message: string,
		readonly status = 400,
	) {
		super(message);
	}
}

export function notFound(what: string): never {
	throw new UserError(`${what}을(를) 찾을 수 없습니다`, 404);
}
