# Lens prototype — PROTOTYPE, throwaway

**Question:** What should Nefertiti's three lenses (Stream, Presence, Atlas) look and feel like on web and mobile, and do they work as one product?

**Run:** `open prototypes/lenses/index.html` (single file, no build, fake data, nothing saved).

Use the bar at the bottom to switch lens and device. `?lens=stream|presence|atlas&device=both|web|mobile` also works.

Things to try:
- Stream: click a moment, then "Go on" to talk into it.
- Presence: press and hold the orb, release. Three turns cycle; the third shows the privacy approval.
- Atlas: click a node to scope the conversation to it.
- ME (top right): everything she knows, and what left the server. Search, filter by tag, add a fact, tap a fact to edit / re-tag / delete (with undo and a change history), and settle the "Needs your call" contradiction.
- Atlas: the same fact editing, scoped to the selected node.
- Presence turns 2, 4 and 5 change memory by voice: remember, correct, forget (with undo). Check Me or Atlas afterwards.

Memory is a live in-memory store shared by all lenses; reload resets it.

Not simulated: real voice, swipe/pinch gestures (tabs stand in), pan/zoom on the map.

**Verdict:** _to fill in after review — what carries into production UI, what changes, what is dropped._
