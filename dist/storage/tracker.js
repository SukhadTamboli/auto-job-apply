import fs from 'node:fs';
import path from 'node:path';
export class ApplicationTracker {
    filePath;
    records;
    constructor(filePath = path.resolve('data/applications.json')) {
        this.filePath = filePath;
        this.records = new Map();
        this.load();
    }
    load() {
        if (!fs.existsSync(this.filePath))
            return;
        try {
            const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
            for (const rec of raw) {
                this.records.set(rec.jobId, rec);
            }
        }
        catch {
            this.records = new Map();
        }
    }
    save() {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        fs.writeFileSync(this.filePath, JSON.stringify(Array.from(this.records.values()), null, 2), 'utf8');
    }
    hasProcessed(jobId) {
        const rec = this.records.get(jobId);
        return Boolean(rec && (rec.status === 'applied' || rec.status === 'skipped'));
    }
    record(entry) {
        this.records.set(entry.jobId, {
            ...entry,
            updatedAt: new Date().toISOString(),
        });
        this.save();
    }
    getAll() {
        return Array.from(this.records.values());
    }
}
