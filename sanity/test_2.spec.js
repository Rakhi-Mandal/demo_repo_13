import { test, expect } from '../fixtures/walker_fixture.js';
import testData from '../test-data.json';

test("Test case id: TC-0121 - sign in with email  @sanity", async ({ page }) => {
  await page.goto(testData.url);
  
  await page.waitForLoadState('domcontentloaded');

  const signInWithEmailButton = page.locator("xpath=//button[@data-cy='btnLoginVisible']");
  await expect(signInWithEmailButton).toBeEnabled();
  await signInWithEmailButton.click();

  const emailInput = page.locator("xpath=//input[@name='email']");
  await expect(emailInput).toBeEditable();
  await emailInput.fill(testData.email);
   console.log(testData.email)

  const passwordInput = page.locator("xpath=//input[@name='password']");
  await expect(passwordInput).toBeEditable();
  await passwordInput.fill(testData.password);

  const signInWithEmailButtonAfterCredentials = page.locator("xpath=//button[@data-cy='btnLoginConfirm']");
  await expect(signInWithEmailButtonAfterCredentials).toBeEnabled();
  await signInWithEmailButtonAfterCredentials.click();

});