---
name: design-first
description: Design-first workflow for the Quacksteps extension UI. Use BEFORE writing code for any feature or change that affects what people see or do (side panel screens, settings, rows, buttons on GitHub pages, the extension icon, copy, states, motion), and again whenever feedback after the build changes the UI or UX. Draws options in the "Quack — Panel" canvas, waits for the user's approval, adds the approved design to the final pages, then builds, and updates the canvas at the end so design and code stay aligned. Skip for changes with no visible effect (refactors, tests, CI, companion internals).
---

# Design first

The canvas is the shared picture of what Quacksteps looks like. Design there first, build after the user approves, and leave the canvas matching what was built.

**Canvas:** "Quack — Panel", https://claude.ai/artifact/NZX1jqpKgAHJn6ZBZ7nRTE (slug `ae9a3560-96f1-48c4-b35b-3b278864b639`). It is private to its owner. If you can't open it, say so and ask how to continue; don't start a second canvas.

## 1. Design

1. Read the canvas's `SKILL.md` instructions, `project/canvas.json` and its open comments. Read the current component in `extension/components/` too: where the canvas and the code differ, the code is what people see today.
2. Check that the data exists before drawing it. The list of PRs comes from the companion through `gh`, only while the panel shows it and only when it's turned on; the open PR is read from its GitHub page. Add no Chrome permission without asking. Don't draw something that can't be built.
3. Start from the existing artboard for that screen. Take colors and components from `extension/components/panel.css`.
4. Put the proposal on a page of its own, `Exploration · <feature>`, in this canvas. Don't change the approved artboards yet.
5. When there is a real choice, draw two or three options side by side with the same made-up PRs, so they can be compared. Never put real PR titles, people or private repo names on the canvas. Quacksteps is for anyone, so don't design around one team's tools: any AI reviewer, any organisation.
6. Draw every state people can meet (default, loading, empty, error, companion offline), in light and dark. For a first round of options, the default state is enough; draw the rest for the option the user picks, before asking to build it. Add one blue note with the limits.
7. Keep it simple and quiet: make clear what needs attention, and leave out text that states the obvious. Quiet doesn't mean bland: the missing-clone and loading screens use the logo's webbed foot (never the duck), with motion that matches the thinking animation. Empty lists get plain, generic art in the brand colors, with no feet and no motion. Copy keeps the brand's dry humour where it fits, and next steps are clear. Errors and actions stay plain.
8. Look at the rendered result and fix what's wrong before showing it.

## 2. Ask, then stop

Give the link to the page (`<canvas url>#page-<id>`), say in a few lines what it does and what you decided, recommend one option, and ask one question: which design is OK to build?

**Write no feature code until the user says yes.** An earlier "add X" is a request for the feature, not approval of the design. If they give feedback, update the canvas and ask again. Comments on the canvas count as feedback; read them before each new round.

## 3. Add it to the final design

An approved exploration goes into the final design straight away, before you build:

1. Read the canvas's current version again, then put the approved design on the main pages (`Light`, `Dark`): update every artboard that shows the changed part, and add new ones for new screens and states.
2. Keep the exploration page, and change its note to "Approved on <date>, now in the final design".

## 4. Build

Build the approved design. If something can't be built as drawn, or you find a better way, update the canvas and check with the user before you go on, unless the difference is too small to notice.

## 5. Align the canvas

Do this at the end of every turn that changed the UI or UX, including small feedback after the build ("make it smaller", "change this text"). The user shouldn't have to ask.

1. Compare the built UI with the artboards: layout, copy, colors, states, motion, and what each action does.
2. Read the canvas's current version again (the user may have edited it), then update every artboard that shows the changed part, light and dark.
3. In your answer, say in one line what changed on the canvas. If you couldn't update it, say that too.

For quick feedback after the build, change the code first and the canvas last, once the user's changes have settled within the turn. Go back to step 1 only when the feedback asks for a different design, not a tweak.
