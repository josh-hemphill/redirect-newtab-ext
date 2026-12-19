/* global chrome */

async function redirectNewTab() {
	let departed = false;
	// A slow user navigation can start well before the old document is hidden.
	const stop = () => { departed = true; };
	window.addEventListener('beforeunload', stop, { once: true });
	window.addEventListener('pagehide', stop, { once: true });

	try {
		const [tab, { settings }] = await Promise.all([
			chrome.tabs.getCurrent(),
			chrome.storage.sync.get('settings'),
		]);
		// Omitting the ID would navigate whichever tab is selected now.
		if (departed || !Number.isInteger(tab?.id) || tab.id < 0 || !settings?.value)
			return;

		const { redirectEnabled, redirectHistory, redirectHistoryIndex } = JSON.parse(settings.value);
		if (redirectEnabled !== true || !Array.isArray(redirectHistory) || !Number.isInteger(redirectHistoryIndex))
			return;
		const url = redirectHistory[redirectHistoryIndex];
		if (typeof url !== 'string' || !url.trim())
			return;

		await chrome.tabs.update(tab.id, { url: url.includes('://') ? url : `https://${url}` });
	}
	catch {
		// Storage and navigation errors can contain private destinations.
		console.error('New Tab Redirect could not read settings or navigate this tab.');
	}
	finally {
		window.removeEventListener('beforeunload', stop);
		window.removeEventListener('pagehide', stop);
	}
}

if (window.location.pathname === '/newtab.html')
	void redirectNewTab();
