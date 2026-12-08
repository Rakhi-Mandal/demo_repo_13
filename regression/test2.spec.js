// Set Ancillary Charges in RFP TestCase_18
import testData from '../test-data.json';
import { test, expect } from '../fixtures/walker_fixture.js';
const { prepareSession } = require('../helpers/sessionData');

test('Set Ancillary Charges in RFP @regression @set1', async ({ page }) => {
  test.setTimeout(120000);
  const session = prepareSession({ force: true });
  Object.assign(testData, session);
  console.log(`[data] Creation override → nameRequired: ${session.nameRequired}`);

  // Initial navigation and login
  await page.goto(testData.url);

  const signInWithEmailButton = page.locator('[data-cy="btnLoginVisible"]');
  await expect(signInWithEmailButton).toBeVisible();
  await expect(signInWithEmailButton).toBeEnabled();
  await signInWithEmailButton.click();

  const emailInput = page.locator('input[name="email"][type="email"]');
  await expect(emailInput).toBeEnabled();
  await emailInput.click();
  await emailInput.fill(testData.email);

  const passwordInput = page.locator('input[name="password"][type="password"]');
  await expect(passwordInput).toBeEnabled();
  await passwordInput.click();
  await passwordInput.fill(testData.password);

  const confirmSignInButton = page.locator('[data-cy="btnLoginConfirm"]');
  await expect(confirmSignInButton).toBeEnabled();
  await confirmSignInButton.click();

  // Dashboard navigation
  const taskDashboardLabel = page
    .locator('label')
    .filter({ hasText: /^Tharun\'s Task Dashboard$/ })
    .first();

  await expect(taskDashboardLabel).toBeVisible();
  await expect(taskDashboardLabel).toBeEnabled();

  const btn = page.locator(
    '(//button[normalize-space()="Estimating & Pricing"])[1]'
  );

  await btn.click();

  // Request For Proposals navigation
  const requestForProposalsLink = page.getByRole('link', {
    name: 'Request For Proposals',
    exact: true
  });

  await expect(requestForProposalsLink).toBeVisible();
  await expect(requestForProposalsLink).toBeEnabled();
  await requestForProposalsLink.click();

  // Request for Proposals Queue
  const rfpQueueLabel = page
    .locator('label')
    .filter({ hasText: /^Request for Proposals Queue$/ })
    .first();

  await expect(rfpQueueLabel).toBeVisible();
  await expect(rfpQueueLabel).toBeEnabled();
  await rfpQueueLabel.click();

  await page.waitForLoadState('domcontentloaded');

  const loggedInUserName = (
    await page.locator('#user-menu-button .font-semibold').first().innerText()
  ).trim();
  console.log(`[data] loggedInUserName: ${loggedInUserName}`);
  expect(loggedInUserName.length).toBeGreaterThan(0);

  const filtersButton = page.getByRole('button', { name: 'Filters 0', exact: true });
  await expect(filtersButton).toBeEnabled();
  await filtersButton.click();

  const columnSelect = page.locator("xpath=//option[normalize-space(.)='Column']/ancestor::select");
  await columnSelect.click();
  await columnSelect.selectOption("Requested By");

  const operatorSelect = page.locator("xpath=//div[normalize-space(.)='Operator is equal tocontains']//select");
  await operatorSelect.click();
  await operatorSelect.selectOption("is equal to");

  const valueSelect = page.getByPlaceholder('value');
  await valueSelect.fill(loggedInUserName);

  const applyButton = page.getByRole('button', { name: 'Apply', exact: true });
  await expect(applyButton).toBeEnabled();
  await applyButton.click();

  await expect(page.getByRole('button', { name: 'Filters 1', exact: true })).toBeVisible();
  await page.waitForTimeout(2000);

  const firstRfpCell = page.locator('//tbody//tr[1]//td[2]');
  await expect(firstRfpCell).toBeVisible();
  const rfpNumber = (await firstRfpCell.innerText()).trim();
  console.log(`[data] RFP Number: ${rfpNumber}`);
  await firstRfpCell.click();
  await page.waitForTimeout(2000);

  const proposalTitleSpan = page.locator('span').filter({ hasText: `${rfpNumber} - Request for Proposal` }).first();
  await expect(proposalTitleSpan).toBeVisible();

  await page.waitForTimeout(3000);
  const linkAncillaryItemButton = page.getByRole('button', { name: 'Link Ancillary Items', exact: true });
  if(!(await linkAncillaryItemButton.isVisible())) {
    const editButton = await page.locator("xpath=//div[@id='ancillary_item-picker-ancillary-item-picker']/preceding::button[normalize-space(.)='Choose Ancillary Items']");
    await editButton.click();
    await page.waitForTimeout(2000);
    const removeButtons = page.locator("//h3[normalize-space()='Other Ancillary Charges']//following::button[@x-tooltip='Remove']");
    while (await removeButtons.count() > 0) {
      if(!(await removeButtons.first().isVisible())) {
        break;
      }
      await removeButtons.first().click();
      await page.waitForTimeout(2000);
    }
    const saveAncillaryItemsButton = page.locator("xpath=//div[@id='info-ancillary-items']//button[@x-tooltip='Save']");
    await expect(saveAncillaryItemsButton).toBeEnabled();
    await saveAncillaryItemsButton.click();
    await page.waitForTimeout(2000);
  }
  await page.waitForTimeout(4000);
  await expect(linkAncillaryItemButton).toBeEnabled();
  await linkAncillaryItemButton.click();

  await expect(page.getByRole('heading', { name: 'Choose Ancillary Item' })).toBeVisible();

  // const ancillaryQuickSearch = page.locator('//h3[normalize-space()="Choose Ancillary Item"]/following::input[@placeholder="Quick Search"][1]').first();
  // await expect(ancillaryQuickSearch).toBeVisible();
  // await ancillaryQuickSearch.fill('Item Change Charge');
  // await page.waitForTimeout(2000);
  // const itemChangeChargeCheckbox = page.locator("//input[@id='checkbox.input.16']");
  // await itemChangeChargeCheckbox.check();
  // await expect(itemChangeChargeCheckbox).toBeChecked();
  // await ancillaryQuickSearch.clear();
  // await page.waitForTimeout(2000);
  // await ancillaryQuickSearch.fill('Programing Fee');
  // await page.waitForTimeout(2000);
  // const programingFeeCheckbox = page.locator("//input[@id='checkbox.input.15']");
  // await programingFeeCheckbox.check();
  // await expect(programingFeeCheckbox).toBeChecked();

  const ancillaryRows = page.locator('//h3[normalize-space()="Choose Ancillary Item"]/following::tbody[1]/tr[@*[name()="wire:key" and starts-with(.,"row-")]]');
  await expect(ancillaryRows.first()).toBeVisible();

  const selectedAncillaryItems = [];
  for (let i = 0; i < 2; i++) {
    const row = ancillaryRows.nth(i);
    const checkbox = row.locator('input[type="checkbox"][id^="checkbox.input."]');
    const itemId = ((await checkbox.getAttribute('value')) || '').trim();
    const itemCode = ((await row.locator('td').nth(1).innerText()) || '').trim();
    const itemName = ((await row.locator('td').nth(2).innerText()) || '').trim();

    await expect(checkbox).toBeEnabled();
    await checkbox.check();
    await expect(checkbox).toBeChecked();

    selectedAncillaryItems.push({ itemId, itemCode, itemName });
    console.log(`[data] selectedAncillary: ${itemId} - ${itemCode} - ${itemName}`);
  }

  const continueButton = page.getByRole('button', { name: 'Continue', exact: true });
  await expect(continueButton).toBeVisible();
  await expect(continueButton).toBeEnabled();
  await continueButton.click();

  // const itemChangeChargeSpan = page.locator('span').filter({ hasText: '16 - Item change charge' }).first();
  // await expect(itemChangeChargeSpan).toBeVisible();
  // await expect(itemChangeChargeSpan).toBeEnabled();

  for (const item of selectedAncillaryItems) {
    const itemOnCard = page.locator('div, span').filter({ hasText: item.itemName }).first();
    await expect(itemOnCard).toBeVisible();
    await expect(itemOnCard).toContainText(item.itemName);
  }

  // const ancillary16QuantityInput = page.locator('input[name="editingAncillaryItemsEstimate.16.quantity"][type="text"]');
  // await expect(ancillary16QuantityInput).toBeVisible();
  // await expect(ancillary16QuantityInput).toBeEditable();
  // await ancillary16QuantityInput.fill(testData.editingAncillaryItemsQuantity);

  // const ancillary16PriceInput = page.locator('input[name="editingAncillaryItemsEstimate.16.price"][type="text"]');
  // await expect(ancillary16PriceInput).toBeVisible();
  // await expect(ancillary16PriceInput).toBeEditable();
  // await ancillary16PriceInput.fill(testData.editingAncillaryItemsEstimate16Price);

  // const ancillary15QuantityInput = page.locator('input[name="editingAncillaryItemsEstimate.15.quantity"][type="text"]');
  // await expect(ancillary15QuantityInput).toBeVisible();
  // await expect(ancillary15QuantityInput).toBeEditable();
  // await ancillary15QuantityInput.fill(testData.editFlatCost);

  // const ancillary15PriceInput = page.locator('input[name="editingAncillaryItemsEstimate.15.price"][type="text"]');
  // await expect(ancillary15PriceInput).toBeVisible();
  // await expect(ancillary15PriceInput).toBeEditable();
  // await ancillary15PriceInput.fill(testData.costPerEach);

  for (let i = 0; i < selectedAncillaryItems.length; i++) {
    const item = selectedAncillaryItems[i];
    const quantityInput = page.locator(`input[name="editingAncillaryItemsEstimate.${item.itemId}.quantity"][type="text"]`);
    await expect(quantityInput).toBeVisible();
    await expect(quantityInput).toBeEditable();
    await quantityInput.fill(i === 0 ? testData.editingAncillaryItemsQuantity : testData.editFlatCost);

    const priceInput = page.locator(`input[name="editingAncillaryItemsEstimate.${item.itemId}.price"][type="text"]`);
    await expect(priceInput).toBeVisible();
    await expect(priceInput).toBeEditable();
    await priceInput.fill(i === 0 ? testData.editingAncillaryItemsEstimate16Price : testData.costPerEach);
  }

  const saveAncillaryItemButton = page.locator("//div[@id='info-ancillary-items']//button[@x-tooltip='Save']");
  await expect(saveAncillaryItemButton).toBeEnabled();
  await saveAncillaryItemButton.scrollIntoViewIfNeeded();
  await saveAncillaryItemButton.click({ force: true });

  const ancillaryItemsUpdatedMsg = page.locator('p').filter({ hasText: 'Ancillary Items Updated Successfully' }).first();
  await expect(ancillaryItemsUpdatedMsg).toBeVisible();

  // const programingFeeDiv = page.locator('div').filter({ hasText: 'Programing Fee' }).first();
  // await expect(programingFeeDiv).toBeVisible();
  // await expect(programingFeeDiv).toBeEnabled();

  // const itemChangeChargeTooltipSpan = page.locator('span').filter({ hasText: 'Item change charge' }).first();
  // await expect(itemChangeChargeTooltipSpan).toBeVisible();
  // await expect(itemChangeChargeTooltipSpan).toBeEnabled();

  for (const item of selectedAncillaryItems) {
    const summaryItem = page.locator('div, span').filter({ hasText: item.itemName }).first();
    await expect(summaryItem).toBeVisible();
    await expect(summaryItem).toContainText(item.itemName);
    console.log(`[data] asserted summary ancillary contains: ${item.itemName}`);
  }
});