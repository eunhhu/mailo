import { Database, type SQLQueryBindings } from "bun:sqlite";
import { MIGRATIONS } from "./schema";

type Param = SQLQueryBindings | undefined;

/** Thin wrapper over bun:sqlite: positional parameters, cached statements, IMMEDIATE transactions. */
export class Db {
	readonly raw: Database;

	constructor(path: string) {
		this.raw = new Database(path, { create: true, strict: true });
		this.raw.exec("PRAGMA journal_mode = WAL");
		this.raw.exec("PRAGMA synchronous = NORMAL");
		this.raw.exec("PRAGMA foreign_keys = ON");
		this.raw.exec("PRAGMA busy_timeout = 5000");
		this.migrate();
	}

	all<T>(sql: string, ...params: Param[]): T[] {
		return this.raw.query(sql).all(...clean(params)) as T[];
	}

	get<T>(sql: string, ...params: Param[]): T | null {
		return (this.raw.query(sql).get(...clean(params)) as T | undefined) ?? null;
	}

	run(sql: string, ...params: Param[]): number {
		return this.raw.query(sql).run(...clean(params)).changes;
	}

	tx<T>(fn: () => T): T {
		return this.raw.inTransaction ? fn() : this.raw.transaction(fn).immediate();
	}

	close(): void {
		this.raw.close();
	}

	private migrate(): void {
		const row = this.raw.query("PRAGMA user_version").get() as { user_version: number };
		for (let version = row.user_version; version < MIGRATIONS.length; version++) {
			this.raw
				.transaction(() => {
					this.raw.exec(MIGRATIONS[version]);
					this.raw.exec(`PRAGMA user_version = ${version + 1}`);
				})
				.immediate();
		}
	}
}

function clean(params: Param[]): SQLQueryBindings[] {
	return params.map((value) =>
		value === undefined ? null : typeof value === "boolean" ? Number(value) : value,
	);
}
