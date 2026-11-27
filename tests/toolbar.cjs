// Run with Playwright Core installed and EDGE_PATH pointing to Chromium/Edge if needed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', ...(process.env.EDGE_PATH && {
    channel: undefined, executablePath: process.env.EDGE_PATH
  }) });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('http://127.0.0.1/**', route => {
      const name = new URL(route.request().url()).pathname;
      if (name === '/api/state' || name === '/api/events') return route.fulfill({ json: {
        width: 1920, height: 1080, enabled: true, displayVersion: 1, inkVersion: 0, undo: true
      } });
      const asset = { '/': 'pad.html', '/pad.js': 'pad.js', '/pad.css': 'pad.css' }[name];
      return asset ? route.fulfill({ body: fs.readFileSync(path.join(__dirname, '..', asset)),
        contentType: { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(asset)] }) : route.abort();
    });
    await page.goto('http://127.0.0.1/#ABCDE12345');
    await page.locator('#fullscreen').click();
    const palette = page.locator('#palette');
    const expandedHeight = (await palette.boundingBox()).height;
    const minimize = page.getByRole('button', { name: 'Minimize toolbar' });
    assert.equal(await minimize.count(), 1, 'Full screen offers a minimize control');
    await minimize.click();
    const compact = await palette.boundingBox();
    assert.ok(compact.height <= 56 && compact.height < expandedHeight, 'Minimizing fits the toolbar in one row');
    assert.ok(await page.getByRole('button', { name: 'Pen', exact: true }).isVisible(), 'Drawing tools get inline priority');

    const widthGrip = page.getByRole('separator', { name: 'Toolbar width' });
    assert.equal(await widthGrip.count(), 1, 'The compact toolbar has a resize grip');
    const grip = await widthGrip.boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2 - 520, grip.y + grip.height / 2, { steps: 5 });
    await page.mouse.up();
    const narrow = await palette.boundingBox();
    assert.ok(narrow.width < compact.width - 100, 'Dragging the grip narrows the toolbar');
    assert.equal(narrow.height, compact.height, 'Narrowing never wraps the row');

    const more = page.getByRole('button', { name: 'More toolbar options' });
    const textTool = page.getByRole('button', { name: 'Text', exact: true });
    assert.equal(await textTool.count(), 0, 'Tools that do not fit are hidden');
    await more.click();
    await textTool.click();
    const annotation = page.locator('#annotation');
    await annotation.fill('Plan review');
    assert.equal(await textTool.getAttribute('aria-pressed'), 'true');
    await page.mouse.click(300, 500);
    assert.equal(await textTool.count(), 0, 'Clicking outside dismisses the overflow');

    await page.setViewportSize({ width: 2600, height: 800 });
    await widthGrip.press('End');
    await textTool.waitFor();
    assert.equal(await more.count(), 0, 'Widening enough brings every control inline');
    assert.equal(await annotation.inputValue(), 'Plan review', 'Moving the control preserves its value');
    assert.equal((await palette.boundingBox()).height, compact.height, 'A wide toolbar still uses one row');

    await page.setViewportSize({ width: 360, height: 640 });
    await widthGrip.press('Home');
    const moveGrip = page.getByRole('button', { name: 'Move toolbar' });
    const minimum = await palette.boundingBox();
    for (const control of [moveGrip, page.getByRole('button', { name: 'Expand toolbar' }), more, widthGrip]) {
      const box = await control.boundingBox();
      assert.ok(box && box.x >= minimum.x && box.x + box.width <= minimum.x + minimum.width,
        'Every fixed control fits inside the minimum-width toolbar');
    }
    assert.ok(await palette.evaluate(node => node.scrollWidth <= node.clientWidth), 'Minimum width does not scroll horizontally');
    for (let i = 0; i < 14; i++) await moveGrip.press('Shift+ArrowDown');
    const bottom = await palette.boundingBox();
    assert.ok(bottom.x + bottom.width <= 360 && bottom.y + bottom.height <= 640, 'The toolbar remains within a small viewport');
    await more.click();
    const dropdown = await page.locator('#toolbar-overflow').boundingBox();
    assert.ok(dropdown.y >= 0 && dropdown.y + dropdown.height < bottom.y, 'Overflow opens above a toolbar near the bottom');
    await more.click();
    await page.setViewportSize({ width: 1280, height: 800 });

    await page.getByRole('button', { name: 'Expand toolbar' }).click();
    assert.ok((await palette.boundingBox()).height >= expandedHeight, 'Expand restores all toolbar rows');
    await minimize.click();
    await more.click();
    await page.locator('#fullscreen').click();
    await page.waitForFunction(() => !document.body.classList.contains('expanded'));
    assert.equal(await minimize.count(), 0, 'Normal drawing view does not show the floating toolbar toggle');

    await page.addInitScript(() => Object.defineProperty(document, 'fullscreenEnabled', { value: false }));
    await page.reload();
    await page.locator('#fullscreen').click();
    await minimize.click();
    await widthGrip.press('Home');
    await more.press('Enter');
    await page.keyboard.press('Tab');
    assert.ok(await page.locator('#toolbar-overflow :focus').count(), 'Tab enters the overflow controls');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#toolbar-overflow').isVisible(), false, 'Escape dismisses overflow first');
    assert.equal(await page.locator('#toolbar-more:focus').count(), 1, 'Escape restores focus to More');
    assert.ok(await widthGrip.isVisible(), 'Dismissing overflow does not exit expanded view');
    await more.click();
    await page.getByRole('button', { name: 'Exit expanded view' }).click();
    assert.ok(await page.getByRole('button', { name: 'Full screen' }).isVisible(), 'Overflow can exit expanded view');
    assert.deepEqual(errors, []);
    console.log('PASS: minimize, drag resize, keyboard resize, overflow, tool state, viewport bounds, restore, and exit');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
