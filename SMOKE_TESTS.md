# Smoke Test Checklist

Manual verification before each release. Run through **all** sections.
Testing subreddit: **r/CantSayAnything** (auto-removes all posts/comments).

---

## Prerequisites

- [ ] `yarn build-chrome-dev` succeeds
- [ ] `yarn build-firefox-dev` succeeds
- [ ] `yarn test` — all integration tests pass
- [ ] `yarn test:e2e` — all E2E tests pass
- [ ] `yarn lint` — no errors
- [ ] `yarn screenshots` changes no file. If it does, a page in the stores' screenshots has changed: look at the new ones and commit them, as the publish puts them on the stores' pages
- [ ] `node scripts/chrome-run-lookup.cjs` (after `yarn build-chrome-dev`, outside the sandbox) — the removal check against live Reddit with no login: the canary comes back REMOVED and the log names the fetch routes that served

---

## Installation / Welcome

- [ ] Load unpacked extension in Chrome → welcome page opens if logged out of Reddit; otherwise the history page opens
- [ ] The welcome page offers copies first, "See other people's removed comments" with "Turn it on", then "Know when yours are removed" with "Open Reddit" and a grey line, not red: "Once you're logged in, this page moves on by itself."
- [ ] "Turn it on" gives way to "✓ It's on." and the icon's yellow "!" goes. It stays with copies off, for someone who follows a post or comment, and for someone who was logged in before
- [ ] Log in to Reddit in another tab: the welcome page says who you are, subscribes you and moves on to the history page, with no click
- [ ] The popup, never logged in: the offer of copies, and below it "Want to know when your own posts and comments are removed, or ones you follow, or ones by people you watch? Log in to Reddit in this browser." with "Connect"
- [ ] History, never logged in: the same sentence at the top, no "⚠", and nothing about monitoring or scanning. The offer of copies is below it with copies off, and gone with copies on
- [ ] In a private window, with the extension allowed there, the popup and History say "Log in to Reddit in a normal window, not a private or incognito one." in place of "Log in to Reddit in this browser." The popup's two warnings about the login end with it too. Chrome and Edge show no "Connect", "Log in to Reddit" or "Check again" there, and Firefox leaves out only "Log in to Reddit"
- [ ] In a Chrome or Edge private window, while the popup says Reddit's public view isn't loading (`chrome.storage.local.set({ error_status: 'public_view_unavailable' })` in the extension's service worker console shows it until the next check): it says to open www.reddit.com in a normal window, and has no "Open www.reddit.com" button, with or without a Reddit tab in the private window. A Firefox private window keeps the button
- [ ] Firefox set to "Never remember history" (Settings, Privacy and security, History), with the extension allowed in private windows: the popup and History ask you to log in "in this browser", and name no normal window and no people you watch. Logged in, Options' "last check" moves on by itself every minute, and a second account can sign in. No copies are offered. After Firefox restarts, the popup says you don't seem to be logged in until you log in again
- [ ] That Firefox again, the extension removed and installed with private windows left out, then allowed there from its add-ons page: a few seconds later History opens, or the welcome page with nobody logged in, the popup shows the account, and checks run

---

## Popup

- [ ] Click extension icon → popup opens
- [ ] Subscribed user is listed
- [ ] The gear opens Options in a tab of its own
- [ ] The theme button goes through all three themes, from "Match your system" first to the look the system isn't showing, its tooltip naming the one in use
- [ ] "mark all as seen" link works
- [ ] Badge count shows correctly (or is empty when no unseen changes)
- [ ] Signed in as another account, the first one's unseen changes still count on the icon and give it a row in the popup, until 30 days after its last change; History lists them after that too
- [ ] With a warning up and changes unseen (e.g. sign out of Reddit), the icon shows the count and a !, as 3!, in yellow; its tooltip names both, and the popup's warning is first, under the status line
- [ ] "send a test notification" shows a notification, and under the link "Sent. If none shows, notifications may be off in your system's settings."; with a notify setting off, its message names the disabled type(s)

---

## Options Page

- [ ] The popup's gear, the toolbar menu's Options and the extensions page's "Extension options" each open Options in a tab of its own; one already open comes forward
- [ ] Wide window: the sidebar's eight groups stay in view while the page scrolls, the highlight following; a sidebar link brings its group's name to the top
- [ ] Window under 760 pixels wide: the groups are a row of links at the top that scrolls sideways and stays there; options.html#second-account lands just below it, "Second account" highlighted
- [ ] Every change saves at once, with "✓ Saved" beside its name for a moment; close the tab and reopen it, and the change is there. No save button
- [ ] Removed, Locked and "Collapsed for others" each offer "Notify and count on the icon", "Count on the icon only" and "Off"
- [ ] "Turn off all notifications" drops each notifying choice to "Count on the icon only" and turns watched people's notifications off, leaves "Off" alone, and shows "Notifications are off. Counts on the icon stay." with Undo, which puts them back
- [ ] With every choice on "Count on the icon only": detection updates badge and history, no notification appears (including the install-time backlog notice)
- [ ] "Send a test notification" shows one; with a kind not notifying, or watched people's notifications off while copies are on, its message names them
- [ ] "Minutes between checks": a whole number saves on Enter or on leaving the box, and checks follow it; 0, a fraction or words are refused with "Not saved: enter a whole number of minutes, 1 or more.", and the stored number stays
- [ ] With copies off, "Notify me of their removed posts and comments" and "People you watch" are dimmed, with "Watching people needs copies of what you read." and "Turn it on", which turns copies on and undims them
- [ ] "Whose posts it checks" names the account you're signed in to Reddit with and counts what you follow and the people you watch, each "Manage ↗" opening its page; the people's opens the removals page at "People you watch"
- [ ] The removals page: with copies off, its own "Turn it on" turns them on, there and in a watch question (removals.html?watch=SomeOne); with copies on, "Notify me of their removed posts and comments" above the people watched changes Options' row of the same name, and the other way round
- [ ] Theme: "Match your system", "Dark" and "Light" change this page at once, and the popup's
- [ ] Troubleshooting: "Check now" says a check started, "Report a problem ↗" opens the form on feedback.reveddit.com with the version, browser and log filled in and leaves Options open, and "Copy the log" copies. "Hide post and comment ids" hides them in both, and the form's own box then shows ticked and greyed out. "Include your username" adds it to "Copy the log" only, and both are off again when Options is reopened
- [ ] "report a problem" in the popup opens the same form, with the ids in. "Post publicly on GitHub" there opens GitHub's form with the version filled in, and the log it puts on the clipboard has no ids
- [ ] Firefox, with "technical and interaction data" off for the extension (about:addons, its Permissions tab): "report a problem" in the popup asks nothing and opens Options at Troubleshooting. "Report a problem ↗" there asks. Deny opens the form without the details, and the next click asks again. Allow opens it with them, and from then on the popup opens the form straight away.
- [ ] A paused setting: run `chrome.storage.local.set({ dev_disable_collapse_check: true })` in the background's console, and "Collapsed for others" shows "Paused for now while Reveddit looks into a change on Reddit. It comes back by itself."; `false` takes it away
- [ ] "How often it checks" has a card "When Reddit stops answering the usual way": "Your posts and comments" says "Checked the usual way" and "Second account" says "Not connected" or "Reads the usual way"; with no second account, "Check your older posts and comments too" is dimmed with "Needs a second account." and "Connect one", which lands on the second account. At 5 minutes or more between checks, "Pick up new posts and comments within a check or two" is dimmed with why; under 5, its hint gives the minutes and MB a day each way. Both switches change the popup's lines, and the other way round
- [ ] While Reddit isn't answering the usual way (`chrome.storage.local.set({ dev_own_list_pages: 'on' })` in the background's console, then a check): the first line says "Checked through your profile page since" a time, in yellow, and a dot shows beside "How often it checks" in the sidebar; `chrome.storage.local.remove('dev_own_list_pages')` and a check take both away. With a choice on, `'off'` instead shows the paused line under it

---

## Content Script — Reddit Follow Button

- [ ] Old reddit: posts and comments have a `follow-rev` link
- [ ] New reddit: comment rows on threads and profiles have a follow button, a bell icon whose tooltip reads "Get told if this is removed", and so does the end of a post's action row on threads and feeds
- [ ] Click follow on someone else's comment and on a post → the link flips to `unfollow-rev`, or the bell fills in and its tooltip says "Stop following this", and each item is counted in the popup's "followed" row
- [ ] Click unfollow → it flips back and the item leaves the "followed" list
- [ ] Your own comments get a disabled button whose tooltip says why
- [ ] Options' "Show a bell under posts and comments, for following them" off removes them on both reddits, after a page reload

---

## Monitoring & Detection (r/CantSayAnything)

- [ ] Subscribe to your own user
- [ ] Post a comment in r/CantSayAnything
- [ ] Wait for 1–2 monitoring cycles (check alarm interval in options)
- [ ] Extension detects removal — badge count increments
- [ ] Notification appears (if notifications enabled), titled "reveddit real-time": "Your comment in r/CantSayAnything was removed."
- [ ] History page shows the detected removal with correct action type
- [ ] Post a comment in an ordinary thread → within a few checks the diagnostic log has `collapse check, whole thread: t1_… open` (a reply's says `opened at t1_…`), and that check has no login check of its own
- [ ] The same for a reply to an older comment in a thread others are posting in: `open`, not `unknown`
- [ ] A comment others see folded in its thread (open the thread in a private window, newest first) → one notification, "Your comment in r/NAME is collapsed for others.", and a "collapsed for others" card on the history page
- [ ] A reply of yours, under two days old, whose parent moderators removed in its first day → one notification, "The comment you replied to in r/NAME was removed, so yours is harder to see.", and a "parent removed" card on the history page, not red, with its own button above the list. Nothing for a parent its author deleted, or one of your own

---

## History Page

- [ ] After a detection: history table renders with columns (action, time, type, author, link)
- [ ] "removed" actions have correct styling
- [ ] With two kinds of action or more: "All" and a button for each kind with its count, "Removed" with a red dot; choosing one lists that kind, choosing another adds it, "All" lists everything; "Sort by" changes the order
- [ ] Comment links navigate to the correct Reddit thread
- [ ] Post links navigate to the correct Reddit submission
- [ ] Click an account's row in the popup, or its notification, with changes unseen → the icon's count loses them at once, and the page opens at the latest of them, scrolled down to it where another account's newer ones are above; a reload opens it at the top
- [ ] Under the title, the popup's status line (last check, next); while a warning is up, a yellow line at the top points to the icon, and the welcome reads "Monitoring u/NAME" without "is active"

---

## Posts and comments you follow

- [ ] From the popup, click the "followed" row (its tooltip "Posts and comments you follow") → "Posts and comments you follow" opens; an account named "other" keeps its own row
- [ ] On a Reddit post or comment page, turn on the popup's "follow this post" or "follow this comment" switch, or right-click a link to a post or comment and choose "reveddit follow" → the item appears on that page, "followed" and a date on it, with "unfollow"
- [ ] Right-click a link to a person's profile: the menu offers "reveddit watch" alone, which opens the removals page's question to watch them; a link to a post on a profile offers both
- [ ] Monitored followed items appear in history when changes are detected, as "a comment you follow" or "a post you follow", with no username. A click on their notification, or on the popup's "followed" row while it counts any, opens History at the first of them; the followed page links there too ("See what happened to them on History")
- [ ] "View on reveddit" under a comment on History opens it in its thread on reveddit.com, with no API key there; one whose post isn't known has no such link

---

## Website connection (reveddit.com)

The site reaches Reddit through the extension's bridge, using your Reddit login. Chrome: test a dev build against the dev site (`yarn start` in the website repo, http://localhost:8080), because the live site only messages the store version's ID. Firefox: the live site works with any build (`scripts/firefox-bidi.cjs` checks it; see README).

- [ ] Status shows right at first paint: the green "running" banner appears immediately, with no install pitch flashing first
- [ ] Turn the extension off and reload: the red "isn't running" banner appears immediately, not green for a few seconds
- [ ] Logged in to Reddit: your user page (`/y/<you>/`) and a thread load with no "Could not connect" box
- [ ] With a removal on the icon's count, open `/y/<you>/`: the count clears once your items load, and the popup's row for you shows 0
- [ ] Your own removed items, e.g. the r/CantSayAnything comment from the monitoring test above, show as removed on `/y/<you>/`, not intact
- [ ] On `/y/<you>/`, a removed comment of yours shows its own words, not `[removed]`, and one that History lists as collapsed has the label "Collapsed for others", with a clock and "checked … ago" beside it once History's time for it is more than a day ago. In its thread there, a removed comment of yours shows its words and your name too, still in red, also with an API key saved, and in Firefox
- [ ] With two accounts the extension has checked before: sign out of Reddit and in to the other one. As soon as Reddit's front page shows, open `/y/<the other one>/`: its removed comments are counted and marked at once, with no reload, and the first account's page says that Reddit no longer shows which of someone else's comments were removed. Once on new Reddit, once on old
- [ ] With a Reddit API key saved in the site's settings too: `/y/<you>/` still counts your removed comments ("3 of 24 were removed"), and someone else's page says that Reddit no longer shows which of their comments were removed
- [ ] With a moderator account: someone else's page with something you removed is still theirs: the same line, and a headline that counts only posts
- [ ] An account only you can see (a shadowbanned test account): the popup says "Only you can see your account", with the day it was noticed, "Appeal to Reddit" and "What does this mean?". One notification comes about ten minutes after that, and no second one. A click on it opens `/user/<you>/`, which shows a red box, and "Show my items" lists them. After signing in as another account, a click on it still opens the first one's page
- [ ] An account Reddit suspended for good: the popup says "Reddit suspended your account", with the day it was noticed and "Appeal to Reddit", and nothing of a shadowban. No notification comes. `/user/<you>/` shows a red box with the same words, and "Show my items" lists them
- [ ] An account whose every post and comment was removed by moderators (a new test account with one comment in r/CantSayAnything): the popup says "Your profile appears empty to logged-out users. That can mean a shadowban, or that everything on it was removed, or is NSFW, quarantined or in private subreddits.", with no notification, and `/y/<you>/` shows its list, not a red box
- [ ] Signed out of Reddit: with an API key saved on the site, a thread there with a removed comment of yours still says `[removed]`, without your name
- [ ] With a moderator account: a subreddit you moderate shows mod-removed posts as removed
- [ ] Logged out of Reddit: the "Could not connect" box says this browser isn't logged in to Reddit
- [ ] Options → "check now", then reload a reveddit page while the check runs: the page loads once the check ends (the diagnostic log shows "bridge: waited …ms for a monitoring cycle")
- [ ] As if Reddit refused its JSON (`chrome.storage.local.set({ dev_bridge_pages: 'on' })` in the background's console): `/y/<you>/`, someone else's page, a thread, one comment of it and a subreddit's page still load, your removed comments are still marked, "Load older ones" goes on past the first items, and the diagnostic log says "from Reddit's web pages". Once with an account set to old Reddit. `chrome.storage.local.remove('dev_bridge_pages')` ends it

---

## Personal archive (posts and comments you read)

- [ ] A fresh install has "Keep a private copy of posts and comments you read" off; the popup's card, the what's-new page's "Turn it on", the welcome page's and the one in the history page's welcome banner (history.html?welcome=1) tick it in options at once, without saving the page
- [ ] A fresh install's popup has no card for a release. An update opens no tab, and one from 0.0.6.4 puts NEW on the icon until the popup opens; one from 0.0.6.5 doesn't. After it, the popup's "v0.0.6.10 released" card links "See what's new →" to the what's-new page, or "See what's new since you last looked →" for someone who closed an earlier version's card with its × or opened that page before. It has no link if they did so, or installed, at 0.0.6.9, as the card itself says all that's new since. Opening the page is a look too: the next popup has no card
- [ ] The what's-new page starts with each version since that look, newest first, with its notes, and is the same after a reload. If 0.0.6.3 is one of them, or it isn't known when they last looked, it's told of in full: "New in version 0.0.6.3", "Options now has a page of its own", "Open Options", which opens Options in a tab, and a picture of Options; "Also new", four boxes, the first picturing three notifications and the second the icon's yellow "3!" over the popup with a warning; then any versions before it that they missed, and links to the version history and GitHub issues. The pictures are light or dark as the extension's own theme is, changing with it, and show Options and the popup as they are now (if not, `node scripts/whatsnew-pictures.mjs`, then build). Under 800 pixels wide, Options is pictured as a narrow window shows it
- [ ] The what's-new page with the archive off: above those links, "Keep a private copy of posts and comments you read?" with "Turn it on" and "How copies work", which opens Options at "Copies of what you read". "Turn it on" gives way to "✓ It's on." in its place with nothing moving; opened with the archive on, the page has no such box. In a private window the box says to turn it on from a normal window, with no button
- [ ] With the archive off, the popup after an update shows the "v0.0.6.10 released" card and, below it, the invite "Keep a private copy of posts and comments you read?" until it's answered: its × or "Turn it on" answers it, so the next popup doesn't show it, while the card's own × answers the card alone
- [ ] With the archive off, every thread in a community, on new and old reddit, gets a blue note above the comments, whether or not it shows a removal: "Reveddit Real-Time note", "Keep a copy of the posts and comments you read?" in bold, the details and "Turn it on", with × at the top right. On old reddit it starts where the comments do and ends where their words do, or at the sidebar in a narrower window. "Turn it on" turns it on and the note says "Copies of the posts and comments you read are on"; × closes it, in the other threads open too, and no thread offers it again, not even after a reload. None shows on a post on someone's profile, in a Firefox private window or container tab or a Chrome incognito window, or once it was turned off in options
- [ ] With it on, open a new reddit and an old reddit thread, wait 5 seconds, and the options page's usage line counts their comments, your own left out
- [ ] sh.reddit.com, new reddit for an account set to old reddit: comments read there count too, and a thread read on old reddit shows there the same copies and note as on www
- [ ] A Firefox private window, a Firefox container tab and a Chrome incognito window add nothing to the count
- [ ] A comment you read that a moderator then removes shows your copy in place of Reddit's tombstone on new reddit: no "[deleted]" and no "Comment removed by moderator", the comment's row beside its avatar holding the copy's one line: who wrote it as Reddit shows an author ("u/name · 42 points · 5 days, 2 hours ago", the time showing its date when hovered and opening the comment's own page when clicked, the comment not folding), then a red "Removed by moderators" label, which says "Reveddit Real-Time note" when hovered, then "Your copy, stored … ago" (two units, such as "3 days, 4 hours"), which says it's stored locally in this browser, and when, when hovered; "Reveddit Real-Time" nowhere else on the copy; then its words, and no reveddit.com link; turning the archive off brings Reddit's tombstone back as it was, with no reload; one its author deleted shows nothing, and leaves the count. This needs a removed comment with a reply that stays up, by someone other than the signed-in account: new reddit leaves out a removed comment with no replies, with no tombstone (the items below cover those)
- [ ] A comment whose account was deleted, its words still up, counts like any other; once a moderator removes it, its copy names its author "[deleted]", not "u/[deleted]"
- [ ] A comment read where its community hides scores ("[score hidden]" on old reddit, "Vote" on new reddit) gets no points on its copy; one read later with its score shows that score
- [ ] "clear saved posts and comments" asks first, then the usage line says none are kept; turning it off stops saving in open tabs without a reload
- [ ] A comment you read that its thread no longer shows, with nothing left to load: your copy shows in its place as soon as the page loads, reloaded while scrolled down too, with a grey "Removed or deleted" label, with no click, and the note above the comments, headed "Reveddit Real-Time note" with its count in bold, lists it, its line going to the copy
- [ ] A few seconds later, its own page is read on its own: while it runs the copy says "Checking which…"; a moderator's removal turns the label to a red "Removed by moderators"; an author's deletion leaves a tombstone in its place, a grey "Deleted by its author" label, "Your copy is gone with it." and "[deleted]" for who wrote it, with no words, its replies still under it; reloaded, the tombstone is there again with the copies under it, while one with no copy under it is gone, as Reddit leaves out a deleted comment with no replies; one Reddit's page doesn't say has a "check again" button right beside its label, then says so, and still does when the thread is reloaded; the note's last line counts the copies just as they're labeled, after a reload or a "check again" too
- [ ] A thread missing many comments you read (an AskHistorians thread you read a day earlier): every copy shows at once, and only 3 are read on their own that visit, the highest on the page first; the rest keep their grey "Removed or deleted" label until a later visit reads the next 3, or the "check which" button beside it reads one at once
- [ ] Back on the thread on any later visit, a copy found removed, by a check or by its tombstone, shows red straight away and is never read again
- [ ] A removed comment whose parent is gone too, with no place on the page: its copy shows in the note itself
- [ ] A copy put back in the thread has a fold button, "[–]" before who wrote it on old reddit and a round "−" in the middle of the avatars' column on new reddit: folded, its words and the copies under it hide and its line stays, and its line in the note opens it again. That line is one, as wide as the column allows: who wrote it · points · time, the label, "Your copy, stored … ago", with the same hovers as a filled copy's
- [ ] A copy put back sits where Reddit would have put it: never above a stickied comment, then by points on Best and Top (one that showed no points goes after the comments beside it), by time on New and Old, and after the comments, ahead of "load more comments", on the other sorts. On a page drawn as Reddit's of 2025 (each comment in its own shadow root), a reply's copy goes under its own comment, right under that comment's buttons, ahead of the replies Reddit shows rather than sorted among them
- [ ] It lines up with Reddit's comments beside it, on new and old reddit, at the top of the thread and among replies, and under a comment that shows no replies: it starts where they start, its lines where their words start, and its replies sit where theirs would, beside the thread line; a filled copy's words start where Reddit's words do beside it, and who wrote it where the author of the comment beside it starts
- [ ] A copy's words have the red line down their left and the faint red tint your own removed comments have, the line in the same column as yours (the same while it isn't known which, only its label grey), with its line above them where a comment's starts, and no card around the whole copy like the one Reddit puts around an awarded comment, in light and dark mode
- [ ] Old reddit: a "[removed]" you read gets your copy at once in its place, red "Removed by moderators", with no "Checking which…" and no read of its page, its author's later deletion or not; it looks just as a copy put back in the thread does: "[–]" and its one line where the tagline was (no "[deleted]"), then its words with the red line and tint where the "[removed]" was, with no grey box, even in a community whose style boxes comments' words (r/AskHistorians); a collapsed one opens to show it; its [–] folds it as Reddit's own [–] does, the line staying and the words and buttons going, and [+] opens it again; turning the archive off brings Reddit's tagline and "[removed]" back, with no reload
- [ ] New reddit: a filled tombstone folds as Reddit's comments do, by its row or its thread line, the row still saying who wrote the copy, and opens again the same way; where Reddit serves a removed comment folded (r/AskHistorians does), it opens to show the copy at once, as on old reddit, and folded again its row still says who wrote the copy
- [ ] While a second account signs in, or right after Reddit refuses with a 429, nothing is read and the copies stay marked removed or deleted
- [ ] A thread whose every comment you read was removed, so it shows none, gets the copies and the note too, and so does a thread you come back to with Back
- [ ] A check's reads come from the extension's background (about:debugging, Inspect, Network), with no Cookie header and no `rv_public` in the address, never through an open Reddit tab
- [ ] A thread in a private or 18+ community: the copies stay marked removed or deleted, Reddit's page didn't say, and nothing there is read again for a day
- [ ] A single comment's page opened from a notification, with context: only that comment's missing replies get copies, not its parent's other replies
- [ ] A post you read a few hours ago that its community's new posts no longer list (r/AskHistorians/new): its copy shows among them where its time puts it, with a grey "Removed or deleted" label, and a few seconds later its own page says which: the label turns to a red "Removed by moderators", or the copy goes, for one its author deleted. If every such copy ends up with "Reddit's page didn't say which.", Reddit gives the extension no page at a post's address any more

---

## Cross-Browser

- [ ] Firefox: load extension via `about:debugging` → all above features work
- [ ] Edge: load unpacked extension → popup and options work

---

## Regression Checks

- [ ] No console errors on popup, options, history, or welcome pages
- [ ] Service worker stays active (check `chrome://extensions` → "Inspect")
- [ ] Storage sync quota not exceeded with moderate subscriptions (~5 users)
- [ ] Context menu "reveddit follow" and "reveddit watch" entries appear on Reddit links
