import { join, resolve } from "node:path";

/**
 * Only process-level concerns live here. Everything about mail (provider keys,
 * senders, public URL, limits) is registered inside the app and stored in SQLite.
 */
export interface Config {
	port: number;
	host: string;
	dataDir: string;
	distDir: string;
	/** Optional override for the generated key file, for hosts with a secret manager. */
	masterKey?: string;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
	return {
		port: Number(env.PORT || 8380),
		host: env.HOST || "127.0.0.1",
		dataDir: resolve(env.MAILO_DATA_DIR || join(process.cwd(), "data")),
		distDir: resolve(env.MAILO_DIST_DIR || join(process.cwd(), "frontend", "dist")),
		masterKey: env.MAILO_MASTER_KEY || undefined,
	};
}
