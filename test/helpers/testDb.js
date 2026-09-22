const { openDb } = require('../../src/storage/db');

// A migrated, throwaway database. In-memory, so nothing is left on disk.
function openTestDb() {
    return openDb(':memory:');
}

module.exports = { openTestDb };
