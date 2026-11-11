import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createServer } from 'vite';

// Use an existing Playwright installation and browser; no product dependency.
// node scripts/assert-member-roles-focus.mjs /path/to/playwright/index.mjs /path/to/chrome
const { chromium } = await import(
  process.argv[2] ? pathToFileURL(resolve(process.argv[2])).href : 'playwright'
);
const root = fileURLToPath(new URL('..', import.meta.url));
const fixture = fileURLToPath(
  new URL('./memberRolesFocus.browser.tsx', import.meta.url),
);
const server = await createServer({
  root: resolve(root, 'apps/web'),
  server: { host: '127.0.0.1', port: 0 },
  plugins: [
    {
      name: 'member-role-focus-fixture',
      configureServer(vite) {
        vite.middlewares.use(
          '/__member_roles_focus',
          async (_request, response) => {
            response.setHeader('Content-Type', 'text/html');
            response.end(
              await vite.transformIndexHtml(
                '/__member_roles_focus',
                `<html><body><div id="root"></div><script type="module" src="/@fs/${fixture}"></script></body></html>`,
              ),
            );
          },
        );
      },
    },
  ],
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    headless: true,
    ...(process.argv[3] ? { executablePath: process.argv[3] } : {}),
  });
  console.log(`Browser: ${browser.version()}`);
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  page.on('pageerror', (error) => {
    throw error;
  });
  const url = `${server.resolvedUrls.local[0]}__member_roles_focus`;
  // Prove this browser drops focus when a focused button becomes disabled.
  await page.setContent('<button>Disable me</button>');
  await page.locator('button').focus();
  await page.locator('button').evaluate((button) => {
    button.disabled = true;
  });
  await page.waitForFunction(() => document.activeElement === document.body);
  for (const inline of [false, true])
    for (const command of ['assign', 'remove'])
      for (const outcome of ['success', 'rejected', 'uncertain']) {
        await openMember(page, url, inline, command);
        const surface = inline
          ? page.getByRole('region', { name: 'Roles del miembro' })
          : page.getByRole('dialog');
        const action = page.getByRole('button', {
          name: inline
            ? command === 'assign'
              ? 'Añadir rol'
              : 'Quitar rol Study  TEAM'
            : command === 'assign'
              ? 'Asignar rol'
              : 'Quitar rol',
          exact: true,
        });
        await action.focus();
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => window.memberRolesProbe.writes === 1);
        await assertFocus(surface);
        await page.keyboard.press('Escape');
        assert.equal(
          await surface.isVisible(),
          true,
          'pending dismissal is blocked',
        );
        if (!inline) await assertTabContainment(page, surface);
        await page.evaluate(
          (result) => window.memberRolesProbe.settleWrite(result),
          outcome,
        );
        if (outcome !== 'rejected') {
          await page.waitForFunction(() => window.memberRolesProbe.reads === 2);
          await page.keyboard.press('Escape');
          assert.equal(
            await surface.isVisible(),
            true,
            'reread keeps the pending guard',
          );
          await page.evaluate(() => window.memberRolesProbe.settleRead());
        }
        const closer = inline
          ? page.getByRole('button', { name: 'Alex', exact: true })
          : page.getByRole('button', {
              name: 'Cerrar roles de miembros',
              exact: true,
            });
        await page.waitForFunction(
          (button) => !button.disabled,
          await closer.elementHandle(),
        );
        await assertFocus(surface);
        if (!inline) await assertTabContainment(page, surface);
        await page.keyboard.press('Escape');
        await surface.waitFor({ state: 'hidden' });
        const opener = inline
          ? page.getByRole('button', { name: 'Alex', exact: true })
          : page.getByRole('button', {
              name: 'Roles de miembros',
              exact: true,
            });
        assert.equal(
          await opener.evaluate((button) => document.activeElement === button),
          true,
        );
        assert.equal(
          await page.evaluate(() => window.memberRolesProbe.writes),
          1,
          'never resend for focus',
        );
        console.log(
          `PASS ${inline ? 'inline' : 'modal'} ${command} ${outcome}`,
        );
      }
  for (const retire of ['hide', 'session']) {
    await openMember(page, url, true, 'remove');
    await page
      .getByRole('button', { name: 'Quitar rol Study  TEAM', exact: true })
      .click();
    await page.getByRole('button', { name: 'Other section' }).click();
    if (retire === 'session')
      await page.evaluate(() => window.memberRolesProbe.replaceSession());
    await page.evaluate(() => window.memberRolesProbe.settleWrite('rejected'));
    await page.waitForTimeout(100);
    assert.equal(
      await page
        .getByRole('button', { name: 'Other section' })
        .evaluate((button) => document.activeElement === button),
      true,
    );
    console.log(`PASS late completion after ${retire}`);
  }
  await openMember(page, url, true, 'assign');
  await page.getByRole('combobox').click();
  await page.keyboard.press('Escape');
  assert.equal(
    await page.getByRole('region', { name: 'Roles del miembro' }).isVisible(),
    true,
    'first Escape closes the picker',
  );
  await page.keyboard.press('Escape');
  await page
    .getByRole('region', { name: 'Roles del miembro' })
    .waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'After directory' }).focus();
  await page.keyboard.press('Shift+Tab');
  assert.notEqual(
    await page.evaluate(() => document.activeElement.tagName),
    'BODY',
  );
  console.log('PASS nested picker Escape and ordinary inline Tab');
} finally {
  await browser?.close();
  await server.close();
}
async function assertFocus(surface) {
  assert.equal(
    await surface.evaluate((element) =>
      element.contains(document.activeElement),
    ),
    true,
    'focus stays in the active surface',
  );
}
async function openMember(page, url, inline, command) {
  await page.goto(`${url}${inline ? '?inline=1' : ''}`);
  if (inline)
    await page.getByRole('button', { name: 'Alex', exact: true }).click();
  else {
    await page
      .getByRole('button', { name: 'Roles de miembros', exact: true })
      .click();
    await page.getByRole('radio', { name: /66666666/ }).click();
  }
  if (inline && command === 'assign') {
    await page.getByRole('combobox').fill('Reader');
    await page.getByRole('option', { name: 'Reader' }).click();
  } else if (!inline)
    await page
      .getByRole('radio', {
        name: new RegExp(command === 'assign' ? 'posición 2' : 'posición 1'),
      })
      .click();
}
async function assertTabContainment(page, surface) {
  const controls = surface.locator(
    'button:enabled,input:enabled,select:enabled,[tabindex="0"]',
  );
  await controls.last().focus();
  await page.keyboard.press('Tab');
  assert.equal(
    await controls.first().evaluate((node) => node === document.activeElement),
    true,
  );
  await page.keyboard.press('Shift+Tab');
  assert.equal(
    await controls.last().evaluate((node) => node === document.activeElement),
    true,
  );
}
