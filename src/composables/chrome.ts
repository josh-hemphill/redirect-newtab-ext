import type { Ref } from 'vue';
import { chrome } from '~/types';

const sync = chrome.storage.sync;
export async function useChromeSync<T extends object>(key: string, parentValue: T, commitOn?: () => unknown): Promise<T>;
export async function useChromeSync<T>(key: string, parentValue: Ref<T>): Promise<Ref<T>>;
export async function useChromeSync<T extends object>(key: string, parentValue: T | Ref<T>, commitOn?: () => unknown): Promise<T | Ref<T>> {
	interface RawValue { value: string; timestamp: number }
	interface Obj { [key: string]: RawValue }
	let lastTimestamp = 0;
	function createRawValue(value: T): RawValue {
		const timestamp = Date.now();
		if (timestamp > lastTimestamp) {
			lastTimestamp = timestamp;
		}
		return { value: JSON.stringify(toValue(value)), timestamp };
	}
	function setValue(value: T) {
		if (isRef<T>(parentValue)) {
			parentValue.value = value;
		}
		else {
			Object.assign(parentValue, value);
		}
	}
	const obj = await sync.get<Obj>(key) ?? {};

	if (!import.meta.env.SSR) {
		if (obj[key] !== undefined && obj[key].value !== undefined) {
			setValue(JSON.parse(obj[key].value) as T);
		}

		let internalValue = createRawValue(toValue(parentValue));

		async function save() {
			const rawValue = createRawValue(toValue(parentValue));
			if (rawValue.value === internalValue.value)
				return;
			const previous = internalValue;
			internalValue = rawValue;
			try {
				await sync.set({ [key]: rawValue });
			}
			catch {
				if (internalValue === rawValue)
					internalValue = previous;
				console.error('Could not save extension settings.');
			}
		}

		// Batch text edits, but persist explicit selections before the popup closes.
		watchDebounced(parentValue, save, { deep: true, debounce: 500 });
		if (commitOn) {
			watch(commitOn, save);
			window.addEventListener('pagehide', () => {
				void save();
			});
		}

		// Listen for storage changes and update both refs
		sync.onChanged.addListener((changes) => {
			const change = changes[key];
			if (change !== undefined && change.newValue !== undefined) {
				const incoming = change.newValue as RawValue;
				if (incoming.value === internalValue.value)
					return;
				setValue(JSON.parse(incoming.value) as T);
				// Local defaults may be absent from an older synced record.
				internalValue = createRawValue(toValue(parentValue));
			}
		});
	}
	return parentValue;
}
