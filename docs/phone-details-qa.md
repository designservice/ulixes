# 1.6.8 PhoneDetails QA

The comparison build is PhoneWriting (a975ae9). The phone version picker and
the two-way comparison picker use a lighter selected segment in dark mode.
The phone keyword prompt now shares the single filled field treatment with
word goals. Only these two prompts opt in.

## Style changes

Four button transitions now follow the normal cascade. A temporary host
transition freeze can suppress their animation. The 180 ms swipe return
still takes precedence when reduced motion is off. The lock preview uses
one opaque background declaration with a dark-mode variable. Its two colors
remain #e5e3e4 and #242426. The other three priority rules protect direct editor
embed spacing and hide the workspace and covered dialogs.

## Local verification

- Build, release checks and 2,096 tests passed. The priority inventory contains
  five declarations. Run `node scripts/verify-gesture721.mjs` with full git
  history to replay the stylesheet changes.
- Offline WebKit and Chromium fixtures each compared 210 segment states.
  Only dark phone colors changed. The selected fill has 3.21 to 1 contrast
  against the track and white text has 5.07 to 1 against the fill.
- WebKit checked 56 keyword cases across seven widths, both languages,
  light and dark colors, and empty and populated suggestion lists.
  The keyword values saved after toggling suggestions matched the baseline.
- A temporary vault fixture verified upgrade, repeat install, backup and
  restore from 14 previous packages. These checks do not exercise a physical
  phone, iCloud delivery or the community review service.

The single deprecated API warning is the IME fallback in `src/ime.ts`.
[MDN's keydown guidance](https://developer.mozilla.org/en-US/docs/Web/API/Element/keydown_event#keydown_events_with_ime)
explains why a final candidate key can report a false isComposing value.
The input regression tests cover this case.
