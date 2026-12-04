async function openBookSourceSettings(page, contentType = 'text') {
  await page.locator('.topbar-more > summary').click();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '设置', exact: true });
  await settings.getByRole('tab', { name: '源管理', exact: true }).click();
  await settings.getByRole('tablist', { name: '设置项' }).getByRole('tab', { name: '书源', exact: true }).click();
  const sources = settings.getByRole('tablist', { name: '来源类型' });
  await sources.getByRole('tab', { name: contentType === 'comic' ? '漫画源' : '书源', exact: true }).click();
  return settings;
}

module.exports = { openBookSourceSettings };
