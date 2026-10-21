const TIME_REGEX = /^([01]?\d|2[0-3]):[0-5]\d$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

// Discord select menus allow at most 25 options, and the event chooser lists
// GROUPS. So this caps groups, not rows: a catalog event costs one slot however
// many phases it expands to (Swordland is four).
const MAX_EVENTS = 25;

// How long before an event a reminder goes out, when the event does not say.
const DEFAULT_LEAD = 10;

// Joins a catalog event's name to a phase label: "Bear Trap — Bear Trap 1". Kept
// here because the expander writes it and the editor splits it back off, and the
// two must agree — a phase label may itself contain one.
const PHASE_SEPARATOR = ' — ';

// The most times a `time_list` input may collect, and so the most rows one phase
// expands to — Sanctuary can hold several battles a day, decided by registration.
//
// 8 is where two walls meet. The group editor lays phases out five to a row plus
// an action row, so Sanctuary's 3 fixed phases + 8 battles + 1 summary = 12 fills
// 4 of Discord's 5 rows; a 9th battle would need a 6th row. And /today's day
// lists, which grow with the busiest day, still fit inside a 1024-character field
// at 8 — asserted in discordLimits, because they did not before.
const MAX_SANCTUARY_BATTLES = 8;

// 01:00 first, because it beats essentially every event — which makes it the
// reliable heads-up, arriving before anything has happened. The other two are
// catch-ups for an alliance that runs from France to Korea, where any single
// hour leaves somebody reading yesterday's news.
//
// Only one of the day's summaries carries a mention; see pingingTime in
// domain/digest.js for which.
const DEFAULT_DIGEST_TIMES = ['01:00', '08:00', '14:00'];
const MAX_DIGEST_TIMES = 4;

// Curated emoji set offered in the picker.
const PRESET_EMOJIS = [
    '🐻',
    '⚔️',
    '🛡️',
    '🏰',
    '🐉',
    '🔥',
    '💎',
    '⭐',
    '🎯',
    '🏆',
    '⏰',
    '📅',
    '🎁',
    '💰',
    '🗡️',
    '🏹',
    '🛠️',
    '👑',
    '🚩',
    '🔔',
    '📢',
    '⚡',
    '🌟',
    '🎮'
];

const TYPE_OPTIONS = [
    { value: 'daily', label: 'Daily', emoji: '📆', description: 'Every day at a set time' },
    { value: 'interval', label: 'Interval cycle', emoji: '🔁', description: 'Every N hours from start date' },
    { value: 'weekly', label: 'Weekly', emoji: '🗓️', description: 'On chosen weekday(s)' },
    { value: 'cycle', label: 'Rotation week', emoji: '🔄', description: 'Chosen weekday(s), only in certain weeks' },
    { value: 'once', label: 'One-time', emoji: '1️⃣', description: 'Fires once, then auto-removes' }
];
const TYPE_LABEL = { daily: 'Daily', interval: 'Interval', weekly: 'Weekly', cycle: 'Rotation week', once: 'One-time' };

const LEAD_OPTIONS = [0, 5, 10, 15, 20, 30];
const INTERVAL_OPTIONS = [6, 12, 24, 36, 48, 72];

const DAY_OPTIONS = [
    { value: '0', label: 'Sunday' },
    { value: '1', label: 'Monday' },
    { value: '2', label: 'Tuesday' },
    { value: '3', label: 'Wednesday' },
    { value: '4', label: 'Thursday' },
    { value: '5', label: 'Friday' },
    { value: '6', label: 'Saturday' }
];
const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

module.exports = {
    TIME_REGEX,
    DATE_REGEX,
    MAX_EVENTS,
    DEFAULT_LEAD,
    PHASE_SEPARATOR,
    MAX_SANCTUARY_BATTLES,
    DEFAULT_DIGEST_TIMES,
    MAX_DIGEST_TIMES,
    PRESET_EMOJIS,
    TYPE_OPTIONS,
    TYPE_LABEL,
    LEAD_OPTIONS,
    INTERVAL_OPTIONS,
    DAY_OPTIONS,
    DAY_SHORT
};
