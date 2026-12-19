/* global chrome */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { log } from 'node:console';
import { appendFileSync, mkdtempSync } from 'node:fs';
import { cp, rm, writeFile } from 'node:fs/promises';
import { release } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';

assert.equal(process.platform, 'win32');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
const destination = 'https://destination.test/';
const original = 'https://original.test/';
const typed = 'https://typed.test/';
const blank = 'chrome://newtab/';
const root = mkdtempSync(join(process.env.RUNNER_TEMP, 'stable-'));
const candidate = join(process.env.RUNNER_TEMP, 'candidate');
let scenario;
let stage;

function record(data) {
	const line = JSON.stringify({ scenario, stage, ...data });
	log(line);
	appendFileSync('evidence/trace.jsonl', `${line}\n`);
}

async function exercise(upgrade, baseline) {
	stage = 'setup';
	const dir = join(root, scenario);
	const helper = join(dir, 'helper');
	await cp('test/helper', helper, { recursive: true });
	await writeFile(join(helper, 'control.html'), '<!doctype html><title>Test control</title>');
	const extension = join(dir, 'extension');
	const source = baseline ? 'baseline/dist' : candidate;
	await cp(upgrade ? 'previous/dist' : source, extension, { recursive: true });
	const context = await chromium.launchPersistentContext(join(dir, 'profile'), {
		channel: 'chrome',
		headless: false,
		viewport: null,
		ignoreDefaultArgs: ['--disable-extensions'],
		args: ['--lang=en-US', '--start-maximized'],
	});
	try {
		context.setDefaultTimeout(15000);
		const manager = context.pages()[0];
		await manager.goto('chrome://version/');
		assert.match(await manager.locator('#executable_path').textContent(), /\\Google\\Chrome\\Application\\chrome\.exe$/i);
		record({ windows: release(), chrome: context.browser().version(), run: process.env.GITHUB_SHA });
		const session = await context.browser().newBrowserCDPSession();
		const { processInfo } = await session.send('SystemInfo.getProcessInfo');
		const pid = processInfo.find((p) => p.type === 'browser').id;
		async function native(action, ...args) {
			try {
				await promisify(execFile)('python', ['test/windows/native.py', action, String(pid), ...args], { timeout: 35000 });
			}
			catch(error) {
				record({ setupFailure: action, line: error.stderr?.match(/native\.py", line \d+/g)?.at(-1), pickerError: error.stderr?.match(/Picker(?:Unavailable|Changed|DidNotAcceptPath)/)?.[0] });
				throw error;
			}
		}
		let arrivals = 0;
		await context.route('https://**/*', (route) => {
			if (route.request().url() === destination && route.request().isNavigationRequest())
				arrivals++;
			return route.fulfill({ contentType: 'text/html', body: 'fixture' });
		});
		await manager.goto('chrome://extensions/');
		await manager.locator('#devMode').click();
		async function install(path, name) {
			stage = `install ${name}`;
			await Promise.all([native('folder', path), manager.locator('#loadUnpacked').click({ noWaitAfter: true })]);
			const item = manager.locator('extensions-item').filter({ hasText: name });
			const id = await item.getAttribute('id');
			assert.match(id, /^[a-p]{32}$/);
			return id;
		}
		const helperId = await install(helper, 'Tab creation fixture');
		const id = await install(extension, 'New Tab Redirect');
		const control = await context.newPage();
		await control.goto(`chrome-extension://${helperId}/control.html`);
		const settings = { value: JSON.stringify({ redirectHistory: ['', destination], redirectHistoryIndex: 1, redirectEnabled: true }), timestamp: Date.now() };
		async function open(version) {
			stage = `verify ${version}`;
			const page = await context.newPage();
			await page.goto(`chrome-extension://${id}/popup.html`);
			assert.equal(await page.evaluate(() => chrome.runtime.getManifest().version_name), version);
			record({ id, version });
			return page;
		}
		const save = (page, value) => page.evaluate((value) => chrome.storage.sync.set({ settings: value }), value);
		const read = (page) => page.evaluate(async() => (await chrome.storage.sync.get('settings')).settings);
		if (upgrade) {
			const old = await open('2.1.0');
			await save(old, settings);
			assert.deepEqual(await read(old), settings);
			await old.close();
			stage = 'upgrade';
			await manager.bringToFront();
			await rm(extension, { recursive: true });
			await cp(source, extension, { recursive: true });
			await manager.locator(`extensions-item#${id}`).locator('#dev-reload-button').click();
			await manager.locator(`extensions-item#${id}`).getByText(baseline ? '2.1.1' : '2.2.0', { exact: false }).first().waitFor();
		}
		const popup = await open(baseline ? '2.1.1' : '2.2.0');
		if (!upgrade)
			await save(popup, settings);
		assert.deepEqual(await read(popup), settings);
		record({ persisted: true, enabled: true, index: 1, upgrade });
		const create = (options) => control.evaluate((options) => chrome.tabs.create(options), options);
		const get = (id) => control.evaluate((id) => chrome.tabs.get(id), id);
		const remove = (id) => control.evaluate((id) => chrome.tabs.remove(id), id);
		const selected = () => control.evaluate(async() => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]);
		const label = (url) => [destination, original, typed, blank].includes(url) ? url : 'other';
		async function expect(id, url) {
			for (let i = 0; i < 150; i++) {
				const tab = await get(id);
				if (tab.url === url && tab.status === 'complete')
					return tab;
				await delay(50);
			}
			record({ id, last: label((await get(id)).url) });
			assert.fail('Navigation timeout');
		}
		stage = 'warmup';
		const warm = await create({ active: true });
		await delay(1000);
		await native('keep');
		await remove(warm.id);
		const sentinel = (await create({ url: original, active: true })).id;
		await expect(sentinel, original);
		async function check(active, expected) {
			const before = arrivals;
			const owner = (await create({ active })).id;
			try {
				await expect(owner, expected);
				await delay(400);
			}
			finally {
				const prior = await get(sentinel);
				const current = await get(owner);
				const focus = (await selected()).id;
				record({ owner, active, sentinel, selected: focus, ownerURL: label(current.url), priorURL: label(prior.url), redirects: arrivals - before });
				assert.equal(focus, active ? owner : sentinel);
				assert.equal(prior.url, original);
				assert.equal(current.url, expected);
				assert.equal(arrivals - before, expected === destination ? 1 : 0);
			}
			await remove(owner);
		}
		stage = 'foreground';
		await check(true, destination);
		if (!baseline) {
			stage = 'background';
			await check(false, destination);
			for (const wait of ['0', '0.5']) {
				stage = `typing ${wait}`;
				await native('type', wait);
				const owner = (await selected()).id;
				assert.notEqual(owner, sentinel);
				await expect(owner, typed);
				await delay(500);
				assert.equal((await get(owner)).url, typed);
				assert.equal((await get(sentinel)).url, original);
				record({ owner, sentinel, submitted: true });
				await remove(owner);
			}
			stage = 'disabled';
			await save(popup, { ...settings, value: JSON.stringify({ ...JSON.parse(settings.value), redirectEnabled: false }) });
			await check(true, blank);
			await check(false, blank);
			stage = 'unconfigured';
			await popup.evaluate(() => chrome.storage.sync.remove('settings'));
			await check(true, blank);
			await check(false, blank);
		}
		record({ result: baseline ? 'stall not reproduced' : 'passed' });
	}
	finally { await context.close() }
}

async function main() {
	try {
		for (const baseline of [false, true]) {
			for (const upgrade of [false, true]) {
				scenario = (baseline ? 'baseline' : 'candidate') + (upgrade ? '-upgrade' : '-fresh');
				try {
					await exercise(upgrade, baseline);
				}
				catch(error) {
					// Do not upload exception messages, browser profiles or arbitrary page URLs.
					record({ result: 'failed', error: error.name, code: error.code, line: error.stack?.match(/stable\.mjs:\d+/)?.[0] });
					process.exitCode = 1;
				}
			}
		}
	}
	finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }) }
}
main();
