// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../src/renderer/App';
import { installChineseLocalization } from '../src/renderer/i18n-zh';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function bridge() {
  Object.defineProperty(window, 'aether', { configurable: true, value: {
    getAppInfo: vi.fn().mockResolvedValue({ ok: true, data: {
      name: 'Aether Agent Studio', version: '0.1.0',
    } }),
    listAgents: vi.fn().mockResolvedValue({ ok: true, data: { items: [] } }),
    listModels: vi.fn().mockResolvedValue({ ok: true, data: { items: [] } }),
    listTools: vi.fn().mockResolvedValue({ ok: true, data: [{
      id: 'text.normalize', name: 'Normalize text',
      description: 'Trims and collapses whitespace in bounded text.',
      riskLevel: 'low', requiredPermissions: [], requiresApproval: false, enabled: true,
    }] }),
    getSettings: vi.fn().mockResolvedValue({ ok: true, data: {
      navigationDensity: 'comfortable', reduceMotion: false, appearance: 'dark',
      version: 1, updatedAt: '2026-11-12T01:00:00.000Z',
    } }),
    initializeSettings: vi.fn().mockResolvedValue({ ok: true, data: {
      navigationDensity: 'comfortable', reduceMotion: false, appearance: 'dark',
      version: 1, updatedAt: '2026-11-12T01:00:00.000Z',
    } }),
  } });
}

describe('Chinese display language', () => {
  it('renders the shell and navigation in Chinese', async () => {
    bridge();
    const dispose = installChineseLocalization({ force: true });
    try {
      const user = userEvent.setup();
      render(<App />);

      await waitFor(() => expect(screen.getByRole('navigation', { name: '主导航' })).toBeVisible());
      expect(screen.getByRole('button', { name: '概览' })).toHaveAttribute('aria-current', 'page');
      expect(await screen.findByRole('heading', { level: 1 }))
        .toHaveTextContent('Aether 智能体工作室');
      expect(screen.getByText('运行时未连接')).toBeVisible();

      await user.click(screen.getByRole('button', { name: '工具' }));
      expect(await screen.findByText('文本规范化')).toBeVisible();
      expect(screen.getByText('只读目录。本页不提供执行。')).toBeVisible();
    } finally {
      dispose();
    }
  });
});