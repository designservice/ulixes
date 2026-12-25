import { CATALOGUE_DRAWINGS } from './catalogue-drawings';
import { ODYSSEY_F7_ICONS } from './icons';

// 100-unit Obsidian viewBox. Keep silhouette and stroke decisions local to
// Ulixes controls, including when the host changes the SVG stroke weight.
const pin = '<path fill="currentColor" stroke="none" transform="rotate(40 50 50)" d="M32 6h36a6 6 0 0 1 0 12h-2l2 22c10 5 16 12 17 21a4 4 0 0 1-4 5H55l-2 35q-3 9-6 0l-2-35H19a4 4 0 0 1-4-5c1-9 7-16 17-21l2-22h-2a6 6 0 0 1 0-12Z"/>';
const outline = (paths: string) => '<g data-odyssey-line="1" stroke="currentColor" fill="none" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round">' + paths + '</g>';

const book = '<path d="M19 78V17a9 9 0 0 1 9-9h48q5 0 5 5v55H31a12 12 0 0 0 0 24h50M30 9v59M78 69q-8 11 0 22"/>';

export const WRITER_GLYPHS: Record<string, string> = {
  ...CATALOGUE_DRAWINGS,
  'odyssey-italic': '<path d="M45 18H79M57 18 43 82M21 82H55" fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="round"/>',
  'odyssey-paragraph': '<path fill="currentColor" stroke="none" d="M42 9H86a4.5 4.5 0 0 1 0 9H77v69a4.5 4.5 0 0 1-9 0V18H55v69a4.5 4.5 0 0 1-9 0V52h-4C26 52 16 44 16 30.5S26 9 42 9Z"/>',
  'odyssey-nib': outline('<path d="M8 90 23 37l43-23 21 21-23 43L8 93l35-35M76 6l18 18"/><circle cx="48" cy="53" r="7" fill="currentColor"/>'),
  'odyssey-pencil': outline('<path d="M8 91l9-23 59-59q5-5 10 0l6 6q5 5 0 10L33 84 8 91ZM18 68l15 15M69 16l16 16M32 69l45-45"/>'),
  'odyssey-add-group': outline('<path d="M90 57v18q0 9-9 9H15q-9 0-9-9V24q0-9 9-9h18l10 9h13M7 36h49"/><g fill="currentColor" stroke="none"><path d="M21 54h10v10H21zM42 54h10v10H42zM63 54h10v10H63z"/><path fill-rule="evenodd" d="M80 8a18 18 0 1 1 0 36 18 18 0 1 1 0-36M78 15v9h-9v4h9v9h4v-9h9v-4h-9v-9Z"/></g>'),
  'odyssey-goal': outline('<g stroke-width="8"><circle cx="50" cy="50" r="42"/><circle cx="50" cy="50" r="25"/><circle cx="50" cy="50" r="10" fill="currentColor" stroke="none"/></g>'),
  'odyssey-all': outline('<path d="M13 32l9-14q2-3 8-3h40q6 0 8 3l9 14q1 2 1 5v41q0 7-7 7H19q-7 0-7-7V37q0-4 1-5ZM13 34h22c2 13 28 13 30 0h22M12 59h23c2 13 28 13 30 0h23"/>'),
  'odyssey-inbox': '<g transform="translate(4 4) scale(.92)">' + ODYSSEY_F7_ICONS['f7-inbox'] + '</g>',
  'odyssey-sheets': outline('<path d="M15 21v62a9 9 0 0 0 9 9h45M60 7H37a8 8 0 0 0-8 8v55a8 8 0 0 0 8 8h41a8 8 0 0 0 8-8V33L60 7Zm0 2v17q0 7 7 7h17M42 49h31M42 62h31"/>'),
  'odyssey-templates': outline('<path d="M7 39V24q0-8 8-8h17l8 7M18 38l-2-11 60-11 4 21M79 23h6q8 0 8 8v44q0 8-8 8H15q-8 0-8-8V38h86"/>'),
  'odyssey-archive': outline('<rect x="13" y="17" width="74" height="16" rx="4"/><path d="M19 34v41q0 7 7 7h48q7 0 7-7V34M38 49h24"/>'),
  'odyssey-trash': outline('<path d="M12 24h76M36 23V13q0-6 6-6h16q6 0 6 6v10M20 25l4 60q1 7 8 7h36q7 0 8-7l4-60"/><path stroke-width="5" d="M36 38l2 39M50 38v39M64 38l-2 39"/>'),
  'odyssey-theater': outline('<g stroke-width="5.4"><path d="M5 25q17-15 40-15l7 26c4 18-3 30-14 34-13-1-22-9-26-21ZM19 36l6-2m8-2 6-2M25 49q10 7 17-4M53 27q21-2 43 12l-7 25q-4 19-26 22-12-5-15-17M61 44l6 2m9 2 6 2M59 66q11-10 18 2"/></g>'),
  'odyssey-screen': outline('<rect x="6" y="14" width="88" height="60" rx="8"/><path d="M35 88h30"/>'),
  'odyssey-scene': outline('<rect x="6" y="16" width="88" height="68" rx="9"/><path fill="currentColor" stroke="none" d="M39 33q0-4 4-2l29 17q3 2 0 4L43 69q-4 2-4-2Z"/>'),
  'odyssey-calendar': outline('<rect x="8" y="16" width="84" height="74" rx="10"/><path d="M8 37h84M29 7v17M71 7v17M27 54h1m14 0h1m14 0h1m14 0h1M27 71h1m14 0h1m14 0h1m14 0h1"/>'),
  'odyssey-statistics': outline('<path d="M9 10v78h82M10 62l22-23 21 21 29-30"/><path fill="currentColor" d="M65 28l25-6-7 25Z"/>'),
  'odyssey-export': outline('<path d="M83 39v46q0 9-9 9H26q-9 0-9-9V15q0-9 9-9h25l32 33H59q-8 0-8-8V7M50 80V51m-14 14 14-14 14 14"/>'),
  'odyssey-exit': outline('<path stroke-width="8" d="M45 17 12 50l33 33"/><path stroke-width="7.4" stroke-dasharray=".1 11.57" d="M80 17 47 50l33 33"/>'),
  'odyssey-section-menu': '<path fill="currentColor" stroke="none" fill-rule="evenodd" d="M50 5a45 45 0 1 1 0 90 45 45 0 1 1 0-90M27 43a7 7 0 1 1 0 14 7 7 0 1 1 0-14M50 43a7 7 0 1 1 0 14 7 7 0 1 1 0-14M73 43a7 7 0 1 1 0 14 7 7 0 1 1 0-14"/>',
  'odyssey-close': '<path fill="currentColor" stroke="none" fill-rule="evenodd" d="M50 6a44 44 0 1 1 0 88 44 44 0 1 1 0-88M30 36l6-6 14 14 14-14 6 6-14 14 14 14-6 6-14-14-14 14-6-6 14-14Z"/>',
  'odyssey-outline': outline('<path d="M22 25h55M32 50h54M42 75h53"/><path stroke-width="11" d="M6 25h.1M16 50h.1M26 75h.1"/>'),
  'odyssey-note': outline('<path d="M21 11h58q13 0 13 13v38q0 12-13 12H48L28 90V74h-7Q8 74 8 62V24Q8 11 21 11Z"/><path stroke-width="5" d="M29 34h43M29 53h30"/>'),
  'odyssey-note-selected': '<path stroke="none" fill="currentColor" fill-rule="evenodd" d="M21 8h58q16 0 16 16v38q0 15-16 15H49L30 92q-5 3-5-3V77h-4Q5 77 5 62V24Q5 8 21 8ZM27 31v6h46v-6ZM27 50v6h33v-6Z"/>',
  'odyssey-photos': outline('<path d="M16 73q-6 1-7-7L4 30q-1-7 7-8l53-9q8-1 9 8"/><rect x="24" y="31" width="71" height="56" rx="8"/><path stroke="none" fill="currentColor" d="M26 77l16-15q4-4 8 0l5 5 15-15q4-4 8 0l16 16v12q0 8-8 8H33q-7 0-7-11Z"/><circle stroke="none" fill="currentColor" cx="45" cy="49" r="8"/>'),
  'odyssey-photos-selected': '<path stroke="none" fill="currentColor" fill-rule="evenodd" d="M17 74Q8 76 7 67L1 29q-1-9 8-10l56-9q10-2 11 13H31q-14 0-14 15ZM35 28h49q14 0 14 14v36q0 12-14 12H35q-14 0-14-12V42q0-14 14-14ZM27 77q0 8 8 8h49q8 0 8-8v-8L78 54q-4-4-8 0L55 69l-5-5q-4-4-8 0ZM45 41a8 8 0 1 1 0 16 8 8 0 1 1 0-16Z"/>',
  'odyssey-pin': pin,
  'odyssey-pin-outline': outline('<path transform="rotate(40 50 50)" d="M29 10h42M36 10l-3 30q-14 7-15 21h64q-1-14-15-21l-3-30M50 61v38"/>'),
  'odyssey-material-outline': outline('<path d="M12 59C28 40 57 10 67 15S26 65 29 77S73 47 82 49S62 79 69 85Q75 89 93 73"/>'),
  'odyssey-pin-off': '<path fill="currentColor" stroke="none" d="M10 5L5 10l85 85 5-5zM40 24l15-16q4-5 9 0l28 28q5 5 0 9l-5 5-5-4-12 14-32-32zm-8 17L19 45q-7 3-3 7l13 13L12 85q-3 6 3 3l20-17 13 13q4 4 7-3l4-13Z"/>',
  'odyssey-project': outline(book),
  'odyssey-filter': outline('<circle cx="50" cy="50" r="39"/><path d="M28 39h44M34 51h32M41 63h18"/>'),
  'odyssey-trend': outline('<path d="M16 70l20-24m13-3 15 13m12-3 11-21"/>' +
    '<circle cx="12" cy="76" r="6"/><circle cx="42" cy="39" r="6"/><circle cx="70" cy="60" r="6"/><circle cx="91" cy="26" r="6"/>'),
  'odyssey-overview-selected': '<g fill="currentColor" stroke="none">' +
    [12,53].flatMap(x => [12,53].map(y => `<rect x="${x}" y="${y}" width="35" height="35" rx="6"/>`)).join('') + '</g>',
};
