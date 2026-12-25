import { MongoClient, ObjectId } from "mongodb";
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

const password = "test-only-password";
async function browserPlayer(page: Page, url: string, name: string) {
  page.setDefaultTimeout(10000);
  await page.goto(url + "/signup", { waitUntil: "domcontentloaded" });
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
    await chat.fill("   ");
    await chat.press("Enter");
    await expect(alice.getByText(/Enter a message of 1 to 400 characters/).first()).toBeVisible();
    await expect(chat).toHaveValue("   ");
    await chat.fill("Browser greeting");
    await chat.press("Enter");
    await expect(chat).toHaveValue("");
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

test("the starter weapon can be unequipped, restored on reload and equipped again", async ({ game, page }) => {
  await browserPlayer(page, game.url, "Armorer");
  await page.keyboard.press("i");
  const unequip = page.getByRole("button", { name: "Unequip", exact: true });
  const equip = page.getByRole("button", { name: "Equip", exact: true });
  await unequip.click();
  await expect(unequip).toHaveCount(0);
  await expect(equip).toHaveCount(1);
  await page.reload();
  await expect(page.getByText(/entered Docks/).first()).toBeVisible();
  if (!await equip.isVisible()) await page.keyboard.press("i");
  await equip.click();
  await expect(unequip).toHaveCount(1);
  await expect(equip).toHaveCount(0);
});

test("navigate to the dungeon gate and land a sword attack on the training dummy", async ({ game, page }) => {
  await browserPlayer(page, game.url, "Fighter");
  await page.keyboard.press("l");
  for (const name of ["Town Square", "Dungeon Entrance", "Training Ground"]) {
    await page.getByRole("button", { name: new RegExp("^" + name + " \\(") }).click();
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  }
  await page.keyboard.press("c");
  await page.getByRole("button", { name: /Rusty Slash/ }).click();
  await page.getByRole("button", { name: /Training Dummy/ }).click();
  await expect(page.getByText(/Fighter hit Training Dummy using Rusty Slash for [1-9]/).first()).toBeVisible();
});

test("quick loot returns a dropped weapon exactly once", async ({ game, page }) => {
  await browserPlayer(page, game.url, "Looter");
  await page.keyboard.press("i");
  await page.getByRole("button", { name: "Unequip", exact: true }).click();
  const equip = page.getByRole("button", { name: "Equip", exact: true });
  await expect(equip).toHaveCount(1);
  await page.getByRole("button", { name: "Drop", exact: true }).click();
  await expect(equip).toHaveCount(0);
  await page.keyboard.press("c");
  const loot = page.getByRole("button", { name: /Quick Loot/ });
  await expect(loot).toContainText(/\(1\)/);
  await loot.click();
  await expect(loot).toContainText(/\(0\)/);
  await expect(equip).toHaveCount(1);
  await expect(equip.locator("..").locator("..").getByRole("spinbutton")).toHaveValue("1");
});

async function reopenSave(page: Page, url: string, name: string) {
  await page.goto(url + "/signin", { waitUntil: "domcontentloaded" });
  await page.getByPlaceholder("Email", { exact: true }).fill(name + "@example.com");
  await page.getByPlaceholder("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  await page.getByRole("button", { name: /Browser Save/ }).click();
  await page.getByRole("button", { name: /C\[h\]at/i }).click();
}

test("crafting at the workshop consumes the last vault bar and produces one sword", async ({ game, page }) => {
  await browserPlayer(page, game.url, "Crafter");
  await page.goto("about:blank");
  await game.restart();
  // Seed only the ingredient while the character is offline.
  const db = new MongoClient(game.uri);
  try {
    const players = db.db(game.dbName).collection("PlayerInstances");
    const result = await players.updateOne({ name: "Crafter" }, {
      $set: { "vault.inventory.items": [{
        _id: new ObjectId(), definitionId: "ironBar", amount: 1,
        canActAt: new Date(0), lastActedAt: new Date(0),
      }] },
    });
    expect(result.modifiedCount).toBe(1);
  } finally {
    await db.close();
  }

  await reopenSave(page, game.url, "Crafter");
  await page.keyboard.press("l");
  for (const exit of [/^Town Square /, /^North Road /, /^Workshop /]) {
    await page.getByRole("button", { name: exit }).click();
  }
  await page.getByRole("button", { name: "Interact", exact: true }).click();
  await page.getByRole("button", { name: "Anvil", exact: true }).click();
  const recipe = page.getByRole("row").filter({ hasText: /Rusty Sword/ });
  const craft = recipe.getByRole("button", { name: "Craft", exact: true });
  await craft.click();
  await expect(craft).toBeDisabled();
  await page.keyboard.press("i");
  await expect(page.getByRole("button", { name: "Equip", exact: true })).toHaveCount(1);
});

test("a returning guild owner sees the roster and unlocked storage perk", async ({ game, page }) => {
  await browserPlayer(page, game.url, "Leader");
  await page.goto("about:blank");
  await game.restart();
  const client = new MongoClient(game.uri);
  try {
    const db = client.db(game.dbName);
    const guildId = new ObjectId();
    const owner = await db.collection("PlayerInstances").findOneAndUpdate(
      { name: "Leader" }, { $set: { guildId } }
    );
    if (!owner) throw new Error("Missing guild owner");
    await db.collection("Guilds").insertOne({
      _id: guildId, name: "Harbor Watch", level: 3, xp: 0, owner: owner._id,
      members: [owner._id], storage: { items: [], maxWeight: 250 },
    });
  } finally {
    await client.close();
  }
  await reopenSave(page, game.url, "Leader");
  await page.keyboard.press("g");
  await expect(page.getByRole("heading", { name: "Guild: Harbor Watch" })).toBeVisible();
  await expect(page.getByText(/Leader - lvl 0 \(Owner\)/)).toBeVisible();
  await expect(page.getByText(/Guild Storage Capacity: 250 kg/)).toBeVisible();
});

test("enter the generated dungeon and return through its entrance", async ({ game, page }) => {
  await browserPlayer(page, game.url, "Explorer");
  await page.keyboard.press("l");
  await page.getByRole("button", { name: /^Town Square / }).click();
  await page.getByRole("button", { name: /^Dungeon Entrance / }).click();
  const gate = page.getByRole("heading", { name: "Dungeon Entrance", exact: true });
  await expect(gate).toBeVisible();
  const exits = page.getByRole("heading", { name: "Exits", exact: true }).locator("..");
  const entrance = exits.getByRole("button").filter({ hasNotText: /Town Square|Training Ground/ });
  await expect(entrance).toHaveCount(1);
  await entrance.click();
  await expect(gate).toHaveCount(0);
  await exits.getByRole("button", { name: /^Dungeon Entrance/ }).click();
  await expect(gate).toBeVisible();
});
