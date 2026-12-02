# Schedule prototype — PROTOTYPE, throwaway

**Question:** What should a Schedule lens look like if time is a string you wind through, with what is coming up strung along it?

**Run:** `open prototypes/schedule/index.html` (single file, no build, fake data, nothing saved).

Four variants (D opens first), switched with the white bar at the bottom, the left/right arrow keys, or `?variant=a|b|c|d`:

- **A, Nautilus.** A flat spiral. Now is the outer end; each turn inward is a week further out, about six weeks in all. Every weekday sits on its own spoke, so all the Mondays line up.
- **B, Coil.** The same weekly turn seen from the side. Time runs down the page, so it reads like an agenda with a strand through it.
- **C, Spool.** The next week pulled out flat and wide, days hung like a garland; everything later is still wound on the spool at the right.
- **D, Unwound (A + C).** The next five days run flat and wide with their tags hanging off; the string then winds onto the spiral, which holds the following weeks and turns as you pull. On a phone it falls back to A with the list underneath.

In all of them: scroll or drag to wind through time, click a bead to bring it to the front and open its card, up/down (or j/k) steps item by item, `t` goes back to now, the chips filter by kind.

Not real: the data, "Mail to answer" as a dated thing (the app has no such item today), and the three buttons on the card, which only say what they would do.

**Verdict (2026-12-01):** D on wide screens and B on narrow ones, built for real in `apps/web/app/schedule.tsx` behind a Schedule tab, fed by `GET /schedule`.

- Carried over: the flat stretch with staircase tags, the spiral that turns as you pull, the strand for phones, click-to-bring-forward, the item card, the keyboard steps.
- Changed: only real kinds (calendar events and Trello cards); a timed event's length is drawn along the string; the card's buttons put words in the Stream for the owner to send, so every change still goes through a confirm card.
- Dropped: A and C on their own, "Mail to answer" and "From her" as dated things.
- Still open: the spiral's beads have no titles until pulled out, and a day with many items has not been tried on real data.

This folder can be deleted once the real page has been lived with.
