const TIME_REGEX = /^([01]?\d|2[0-3]):[0-5]\d$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const MAX_EVENTS = 25; // Discord select menus allow at most 25 options.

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
    PRESET_EMOJIS,
    TYPE_OPTIONS,
    TYPE_LABEL,
    LEAD_OPTIONS,
    INTERVAL_OPTIONS,
    DAY_OPTIONS,
    DAY_SHORT
};
