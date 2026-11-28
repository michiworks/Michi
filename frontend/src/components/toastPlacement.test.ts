import { phoneToastClearance } from './toastPlacement';

function region(top: number, bottom: number, parent: HTMLElement = document.body) {
  const el = document.createElement('div');
  el.setAttribute('data-notice-avoid', '');
  el.getBoundingClientRect = () => ({ top, bottom, height: bottom - top, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) });
  parent.append(el);
  return el;
}

afterEach(() => { document.body.replaceChildren(); });

describe('phoneToastClearance', () => {
  it('clears the docked Composer of the shown pane, not a find bar up top or a pane behind it', () => {
    region(60, 100); // the find bar
    const behind = document.createElement('div');
    behind.setAttribute('inert', '');
    document.body.append(behind);
    region(600, 800, behind);
    region(700, 800); // the shown pane's Composer
    expect(phoneToastClearance(document, 800)).toBe(100);
  });

  it('leaves nothing to clear on a page with no Composer', () => {
    expect(phoneToastClearance(document, 800)).toBe(0);
  });
});
