// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../src/renderer/App';
import { errorCodeSchema, failure } from '../src/shared/result';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function bridge(getAppInfo = vi.fn().mockResolvedValue({ ok: true, data: { name: 'Aether Agent Studio', version: '0.1.0' } })) {
  Object.defineProperty(window, 'aether', { configurable: true, value: { getAppInfo } });
  return getAppInfo;
}
function nav(name: string) {
  return within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name });
}

describe('workspace prototype', () => {
  it('renders all seven pages, empty states and the current navigation', async () => {
    bridge();
    const user = userEvent.setup();
    render(<App />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Aether Agent Studio');
    expect(screen.getByRole('region', { name: 'No run history connected' })).toBeVisible();
    for (const [page, empty] of [
      ['Agents', 'Your agent library starts here'], ['Runs', 'No run records loaded'],
      ['Models', 'No model configurations loaded'], ['Tools', 'No tools registered'],
      ['Security', 'Approvals are not connected'],
    ]) {
      await user.click(nav(page));
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(page);
      expect(nav(page)).toHaveAttribute('aria-current', 'page');
      expect(screen.getByRole('region', { name: empty })).toBeVisible();
      expect(screen.getAllByRole('button').filter((item) => item.getAttribute('aria-current') === 'page')).toHaveLength(1);
    }
    await user.click(nav('Settings'));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Settings');
    expect(await screen.findByText('0.1.0')).toBeVisible();
    await user.click(nav('Overview'));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Aether Agent Studio');
  });

  it('keeps unavailable business actions disabled', async () => {
    const ipc = bridge();
    const user = userEvent.setup();
    render(<App />);
    for (const [page, action] of [['Agents', 'Create agent'], ['Models', 'Add model'], ['Tools', 'Register tool'], ['Security', 'Review approvals']]) {
      await user.click(nav(page));
      const button = screen.getByRole('button', { name: action });
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription();
      await user.click(button);
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(page);
    }
    expect(ipc).toHaveBeenCalledTimes(1);
  });

  it('navigates with keyboard and transfers focus to the destination heading', async () => {
    bridge();
    const user = userEvent.setup();
    render(<App />);
    await user.tab();
    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveFocus();
    await user.tab();
    expect(nav('Overview')).toHaveFocus();
    await user.tab();
    expect(nav('Agents')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('heading', { level: 1, name: 'Agents' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Explore Models' })).toHaveFocus();
    await user.keyboard(' ');
    expect(screen.getByRole('heading', { level: 1, name: 'Models' })).toHaveFocus();
  });

  it('applies session-only interface preferences without persistence', async () => {
    bridge();
    const user = userEvent.setup();
    const { container, unmount } = render(<App />);
    await user.click(nav('Settings'));
    await user.selectOptions(screen.getByLabelText('Navigation density'), 'compact');
    await user.click(screen.getByLabelText('Reduce motion'));
    expect(container.firstChild).toHaveAttribute('data-density', 'compact');
    expect(container.firstChild).toHaveAttribute('data-reduce-motion', 'true');
    await user.click(nav('Agents'));
    await user.click(nav('Settings'));
    expect(screen.getByLabelText('Reduce motion')).toBeChecked();
    unmount();
    render(<App />);
    await user.click(nav('Settings'));
    expect(screen.getByLabelText('Reduce motion')).not.toBeChecked();
    expect(screen.getByLabelText('Navigation density')).toHaveValue('comfortable');
  });

  it('shows loading and recovers from a sanitized IPC failure', async () => {
    const ipc = bridge(vi.fn().mockRejectedValueOnce(new Error('sensitive raw details'))
      .mockResolvedValueOnce({ ok: true, data: { name: 'Aether Agent Studio', version: '0.2.0' } }));
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Settings'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Application details could not be loaded.');
    expect(screen.queryByText('sensitive raw details')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('0.2.0')).toBeVisible();
    expect(ipc).toHaveBeenCalledTimes(2);
  });

  it('shows the loading state while IPC is pending', async () => {
    bridge(vi.fn(() => new Promise(() => {})));
    render(<App />);
    await userEvent.setup().click(nav('Settings'));
    expect(screen.getByRole('status')).toHaveTextContent('Loading application details');
  });

  it('rejects malformed app information', async () => {
    bridge(vi.fn().mockResolvedValue({ ok: true, data: { name: '', version: 'x' } }));
    render(<App />);
    await userEvent.setup().click(nav('Settings'));
    expect(await screen.findByRole('alert')).toBeVisible();
  });

  it('handles browser preview without the desktop bridge', async () => {
    Object.defineProperty(window, 'aether', { configurable: true, value: undefined });
    render(<App />);
    await userEvent.setup().click(nav('Settings'));
    expect(screen.getByRole('region', { name: 'Desktop details unavailable' })).toBeVisible();
  });

  it.each(errorCodeSchema.options)('shows a safe error and retries after %s', async (code) => {
    const ipc = bridge(vi.fn().mockResolvedValueOnce(failure(code))
      .mockResolvedValueOnce({ ok: true, data: { name: 'Aether Agent Studio', version: '0.3.0' } }));
    const user = userEvent.setup();
    render(<App />);
    await user.click(nav('Settings'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Application details could not be loaded.');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('0.3.0')).toBeVisible();
    expect(ipc).toHaveBeenCalledTimes(2);
  });

  it('rejects a forged public error containing internal details', async () => {
    const sensitive = 'C:\\private\\database.sqlite sk-sensitive-test-token';
    bridge(vi.fn().mockResolvedValue({ ok: false, error: { code: 'INTERNAL_ERROR', message: sensitive } }));
    render(<App />);
    await userEvent.setup().click(nav('Settings'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Application details could not be loaded.');
    expect(screen.queryByText(sensitive)).not.toBeInTheDocument();
  });
});
