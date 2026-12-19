/* global chrome */
import assert from 'node:assert/strict';
import { error, log } from 'node:console';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { cp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright-core';

const root = mkdtempSync(join(tmpdir(), 'redirect-test-'));
const extension = join(root, 'extension');
const helper = join(root, 'helper');
const destination = 'https://destination.test/';
const sentinel = 'https://original.test/';
const settings = { value: JSON.stringify({ redirectHistory: ['', destination], redirectHistoryIndex: 1, redirectEnabled: true }), timestamp: Date.now() };

async function run(source, seedOnly = false, upgrade = false) {
	await rm(extension, { recursive: true, force: true });
	await cp(source, extension, { recursive: true });
	const paths = [extension, helper].join(',');
	const context = await chromium.launchPersistentContext(join(root, 'profile'), {
		channel: 'chromium',
		headless: !process.env.HEADED,
		args: [`--disable-extensions-except=${paths}`, `--load-extension=${paths}`],
	});
	try {
		log(context.browser().version(), source);
		let arrivals = 0;
		await context.route('https://**/*', (route) => {
			if (route.request().url() === destination)
				arrivals++;
			return route.fulfill({ contentType: 'text/html', body: 'fixture' });
		});
		const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
		const get = (id) => worker.evaluate((id) => chrome.tabs.get(id), id);
		async function expectURL(id, expected) {
			for (let i = 0; i < 100; i++) {
				const tab = await get(id);
				if (tab.url === expected && tab.status === 'complete')
					return tab;
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
			log(await worker.evaluate(async() => (await chrome.tabs.query({})).map(({ id, active, url }) => ({ id, active, url }))));
			assert.fail(`Tab ${id} did not reach ${expected}`);
		}
		let popup = await context.newPage();
		const id = createHash('sha256').update(extension, process.platform === 'win32' ? 'utf16le' : 'utf8').digest('hex').slice(0, 32).replace(/./g, (c) => String.fromCharCode(97 + Number.parseInt(c, 16)));
		await popup.goto(`chrome-extension://${id}/popup.html`);
		if (!upgrade && !seedOnly) {
			// A debounced save used to disappear when the popup closed immediately.
			const input = popup.locator('input[type=text]').first();
			await input.fill(destination);
			await input.press('Enter');
			await popup.close();
			const fresh = await worker.evaluate(() => chrome.tabs.create({ active: true }));
			await expectURL(fresh.id, destination);
			await worker.evaluate((id) => chrome.tabs.remove(id), fresh.id);
			popup = await context.newPage();
			await popup.goto(`chrome-extension://${id}/popup.html`);
			log('Immediate popup close and foreground redirect passed');
		}
		if (!upgrade)
			await popup.evaluate((settings) => chrome.storage.sync.set({ settings }), settings);
		assert.deepEqual(await popup.evaluate(async() => (await chrome.storage.sync.get('settings')).settings), settings);
		if (seedOnly)
			return;
		const original = await worker.evaluate((url) => chrome.tabs.create({ url }), sentinel);
		await expectURL(original.id, sentinel);
		arrivals = 0;
		for (const active of [true, false]) {
			const tab = await worker.evaluate((active) => chrome.tabs.create({ active }), active);
			log({ active, owner: tab.id, original: original.id });
			assert.equal((await expectURL(tab.id, destination)).active, active);
			const before = await get(original.id);
			assert.equal(before.url, sentinel);
			assert.equal(before.active, !active);
			await worker.evaluate((id) => chrome.tabs.remove(id), tab.id);
		}
		const simultaneous = await worker.evaluate(() => Promise.all([
			chrome.tabs.create({ active: false }),
			chrome.tabs.create({ active: false }),
		]));
		for (const tab of simultaneous)
			assert.equal((await expectURL(tab.id, destination)).active, false);
		assert.equal(arrivals, 4);
		const switched = await worker.evaluate(async(id) => {
			const owner = await chrome.tabs.create({ active: true });
			await chrome.tabs.update(id, { active: true });
			return owner.id;
		}, original.id);
		assert.equal((await expectURL(switched, destination)).active, false);
		const other = await worker.evaluate((url) => chrome.windows.create({ url }), sentinel);
		const otherTab = other.tabs[0].id;
		await expectURL(otherTab, sentinel);
		const background = await worker.evaluate((windowId) => chrome.tabs.create({ windowId, active: false }), original.windowId);
		assert.equal((await expectURL(background.id, destination)).active, false);
		assert.equal((await get(otherTab)).url, sentinel);
		await worker.evaluate((id) => chrome.windows.remove(id), other.id);
		assert.equal(arrivals, 6);
		for (const disabled of [true, false]) {
			await popup.evaluate(async(disabled) => {
				if (!disabled)
					return chrome.storage.sync.remove('settings');
				const { settings } = await chrome.storage.sync.get('settings');
				settings.value = JSON.stringify({ ...JSON.parse(settings.value), redirectEnabled: false });
				await chrome.storage.sync.set({ settings });
			}, disabled);
			const tab = await worker.evaluate(() => chrome.tabs.create({ active: false }));
			await expectURL(tab.id, 'chrome://newtab/');
			assert.equal((await get(tab.id)).active, false);
		}
		assert.equal((await get(original.id)).url, sentinel);
		assert.equal((await get(original.id)).active, true);
		assert.equal(arrivals, 6);
		log('Foreground, background, concurrent, disabled and unconfigured checks passed');
	}
	finally {
		await context.close();
	}
}

async function main() {
	try {
		await cp(new URL('./helper/', import.meta.url), helper, { recursive: true });
		await run(process.argv[2] ?? 'dist');
		if (process.argv[3]) {
			await rm(join(root, 'profile'), { recursive: true, force: true });
			await run(process.argv[3], true);
			await run(process.argv[2], false, true);
		}
	}
	finally {
		await rm(root, { recursive: true, force: true });
	}
}

main().catch((reason) => {
	error(reason);
	process.exitCode = 1;
});
