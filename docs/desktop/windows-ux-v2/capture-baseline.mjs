import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function captureBaseline({ app, request, eventually, doc, restart, directory }) {
  const title = 'Garden study — synthetic note';
  const note = await request({ kind: 'createNote', title, collection: null });
  await request({ kind: 'save', id: note.id, title, revision: note.revision, content: doc('I have teh answer. Keep a record of the garden colors and compare next spring.') });
  await restart();
  await mkdir(directory, { recursive: true });
  const captures = [];
  const evaluate = expression => app().evaluate(expression);
  const button = selector => eventually(() => evaluate(`(() => {
    const target = document.querySelector(${JSON.stringify(selector)});
    if (!target || target.disabled || !target.getClientRects().length) return false;
    target.click();
    return true;
  })()`), selector);
  const action = (selector, text) => eventually(() => evaluate(`(() => {
    const target = [...document.querySelectorAll(${JSON.stringify(selector)})].find(button =>
      !button.disabled && button.getClientRects().length && button.textContent.trim() === ${JSON.stringify(text)});
    if (!target) return false;
    target.click();
    return true;
  })()`), text);
  const visible = selector => eventually(() => evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)})?.getClientRects().length)`), selector);
  const escape = async () => {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await app().send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    }
  };
  const viewport = (width, height, deviceScaleFactor = 1) => app().send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor, mobile: false,
  });
  const screenshot = async name => {
    const geometry = await evaluate(`new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done({
      width: innerWidth, height: innerHeight, scale: devicePixelRatio,
      theme: document.documentElement.dataset.theme,
      panes: document.querySelectorAll('.workspace-pane-slot:not([hidden]):not([inert])').length,
      focus: document.activeElement?.getAttribute('aria-label'),
    }))))`);
    const { data } = await app().send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    const contents = Buffer.from(data, 'base64');
    assert.equal(contents.subarray(1, 4).toString(), 'PNG');
    await writeFile(join(directory, name + '.png'), contents);
    captures.push({ name, ...geometry });
    await writeFile(join(directory, 'geometry.json'), JSON.stringify(captures, null, 2));
  };
  const theme = async (label, value) => {
    await button('button[title="Settings"]');
    await action('[role="radiogroup"][aria-label="Theme"] button', label);
    await eventually(() => evaluate(`document.documentElement.dataset.theme === ${JSON.stringify(value)}`), label + ' theme');
    await button('button[aria-label="Close settings"]');
  };

  await viewport(1280, 820);
  await theme('Light', 'light');
  await screenshot('01-light-library');
  await button('button[aria-label="Import and transfers"]');
  await visible('[role="menu"]');
  await screenshot('02-library-import');
  await escape();
  await button('button[aria-label="Library actions"]');
  await visible('[role="menu"]');
  await screenshot('03-library-more');
  await escape();

  await button('button[title="Settings"]');
  await action('.settings-rail button', 'Writing Assistant');
  await button('button[aria-label="Enable Writing Assistant"]');
  await eventually(() => evaluate('document.querySelector(\'[aria-label="Writing mode"]\')?.value === "essential"'), 'opt-in Essential');
  await button('button[aria-label="Close settings"]');
  await button(`button[data-row-open="${note.id}"]`);
  const editor = '[contenteditable=true][aria-label="Note body 1"]';
  await visible(editor);
  await screenshot('04-light-editor');
  await theme('Dark', 'dark');
  await button('button[aria-label="Note formatting"]');
  await visible('[role="toolbar"][aria-label="Note formatting"]');
  await screenshot('05-dark-note-formatting');
  await action('button', 'Review writing');
  await visible('[role="dialog"] [aria-label="Dictionary dialect"]');
  await screenshot('06-dark-manual-review');
  await escape();
  await theme('OLED', 'oled');
  await screenshot('07-oled-editor');

  await viewport(1540, 850, 1.25);
  await button('button[aria-label="Split active note"]');
  await eventually(() => evaluate('document.querySelectorAll(".workspace-pane-slot:not([hidden]):not([inert])").length === 2'), 'two visible panes');
  await screenshot('08-oled-wide-split-125-webview');
  await viewport(780, 640, 1.5);
  await eventually(() => evaluate('document.querySelectorAll(".workspace-pane-slot:not([hidden]):not([inert])").length === 1'), 'compact split');
  await screenshot('09-oled-narrow-split-150-webview');
  await viewport(1280, 820);
  await action('button', 'Highlights');
  await visible('[role="dialog"]');
  await screenshot('10-highlights-browser');
  await escape();
  console.log(JSON.stringify({ baselineCaptures: captures }));
}
