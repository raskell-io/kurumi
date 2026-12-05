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
- **A picture in the question:** paste or drop an image while the cursor is
  in the toggle's title. It shows under the title in the note and is part of
  the question in Study ("What does this matrix show?" with the matrix), with
  the answer still hidden. Pictures inside the toggle belong to the answer.
- *Study* in the row of buttons under a note's title starts on that
  note's cards. The sidebar shows how many cards are due.

## Cards without writing them one by one

You don't have to make toggles by hand. Three ways to have them written:

**Ask any chat assistant, then paste.** Give Claude, ChatGPT or another
assistant your lecture notes or a chapter and ask for cards. Copy its answer
and paste it into a note: every card arrives as a toggle. A prompt that works:

> Make study cards from the text below. Write each card as two lines,
> `Q: <question>` and `A: <answer>`, with an empty line between cards. One
> thing per question. Answers short enough to check myself against. Formulas
> in LaTeX between dollar signs.

Kurumi reads two shapes when you paste:

- `Q: … A: …` pairs (also *Question / Answer*, *Frage / Antwort*, numbered or
  bold), when the pasted text is a list of at least two such pairs;
- `<details><summary>question</summary>answer</details>`, in whatever layout
  the assistant chose: on one line, indented, or wrapped in a code block.

Anything else you paste is left as it is. Formulas in the answers arrive as
formulas ([pasting](editor.md#pasting)).

**Ask Kurumi's assistant** (with a model set up, see [AI](ai.md)): "make
cards from this note" adds them to the note as toggles, shown as a change you
can undo.

**From Claude Code, Claude Desktop or Cursor**, through the
[MCP server](ai.md#agents-outside-kurumi-the-mcp-server): its `add_cards`
tool puts cards into a note of your synced folder, a new one or one that
exists.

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

## Practice exams

Cards are for what you have to remember. For what you have to be able to
*do* (a maths exam, a physics problem set), *Study → Practice exams* turns
old and mock exams into exercises and serves the kind that matters most
first.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/practice-exams-dark.webp">
  <img src="images/practice-exams.webp" alt="Practice exams: a Solve button, the exercise types with the share of exams each comes up in, and three exams with their exercises">
</picture>

1. **Add exams.** Choose the PDFs, several at once, or drop them on the
   page. Each file is kept as an attachment of a note in the folder
   *Practice exams*, so it syncs and exports like any other attachment.
2. **Check the exercises.** Kurumi reads the text of the PDF and marks
   where each exercise begins and ends from its numbering ("Aufgabe 3",
   "Exercise 2b", "Problem 4", or plain "1.", "2.", "3."). Open an exam to
   see the marks on its pages. Pull a mark's upper or lower edge to fit it,
   drag over a page to mark an exercise yourself, and pick a mark to change
   its number, remove it, or say that it *goes on elsewhere* (the next mark
   you draw is added to it, for an exercise that runs over a page break).
   A scan has no text to read: mark its exercises by hand, or use *One
   exercise per page*.
3. **Say what type each one is**: "Integrals", "Thermodynamics". A heading
   like "Aufgabe 1: Integrale (10 Punkte)" fills it in for you. The type is
   what makes the sorting work, so exercises without one come last.
4. **Solve.** An exercise is shown as it is printed, formulas and figures
   included. Solve it on paper, then say how it went: *Not solved*, *With
   effort*, *Solved* or *Easily*. One you couldn't solve comes back in the
   same session; the others come back when you are about to forget how,
   scheduled by the same FSRS as the cards.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/practice-exam-dark.webp">
  <img src="images/practice-exam.webp" alt="An exam's first page with two exercises marked on it, and the panel for the picked one: its number, its type, a photo of the solution">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/practice-solve-dark.webp">
  <img src="images/practice-solve.webp" alt="Solving: the exercise as it is printed, and the buttons Not solved, With effort, Solved and Easily">
</picture>

**What comes first.** A type's importance is the share of your exams it
comes up in: what was asked in four exams out of four will be asked again.
With a single exam it is the number of exercises of that type. A session
takes the most important type first and then one exercise of each type in
turn, exercises you once solved and are about to lose before ones you
never tried. Rename a type on its row; giving two types the same name
merges them.

**Solutions.** Exams often come without them. While solving, or on the
exam's page, *Add a photo of the solution* keeps a picture (your own
worked solution, a photo of the board) that is shown when you are done
with the exercise. It is stored in the exam's note.

Solved exercises count toward the same daily goal, streak and points as
cards. Nothing here asks an AI model: the split is read off the PDF's own
numbering, the rest is counting. Removing an exam removes its exercises
and what you learned of them (with undo); the file stays in its note.

## Sync and privacy

What you learned syncs with your notes, so you can study on the phone and
carry on at the desk; each device's daily counts are added up. The record
holds when a card is due and a fingerprint of its words, not its text.
Linked folders aren't included: their files are yours, and Kurumi doesn't
write ids into them.
