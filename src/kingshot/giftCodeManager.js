class GiftCodeManager {
    // `repo` is the gift-codes repository (storage/repos/giftCodes.js).
    constructor({ repo } = {}) {
        this.repo = repo;
        this.lastScanTime = null;
        this.scanCount = 0;
        this.codesFound = 0;
        this.lastError = null;
    }

    /**
     * Scan sources for new codes and update storage
     */
    async scanSources(sources) {
        this.lastScanTime = new Date();
        this.lastError = null;
        const newCodes = [];

        if (!sources || !Array.isArray(sources)) {
            return newCodes;
        }

        for (const source of sources) {
            try {
                const codes = await source.fetchCodes();

                for (const codeData of codes) {
                    // `inserted` is decided by the database, so a code seen twice in one
                    // scan (by two sources) is counted and announced only once.
                    const { inserted, code } = await this.repo.upsert(codeData.code, {
                        source: codeData.source,
                        sourceUrl: codeData.sourceUrl
                    });

                    if (inserted) {
                        newCodes.push({
                            code: code.code,
                            source: codeData.source,
                            sourceUrl: codeData.sourceUrl
                        });
                        this.codesFound++;
                    }
                }
            } catch (err) {
                this.lastError = `Source ${source.name}: ${err.message}`;
                console.error(`[GiftCodeManager] ${this.lastError}`);
            }
        }

        this.scanCount++;
        return newCodes;
    }

    /**
     * Get all available gift codes, keyed by code
     */
    async getAllCodes() {
        return this.repo.list();
    }

    /**
     * Get gift code status
     */
    async getCodeStatus(code) {
        return this.repo.get(code);
    }

    /**
     * Get codes by status
     */
    async getCodesByStatus(status) {
        const allCodes = await this.repo.list();
        return Object.values(allCodes).filter(c => c.status === status);
    }

    /**
     * Update code status manually
     */
    async updateCodeStatus(code, status) {
        return this.repo.updateStatus(code, status);
    }

    /**
     * Record a redemption attempt
     */
    async recordRedemption(code, playerId, kingdom, result) {
        return this.repo.recordAttempt(code, playerId, kingdom, result);
    }

    /**
     * Get scan statistics
     */
    async getStats() {
        const allCodes = await this.repo.list();
        const counts = Object.values(allCodes);

        return {
            lastScanTime: this.lastScanTime,
            scanCount: this.scanCount,
            totalCodesFound: this.codesFound,
            totalUniqueCodesInDb: counts.length,
            newCodes: counts.filter(c => c.status === 'new').length,
            activeCodes: counts.filter(c => c.status === 'active').length,
            expiredCodes: counts.filter(c => c.status === 'expired').length,
            lastError: this.lastError
        };
    }
}

module.exports = GiftCodeManager;
