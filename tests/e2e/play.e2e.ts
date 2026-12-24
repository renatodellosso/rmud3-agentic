import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

const password = "test-only-password";
async function browserPlayer(page: Page, url: string, name: string) {
  page.setDefaultTimeout(10000);
  await page.goto(url + "/signup");
  await page.getByPlaceholder("Email", { exact: true }).fill(name + "@example.com");
  await page.getByPlaceholder("Username", { exact: true }).fill(name);
  await page.getByPlaceholder("Password", { exact: true }).fill(password);
  await page.getByPlaceholder("Confirm Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign Up", exact: true }).click();
  await page.getByPlaceholder("New Save Name").fill("Browser Save");
  await page.getByRole("button", { name: "Create New Save" }).click();
  await page.getByRole("button", { name: /C\[h\]at/i }).click();
  await expect(page.getByPlaceholder("Type your message...")).toBeVisible();
  await expect(page.getByText(/entered Docks/).first()).toBeVisible();
}

test("two players chat, move between rooms and reload the current session", async ({
  game, page: alice, browser,
}) => {
  const bob = await browser.newPage();
  try {
    const errors: string[] = [];
    for (const page of [alice, bob]) {
      page.on("pageerror", (error) => errors.push(error.message));
    }
    await browserPlayer(alice, game.url, "Alice");
    await browserPlayer(bob, game.url, "Bob");
    const chat = alice.getByPlaceholder("Type your message...");
    await chat.fill("Browser greeting");
    await chat.press("Enter");
    await expect(bob.getByText("Browser greeting", { exact: false })).toHaveCount(1);
    await alice.keyboard.press("ArrowRight");
    await expect(alice.getByText(/you are in the center/i).first()).toBeVisible();
    await expect(bob.getByText(/Alice has left Docks/).first()).toBeVisible();
    await alice.reload();
    await expect(alice.getByText(/you are in the center/i).first()).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await bob.close();
  }
});

test("a bad password leaves the user on the sign-in screen; the owner can reopen the save", async ({
  game, page, browser,
}) => {
  await browserPlayer(page, game.url, "Owner");
  await page.close();
  const fresh = await browser.newPage();
  try {
    await fresh.goto(game.url + "/signin");
    await fresh.getByPlaceholder("Email").fill("Owner@example.com");
    await fresh.getByPlaceholder("Password").fill("wrong-password");
    await fresh.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(fresh.getByText(/invalid|incorrect/i).first()).toBeVisible();
    expect(await fresh.evaluate(() => localStorage.getItem("sessionId"))).toBeNull();
    await fresh.getByPlaceholder("Password").fill(password);
    await fresh.getByRole("button", { name: "Sign In", exact: true }).click();
    await fresh.getByRole("button", { name: /Browser Save/ }).click();
    await expect(fresh.getByRole("button", { name: /C\[h\]at/i })).toBeVisible();
    await fresh.keyboard.press("ArrowRight");
    await expect(fresh.getByText(/you are in the center/i).first()).toBeVisible();
  } finally {
    await fresh.close();
  }
});
