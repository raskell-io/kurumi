<script lang="ts">
	/** Settings → Appearance: the language of the interface, per device. */
	import { LOCALES, chooseLocale, localeChoice, t, type LocaleChoice } from '$lib/i18n';

	let busy = $state(false);

	async function pick(e: Event) {
		busy = true;
		await chooseLocale((e.currentTarget as HTMLSelectElement).value as LocaleChoice);
		// Start again: some text is made once (labels built when a page loads,
		// messages kept in a cache) and would stay in the old language.
		location.reload();
	}
</script>

<div class="set-row">
	<div class="set-row-text">
		<label class="set-row-label" for="language">{$t('Language')}</label>
		<p class="set-row-help">
			{$t('The language of Kurumi on this device. Your notes stay as you wrote them.')}
		</p>
	</div>
	<!-- Each language is named in itself, so it can be found whatever is showing now. -->
	<select id="language" class="k-input set-select" value={$localeChoice} onchange={pick} disabled={busy}>
		<option value="auto">{$t('Same as this device')}</option>
		{#each LOCALES as language (language.code)}
			<option value={language.code} lang={language.code}>{language.name}</option>
		{/each}
	</select>
</div>
