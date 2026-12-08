// Exchanges the gateway bearer token for a same-origin browser session.

import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

const COOKIE_NAME = "pi_personal_session";
const SESSION_SECONDS = 7 * 24 * 60 * 60;

export function webSessionCookie(token: string, now: number): string {
	const expires = Math.floor(now / 1000) + SESSION_SECONDS;
	return cookie(`${expires}.${signature(token, expires).toString("hex")}`, SESSION_SECONDS);
}

export function clearWebSessionCookie(): string {
	return cookie("", 0);
}

export function isLocalWebRequest(request: IncomingMessage): boolean {
	const port = request.socket.localPort;
	const host = request.headers.host;
	return (host === `127.0.0.1:${port}` || host === `localhost:${port}`) && request.headers.origin === `http://${host}`;
}

export function hasWebSession(request: IncomingMessage, token: string, now: number): boolean {
	const host = request.headers.host;
	const port = request.socket.localPort;
	if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return false;
	if (request.method !== "GET" && !isLocalWebRequest(request)) return false;
	const value = request.headers.cookie?.split(/;\s*/).find((entry) => entry.startsWith(`${COOKIE_NAME}=`));
	const match = /^(\d{1,12})\.([a-f0-9]{64})$/.exec(value?.slice(COOKIE_NAME.length + 1) ?? "");
	if (match === null || Number(match[1]) * 1000 <= now) return false;
	return timingSafeEqual(Buffer.from(match[2], "hex"), signature(token, Number(match[1])));
}

function signature(token: string, expires: number): Buffer {
	return createHmac("sha256", token).update(`personal-agent-web:${expires}`).digest();
}

function cookie(value: string, maxAge: number): string {
	return `${COOKIE_NAME}=${value}; HttpOnly; SameSite=Strict; Path=/v1; Max-Age=${maxAge}`;
}
