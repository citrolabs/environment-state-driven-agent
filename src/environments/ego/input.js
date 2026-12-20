export class Stop extends Error {}

export async function sendInput(page, { op, args }, check = () => {}) {
  const [x, y, dx, dy] = args;
  const mouse = page.mouse;
  check();
  switch (op) {
    case 'open':
      return page.goto(x, { waitUntil: 'commit', timeout: 15000 });
    case 'click':
    case 'rightclick':
    case 'doubleclick':
      return mouse.click(x, y, {
        button: op === 'rightclick' ? 'right' : 'left',
        clickCount: op === 'doubleclick' ? 2 : 1,
        label: 'Click visual target',
      });
    case 'hover':
      return mouse.move(x, y, { label: 'Hover over target' });
    case 'scroll': {
      // Only the browser adapter converts a reading direction into a wheel delta.
      const [, , direction, distance] = args;
      if (direction !== 'down' && direction !== 'up') throw new Stop('Invalid scroll direction.');
      await mouse.move(x, y, { label: 'Locate scroll area' });
      check();
      return mouse.wheel(0, direction === 'down' ? distance : -distance, {
        label: direction === 'down' ? 'Scroll down the page' : 'Scroll up the page',
      });
    }
    case 'drag':
      await mouse.move(x, y, { label: 'Locate drag origin' });
      check();
      await mouse.down();
      try {
        check();
        await mouse.move(dx, dy, { steps: 10, label: 'Drag to destination' });
      } finally {
        // Never leave a pressed button behind after an interrupted drag.
        await mouse.up();
      }
      return;
    case 'type':
      return page.keyboard.insertText(x);
    case 'press':
      return page.keyboard.press(x);
    case 'back': {
      // Browser shortcuts may be swallowed by a page. Only the opaque
      // preceding entry ID is needed; no history content leaves the adapter.
      const { currentIndex, entries } = await page.cdp('Page.getNavigationHistory');
      if (currentIndex < 1) throw new Stop('No previous page is available.');
      return page.cdp('Page.navigateToHistoryEntry', { entryId: entries[currentIndex - 1].id });
    }
    default:
      throw new Stop('Unknown action.');
  }
}
