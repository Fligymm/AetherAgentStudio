// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  installChineseLocalization, localizeTree, translateUiText,
} from '../src/renderer/i18n-zh';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('zh-CN display adapter', () => {
  it('translates shell, page and accessibility strings', () => {
    expect(translateUiText('Skip to content')).toBe('跳至主要内容');
    expect(translateUiText('New agent')).toBe('新建智能体');
    expect(translateUiText('AETHER / WORKSPACE')).toBe('AETHER / 工作区');
    expect(translateUiText('Main navigation')).toBe('主导航');
    expect(translateUiText('The model provider did not respond in time.'))
      .toBe('模型提供商未及时响应。');
  });

  it('preserves dynamic values and surrounding whitespace', () => {
    expect(translateUiText(' 1 loaded ')).toBe(' 1 个已加载 ');
    expect(translateUiText('Version 3 · Model local-ollama'))
      .toBe('版本 3 · 模型 local-ollama');
    expect(translateUiText('Saved · v2')).toBe('已保存 · v2');
    expect(translateUiText('Connected in 12 ms')).toBe('已连接 · 12 毫秒');
    expect(translateUiText('Run prompt with Local Ollama')).toBe('使用 Local Ollama 运行提示词');
  });

  it('leaves user content, identifiers and empty values unchanged', () => {
    expect(translateUiText('')).toBe('');
    expect(translateUiText('text.normalize')).toBe('text.normalize');
    expect(translateUiText('Release Candidate')).toBe('Release Candidate');
    expect(translateUiText('已经中文')).toBe('已经中文');
  });

  it('localizes DOM text and attributes without changing input values', () => {
    document.body.innerHTML = `
      <button aria-label="Main navigation">New agent</button>
      <span>1 loaded</span>
      <pre>Model response</pre>
      <input value="New agent" aria-label="Search agents" />
      <span data-no-translate>Skip to content</span>`;
    localizeTree(document.body);

    expect(document.querySelector('button')?.getAttribute('aria-label')).toBe('主导航');
    expect(document.querySelector('button')?.textContent).toBe('新建智能体');
    expect(document.querySelector('span')?.textContent).toBe('1 个已加载');
    expect(document.querySelector('pre')?.textContent).toBe('Model response');
    expect(document.querySelector('input')?.value).toBe('New agent');
    expect(document.querySelector('input')?.getAttribute('aria-label')).toBe('搜索智能体');
    expect(document.querySelector('[data-no-translate]')?.textContent).toBe('Skip to content');
  });

  it('installs an observer for later React updates and can be disposed', async () => {
    const dispose = installChineseLocalization({ force: true });
    const button = document.createElement('button');
    button.textContent = 'New agent';
    document.body.append(button);
    await new Promise<void>((resolve) => queueMicrotask(() => resolve()));
    expect(button.textContent).toBe('新建智能体');
    dispose();
  });
});