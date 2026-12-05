import { buildPage } from '../../helpers/page';
import { flushPromises } from '../../helpers/deferred';

jest.mock('../../../src/js/lib/logging', () => jest.requireActual('../../helpers/loggingMock').loggingMock());
jest.mock('../../../src/js/lib/Favicons', () => jest.requireActual('../../helpers/faviconsMock').faviconsMock());

describe('GroupManager.updateInfo (N7)', () => {
  async function setup() {
    const page = buildPage({ tabs: [{ id: 1, groupId: 5 }] });
    page.fake.addGroup({ id: 5, title: 'Reading' });
    await page.tabManager.renderTabs(await chrome.tabs.query({ currentWindow: true }), page.groupManager);
    await flushPromises();
    const groupContainer = page.container.querySelector('.tab-group-container') as HTMLDivElement;
    const title = () => groupContainer.querySelector('.tab-group-header-title')!.textContent;
    return { manager: page.groupManager, groupContainer, title };
  }
  const group = (title: string) => ({ id: 5, color: 'blue', title }) as chrome.tabGroups.TabGroup;

  it('shows the title, and "Group <id>" when the group has none', async () => {
    const { manager, groupContainer, title } = await setup();
    manager.updateInfo(group('Reading'), groupContainer);
    expect(title()).toBe('Reading');
    manager.updateInfo(group(''), groupContainer);
    expect(title()).toBe('Group 5');
  });
});
