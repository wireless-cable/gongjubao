/**
 * The page of the interactive rebase editor (REQ-RWR-040…045). The host (`src/rewrite/rebase-editor.ts`) has the plan and draws
 * the page again after each gesture that this script reports. Every string goes in through `textContent`.
 */

import { questions } from './question';

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };
const vscodeApi = acquireVsCodeApi();
const data = JSON.parse(document.getElementById('rebase-data')?.textContent ?? '{}') as {
  nonce: string;
  rows: { action: string; hash: string; subject: string; isRef: boolean; reworded: boolean }[];
  actions: { id: string; label: string }[];
  columns: string[];
  buttons: { start: string; view: string; reset: string };
};
const root = document.getElementById('rebase')!;

const post = (type: string, payload: object = {}) => vscodeApi.postMessage({ type, ...payload });

const table = document.createElement('table');
table.className = 'rebase-plan';
const head = document.createElement('tr');
for (const column of data.columns) {
  const cell = document.createElement('th');
  cell.textContent = column;
  head.appendChild(cell);
}
table.appendChild(head);

data.rows.forEach((row, index) => {
  const tr = document.createElement('tr');
  tr.draggable = true;
  tr.tabIndex = 0;
  tr.dataset.index = String(index);
  if (row.isRef) tr.className = 'update-ref';

  const action = document.createElement('td');
  if (row.isRef) {
    action.textContent = 'Update Ref';
  } else {
    const select = document.createElement('select');
    for (const choice of data.actions) {
      if (choice.id === 'update-ref') continue;
      const option = document.createElement('option');
      option.value = choice.id;
      option.textContent = choice.label;
      if (choice.id === row.action) option.selected = true;
      select.appendChild(option);
    }
    select.addEventListener('change', () => post('action', { index: index, action: select.value }));
    action.appendChild(select);
  }
  tr.appendChild(action);

  const hash = document.createElement('td');
  hash.textContent = row.hash;
  hash.className = 'hash';
  tr.appendChild(hash);

  const subject = document.createElement('td');
  subject.textContent = row.subject + (row.reworded ? ' (edited)' : '');
  tr.appendChild(subject);

  tr.addEventListener('dragstart', (event) => {
    event.dataTransfer?.setData('text/plain', String(index));
  });
  tr.addEventListener('dragover', (event) => event.preventDefault());
  tr.addEventListener('drop', (event) => {
    event.preventDefault();
    post('move', { from: Number(event.dataTransfer?.getData('text/plain') || -1), to: index });
  });
  // REQ-RWR-042: by keyboard as well as by drag. Alt is used because the bare arrows have
  // to keep moving the focus, which is how a keyboard user reaches the row to move.
  tr.addEventListener('keydown', (event) => {
    if (!event.altKey) return;
    if (event.key === 'ArrowUp') { event.preventDefault(); post('move', { from: index, to: index - 1 }); }
    if (event.key === 'ArrowDown') { event.preventDefault(); post('move', { from: index, to: index + 1 }); }
  });
  table.appendChild(tr);
});
root.appendChild(table);

const bar = document.createElement('div');
bar.className = 'rebase-actions';
for (const type of ['start', 'view', 'reset'] as const) {
  const button = document.createElement('button');
  button.textContent = data.buttons[type];
  button.addEventListener('click', () => post(type));
  bar.appendChild(button);
}
root.appendChild(bar);

// REQ-A11Y-002: focus lands on a sensible first element, and Escape leaves. Without this the
// panel opens with focus nowhere in particular, which for a keyboard user means tabbing in
// from the workbench before anything can be done.
const firstFocusable = table.querySelector<HTMLElement>('tr[tabindex]');
firstFocusable?.focus();

// REQ-A11Y-002: Escape dismisses the innermost transient surface. Focus is not trapped —
// nothing here intercepts Tab — so Escape is the way out rather than the only way out.
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault();
    post('escape');
  }
});

questions((message) => vscodeApi.postMessage({ ...message, nonce: data.nonce }), firstFocusable ?? root);
vscodeApi.postMessage({ type: 'questions-ready', nonce: data.nonce });
