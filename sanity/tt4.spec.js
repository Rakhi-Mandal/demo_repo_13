import { test, expect } from '../fixtures/walker_fixture.js';
import testData from '../test-data.json';

test("Test case id: TC-0343 - sign in with email button click  @sanity", async ({ page }) => {
  await page.goto(testData.url);
  await page.waitForLoadState('domcontentloaded');

  const signInWithEmailButton = page.getByRole('button', { name: 'Sign in with Email' });
  await expect(signInWithEmailButton).toBeEnabled();
  await signInWithEmailButton.click();

});
