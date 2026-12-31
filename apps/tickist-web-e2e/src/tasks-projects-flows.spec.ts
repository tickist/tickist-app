import {
  expect,
  type Locator,
  type Page,
  test,
  type TestInfo,
} from '@playwright/test';

function uniqueSuffix(testInfo: TestInfo): string {
  const randomPart = Math.random().toString(36).slice(2, 8);

  return `${testInfo.project.name}-${Date.now()}-${randomPart}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function ensureAuthenticated(page: Page): Promise<void> {
  const email = process.env['E2E_AUTH_EMAIL'] ?? 'e2e-shared-user@tickist.dev';
  const password = process.env['E2E_AUTH_PASSWORD'] ?? 'Test1234!';

  await page.goto('/');

  const pathname = new URL(page.url()).pathname;

  if (pathname.startsWith('/app')) {
    await expect(page.getByPlaceholder(/Search tasks/)).toBeVisible();

    return;
  }

  await page.goto('/auth');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page).toHaveURL(/\/app(?:\/|$)/, { timeout: 15000 });
  await expect(page.getByPlaceholder(/Search tasks/)).toBeVisible();
}

async function ensureActiveProjectsExpanded(page: Page): Promise<void> {
  const activeProjectsButton = page
    .locator('button.sidebar-link')
    .filter({ hasText: /Active projects \(\d+\)/ })
    .first();

  await expect(activeProjectsButton).toHaveAttribute(
    'aria-expanded',
    /^(true|false)$/
  );

  if ((await activeProjectsButton.getAttribute('aria-expanded')) === 'false') {
    await activeProjectsButton.click();
  }

  await expect(page.locator('button.sidebar-create').first()).toBeVisible();
}

async function openCreateProjectModal(page: Page): Promise<Locator> {
  await ensureActiveProjectsExpanded(page);
  await page.locator('button.sidebar-create').first().click();
  const composer = page.locator('app-project-composer');
  await expect(composer).toBeVisible();
  await expect(composer.getByLabel('Project name')).toBeVisible();
  await expectSharedSheetLayout(page, composer);

  return composer;
}

async function createProject(
  page: Page,
  name: string,
  description: string
): Promise<void> {
  const composer = await openCreateProjectModal(page);
  await composer.getByLabel('Project name').fill(name);
  await composer
    .getByRole('textbox', { name: 'Description' })
    .fill(description);
  await composer.getByRole('button', { name: 'Save project' }).click();
  await expect(page.locator('app-project-composer')).toHaveCount(0);
}

async function createChildProject(
  page: Page,
  parentName: string,
  childName: string
): Promise<void> {
  const menu = await openProjectContextMenu(page, parentName);
  await menu.getByRole('button', { name: 'Create child project' }).click();

  const composer = page.locator('app-project-composer');
  await expect(composer).toBeVisible();
  await composer.getByLabel('Project name').fill(childName);
  await composer
    .getByRole('textbox', { name: 'Description' })
    .fill(`Child of ${parentName}`);
  await composer.getByRole('button', { name: 'Save project' }).click();
  await expect(composer).toHaveCount(0);
}

async function selectInbox(page: Page): Promise<void> {
  const inboxButton = page
    .locator('aside button.sidebar-link')
    .filter({ hasText: /^\s*Inbox(?:\s|\(|$)/ })
    .first();

  await expect(inboxButton).toBeVisible();
  await inboxButton.click();
  await expect(page).toHaveURL(/\/app\/tasks\/[^/?#]+/);
}

async function selectProjectByName(
  page: Page,
  projectName: string
): Promise<void> {
  await ensureActiveProjectsExpanded(page);

  const projectButton = page
    .locator('button.sidebar-subitem')
    .filter({
      has: page.locator('.project-name').filter({ hasText: projectName }),
    })
    .first();

  await expect(projectButton).toBeVisible();
  await projectButton.click();
  await expect(page).toHaveURL(/\/app\/tasks\/[^/?#]+/);
  await expect(page.locator('header.project-header h1')).toHaveText(
    projectName
  );
}

// The composer is a dialog over the current view, whose own controls stay in
// the page (inert), so composer fields are looked up inside the composer.
async function openTaskComposer(page: Page): Promise<Locator> {
  await page.locator('button.fab-main').click();
  const composer = page.locator('app-task-composer');
  await expect(composer.getByLabel('Task name')).toBeVisible();
  await expectSharedSheetLayout(page, composer);

  return composer;
}

async function expectSheetScaffold(host: Locator): Promise<Locator> {
  const sheet = host.locator('.sheet-shell');
  await expect(sheet).toBeVisible();
  await expect(host.locator('.sheet-shell__panel-scroll')).toBeVisible();
  await expect(host.locator('.sheet-shell__footer')).toHaveCount(1);

  return sheet;
}

async function expectSharedSheetLayout(
  page: Page,
  host: Locator
): Promise<void> {
  const sheet = await expectSheetScaffold(host);

  // Composers open as a modal dialog centred over the current view.
  await expect(page.getByTestId('composer-dialog')).toHaveJSProperty(
    'open',
    true
  );
  await expect(host.getByTestId('sheet-dismiss')).toBeVisible();

  const viewport = page.viewportSize();
  const box = await sheet.boundingBox();

  if (!viewport || !box) {
    throw new Error('Shared sheet layout could not be measured.');
  }

  expect(
    Math.abs(box.x + box.width / 2 - viewport.width / 2)
  ).toBeLessThanOrEqual(16);
}

async function setProjectFilter(
  page: Page,
  label: 'all tasks' | 'done' | 'not done' | 'suspended'
): Promise<void> {
  const filterButton = page.locator('button[title="Filter"]').first();
  await filterButton.click();
  const exactLabel = new RegExp(`^\\s*${escapeRegExp(label)}\\s*$`);

  const option = page
    .locator('button.filter-option')
    .filter({ hasText: exactLabel })
    .first();

  await expect(option).toBeVisible();
  await option.click();
  await expect(option).toHaveAttribute('aria-pressed', 'true');

  // DaisyUI dropdown can stay open via :focus-within; blur and move focus outside.
  await page.evaluate(() => {
    const active = document.activeElement;

    if (active instanceof HTMLElement) {
      active.blur();
    }
  });
  await page.locator('header.project-header h1').first().click();
}

async function setProjectSort(
  page: Page,
  label:
    | 'priority ↓'
    | 'priority ↑'
    | 'A-Z ↑'
    | 'A-Z ↓'
    | 'modification date ↑'
    | 'modification date ↓'
): Promise<void> {
  const option = page
    .locator('button.sort-option')
    .filter({ hasText: new RegExp(`^\\s*${escapeRegExp(label)}\\s*$`) })
    .first();

  // The dropdown remains open after a selection. Clicking its trigger again
  // would be intercepted by the open menu, so only open it when needed.
  if (!(await option.isVisible())) {
    await page.locator('button[title="Sort"]').first().click();
  }

  await expect(option).toBeVisible();
  await option.click();
  await expect(option).toHaveAttribute('aria-pressed', 'true');
}

async function visibleTaskNames(page: Page): Promise<string[]> {
  return page.locator('article.task-card .task-card__title p').allInnerTexts();
}

async function inboxCount(page: Page): Promise<number> {
  const text = await page
    .locator('aside button.sidebar-link')
    .filter({ hasText: /^\s*Inbox(?:\s|\(|$)/ })
    .first()
    .innerText();

  const match = text.match(/\((\d+)\)/);

  if (!match) {
    throw new Error(`Cannot parse Inbox count from: ${text}`);
  }

  return Number(match[1]);
}

function taskCardByName(page: Page | Locator, taskName: string) {
  return page
    .locator('article.task-card')
    .filter({ hasText: taskName })
    .first();
}

function futureDateInput(daysFromToday: number): string {
  const date = new Date();
  date.setDate(date.getDate() + daysFromToday);
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');

  return `${year}-${month}-${day}`;
}

async function openTaskMenu(taskCard: ReturnType<typeof taskCardByName>) {
  await expect(taskCard).toBeVisible();
  await taskCard.getByRole('button', { name: 'More actions' }).click();
  const menu = taskCard.locator('.task-menu');
  await expect(menu).toBeVisible();

  return menu;
}

async function expectTaskMenuClosed(
  taskCard: ReturnType<typeof taskCardByName>
): Promise<void> {
  await expect(taskCard.locator('.task-menu')).toHaveCount(0);
}

async function openProjectContextMenu(page: Page, projectName: string) {
  const row = page
    .locator('li.sidebar-project')
    .filter({
      has: page.locator('.project-name', { hasText: projectName }),
    })
    .first();

  await expect(row).toBeVisible();
  await row.hover();

  const trigger = row.locator('button.options-trigger');
  await expect(trigger).toBeVisible();
  await trigger.click();

  const menu = page.locator('.project-menu.project-menu--overlay');
  await expect(menu).toBeVisible();

  return menu;
}

test('uses muted placeholders and supports project icon search', async ({
  page,
}) => {
  await ensureAuthenticated(page);
  const composer = await openCreateProjectModal(page);
  const projectName = composer.getByLabel('Project name');

  const placeholderColor = await projectName.evaluate(
    (element) => getComputedStyle(element, '::placeholder').color
  );

  expect(placeholderColor).toBe('rgb(71, 85, 105)');

  await composer.getByRole('tab', { name: /Branding/ }).click();

  const iconSearch = composer.getByRole('searchbox', {
    name: 'Search project icons',
  });

  await expect(iconSearch).toBeVisible();
  await iconSearch.fill('pizza');
  await expect(composer.getByRole('button', { name: 'Pizza' })).toBeVisible();
  await expect(composer.getByRole('button', { name: 'Folder' })).toHaveCount(0);
});

test('adds task to inbox and keeps it after reload', async ({
  page,
}, testInfo) => {
  const taskName = `Inbox task ${uniqueSuffix(testInfo)}`;

  await ensureAuthenticated(page);
  await selectInbox(page);

  const initialCount = await inboxCount(page);

  const composer = await openTaskComposer(page);
  await composer.getByLabel('Task name').fill(taskName);
  await composer.getByRole('button', { name: 'Save' }).click();
  await expect(composer).toHaveCount(0);
  await expect(taskCardByName(page, taskName)).toBeVisible();
  await expect.poll(() => inboxCount(page)).toBe(initialCount + 1);

  await page.reload();
  await selectInbox(page);
  await expect(taskCardByName(page, taskName)).toBeVisible();
});

test('creates project and adds a task into that project', async ({
  page,
}, testInfo) => {
  const projectName = `Project ${uniqueSuffix(testInfo)}`;
  const projectDescription = `Description ${uniqueSuffix(testInfo)}`;
  const taskName = `Project task ${uniqueSuffix(testInfo)}`;

  await ensureAuthenticated(page);
  await createProject(page, projectName, projectDescription);
  await selectProjectByName(page, projectName);

  await page.getByPlaceholder('What needs doing?').fill(taskName);
  await page.getByRole('button', { name: 'Add task' }).click();
  await expect(taskCardByName(page, taskName)).toBeVisible();

  await page.reload();
  await selectProjectByName(page, projectName);
  await expect(taskCardByName(page, taskName)).toBeVisible();
});

test('opens the project options menu with the keyboard', async ({
  page,
}, testInfo) => {
  const projectName = `Keyboard project ${uniqueSuffix(testInfo)}`;

  await ensureAuthenticated(page);
  await createProject(page, projectName, 'Keyboard access');

  const trigger = page.getByRole('button', {
    name: `Options for ${projectName}`,
  });

  await trigger.focus();
  await expect(trigger).toBeVisible();
  await page.keyboard.press('Enter');

  const menu = page.getByRole('group', { name: `Options for ${projectName}` });

  await expect(menu).toBeVisible();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(menu.getByRole('button', { name: 'Edit' })).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test('filters parent and subproject tasks with independent checkboxes', async ({
  page,
}, testInfo) => {
  const suffix = uniqueSuffix(testInfo);
  const parentName = `Parent ${suffix}`;
  const childName = `Child ${suffix}`;
  const parentTask = `Parent task ${suffix}`;
  const childTask = `Child task ${suffix}`;

  await ensureAuthenticated(page);
  await createProject(page, parentName, 'Parent project');
  await selectProjectByName(page, parentName);
  await page.getByPlaceholder('What needs doing?').fill(parentTask);
  await page.getByRole('button', { name: 'Add task' }).click();
  await expect(taskCardByName(page, parentTask)).toBeVisible();

  await createChildProject(page, parentName, childName);
  await selectProjectByName(page, childName);
  await page.getByPlaceholder('What needs doing?').fill(childTask);
  await page.getByRole('button', { name: 'Add task' }).click();
  await expect(taskCardByName(page, childTask)).toBeVisible();

  await selectProjectByName(page, parentName);

  const parentCheckbox = page.getByRole('checkbox', {
    name: `Include tasks from ${parentName}`,
  });

  const childCheckbox = page.getByRole('checkbox', {
    name: `Include tasks from ${childName}`,
  });

  await expect(parentCheckbox).toBeChecked();
  await expect(childCheckbox).toBeChecked();
  await expect(taskCardByName(page, parentTask)).toBeVisible();
  await expect(taskCardByName(page, childTask)).toBeVisible();

  await childCheckbox.uncheck();
  await expect(taskCardByName(page, parentTask)).toBeVisible();
  await expect(taskCardByName(page, childTask)).toHaveCount(0);

  await childCheckbox.check();
  await parentCheckbox.uncheck();
  await expect(taskCardByName(page, parentTask)).toHaveCount(0);
  await expect(taskCardByName(page, childTask)).toBeVisible();

  await selectInbox(page);
  await selectProjectByName(page, parentName);
  await expect(parentCheckbox).toBeChecked();
  await expect(childCheckbox).toBeChecked();
  await expect(taskCardByName(page, parentTask)).toBeVisible();
  await expect(taskCardByName(page, childTask)).toBeVisible();
});

test('shows completion date and sorts project tasks', async ({
  page,
}, testInfo) => {
  const projectName = `Sorting project ${uniqueSuffix(testInfo)}`;
  const firstTask = `Alpha ${uniqueSuffix(testInfo)}`;
  const secondTask = `Zulu ${uniqueSuffix(testInfo)}`;

  await ensureAuthenticated(page);
  await createProject(page, projectName, 'Project for sorting regression');
  await selectProjectByName(page, projectName);

  for (const taskName of [secondTask, firstTask]) {
    await page.getByPlaceholder('What needs doing?').fill(taskName);
    await page.getByRole('button', { name: 'Add task' }).click();
    await expect(taskCardByName(page, taskName)).toBeVisible();
  }

  await setProjectSort(page, 'A-Z ↑');
  await expect
    .poll(() => visibleTaskNames(page))
    .toEqual([firstTask, secondTask]);

  await setProjectSort(page, 'A-Z ↓');
  await expect
    .poll(() => visibleTaskNames(page))
    .toEqual([secondTask, firstTask]);

  // The chosen sort is remembered for this project after a reload.
  await page.reload();
  await expect
    .poll(() => visibleTaskNames(page))
    .toEqual([secondTask, firstTask]);

  const firstCard = taskCardByName(page, firstTask);
  await firstCard.locator('.task-card__check input[type="checkbox"]').click();
  await setProjectFilter(page, 'all tasks');
  await expect(firstCard).toBeVisible();
  await expect(
    firstCard.locator('[data-testid="task-completed-date"]')
  ).toHaveText(/Completed \d{1,2} [A-Z][a-z]{2}( \d{4})?/);

  await setProjectFilter(page, 'done');
  await expect(firstCard).toBeVisible();
  await expect(
    firstCard.locator('[data-testid="task-completed-date"]')
  ).toBeVisible();

  await setProjectFilter(page, 'all tasks');
  await setProjectSort(page, 'modification date ↓');
  await expect
    .poll(() => visibleTaskNames(page))
    .toEqual([firstTask, secondTask]);
});

test.describe('dashboard due and done groups', () => {
  // "Do it today" stores the browser's midnight; the dashboard compares days
  // in the account timezone (Europe/Warsaw for the E2E user). Align them so
  // the test does not depend on the runner's clock near midnight.
  test.use({ timezoneId: 'Europe/Warsaw' });

  test('keeps a task due today out of Overdue and lists it under Done today once completed', async ({
    page,
  }, testInfo) => {
    const taskName = `Due today ${uniqueSuffix(testInfo)}`;

    const dashboardGroup = (title: string) =>
      page.locator('app-dashboard article').filter({
        has: page.getByRole('heading', { name: title, exact: true }),
      });

    await ensureAuthenticated(page);
    await selectInbox(page);
    await page.getByPlaceholder('What needs doing?').fill(taskName);
    await page.getByRole('button', { name: 'Add task' }).click();

    const card = taskCardByName(page, taskName);
    await expect(card).toBeVisible();
    const menu = await openTaskMenu(card);
    await menu.getByRole('button', { name: 'Do it today' }).click();
    await expect(page.getByText('Due today.')).toBeVisible();

    await page.goto('/app');
    await expect(dashboardGroup('Today').getByText(taskName)).toBeVisible();
    await expect(dashboardGroup('Overdue').getByText(taskName)).toHaveCount(0);

    await taskCardByName(dashboardGroup('Today'), taskName)
      .locator('.task-card__check input[type="checkbox"]')
      .click();

    const doneToday = dashboardGroup('Done today');
    await expect(doneToday.getByText(taskName)).toBeVisible();
    await expect(page.locator('app-dashboard h2').last()).toHaveText(
      'Done today'
    );

    await page.reload();
    await expect(doneToday.getByText(taskName)).toBeVisible();
  });

  test('lists a pinned task under Today on the dashboard and in Weekdays', async ({
    page,
  }, testInfo) => {
    const taskName = `Pinned ${uniqueSuffix(testInfo)}`;

    await ensureAuthenticated(page);
    await selectInbox(page);
    await page.getByPlaceholder('What needs doing?').fill(taskName);
    await page.getByRole('button', { name: 'Add task' }).click();

    const card = taskCardByName(page, taskName);
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'Pin task' }).click();
    await expect(page.getByText('Task pinned to Today.')).toBeVisible();

    await page.goto('/app');
    await expect(
      page
        .locator('app-dashboard article')
        .filter({
          has: page.getByRole('heading', { name: 'Today', exact: true }),
        })
        .getByText(taskName)
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Pinned', exact: true })
    ).toHaveCount(0);

    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Warsaw',
    }).format(new Date());

    await page.goto(`/app/tasks?due=${today}`);
    await expect(
      page.getByTestId('day-scheduled').getByText(taskName)
    ).toBeVisible();
  });
});

test.describe('weekday day plan', () => {
  // Day keys are computed in the account timezone (Europe/Warsaw for the E2E
  // user), so the browser uses it too and the runner's clock does not matter.
  test.use({ timezoneId: 'Europe/Warsaw' });

  function warsawDay(offset: number): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Warsaw',
    }).format(new Date(Date.now() + offset * 86_400_000));
  }

  async function createDatedTask(
    page: Page,
    name: string,
    type: 'Scheduled' | 'Deadline',
    day: string
  ): Promise<void> {
    const composer = await openTaskComposer(page);
    await composer.getByLabel('Task name').fill(name);
    await composer.getByRole('radio', { name: type }).check();
    await composer.getByLabel('Task date').fill(day);
    await composer.getByRole('button', { name: 'Save' }).click();
    await expect(composer).toHaveCount(0);
  }

  test('splits a day into scheduled tasks and deadlines due that day and keeps a manual order', async ({
    page,
  }, testInfo) => {
    const suffix = uniqueSuffix(testInfo);
    const first = `Plan first ${suffix}`;
    const second = `Plan second ${suffix}`;
    const deadline = `Plan deadline ${suffix}`;

    await ensureAuthenticated(page);
    await createDatedTask(page, first, 'Scheduled', warsawDay(0));
    await createDatedTask(page, second, 'Scheduled', warsawDay(0));
    await createDatedTask(page, deadline, 'Deadline', warsawDay(2));

    const scheduled = page.getByTestId('day-scheduled');
    const deadlines = page.getByTestId('day-deadlines');

    const names = (section: Locator) =>
      section.locator('article.task-card .linkified').allTextContents();

    const openDay = async (offset: number) => {
      await page.goto(`/app/tasks?due=${warsawDay(offset)}`);
      await page.getByPlaceholder(/Search tasks/).fill(suffix);
      await expect(page.getByTestId('day-view-title')).toBeVisible();
    };

    await openDay(0);
    await expect.poll(() => names(scheduled)).toHaveLength(2);
    await expect(deadlines.getByText(deadline)).toHaveCount(0);
    await expect(scheduled.getByTestId('task-group-count')).toHaveText(
      '2 tasks'
    );

    await openDay(1);
    await expect(deadlines.getByText(deadline)).toHaveCount(0);

    await openDay(2);
    await expect(deadlines.getByText(deadline)).toBeVisible();
    await expect(deadlines.getByTestId('task-group-count')).toHaveText(
      '1 task'
    );
    await expect(scheduled.getByText(deadline)).toHaveCount(0);

    await openDay(3);
    await expect(deadlines.getByText(deadline)).toHaveCount(0);

    // Reorder with the keyboard: grab the first scheduled task, move it down.
    await openDay(0);
    await expect.poll(() => names(scheduled)).toHaveLength(2);

    const before = await names(scheduled);

    const handle = scheduled.getByRole('button', {
      name: `Reorder ${before[0]}`,
    });

    await handle.focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Space');

    const reordered = [before[1], before[0]];

    await expect.poll(() => names(scheduled)).toEqual(reordered);
    await expect(page.getByTestId('day-order-reset')).toBeVisible();

    await page.reload();
    await page.getByPlaceholder(/Search tasks/).fill(suffix);
    await expect.poll(() => names(scheduled)).toEqual(reordered);

    // The dashboard Today group sorts by time by default; My order follows
    // the same day plan.
    await page.goto('/app');
    await page.getByPlaceholder(/Search tasks/).fill(suffix);

    const today = page.locator('app-dashboard article').filter({
      has: page.getByRole('heading', { name: 'Today', exact: true }),
    });

    const todaySort = page.getByTestId('dashboard-today-sort');

    await expect(todaySort).toHaveValue('time');
    await todaySort.selectOption('manual');

    await expect
      .poll(() =>
        today.locator('article.task-card .linkified').allTextContents()
      )
      .toEqual(reordered);
  });
});

test('suspends a task with a resume time and separates it from active work', async ({
  page,
}, testInfo) => {
  const suffix = uniqueSuffix(testInfo);
  const projectName = `Suspension project ${suffix}`;
  const taskName = `Suspended task ${suffix}`;

  await ensureAuthenticated(page);
  await createProject(page, projectName, 'Project for suspension regression');
  await selectProjectByName(page, projectName);
  await page.getByPlaceholder('What needs doing?').fill(taskName);
  await page.getByRole('button', { name: 'Add task' }).click();

  let card = taskCardByName(page, taskName);
  await card.getByRole('button', { name: 'Edit task' }).click();
  const composer = page.locator('app-task-composer');
  await composer.getByRole('tab', { name: 'Extra' }).click();
  await composer.getByLabel('Suspended').check();
  await composer.getByLabel('At a date and time').check();
  await composer.getByLabel('Resume date').fill(futureDateInput(1));
  await expect(composer.getByLabel('Resume time')).toHaveValue('00:00');
  await expect(composer.getByRole('status')).toHaveText('All changes saved.');
  await composer.getByRole('button', { name: 'Close task panel' }).click();
  await expect(composer).toHaveCount(0);

  await expect(card).toHaveCount(0);
  await expect(page.getByTestId('project-suspended-count')).toContainText(
    'Suspended: 1'
  );

  await page.getByTestId('project-suspended-count').click();
  await expect(page.getByTestId('project-suspended-count')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  card = taskCardByName(page, taskName);
  await expect(card).toBeVisible();
  await expect(card.getByTestId('task-suspended-icon')).toBeVisible();
  await expect(card.locator('.task-card__check')).toHaveCount(0);

  await card.getByRole('button', { name: 'Edit task' }).click();
  await composer.getByRole('tab', { name: 'Extra' }).click();
  await composer.getByLabel('Active').check();
  await expect(composer.getByRole('status')).toHaveText('All changes saved.');
  await composer.getByRole('button', { name: 'Close task panel' }).click();
  await expect(composer).toHaveCount(0);

  await expect(page.getByTestId('project-suspended-count')).toContainText(
    'Suspended: 0'
  );
  // The list stays in place behind the dialog, still showing suspended tasks
  // only, so the task that is active again has left it.
  await expect(taskCardByName(page, taskName)).toHaveCount(0);

  // The count is a toggle: a second click returns to the previous filter.
  await page.getByTestId('project-suspended-count').click();
  await expect(page.getByTestId('project-suspended-count')).toHaveAttribute(
    'aria-pressed',
    'false'
  );
  card = taskCardByName(page, taskName);
  await expect(card.locator('.task-card__check')).toBeVisible();

  await page.reload();
  await expect(page.getByPlaceholder(/Search tasks/)).toBeVisible();
  card = taskCardByName(page, taskName);
  await expect(card.locator('.task-card__check')).toBeVisible();
  await page.getByRole('button', { name: 'Open notifications' }).click();

  const resumeNotification = page
    .locator('li')
    .filter({ hasText: 'Task resumed' })
    .filter({ hasText: `Task "${taskName}" is active again.` });

  await expect(resumeNotification).toBeVisible();
  await page.getByRole('button', { name: 'Close notifications' }).click();
  await expect(resumeNotification).toHaveCount(0);

  await setProjectFilter(page, 'suspended');
  await expect(card).toHaveCount(0);

  await setProjectFilter(page, 'not done');
  card = taskCardByName(page, taskName);
  await expect(card.locator('.task-card__check')).toBeVisible();
});

test('validates quick task entry and repeats it above a long task list', async ({
  page,
}, testInfo) => {
  const projectName = `Long project ${uniqueSuffix(testInfo)}`;

  await ensureAuthenticated(page);
  await createProject(page, projectName, 'Project for quick entry regression');
  await selectProjectByName(page, projectName);

  const bottomForm = page.getByTestId('project-task-form-bottom');
  await bottomForm.getByRole('button', { name: 'Add task' }).click();
  await expect(bottomForm.getByRole('alert')).toHaveText(
    'Please add a task name.'
  );
  await expect(bottomForm.getByLabel('Task name')).toHaveAttribute(
    'aria-invalid',
    'true'
  );

  for (let index = 1; index <= 11; index += 1) {
    const taskName = `Long list task ${index} ${uniqueSuffix(testInfo)}`;
    await bottomForm.getByLabel('Task name').fill(taskName);
    await bottomForm.getByRole('button', { name: 'Add task' }).click();
    await expect(taskCardByName(page, taskName)).toBeVisible();
  }

  await expect(page.getByTestId('project-task-form-top')).toBeVisible();
  await expect(page.getByTestId('project-task-form-bottom')).toBeVisible();
});

test('creates task, edits it via task menu and marks done', async ({
  page,
}, testInfo) => {
  const projectName = `Project ${uniqueSuffix(testInfo)}`;
  const taskName = `Editable task ${uniqueSuffix(testInfo)}`;
  const description = `Updated description ${uniqueSuffix(testInfo)}`;

  await ensureAuthenticated(page);
  await createProject(page, projectName, `Project for ${taskName}`);
  await selectProjectByName(page, projectName);

  await page.getByPlaceholder('What needs doing?').fill(taskName);
  await page.getByRole('button', { name: 'Add task' }).click();

  const card = taskCardByName(page, taskName);
  await expect(card).toBeVisible();

  let menu = await openTaskMenu(card);
  await menu.getByRole('button', { name: 'A', exact: true }).click();
  await expectTaskMenuClosed(card);

  menu = await openTaskMenu(card);
  await menu.getByRole('button', { name: /Next action/ }).click();
  await expectTaskMenuClosed(card);

  menu = await openTaskMenu(card);
  await menu.getByRole('button', { name: 'Do it today' }).click();
  await expectTaskMenuClosed(card);

  // Shortcuts for details a task does not have yet appear on hover.
  await card.hover();
  await card.getByTestId('task-toolbar-description').click();
  const descriptionPanel = card.locator('.task-card__panel--description');
  await descriptionPanel.getByRole('button', { name: 'Add' }).click();
  await descriptionPanel.locator('textarea').fill(description);
  await descriptionPanel.getByRole('button', { name: 'Save' }).click();

  await expect(card.locator('.task-card__task-type')).toContainText(
    'Next action'
  );
  await expect(card.locator('.task-card__date')).toBeVisible();
  await expect(card.locator('.description-content')).toContainText(description);

  await setProjectFilter(page, 'all tasks');
  const doneToggle = card.locator('.task-card__check input[type="checkbox"]');
  await doneToggle.click();
  await expect(doneToggle).toBeChecked();
  await expect(card).toHaveClass(/completed/);

  await page.reload();
  await selectProjectByName(page, projectName);
  await setProjectFilter(page, 'done');
  await expect(taskCardByName(page, taskName)).toBeVisible();
});

test('duplicates a task into the same project and keeps the copy after reload', async ({
  page,
}, testInfo) => {
  const projectName = `Project ${uniqueSuffix(testInfo)}`;
  const taskName = `Copied task ${uniqueSuffix(testInfo)}`;
  const cards = page.locator('article.task-card').filter({ hasText: taskName });

  await ensureAuthenticated(page);
  await createProject(page, projectName, `Project for ${taskName}`);
  await selectProjectByName(page, projectName);

  await page.getByPlaceholder('What needs doing?').fill(taskName);
  await page.getByRole('button', { name: 'Add task' }).click();

  const card = taskCardByName(page, taskName);
  let menu = await openTaskMenu(card);
  await menu.getByRole('button', { name: /Next action/ }).click();
  await expectTaskMenuClosed(card);

  menu = await openTaskMenu(card);
  await menu.getByTestId('task-duplicate').click();
  await expectTaskMenuClosed(card);

  const copies = cards.filter({ hasText: `[Duplicate] ${taskName}` });

  await expect(cards).toHaveCount(2);
  await expect(copies).toHaveCount(1);
  await expect(cards.locator('.task-card__task-type')).toHaveCount(2);

  await page.reload();
  await selectProjectByName(page, projectName);
  await expect(cards).toHaveCount(2);
  await expect(copies).toHaveCount(1);
});

test('adds task reminder and shows reminder status icon on the task card', async ({
  page,
}, testInfo) => {
  const projectName = `Reminder project ${uniqueSuffix(testInfo)}`;
  const taskName = `Reminder task ${uniqueSuffix(testInfo)}`;

  await ensureAuthenticated(page);
  await createProject(page, projectName, `Project for ${taskName}`);
  await selectProjectByName(page, projectName);

  await page.getByPlaceholder('What needs doing?').fill(taskName);
  await page.getByRole('button', { name: 'Add task' }).click();

  const card = taskCardByName(page, taskName);
  await expect(card).toBeVisible();
  await expect(card.getByTestId('task-toolbar-reminders')).toHaveCount(0);

  await card.getByRole('button', { name: 'Edit task' }).click();
  const composer = page.locator('app-task-composer');
  await expect(composer).toBeVisible();
  await composer.getByRole('tab', { name: 'Reminders' }).click();
  await composer.getByRole('button', { name: 'Add reminder' }).click();
  await composer.getByLabel('Reminder date').fill(futureDateInput(1));
  await composer.getByLabel('Reminder time').fill('09:30');
  await expect(composer.getByRole('status')).toHaveText('All changes saved.');
  await composer.getByRole('button', { name: 'Close task panel' }).click();
  await expect(page.locator('app-task-composer')).toHaveCount(0);

  await expect(card.getByTestId('task-toolbar-reminders')).toHaveClass(
    /configured/
  );
  await expect(card.getByTestId('task-toolbar-reminders')).toHaveAttribute(
    'aria-label',
    /Reminders: 1\. Next:/
  );

  await page.reload();
  await selectProjectByName(page, projectName);
  const reloadedCard = taskCardByName(page, taskName);
  await expect(reloadedCard.getByTestId('task-toolbar-reminders')).toHaveClass(
    /configured/
  );
  await expect(
    reloadedCard.getByTestId('task-toolbar-reminders')
  ).toHaveAttribute('aria-label', /Reminders: 1\. Next:/);
});

test('tracks focus time on a task and reports it by day', async ({
  page,
}, testInfo) => {
  const projectName = `Time project ${uniqueSuffix(testInfo)}`;
  const taskName = `Time task ${uniqueSuffix(testInfo)}`;

  await ensureAuthenticated(page);
  await createProject(page, projectName, `Project for ${taskName}`);
  await selectProjectByName(page, projectName);

  await page.getByPlaceholder('What needs doing?').fill(taskName);
  await page.getByRole('button', { name: 'Add task' }).click();

  const card = taskCardByName(page, taskName);
  await expect(card).toBeVisible();

  await card.getByRole('button', { name: 'Start focus' }).click();
  await expect(page).toHaveURL(/\/app\/focus\//);
  await expect(page.getByTestId('focus-task')).toHaveText(taskName);
  await expect(page.locator('app-sidebar')).toHaveCount(0);
  await expect(page.getByTestId('focus-clock')).toHaveText(
    /^\s*\d{2}:\d{2}\s*$/
  );

  // Pause keeps the session: the clock waits and Resume continues from it.
  await expect(page.getByTestId('focus-clock')).not.toHaveText(/00:00/);
  await page.getByTestId('focus-pause').click();
  await expect(page.getByTestId('focus-status')).toHaveText('Paused');
  await expect(page.getByTestId('focus-clock')).not.toHaveText(/00:00/);
  await page.reload();
  await expect(page.getByTestId('focus-status')).toHaveText('Paused');
  await expect(page.getByTestId('focus-clock')).not.toHaveText(/00:00/);
  await page.getByTestId('focus-resume').click();
  await expect(page.getByTestId('focus-pause')).toBeVisible();
  await expect(page.getByTestId('focus-clock')).not.toHaveText(/00:00/);
  await page.reload();
  await expect(page.getByTestId('focus-pause')).toBeVisible();
  await expect(page.getByTestId('focus-clock')).not.toHaveText(/00:00/);

  // Leaving focus mode keeps the timer; the navbar chip leads back.
  await page.getByTestId('focus-back').click();
  await expect(page).not.toHaveURL(/\/app\/focus\//);
  await page.getByTestId('focus-chip').click();
  await expect(page).toHaveURL(/\/app\/focus\//);
  await expect(page.getByTestId('focus-pause')).toBeVisible();
  await page.getByTestId('focus-stop').click();
  await expect(page).not.toHaveURL(/\/app\/focus\//);
  await expect(page.getByTestId('focus-chip')).toHaveCount(0);

  await selectProjectByName(page, projectName);
  await taskCardByName(page, taskName)
    .getByRole('button', { name: 'Edit task' })
    .click();
  const composer = page.locator('app-task-composer');
  await expect(composer).toBeVisible();
  await composer.getByRole('tab', { name: 'Extra' }).click();
  await composer.getByTestId('task-time-add').click();
  const yesterday = futureDateInput(-1);
  await composer.getByLabel('Time entry date').fill(yesterday);
  await composer.getByLabel('Time entry start').fill('10:00');
  await composer.getByLabel('Time entry end').fill('10:40');
  await composer.getByTestId('task-time-save').click();
  await expect(composer.getByTestId('task-time-entries')).toContainText(
    '40 min'
  );
  await composer.getByRole('button', { name: 'Close task panel' }).click();

  await page.goto('/app/time');
  // The entry form and the report both use the account timezone, so pick
  // the same calendar day instead of relying on the runner's "yesterday".
  await page.getByTestId('time-report-day').fill(yesterday);
  await expect(page.getByTestId('time-report')).toContainText(projectName);
  await expect(page.getByTestId('time-report')).toContainText(taskName);
  await expect(page.getByTestId('time-report-total-me')).toHaveText('40 min');

  // Entries can be added from the report; it starts on the shown day.
  await page
    .getByTestId('time-report-task')
    .filter({ hasText: taskName })
    .click();

  const reportEditor = page
    .getByTestId('time-report')
    .locator('app-task-time-entries');

  await reportEditor.getByTestId('task-time-add').click();
  await expect(reportEditor.getByLabel('Time entry date')).toHaveValue(
    yesterday
  );
  await reportEditor.getByLabel('Time entry start').fill('11:00');
  await reportEditor.getByLabel('Time entry end').fill('11:20');
  await reportEditor.getByTestId('task-time-save').click();
  await expect(page.getByTestId('time-report-total-me')).toHaveText('1 h');

  // Week and month views contain the chosen day, so the entry stays listed.
  await page.getByTestId('time-report-period-week').click();
  await expect(page.getByTestId('time-report-range')).toBeVisible();
  await expect(page.getByTestId('time-report')).toContainText(taskName);
  // The week adds a column per day (Monday first) holding that day's time.
  const weekdayIndex = (new Date(`${yesterday}T12:00:00Z`).getUTCDay() + 6) % 7;
  await expect(
    page.getByTestId(`time-report-day-total-${weekdayIndex}`)
  ).toHaveText(/1 h/);
  await page.getByTestId('time-report-period-month').click();
  await expect(page.getByTestId('time-report-range')).toBeVisible();
  await expect(page.getByTestId('time-report')).toContainText(taskName);
});

test('creates project, edits it from project menu and persists changes', async ({
  page,
}, testInfo) => {
  const baseName = `Project ${uniqueSuffix(testInfo)}`;
  const updatedName = `${baseName} Edited`;
  const initialDescription = `Initial ${uniqueSuffix(testInfo)}`;
  const updatedDescription = `Updated ${uniqueSuffix(testInfo)}`;

  await ensureAuthenticated(page);
  await createProject(page, baseName, initialDescription);
  await selectProjectByName(page, baseName);

  const menu = await openProjectContextMenu(page, baseName);
  await menu.getByRole('button', { name: 'Edit' }).click();

  const composer = page.locator('app-project-composer');
  await expect(composer.getByLabel('Project name')).toBeVisible();
  await composer.getByLabel('Project name').fill(updatedName);
  await composer
    .getByRole('textbox', { name: 'Description' })
    .fill(updatedDescription);
  await composer.getByRole('button', { name: 'Save project' }).click();
  await expect(page.locator('app-project-composer')).toHaveCount(0);

  await expect(page.locator('header.project-header h1')).toHaveText(
    updatedName
  );
  await expect(page.locator('.project-desc')).toContainText(updatedDescription);
  await expect(
    page
      .locator('button.sidebar-subitem')
      .filter({
        has: page.locator('.project-name', { hasText: updatedName }),
      })
      .first()
  ).toBeVisible();

  await page.getByRole('link', { name: 'Dashboard' }).click();
  await selectProjectByName(page, updatedName);
  await expect(page.locator('.project-desc')).toContainText(updatedDescription);

  await page.reload();
  await selectProjectByName(page, updatedName);
  await expect(page.locator('.project-desc')).toContainText(updatedDescription);
});

test('keeps shared sheet tabs scrollable on mobile viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ensureAuthenticated(page);
  await page.goto('/app/settings');

  const settings = page.locator('app-settings');
  const tabs = settings.locator('.sheet-shell__tabs');

  await expectSheetScaffold(settings);
  await expect(tabs).toBeVisible();

  const metrics = await tabs.evaluate((node) => ({
    clientWidth: node.clientWidth,
    scrollWidth: node.scrollWidth,
  }));

  expect(metrics.scrollWidth).toBeGreaterThanOrEqual(metrics.clientWidth);
});

test('keeps the project sidebar vertically scrollable on mobile', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 320 });
  await ensureAuthenticated(page);
  await page.getByRole('button', { name: 'Open sidebar' }).click();

  // The drawer is a modal <dialog>; its inner panel is the scroll container.
  const sidebar = page.locator(
    '#mobile-project-sidebar .app-layout__mobile-sidebar'
  );

  await expect(sidebar).toBeVisible();
  await expect(sidebar).toHaveCSS('overflow-y', 'auto');

  const metrics = await sidebar.evaluate((node) => ({
    clientHeight: node.clientHeight,
    scrollHeight: node.scrollHeight,
  }));

  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);

  await sidebar.evaluate((node) => node.scrollTo({ top: node.scrollHeight }));
  await expect
    .poll(() => sidebar.evaluate((node) => node.scrollTop))
    .toBeGreaterThan(0);
});
