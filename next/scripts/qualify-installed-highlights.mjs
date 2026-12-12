import assert from 'node:assert/strict';

export async function verifyInstalledHighlights({app, request, eventually, doc, restart}) {
  const title = 'Installed color and highlight fixture';
  const note = await request({kind:'createNote',title,collection:null});
  const saved = await request({kind:'save',id:note.id,title,revision:note.revision,content:doc('🧭 Shared highlight')});
  await restart();

  async function click(selector, label) {
    await eventually(() => app().evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)})?.getClientRects().length)`), label);
    await app().evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  }
  async function choose(text) {
    await eventually(() => app().evaluate(`(() => {
      const action = [...document.querySelectorAll('[role=menuitem], [role=menu] button')].find(button =>
        button.getClientRects().length && !button.disabled && button.textContent.trim() === ${JSON.stringify(text)});
      if (!action) return false;
      action.click();
      return true;
    })()`), text);
  }
  const row = 'button[data-row-open="'+note.id+'"]';
  await click('button[aria-label="Import and transfers"]', 'Library Import launcher');
  const importMenu = await eventually(() => app().evaluate(`(() => {
    const action = [...document.querySelectorAll('[role=menu] button')].find(button =>
      button.textContent.trim() === 'Import files…');
    return action && getComputedStyle(action).textAlign;
  })()`), 'visible Import menu');
  assert.match(importMenu,/^(left|start)$/);
  const escape = () => app().evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
  await escape();
  await click('button[aria-label="Library actions"]', 'Library More launcher');
  await eventually(() => app().evaluate(`[...document.querySelectorAll('[role=menu] button')].some(button =>
    button.getClientRects().length && button.textContent.trim() === 'New note')`), 'visible Library More actions');
  await escape();

  await click(row, 'open disposable color note');
  const editor = '[contenteditable=true][aria-label="Note body 1"]';
  await eventually(() => app().evaluate(`document.querySelector(${JSON.stringify(editor)})?.textContent === '🧭 Shared highlight'`), 'managed editor');
  await app().evaluate(`(() => {
    const body = document.querySelector(${JSON.stringify(editor)});
    body.focus();
    const range = document.createRange();
    range.selectNodeContents(body.querySelector('p'));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  })()`);
  await click('button[aria-label="Choose highlight color"]', 'highlight palette');
  await choose('green');
  await click('button[aria-label="Choose font color"]', 'font color palette');
  await choose('purple');
  await eventually(() => app().evaluate(`[...document.querySelectorAll('button')].some(button =>
    button.getAttribute('aria-label') === 'Apply last highlight color' && button.title === 'Apply green')
    && [...document.querySelectorAll('button')].some(button =>
    button.getAttribute('aria-label') === 'Apply last font color' && button.title === 'Apply purple')`),
  'both last-color controls reflect the palette choices');
  await click('button[aria-label="Apply last highlight color"]', 'reuse last highlight color');
  await click('button[aria-label="Apply last font color"]', 'reuse last font color');
  await app().evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{
    key:'s', code:'KeyS', ctrlKey:true, bubbles:true, cancelable:true
  }))`);
  const colored = await eventually(async () => {
    const current = await request({kind:'read',id:note.id});
    return current.revision !== saved.revision && current.content.content[0].content[0].marks?.length === 2 && current;
  }, 'committed UI-applied color marks');
  const paragraph = colored.content.content[0];
  const marks = paragraph.content[0].marks;
  assert.deepEqual(marks.map(mark=>mark.type).sort(),['highlight','textStyle']);
  const highlight = marks.find(mark=>mark.type==='highlight');
  assert.equal(highlight.attrs.color,'green');
  assert.ok(highlight.attrs.id);
  assert.equal(marks.find(mark=>mark.type==='textStyle').attrs.color,'purple');
  await restart();
  const reopenedEditor = await app().evaluate(`Boolean(document.querySelector(${JSON.stringify(editor)}))`);
  if (reopenedEditor) await click('button[aria-label="Return to Library"]', 'leave restored editor before reopen');
  await click(row, 'reopen saved color note');
  await eventually(() => app().evaluate(`(() => {
    const node = document.querySelector(${JSON.stringify(editor)});
    const mark = node?.querySelector('mark[data-color="green"]');
    const span = node?.querySelector('span.next-font-color[data-color="purple"]');
    return mark?.textContent === '🧭 Shared highlight' && span?.textContent === mark.textContent
      && mark.style.backgroundColor && getComputedStyle(span).color !== getComputedStyle(mark).color;
  })()`), 'reopened note displays both marks');

  const twins = await request({kind:'createNote',title:'Repeated occurrence fixture',collection:null});
  const occurrences = ['First: ', 'Second: '].map(text => ({
    ...paragraph,content:[{type:'text',text},...paragraph.content],
  }));
  await request({kind:'save',id:twins.id,title:twins.title,revision:twins.revision,
    content:{type:'doc',content:occurrences}});
  await click('button[aria-label="Return to Library"]', 'return to Library before highlight jump');
  const openBrowser = async () => {
    await eventually(() => app().evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find(button =>
        button.textContent.trim() === 'Highlights' && !button.disabled && button.getClientRects().length);
      if (!button) return false;
      button.click();
      return true;
    })()`), 'Highlights launcher');
  };
  const twinRows = "[aria-label='Highlight results'] button";
  const repeatedRows = `[...document.querySelectorAll(${JSON.stringify(twinRows)})].filter(button =>
    !button.disabled && button.querySelector('strong')?.textContent === 'Repeated occurrence fixture')`;
  const waitForRepeatedRows = () => eventually(() => app().evaluate(`(${repeatedRows}).length === 2`),
    'two repeated-mark results');
  const selectSecond = async () => {
    await waitForRepeatedRows();
    // Newest-first ties can reverse the document order of a shared mark.
    const found = await app().evaluate(`(() => {
      const matches = (${repeatedRows}).filter(button =>
        button.querySelector('span')?.textContent === 'Second: 🧭 Shared highlight');
      if (matches.length !== 1) return false;
      matches[0].click();
      return true;
    })()`);
    assert.equal(found,true,'Identify the second document occurrence by its visible context');
  };
  await openBrowser();
  await selectSecond();
  let jumpState;
  try {
    await eventually(async () => {
      jumpState = await app().evaluate(`(() => {
        const body = document.querySelector(${JSON.stringify(editor)});
        const selection = getSelection();
        const paragraphs = [...(body?.querySelectorAll('p') ?? [])];
        return {selected:selection.toString(),
          anchor:paragraphs.findIndex(p=>p.contains(selection.anchorNode)),
          focus:paragraphs.findIndex(p=>p.contains(selection.focusNode)),
          dialogOpen:Boolean(document.querySelector('[role=dialog]')),
          status:[...document.querySelectorAll('[role=status], [role=alert]')].map(node=>node.textContent).slice(-8)};
      })()`);
      return jumpState.selected === '🧭 Shared highlight' && jumpState.anchor === 1 && jumpState.focus === 1 && !jumpState.dialogOpen;
    }, 'exact second occurrence with non-BMP selection');
  } catch (error) {
    throw new Error(`Second occurrence did not select the required range: ${JSON.stringify(jumpState)}`, {cause:error});
  }

  await openBrowser();
  await waitForRepeatedRows();
  const beforeRevision = await request({kind:'read',id:twins.id});
  await request({kind:'save',id:twins.id,title:twins.title,revision:beforeRevision.revision,
    content:{type:'doc',content:[...occurrences,...doc('New saved revision').content]}});
  await selectSecond();
  await eventually(() => app().evaluate(`[...document.querySelectorAll('[role=status]')].some(node =>
    node.textContent.includes('saved highlight location could not be confirmed'))`), 'stale revision refusal');
  await escape();

  const current = await request({kind:'read',id:twins.id});
  await request({kind:'draft',id:twins.id,baseRevision:current.revision,token:'highlight-qualification',
    sequence:1,title:twins.title,content:doc('Protected fixture draft')});
  await openBrowser();
  await selectSecond();
  await eventually(() => app().evaluate(`[...document.querySelectorAll('[role=status]')].some(node =>
    node.textContent.includes('protected draft'))`), 'protected draft refusal');
  assert.deepEqual((await request({kind:'readDraft',id:twins.id})).content,doc('Protected fixture draft'));
  await escape();
  console.log('Installed Highlights: Library menus, editor palettes, last-color controls, save/reopen, second shared-ID UTF-16 occurrence and stale revision and protected draft refusals.');
}
