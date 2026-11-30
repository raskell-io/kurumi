# Study

Kurumi turns the toggles in your notes into cards and asks you about them
at the moment you are about to forget. There is nothing to set up, no deck
to build, and no AI involved: it is arithmetic on your device.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/study-dark.webp">
  <img src="images/study.webp" alt="The Study page: streak, today's goal and level, a Study button, and the cards sorted by folder, note and heading with what is new and how much is remembered">
</picture>

To try it before writing a card of your own, open the
[example vault](getting-started.md#look-around-first): its note *Launch
review prep* has six.

## A toggle is a card

In a note, type `/toggle`. The title is the **question**; whatever you put
inside is the **answer**: text, lists, images, code, formulas.

```markdown
<details>
<summary>What does the ridge penalty add to the loss?</summary>

The squared norm of the weights, scaled by λ.

</details>
```

- A toggle inside a toggle is a card of its own. On the outer card's
  answer, the inner one shows as its closed title.
- An empty toggle isn't a card. Study lists those at the bottom.
- A formula (`$x^2$`), `code` or emphasis in the title is drawn when the
  card is asked.
- *Study* in the row of buttons under a note's title starts on that
  note's cards. The sidebar shows how many cards are due.

## Decks come from where the note is

**Study** in the sidebar shows every card sorted the way your notes are:
folder, subfolder, note, then the `#` and `##` headings a toggle stands
under. Each level shows what is due, what is new, how many cards it has,
and *mastery*: how much of it you would remember right now.

Press **Study** at the top for everything, or on any row for just that
folder, note or section. Move a note to another folder and its cards move
with it.

## Studying

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/study-card-dark.webp">
  <img src="images/study-card.webp" alt="A card with its answer shown, a formula in it, and the four buttons Again, Hard, Good and Easy with the time until each asks again">
</picture>

1. The question appears. Say the answer to yourself (or type it, if you
   turned that on in the options).
2. **Show answer** (`Space`).
3. Say how well you knew it: **Again**, **Hard**, **Good**, **Easy**
   (`1` to `4`; `Space` again means Good). Each button shows when the card
   would come back.

A card you knew comes back later and later; one you forgot comes back
within minutes. A new card is asked once more in the same session before
it counts as learned. Cards from different notes are mixed, and new ones
are spread among the reviews.

The scheduling is [FSRS](https://github.com/open-spaced-repetition/awesome-fsrs/wiki/The-Algorithm) in its current version (FSRS-6),
which models how well each card is remembered instead of doubling
intervals.

## Points, levels, streak

Above the decks: days in a row with at least one card, today's count
against your daily goal, and your level. Every answer earns points, more
for remembering and a little extra for a new card. Missing a day resets
the streak count and nothing else, and Kurumi doesn't send reminders
about it.

## Options

The sliders icon at the top right:

| Option | Default | What it does |
|--------|---------|--------------|
| Remember this much when a card comes back | 90% | Higher brings cards back sooner and more often |
| New cards a day | 20 | How many unseen cards may start per day |
| Daily goal | 20 | Cards a day for the goal |
| Type my answer | off | A field for your answer before the card's is shown, to compare |

## What happens when notes change

- **Editing a card** keeps what you learned of it. Each toggle carries an
  id in its tag (`<details id="kt-…">`), which Kurumi writes the first
  time you open Study. Nothing else in the note changes.
- **Rewriting a card** so that it says something else lists it under
  *Changed since you learned them*: keep your progress or start it over.
- **Deleting a toggle** keeps what you learned. If the toggle comes back
  (an undo, a restored note), so does its card; *Forget them for good*
  clears those records.
- **Moving a toggle** to another note keeps its history. A copy gets an
  id of its own and starts new.
- **Leaving things out:** *Don't study this card* while studying, or the
  crossed-out eye on a note's row. Both are listed under *switched off*
  to bring back.

## Sync and privacy

What you learned syncs with your notes, so you can study on the phone and
carry on at the desk; each device's daily counts are added up. The record
holds when a card is due and a fingerprint of its words, not its text.
Linked folders aren't included: their files are yours, and Kurumi doesn't
write ids into them.
