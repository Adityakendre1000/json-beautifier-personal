import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const editor = (page, name) => page.locator(`#${name}-editor .cm-content`);
const action = (page, name) => page.locator(`#editor-view [data-action="${name}"]`).first();
const nav = (page, name) => page.locator(`[data-view="${name}"]`).first();

test('formats losslessly, shows diagnostics and opens the tree and diff', async ({ page }) => {
  await page.goto('/');
  await expect(editor(page, 'output')).toContainText('Aditya');
  await editor(page, 'input').fill('{"large":9007199254740993,"item":{"n":1}}');
  await action(page, 'validate').click();
  await expect(page.locator('#validation')).toContainText('Valid JSON');
  await action(page, 'beautify').click();
  await expect(editor(page, 'output')).toContainText('9007199254740993');
  await page.locator('#indent').selectOption('4');
  await expect.poll(() => editor(page, 'output').locator('.cm-line').nth(1).textContent()).toBe('    "large": 9007199254740993,');
  await nav(page, 'tree').click();
  await expect(page.locator('.json-tree')).toContainText('large');
  await nav(page, 'diff').click();
  await page.locator('.diff-editors .cm-content').nth(1).fill('{"large":9007199254740994,"item":{"n":1}}');
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page.locator('.tool-results')).toContainText('1 modified');
  await nav(page, 'editor').click();
  await editor(page, 'input').fill('{"broken":}');
  await action(page, 'validate').click();
  await expect(page.locator('#error-message')).toContainText(/line 1, column/i);
  await page.getByRole('button', { name: 'Go to error', exact: true }).click();
  await expect(editor(page, 'input')).toBeFocused();
});

test('persists opt-in history, restores it and stops payload requests in privacy mode', async ({ page, request }) => {
  await page.goto('/');
  await expect(editor(page, 'output')).toContainText('Aditya');
  await page.locator('#settings-toggle').click();
  await page.getByLabel('Enable SQLite history').check();
  await page.getByRole('button', { name: 'Apply history settings' }).click();
  await expect(page.locator('#privacy-status')).toContainText('History enabled');
  const source = '{\r\n  "fixture": "local history test"\r\n}\r\n';
  await page.locator('#file-input').setInputFiles({ name: 'history.json', mimeType: 'application/json', buffer: Buffer.from(source) });
  await expect(editor(page, 'input')).toContainText('local history test');
  page.once('dialog', prompt => prompt.accept('Browser test document'));
  if (!(await action(page, 'save').isVisible())) await action(page, 'save').locator('xpath=ancestor::details').locator('summary').click();
  const saving = page.waitForRequest(item => item.method() === 'POST' && item.url().endsWith('/api/history'));
  await action(page, 'save').click();
  expect((await saving).postDataJSON().input).toBe(source);
  await expect(page.locator('#toast')).toContainText('Saved');
  await page.reload();
  await expect(page.locator('#privacy-status')).toContainText('History enabled');
  await nav(page, 'history').click();
  const saved = page.locator('.history-row').filter({ hasText: 'Browser test document' }).first();
  await saved.getByRole('button', { name: 'Load' }).click();
  await expect(editor(page, 'input')).toContainText('local history test');
  await page.locator('#settings-toggle').click();
  await page.getByLabel('Privacy mode', { exact: true }).check();
  await page.getByRole('button', { name: 'Apply history settings' }).click();
  await expect(page.locator('#privacy-status')).toContainText('Privacy mode');
  const payloads = [];
  const external = [];
  page.on('request', item => {
    if (item.method() === 'POST' && item.url().endsWith('/api/history')) payloads.push(item.url());
    if (new URL(item.url()).origin !== new URL(page.url()).origin) external.push(item.url());
  });
  await editor(page, 'input').fill('{"fixture":"private browser fixture"}');
  await action(page, 'beautify').click();
  await expect(editor(page, 'output')).toContainText('private browser fixture');
  const exported = page.waitForEvent('download');
  await action(page, 'download').click();
  expect((await exported).suggestedFilename()).toBe('output.json');
  expect(payloads).toEqual([]);
  expect(external).toEqual([]);
  const stored = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]));
  expect(stored).not.toContain('private browser fixture');
  const health = await request.get('/api/health');
  expect(health.ok()).toBe(true);
});

test('fits desktop, laptop and mobile viewports with long content and both themes', async ({ page }) => {
  const origin = new URL(test.info().project.use.baseURL).origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto('/');
  await expect(editor(page, 'output')).toContainText('Aditya');
  await editor(page, 'input').fill('{"long":"' + 'x'.repeat(5000) + '","nested":' + '['.repeat(40) + '0' + ']'.repeat(40) + '}');
  await action(page, 'beautify').click();
  await expect(editor(page, 'output')).toContainText('xxxxxxxxxx');
  for (const width of [1440, 1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('#sidebar-toggle').click();
  await page.locator('#sidebar-toggle').click();
  const separator = page.locator('#splitter');
  const bounds = await separator.boundingBox();
  if (bounds) {
    const widthBefore = (await page.locator('#input-panel').boundingBox()).width;
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width / 2 + 75, bounds.y + bounds.height / 2);
    await page.mouse.up();
    expect((await page.locator('#input-panel').boundingBox()).width).toBeGreaterThan(widthBefore);
  }
  if (!(await action(page, 'fullscreen-input').isVisible())) await action(page, 'fullscreen-input').locator('xpath=ancestor::details').locator('summary').click();
  await action(page, 'fullscreen-input').click();
  await page.keyboard.press('Escape');
  await page.locator('#settings-toggle').click();
  await page.getByLabel('Theme', { exact: true }).selectOption('light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByLabel('Theme', { exact: true }).selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('opens a large local file and exports the selected line endings', async ({ page }) => {
  await page.goto('/');
  await expect(editor(page, 'output')).toContainText('Aditya');
  await page.locator('#settings-toggle').click();
  await page.getByLabel('Line endings', { exact: true }).selectOption('crlf');
  await page.getByLabel('Trailing newline', { exact: true }).check();
  await expect(page.locator('#processing')).toHaveText(/ms$/);
  await page.getByRole('button', { name: 'Close settings' }).click();
  const value = '{"label":"<section>literal markup</section>","data":"';
  const fixture = Buffer.from(value + 'x'.repeat(5 * 1024 ** 2 - value.length - 2) + '"}');
  await page.locator('#file-input').setInputFiles({ name: 'large.json', mimeType: 'application/json', buffer: fixture });
  await expect(page.locator('#input-meta')).toContainText('5.00 MiB');
  const started = performance.now();
  await action(page, 'beautify').click();
  await expect(editor(page, 'output')).toContainText('<section>literal markup</section>');
  const elapsed = Math.round(performance.now() - started);
  test.info().annotations.push({ type: '5 MiB browser formatting', description: `${elapsed} ms through rendered output` });
  console.log(`5 MiB browser formatting took ${elapsed} ms through rendered output (${await page.locator('#processing').textContent()} worker reported).`);
  const exported = page.waitForEvent('download');
  await action(page, 'download').click();
  const text = await readFile(await (await exported).path(), 'utf8');
  expect(text.startsWith('{\r\n')).toBe(true);
  expect(text.endsWith('}\r\n')).toBe(true);
  expect(text.replaceAll('\r\n', '')).not.toContain('\n');
});

test('shows the editor actions, selection, and exact toggleable diagnostics', async ({ page }) => {
  await page.goto('/');
  await expect(action(page, 'sort-asc')).toBeVisible();
  await expect(action(page, 'transform')).toBeVisible();
  await expect(action(page, 'save')).toBeVisible();
  const input = editor(page, 'input');
  await input.fill('{"key": nope}');
  await input.press('ControlOrMeta+a');
  const selection = page.locator('#input-editor .cm-selectionBackground').first();
  await expect(selection).toBeVisible();
  expect(await selection.evaluate(node => getComputedStyle(node).backgroundColor)).toBe('rgb(41, 71, 115)');
  await action(page, 'validate').click();
  const range = input.locator('.cm-lintRange-error');
  await expect(range).toHaveText('nope');
  await page.getByLabel('Highlight errors').uncheck();
  await expect(range).toHaveCount(0);
  await expect(page.locator('#error-message')).toContainText(/line 1, column/i);
  await page.getByLabel('Highlight errors').check();
  await expect(range).toHaveText('nope');
  await page.getByRole('button', { name: 'Go to error' }).click();
  await expect(input).toBeFocused();
  expect(await page.evaluate(() => getSelection().toString())).toBe('nope');
});

test('substitutes Helm values locally and exports credential-free manifests', async ({ page }) => {
  await page.goto('/');
  await nav(page, 'helm').click();
  await page.getByRole('button', { name: 'Load example' }).click();
  const privateFixture = 'private browser fixture';
  const payloads = [];
  page.on('request', request => {
    if (request.postData()?.includes(privateFixture)) payloads.push(request.url());
  });
  await page.getByLabel('DB_HOST value', { exact: true }).fill('localhost');
  await page.getByLabel('Private DB_HOST', { exact: true }).uncheck();
  await page.getByLabel('db.password value', { exact: true }).fill(privateFixture);
  await page.getByRole('button', { name: 'Preview JSON' }).click();
  const preview = page.locator('.helm-preview');
  await expect(preview).toContainText('localhost');
  await expect(preview).not.toContainText(privateFixture);
  await page.getByLabel('Reveal private values').check();
  await expect(preview).toContainText(privateFixture);
  await page.getByRole('button', { name: 'Generate Helm template' }).click();
  await expect(preview).toContainText('kind: Secret');
  await expect(preview).not.toContainText(privateFixture);
  const exported = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download example values' }).click();
  const valuesText = await readFile(await (await exported).path(), 'utf8');
  expect(JSON.parse(valuesText).workbench.variables['db.password']).toBe('');
  await page.getByLabel('Private db.password', { exact: true }).uncheck();
  await page.getByRole('button', { name: 'Generate Helm template' }).click();
  await expect(preview).toContainText('kind: ConfigMap');
  await nav(page, 'editor').click();
  await nav(page, 'helm').click();
  await expect(page.getByLabel('db.password value', { exact: true })).toHaveValue(privateFixture);
  await page.getByRole('button', { name: 'Clear all values' }).click();
  await expect(page.getByLabel('db.password value', { exact: true })).toHaveValue('');
  await page.locator('input[aria-label="Open local values file"]').setInputFiles({
    name: 'private-values.yaml',
    mimeType: 'application/yaml',
    buffer: Buffer.from('DB_HOST: localhost\ndb:\n  password: "' + privateFixture + '"\n'),
  });
  await expect(page.getByLabel('db.password value', { exact: true })).toHaveValue(privateFixture);
  await expect(page.getByLabel('Private db.password', { exact: true })).toBeChecked();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(payloads).toEqual([]);
  expect(await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]))).not.toContain(privateFixture);
});
