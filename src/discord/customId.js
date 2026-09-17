// Component custom IDs are "part:part:part" strings (max 100 chars, Discord's limit).
const SEPARATOR = ':';
const MAX_LENGTH = 100;

function buildCustomId(...parts) {
    for (const part of parts) {
        if (String(part).includes(SEPARATOR)) {
            throw new Error(`customId part "${part}" must not contain "${SEPARATOR}"`);
        }
    }
    const id = parts.join(SEPARATOR);
    if (id.length > MAX_LENGTH) throw new Error(`customId "${id}" exceeds ${MAX_LENGTH} characters`);
    return id;
}

function parseCustomId(id) {
    return String(id).split(SEPARATOR);
}

module.exports = { buildCustomId, parseCustomId };
