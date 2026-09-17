// Base class for gift code sources
class GiftCodeSource {
    constructor(name) {
        this.name = name;
        this.lastFetchTime = null;
        this.lastError = null;
    }

    async fetchCodes() {
        throw new Error('fetchCodes() must be implemented by subclass');
    }

    async initialize() {
        // Optional initialization
    }

    async shutdown() {
        // Optional cleanup
    }
}

module.exports = { GiftCodeSource };
