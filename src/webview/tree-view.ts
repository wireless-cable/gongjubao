/**
 * The Branches, Worktrees and Compare views as pages: the shared tree page (`tree.ts`); the
 * host says which mode (`choose` for Branches, `single` for Worktrees, `select` for Compare). A row with a status
 * (Compare's files) has its name in the status colour, its letter at the right, and a deletion struck through.
 */

import { element, themeColour, treePage } from './tree';
import { questions } from './question';

const tree = document.querySelector('.tree') as HTMLDivElement;
const page = treePage(tree, document.getElementById('empty') as HTMLDivElement, {
  dress(row, item) {
    if (!row.status) return;
    item.style.setProperty('--status', themeColour(row.status.colour));
    item.classList.toggle('struck', row.status.struck === true);
  },
  trail(row) {
    if (!row.status) return [];
    const status = element('span', 'status', row.status.badge);
    status.style.color = themeColour(row.status.colour);
    status.title = row.status.label;
    return [status];
  },
});

// REQ-NTF-021: a confirmation that the host asks inside this view.
questions(page.post, tree);
