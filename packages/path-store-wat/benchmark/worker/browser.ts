import { createRequire } from 'node:module';
const { chromium } = createRequire(
  new URL('../../../trees/package.json', import.meta.url)
)('@playwright/test');
const browser = await chromium.launch({
  chromiumSandbox: true,
  timeout: 15000,
  channel: process.env.CHANNEL,
});
try {
  console.log(browser.version());
  const page = await browser.newPage();
  page.on('console', (message: { text(): string }) =>
    console.log(message.text())
  );
  page.on('pageerror', (error: Error) => console.error(error));
  await page.goto(process.argv[2]);
  const crash = new Promise<never>((_, reject) => {
    page.on('crash', () => reject(new Error('Chromium renderer crashed')));
  });
  await Promise.race([
    crash,
    page.evaluate(`import('/client.js').then(m=>m.run(${process.argv[3]}))`),
  ]);
} finally {
  await browser.close();
}
