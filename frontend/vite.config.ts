import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import solidPlugin from "vite-plugin-solid";

const server = process.env.MAILO_SERVER ?? "http://localhost:8380";

export default defineConfig({
	plugins: [solidPlugin()],
	resolve: { alias: { "@shared": fileURLToPath(new URL("../src/shared", import.meta.url)) } },
	server: {
		fs: { allow: [".."] },
		proxy: Object.fromEntries(
			["/api", "/v1", "/hooks", "/u/", "/t/"].map((path) => [path, server]),
		),
	},
	// The server's CSP allows fonts and images from its own origin only, so nothing is inlined as data:.
	build: { target: "es2022", outDir: "dist", assetsInlineLimit: 0 },
});
