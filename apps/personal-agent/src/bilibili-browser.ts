// Manages the dedicated Bilibili Chrome profile and reads search result cards.

import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import puppeteer, { type Browser } from "puppeteer-core";
import type { BilibiliBrowserClient, BilibiliBrowserSearchResult, BilibiliVideo } from "./daily-intelligence.ts";
import { bilibiliVideoFromCard } from "./bilibili-intelligence.ts";

const SEARCH_TERMS = ["AI Agent", "智能体", "Agent 源码", "MCP"];
const RESULT_SELECTOR = "div.bili-video-card";

type ExtractedSearchPage = {
	cards: Array<{
		href: string;
		title: string;
		uploader: string;
		duration: string;
		published: string;
		description: string;
	}>;
	loginRequired: boolean;
};

type BrowserElement = {
	innerText: string;
	href: string;
	getAttribute(name: string): string | null;
	querySelector(selector: string): BrowserElement | null;
};

type BrowserDocument = {
	body: { innerText: string };
	querySelectorAll(selector: string): Iterable<BrowserElement>;
};

export class BilibiliBrowser implements BilibiliBrowserClient {
	readonly #profilePath: string;
	readonly #chromePath: string | undefined;
	#browser: Browser | undefined;
	#headless: boolean | undefined;

	constructor(profilePath: string, chromePath: string | undefined) {
		this.#profilePath = profilePath;
		this.#chromePath = chromePath;
	}

	async openLogin(): Promise<void> {
		if (this.#browser !== undefined && this.#headless) await this.close();
		const browser = await this.#launch(false);
		const [firstPage] = await browser.pages();
		const page = firstPage ?? await browser.newPage();
		await page.goto("https://www.bilibili.com/", { waitUntil: "domcontentloaded" });
	}

	async isLoggedIn(): Promise<boolean> {
		const browser = await this.#launch(true);
		const closeAfterCheck = this.#headless === true;
		try {
			return (await browser.defaultBrowserContext().cookies())
				.some((cookie) => cookie.domain.endsWith("bilibili.com") && cookie.name === "SESSDATA" && cookie.value !== "");
		} finally {
			if (closeAfterCheck) await this.close();
		}
	}

	async search(date: string, now: number): Promise<BilibiliBrowserSearchResult> {
		const browser = await this.#launch(true);
		const closeAfterSearch = this.#headless === true;
		const page = await browser.newPage();
		const videos = new Map<string, BilibiliVideo>();
		let loginRequired = false;
		try {
			for (const term of SEARCH_TERMS) {
				const url = new URL("https://search.bilibili.com/all");
				url.searchParams.set("keyword", term);
				url.searchParams.set("order", "pubdate");
				await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 30_000 });
				try {
					await page.waitForSelector(RESULT_SELECTOR, { timeout: 10_000 });
				} catch {
					// Empty and sign-in pages do not render video cards.
				}
				const result = await page.evaluate(extractSearchPage, RESULT_SELECTOR);
				loginRequired ||= result.loginRequired;
				for (const card of result.cards) {
					const video = bilibiliVideoFromCard(card, date, now);
					if (video !== undefined) videos.set(video.bvid, video);
				}
			}
			const items = [...videos.values()];
			if (items.length > 0) return { kind: "ready", items };
			return loginRequired && !(await hasSession(browser))
				? { kind: "login_required" }
				: { kind: "empty" };
		} finally {
			await page.close();
			if (closeAfterSearch) await this.close();
		}
	}

	async close(): Promise<void> {
		if (this.#browser === undefined) return;
		await this.#browser.close();
		this.#browser = undefined;
		this.#headless = undefined;
	}

	async #launch(headless: boolean): Promise<Browser> {
		if (this.#browser !== undefined) return this.#browser;
		await mkdir(dirname(this.#profilePath), { recursive: true, mode: 0o700 });
		this.#browser = await puppeteer.launch({
			...(this.#chromePath === undefined ? { channel: "chrome" as const } : { executablePath: this.#chromePath }),
			headless,
			userDataDir: this.#profilePath,
		});
		this.#headless = headless;
		return this.#browser;
	}
}

async function hasSession(browser: Browser): Promise<boolean> {
	return (await browser.defaultBrowserContext().cookies())
		.some((cookie) => cookie.domain.endsWith("bilibili.com") && cookie.name === "SESSDATA" && cookie.value !== "");
}

function extractSearchPage(selector: string): ExtractedSearchPage {
	const document = (globalThis as unknown as { document: BrowserDocument }).document;
	const cards = Array.from(document.querySelectorAll(selector)).map((card) => {
		const title = card.querySelector(".bili-video-card__info--tit");
		const author = card.querySelector(".bili-video-card__info--author");
		const duration = card.querySelector(".bili-video-card__info--duration");
		const published = card.querySelector(".bili-video-card__info--date");
		const description = card.querySelector(".bili-video-card__info--desc");
		const link = card.querySelector("a[href*='/video/BV']");
		return {
			href: link?.href ?? "",
			title: title?.getAttribute("title") ?? title?.innerText ?? "",
			uploader: author?.innerText ?? "",
			duration: duration?.innerText ?? "",
			published: published?.innerText ?? "",
			description: description?.innerText ?? "",
		};
	});
	const text = document.body.innerText;
	return { cards, loginRequired: text.includes("请先登录") || text.includes("登录后查看") };
}
