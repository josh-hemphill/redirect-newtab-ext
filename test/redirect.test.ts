import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const script = readFileSync('manual-js/first-load.js', 'utf8');
const enabled = { redirectEnabled: true, redirectHistory: ['other.test', 'target.test'], redirectHistoryIndex: 1 };

async function run(options: { value?: string; tab?: object; path?: string; depart?: string; fail?: string } = {}) {
	const error = vi.fn();
	const update = vi.fn(async() => {
		if (options.fail === 'update')
			throw new Error('private URL');
	});
	const window = Object.assign(new EventTarget(), { location: { pathname: options.path ?? '/newtab.html' } });
	const getCurrent = vi.fn(async() => {
		if (options.fail === 'lookup')
			throw new Error('private URL');
		return options.tab ?? { id: 42, active: false };
	});
	const get = vi.fn(async() => {
		if (options.fail === 'storage')
			throw new Error('private URL');
		return { settings: { value: options.value ?? JSON.stringify(enabled) } };
	});
	runInNewContext(script, { window, chrome: { tabs: { update, getCurrent }, storage: { sync: { get } } }, console: { error } });
	if (options.depart !== undefined)
		window.dispatchEvent(new Event(options.depart));
	await new Promise((resolve) => setImmediate(resolve));
	return { update, get, error };
}

describe('new-tab bootstrap', () => {
	it.each([true, false])('uses only the owner ID when active=%s', async(active) => {
		const { update } = await run({ tab: { id: 42, active } });
		expect(update.mock.calls).toEqual([[42, { url: 'https://target.test' }]]);
	});

	it.each([
		{ tab: {} },
		{ tab: { id: -1 } },
		{ depart: 'pagehide' },
		{ depart: 'beforeunload' },
		{ value: '' },
		{ value: '{' },
		{ value: JSON.stringify({ ...enabled, redirectEnabled: false }) },
		{ value: JSON.stringify({ ...enabled, redirectHistoryIndex: 4 }) },
		{ value: JSON.stringify({ ...enabled, redirectHistory: [] }) },
	])('skips unsafe or disabled navigation %j', async(options) => {
		expect((await run(options)).update).not.toHaveBeenCalled();
	});

	it('does not initialize in the popup', async() => {
		expect((await run({ path: '/popup.html' })).get).not.toHaveBeenCalled();
	});

	it.each(['lookup', 'update', 'storage'])('handles %s failure without retry or private output', async(fail) => {
		const { update, error } = await run({ fail });
		expect(update).toHaveBeenCalledTimes(fail === 'update' ? 1 : 0);
		expect(error).toHaveBeenCalledOnce();
		expect(JSON.stringify(error.mock.calls)).not.toContain('private URL');
	});
});
