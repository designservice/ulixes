import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relativePath: string): string => readFileSync(path.join(root, relativePath), 'utf8');
const dashboardSource = read('src/views/dashboard-view.ts');

describe('0.7.32 Inspector initial state', () => {
  it('opens on Overview and marks its tab active immediately', () => {
    expect(dashboardSource).toContain("private activeTab: DashboardTab = 'overview';");
    expect(dashboardSource).toContain('const selected = this.activeTab === tab.id;');
    expect(dashboardSource).toContain("cls: `ms-dashboard-tab${this.activeTab === tab.id ? ' is-active' : ''}`");
    expect(dashboardSource).not.toContain('private activeTab: DashboardTab | null = null;');
  });
});
