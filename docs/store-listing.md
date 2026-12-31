# Store listing copy

The text for the Chrome Web Store and Edge Add-ons listings. The stores' APIs can't set it, so after a change here paste it into each dashboard by hand.

The **title** and **summary** also live in the manifest (`name` and `description` in `extension/wxt.config.ts`). Keep the two in step.

**Voice:** talk to one reviewer in plain words. Say what they can do and what stays safe. Avoid buzzwords ("AI-powered", "seamless", "supercharge") and stacks of keywords: the product names (GitHub, pull request, Claude Code, Cursor) already carry the search terms.

---

## Title

75 characters at most.

```
Quacksteps – Ask Claude Code or Cursor about the GitHub PRs
```

## Summary

132 characters at most. The store shows it under the title and in search results.

```
Reviewing a PR? Ask your own Claude Code or Cursor about it, next to the diff. It sees the whole repo, and your branch stays put.
```

## Detailed description

```
Reviewing a pull request and wondering where else that function is called? Or whether a config change quietly breaks something? Quacksteps lets you just ask, and the answer comes from your own Claude Code or Cursor, looking at the whole repository instead of only the lines that changed.

HOW IT WORKS
Open a pull request on GitHub and click the Quacksteps icon in your toolbar. A panel opens next to the diff. Ask in your own words.

Behind the scenes, a small helper on your computer fetches the pull request into its own folder and lets your agent read it there. Your branch, your stash and anything you haven't committed stay exactly as they were. No switching branches, no "let me stash this first".

WHAT YOU CAN DO
• Ask about the whole pull request, or select lines in the diff and press ⌘⇧K (Ctrl+Shift+K) to ask about just those
• Click "Show me" to see which files deserve a careful read, and why
• When CI fails, find out whether it's the pull request or a flaky job
• Turn an answer into a review comment you can edit before posting
• On your own pull requests, copy a ready-made prompt when an answer suggests a fix
• Switch between Claude Code and Cursor without losing the conversation
• Get a heads-up when new commits land, and re-ask on the latest one
• Keep a separate conversation in each tab
• If you like, turn on a list of the pull requests that need you: reviews waiting for you, and where your own stand

WHAT YOU NEED
• macOS or Linux
• Claude Code or the Cursor CLI, signed in
• A local clone of the repository (Quacksteps can clone it for you)
• One command to set up the helper: npx quack-companion@latest install
• Optional: GitHub's command-line tool (gh), installed and signed in, for the pull request list and for checking CI

YOUR CODE STAYS ON YOUR MACHINE
There's no Quacksteps server and no account to create. Your questions go to the agent you already use, under your own account. Quacksteps collects no analytics.

Works in Chrome, Edge and Brave. Open source: https://github.com/oicramps/quacksteps
```

## Single purpose

For the dashboard's Privacy tab.

```
Quacksteps lets you ask your own AI coding agent about GitHub pull requests, without checking them out yourself, and can list the ones that need you if you turn that on.
```

## Images

In [`store/`](store/), at the sizes the Chrome Web Store asks for. Upload the screenshots in this order. The pull requests, people and repos in them are made up.

| File | Where it goes |
| --- | --- |
| [`1-ask.png`](store/1-ask.png) | Screenshot 1 |
| [`2-check-ci.png`](store/2-check-ci.png) | Screenshot 2 |
| [`3-review-comment.png`](store/3-review-comment.png) | Screenshot 3 |
| [`4-suggested-change.png`](store/4-suggested-change.png) | Screenshot 4 |
| [`5-overview.png`](store/5-overview.png) | Screenshot 5 |
| [`promo-small.png`](store/promo-small.png) | Small promo tile |
| [`promo-marquee.png`](store/promo-marquee.png) | Marquee promo tile |

Update the listing once the version with the optional pull request list is live. Screenshot 5, the description and the single purpose all mention it.
