# Translations

Kurumi's interface is written in English in the code and translated into
German, French, Spanish, Japanese, Korean and Simplified Chinese. The
language is chosen per device in Settings → Appearance; by default it is
the device's own, and English where Kurumi doesn't speak that.

Notes are never translated, and neither are the guides in `docs/`.

## How it works

`src/lib/i18n/index.ts` holds the current language and translates. The
English text itself is the key: `locales/de.json` maps it to German.
Nothing is looked up by an invented name, so the code stays readable and
a missing translation shows the English text instead of a key.

```svelte
<script lang="ts">
	import { t } from '$lib/i18n';
</script>

<button title={$t('Move to trash')}>{$t('Trash')}</button>
<p>{$t('Syncing with {host}', { host })}</p>
<p>{$t.n(count, '{n} note', '{n} notes')}</p>
<p>{@html $t.html('Type <strong>{name}</strong> to confirm.', { name })}</p>
```

| Where | Use |
|-------|-----|
| A `.svelte` file, markup or script | `$t('…')`: re-renders when the language changes |
| A `.ts` module, inside a function that runs when the text is needed | `tr('…')`, `tr.n(…)`, `tr.html(…)` |
| A constant (a list of menu entries, a table of labels) | `msg('…')` where it is written, then `$t(item.label)` or `tr(item.label)` where it is shown |

`msg` does nothing at run time; it marks the text for the catalog. A
constant must not call `tr` or `$t` itself: it would be translated once,
in whatever language was showing when the module loaded.

## Rules for writing text

1. **The first argument is a string literal**, never a variable or a
   template with `${…}`. The catalog is read off the source.
2. **Whole sentences.** Never glue pieces together (`$t('Delete') + ' ' +
   name`): word order differs between languages. Put values in with
   `{placeholders}`.
3. **Counts go through `.n`**, also where English gets away with adding
   an "s". `{n}` is the count; Japanese, Korean and Chinese have one
   form, French treats 0 as singular.
4. **Markup inside a sentence** goes through `.html` with `{@html}`. Keep
   the tags bare (`<strong>`, `<em>`, `<code>`, `<kbd>`, `<a href="…">`):
   translators have to carry them over. Values put in are escaped; the
   text itself is trusted, so never pass text from a note or a person as
   the first argument.
5. **Translate what a person reads**: labels, buttons, headings, help
   texts, placeholders, `title` and `aria-label`, notices and errors
   shown on screen.
6. **Don't translate**: names (Kurumi, Cloudflare, Markdown), keys and
   shortcuts, Markdown or code a person is told to type, anything written
   into a note, a file or the synced document (default titles, exports,
   the agent guide), prompts sent to AI models, console messages, and
   text that code compares against.
7. **Text shown only when something is missing** (`note.title ||
   'Untitled'`) is interface text: translate it where it is shown, not
   where it is stored.

## Adding or changing text

Write it in English with `$t`/`tr`/`msg`, then:

```bash
npm run i18n                 # what each language lacks
npm run i18n -- todo de > /tmp/de.json    # the missing texts, to fill in
npm run i18n -- merge de /tmp/de.json     # add the filled-in ones
npm run i18n -- prune        # drop translations of texts no longer used
```

`npm test` fails when a language lacks a text the app shows, has one the
app no longer uses, or a translation lost a `{placeholder}` or a tag. So
a change of English wording needs its six translations in the same
commit.

## Adding a language

Add it to `LOCALES` and `loaders` in `src/lib/i18n/index.ts` and to
`LOCALES` in `scripts/i18n.mjs`, create `locales/<code>.json` as
`{ "messages": {}, "plurals": {} }`, and fill it with `todo` / `merge`.
Dates and numbers come from the browser's `Intl` for that language.

## What isn't translated yet

- The example vault and the starter templates (they are notes).
- The setup page of the sync server (`worker/`).
- Voice commands, which are matched against English phrases.
