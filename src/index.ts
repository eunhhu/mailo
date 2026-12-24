import { createApp } from "./app";
import { loadConfig } from "./config";
import { Auth } from "./core/auth";
import { createCtx } from "./core/ctx";
import { Dispatcher } from "./core/dispatcher";
import { pollMailboxes } from "./core/replies";
import { MINUTE } from "./shared/time";

const config = loadConfig();
const ctx = createCtx(config);
const auth = new Auth(ctx);

if (process.argv[2] === "reset-password") {
	const [username, password] = process.argv.slice(3);
	if (!username || !password) {
		console.error("Usage: mailo reset-password <username> <new-password>");
		process.exit(1);
	}
	const done = await auth.setPassword(username, password).catch((error: Error) => {
		console.error(error.message);
		process.exit(1);
	});
	console.log(
		done ? "Password changed. All sessions were signed out." : `No such user: ${username}`,
	);
	process.exit(done ? 0 : 1);
}

const dispatcher = new Dispatcher(ctx);
const app = createApp(ctx, auth).listen({ port: config.port, hostname: config.host });
dispatcher.start();

let polling = false;
const poller = setInterval(async () => {
	if (polling) return;
	polling = true;
	await pollMailboxes(ctx).catch((error) => console.error("mailbox poll failed:", error));
	polling = false;
}, MINUTE);

console.log(
	`Mailo is running at http://${config.host === "0.0.0.0" ? "localhost" : config.host}:${config.port}`,
);
if (!auth.configured()) {
	console.log(
		`\n  First run. Create your account at:\n  http://localhost:${config.port}/setup?code=${auth.setupCode}\n`,
	);
}

let closing = false;
async function shutdown(): Promise<void> {
	if (closing) return;
	closing = true;
	clearInterval(poller);
	await app.stop();
	await dispatcher.stop();
	ctx.db.close();
	process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
