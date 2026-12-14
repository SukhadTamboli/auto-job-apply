import fs from 'node:fs';
import path from 'node:path';

export type ApplicationStatus = 'applied' | 'paused_review' | 'skipped' | 'failed';

export interface ApplicationRecord {
  jobId: string;
  source?: string;
  url: string;
  title: string;
  company: string;
  location: string;
  applyType: 'easy_apply' | 'external' | 'unknown';
  matchScore: number;
  status: ApplicationStatus;
  reason?: string;
  tailoredTexPath?: string;
  tailoredPdfPath?: string;
  updatedAt: string;
}

export class ApplicationTracker {
  private readonly filePath: string;
  private records: Map<string, ApplicationRecord>;

  constructor(filePath = path.resolve('data/applications.json')) {
    this.filePath = filePath;
    this.records = new Map();
    this.load();
  }

  private load(): void {
    if (!fs.existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as ApplicationRecord[];
      for (const rec of raw) {
        this.records.set(rec.jobId, rec);
      }
    } catch {
      this.records = new Map();
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(
      this.filePath,
      JSON.stringify(Array.from(this.records.values()), null, 2),
      'utf8'
    );
  }

  hasProcessed(jobId: string): boolean {
    const rec = this.records.get(jobId);
    return Boolean(rec && (rec.status === 'applied' || rec.status === 'skipped'));
  }

  record(entry: Omit<ApplicationRecord, 'updatedAt'>): void {
    this.records.set(entry.jobId, {
      ...entry,
      updatedAt: new Date().toISOString(),
    });
    this.save();
  }

  getAll(): ApplicationRecord[] {
    return Array.from(this.records.values());
  }
}
