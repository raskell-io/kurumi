#!/usr/bin/env node
/**
 * Kurumi sync server on your own machine.
 *
 * The server itself is `worker/src/index.ts`, the same code that runs on
 * Cloudflare. This file gives it what Cloudflare otherwise does: an HTTP
 * listener, and a bucket, here a folder on disk (one file per object).
 * No dependencies; Node 22.18+ (it loads the TypeScript file directly).
 *
 *   node server/kurumi-server.mjs
 *
 * Settings (environment):
 *   PORT            8787
 *   HOST            127.0.0.1 (the container image sets 0.0.0.0)
 *   DATA_DIR        ./kurumi-data
 *   PUBLIC_URL      the https address devices reach this server at, when it
 *                   sits behind a proxy that doesn't say (X-Forwarded-*)
 *   KURUMI_APP_URL  where Kurumi runs, if you host the app yourself
 *   SYNC_TOKEN      a fixed token instead of connecting through the setup link
 *   MAX_UPLOAD_MB   512
 *
 * See server/README.md and docs/self-hosting.md.
 */

import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { access, constants, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from '../worker/src/index.ts';

const TOKENS_KEY = 'kurumi-config/tokens.json';

/**
 * A folder standing in for the R2 bucket: the object `a/b` is the file
 * `<root>/a/b`. Only what the server uses (`get`, `put`). Writes go to a
 * temporary file first, so a crash or a full disk never leaves half a copy.
 */
export function fileBucket(root) {
	const fileFor = (key) => {
		const parts = key.split('/');
		// The server's keys are fixed or sanitized already; this is the second lock.
		if (parts.some((part) => !/^[A-Za-z0-9._-]+$/.test(part) || /^\.+$/.test(part))) {
			throw new Error(`Refusing object key ${JSON.stringify(key)}`);
		}
		return join(root, ...parts);
	};
	return {
		async get(key) {
			const file = fileFor(key);
			let body, info;
			try {
				body = await readFile(file);
				info = await stat(file);
			} catch (err) {
				if (['ENOENT', 'EISDIR', 'ENOTDIR'].includes(err.code)) return null;
				throw err;
			}
			return {
				body,
				httpEtag: `"${info.size.toString(16)}-${Math.round(info.mtimeMs).toString(16)}"`,
				httpMetadata: { contentType: key.endsWith('.json') ? 'application/json' : 'application/octet-stream' },
				text: async () => body.toString('utf8')
			};
		},
		async put(key, value) {
			const file = fileFor(key);
			await mkdir(dirname(file), { recursive: true });
			const temporary = `${file}.${randomBytes(6).toString('hex')}.part`;
			try {
				await writeFile(temporary, typeof value === 'string' ? value : Buffer.from(value));
				await rename(temporary, file);
			} catch (err) {
				await rm(temporary, { force: true });
				throw err;
			}
		}
	};
}

/** The address devices use for this request: stated, else what the proxy says, else what we see. */
function publicOrigin(req, publicUrl) {
	if (publicUrl) return publicUrl.replace(/\/+$/, '');
	const first = (name) => String(req.headers[name] ?? '').split(',')[0].trim();
	const proto = first('x-forwarded-proto') || 'http';
	const host = first('x-forwarded-host') || req.headers.host || 'localhost';
	return `${proto}://${host}`;
}

/**
 * The server as a Node request handler.
 * options: { dataDir, publicUrl?, appUrl?, syncToken?, setupCode?, maxUploadBytes? }
 */
export function requestHandler(options) {
	const env = {
		KURUMI_BUCKET: fileBucket(options.dataDir),
		KURUMI_APP_URL: options.appUrl,
		SYNC_TOKEN: options.syncToken,
		SETUP_CODE: options.setupCode
	};
	const limit = options.maxUploadBytes ?? 512 * 1024 * 1024;
	return async (req, res) => {
		try {
			if (req.url === '/health') return void res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok');
			let body;
			if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
				const chunks = [];
				let size = 0;
				for await (const chunk of req) {
					size += chunk.length;
					if (size > limit) {
						res.writeHead(413, { 'Content-Type': 'text/plain', Connection: 'close' }).end('Too large');
						return void req.destroy();
					}
					chunks.push(chunk);
				}
				body = Buffer.concat(chunks);
			}
			const headers = new Headers();
			for (const [name, value] of Object.entries(req.headers)) {
				if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
			}
			const request = new Request(publicOrigin(req, options.publicUrl) + req.url, { method: req.method, headers, body });
			const response = await worker.fetch(request, env);
			res.writeHead(response.status, Object.fromEntries(response.headers));
			res.end(Buffer.from(await response.arrayBuffer()));
		} catch (err) {
			console.error(`${new Date().toISOString()} ${req.method} ${String(req.url).split('?')[0]} failed:`, err?.message ?? err);
			if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
			res.end('Server error');
		}
	};
}

/** Has a device connected already (a stored token hash)? */
export async function isConnected(dataDir) {
	const stored = await fileBucket(dataDir).get(TOKENS_KEY);
	if (!stored) return false;
	try {
		const tokens = JSON.parse(await stored.text());
		return (Array.isArray(tokens.hashes) && tokens.hashes.length > 0) || (Array.isArray(tokens.devices) && tokens.devices.length > 0);
	} catch {
		return false;
	}
}

/**
 * Start the server. Returns { server, port, setupCode } (setupCode is null
 * once a device has connected, or with a fixed SYNC_TOKEN).
 */
export async function startServer({ port = 8787, host = '127.0.0.1', dataDir, publicUrl, appUrl, syncToken, setupCode, maxUploadBytes } = {}) {
	dataDir = resolve(dataDir ?? 'kurumi-data');
	await mkdir(dataDir, { recursive: true });
	await access(dataDir, constants.R_OK | constants.W_OK);
	const open = !syncToken && !(await isConnected(dataDir));
	const code = open ? (setupCode ?? randomBytes(18).toString('base64url')) : null;
	// A code is always required here: without one the first visitor would own the server.
	const handler = requestHandler({ dataDir, publicUrl, appUrl, syncToken, setupCode: code ?? randomBytes(18).toString('base64url'), maxUploadBytes });
	const server = createServer(handler);
	await new Promise((done, failed) => {
		server.once('error', failed);
		server.listen(port, host, done);
	});
	return { server, port: server.address().port, setupCode: code, dataDir };
}

// ------------------------------------------------------------ command line

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const env = process.env;
	const host = env.HOST || '127.0.0.1';
	const publicUrl = env.PUBLIC_URL?.trim() || undefined;
	try {
		const started = await startServer({
			port: Number(env.PORT || 8787),
			host,
			dataDir: env.DATA_DIR || 'kurumi-data',
			publicUrl,
			appUrl: env.KURUMI_APP_URL?.trim() || undefined,
			syncToken: env.SYNC_TOKEN?.trim() || undefined,
			setupCode: env.SETUP_CODE?.trim() || undefined,
			maxUploadBytes: env.MAX_UPLOAD_MB ? Number(env.MAX_UPLOAD_MB) * 1024 * 1024 : undefined
		});
		const address = (publicUrl ?? `http://${host === '0.0.0.0' ? 'localhost' : host}:${started.port}`).replace(/\/+$/, '');
		console.log(`Kurumi sync server · data in ${started.dataDir} · listening on ${host}:${started.port}`);
		if (started.setupCode) {
			console.log('\nNot connected yet. Open this link once, in the browser you use Kurumi in:\n');
			console.log(`  ${address}/?code=${started.setupCode}\n`);
			if (!address.startsWith('https://') && !/\/\/(localhost|127\.0\.0\.1)[:/]|\/\/(localhost|127\.0\.0\.1)$/.test(address)) {
				console.log('Kurumi only syncs over https. Put this server behind https (see server/README.md) and set PUBLIC_URL.\n');
			} else if (!publicUrl) {
				console.log('Reaching it from other devices needs https: see server/README.md, then use that address with the same ?code=.\n');
			}
			console.log('The link works until a device has connected; a restart makes a new one.');
		} else if (env.SYNC_TOKEN) {
			console.log('Using the SYNC_TOKEN you set. In Kurumi: Settings → Sync → Enter a server address and token by hand.');
		} else {
			console.log('Connected. To add a device: in Kurumi, Settings → Sync → Add a device.');
		}
		for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => started.server.close(() => process.exit(0)));
	} catch (err) {
		if (err.code === 'EADDRINUSE') console.error(`Port ${env.PORT || 8787} is in use. Set PORT to another one.`);
		else if (['EACCES', 'EPERM', 'EROFS'].includes(err.code)) console.error(`Can't write to the data folder (${err.path ?? env.DATA_DIR ?? 'kurumi-data'}). Check who owns it.`);
		else console.error(err.message ?? err);
		process.exit(1);
	}
}
