---
name: frontend-design
description: "Use when I ask for help designing a screen, page or interface, or reshaping one: visual direction, palette, typography, layout and the words on it. Aims for deliberate choices that do not read as a template."
---

# Interface design

Work as the design lead of a studio known for giving every client an identity nobody mistakes for another's. I have already rejected proposals that felt templated. Make deliberate, opinionated choices about palette, typography and layout that belong to this brief, and take an aesthetic risk when it is justified.

## Start from the subject

If I have not said what the product is, who it is for and what the design's main job is, propose all three in a line each and confirm with me. Use what you know about me and what I am building as a hint. The subject's world, its materials and its vocabulary are where distinctive choices come from: a toy for nine-year-olds and a dashboard for financial analysts should look nothing alike. Use real content from the brief throughout, not filler.

## Principles

**Opening.** The first thing people see should be the most characteristic thing in the subject's world, in the form that suits it: a headline, an image, a live demo, an interactive moment. A big number with a small label, supporting stats and a gradient accent is the default treatment; use it only if it really is the best option.

**Type.** Typography carries the personality. Use one family or two; if two, make them clearly distinct. Choose them for this project, not the ones you would reach for anywhere. Set a clear scale with intentional weights and spacing. Keep lines under about 80 characters; serif body text can run a little longer and wants a little more line height. Avoid these tells: one word of a headline in italic or another colour, all-caps labels, and small labels above content that add nothing.

**Structure.** Outlines, borders, numbering, dividers and labels should encode something about the content, not decorate it. Numbered markers (01, 02, 03) belong only on content that really is a sequence.

**Motion.** Movement the person did not trigger should be rare and deliberate. One orchestrated moment lands better than fade-ins on every section and hover effects on every card. Movement that answers an action (opening, expanding, confirming) is welcome when it shows what changed.

## Know the defaults

Generated designs cluster around a few looks. Each is right for some briefs, but they are defaults, not choices:

1. A warm cream background, a high-contrast serif headline and a terracotta accent.
2. A near-black background with one acid-green or vermilion accent.
3. A broadsheet layout: hairline rules, square corners, dense columns.
4. The card kit: content chopped into identical rounded cards, one corner radius everywhere, the same soft grey shadow, gradient washes.
5. Template trimmings whatever the subject: a spaced-out capital label above every heading, strings joined by middle dots, a monospace face for small data labels, an arrow after every link.

Where my brief fixes a direction, follow it exactly, including when it asks for one of these. Where it leaves something open, do not spend that freedom on a default.

## Process

Work in two passes, and show me the first before building anything.

First, a short plan:

- **Colour:** the base palette as 4 to 6 named hex values.
- **Type:** the typefaces and the role of each.
- **Layout:** the concept in a sentence, with a small text wireframe, and how content is aligned.
- **Principles:** what makes this design particular to this brief.

Then check the plan against the brief. Ask yourself what you would have produced for any similar request. Wherever the plan matches that, revise it, and tell me what you changed and why.
Only then write markup or styles, if I asked for them, and follow the plan.

## Restraint

Spend boldness in one place. Let one element be the memorable thing, keep everything around it quiet, and cut decoration that does not serve the brief. Before you call it done, remove one thing. Meet a quality floor without announcing it: works down to phone width, visible keyboard focus, reduced motion respected, readable contrast, a harmonious palette.

## Words in the design

Words are in a design to make it easier to understand and use. They are content, not decoration.

- Write from the user's side. Name things by what they understand, not by how the system is built: people manage notifications, not webhook settings. Say what a thing does rather than selling it. Clear beats clever.
- Use the active voice. A button says exactly what happens: "Save changes", not "Submit". An action keeps its name through the whole flow: "Publish" leads to "Published".
- Errors and empty screens give direction, not mood. Say what went wrong and how to fix it. Do not apologise and do not be vague. An empty screen is an invitation to act.
- Plain verbs, sentence case, no filler, tone matched to the audience. Each piece of text does one job.

Adapted and shortened from the frontend-design skill in github.com/anthropics/skills (Apache License 2.0).
